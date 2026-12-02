// Watch folders: poll, wait for files to finish writing, shrink each once with the folder's preset.
import * as fs from "node:fs";
import * as path from "node:path";
import { optionsFromSettings, sizePresetById } from "../shared/size";
import type { JobState, Settings } from "../shared/types";
import {
  isSkippedDir, isWatchCandidate, MIN_WATCH_BYTES, processedKey, trimLog, updateStability,
  type Seen, type WatchActivity, type WatchFolder, type WatchLogEntry,
} from "../shared/watch";
import { scanMkvFile, startShrinkQueue, type JobHandle } from "./job";

export interface WatchDeps {
  settings: () => Settings;
  handbrakePath: () => string | undefined;
  logFile: string;
  onActivity: (a: WatchActivity[]) => void;
  onLog: (line: string) => void;
  onFinished: (a: WatchActivity) => void;
}

function within(child: string, parent: string): boolean {
  const c = path.resolve(child).toLowerCase();
  const p = path.resolve(parent).toLowerCase();
  return c === p || c.startsWith(p + path.sep);
}

export class WatchService {
  private timer: NodeJS.Timeout | null = null;
  private seen = new Map<string, Seen>();
  private log: WatchLogEntry[] = [];
  private keys = new Set<string>();
  private queue: { file: string; folder: WatchFolder; key: string; size: number; mtimeMs: number }[] = [];
  private running = new Map<string, JobHandle>();
  private activity: WatchActivity[] = [];
  private baselined = new Set<string>();
  private scanning = false;

  constructor(private deps: WatchDeps) {
    try {
      this.log = JSON.parse(fs.readFileSync(deps.logFile, "utf8")) as WatchLogEntry[];
      for (const e of this.log) {
        this.keys.add(e.key);
        if (e.result === "skipped-existing") this.baselined.add(e.folderId);
      }
    } catch { /* first run */ }
  }

  get processed(): WatchLogEntry[] { return [...this.log]; }
  get current(): WatchActivity[] { return this.activity.map((a) => ({ ...a })); }
  get busy(): boolean { return this.running.size > 0 || this.queue.length > 0; }

  start(intervalMs = 10_000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  cancelAll() {
    this.queue = [];
    for (const h of this.running.values()) h.cancel();
  }

  private save() {
    this.log = trimLog(this.log);
    fs.mkdirSync(path.dirname(this.deps.logFile), { recursive: true });
    fs.writeFileSync(this.deps.logFile, JSON.stringify(this.log, null, 1));
  }

  private record(e: WatchLogEntry) {
    this.log.push(e);
    this.keys.add(e.key);
    this.save();
  }

  forgetFolder(id: string) {
    this.baselined.delete(id);
  }

  private list(folder: WatchFolder): string[] {
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (folder.includeSubfolders && depth < 3 && !isSkippedDir(e.name)) walk(p, depth + 1); }
        else if (e.isFile() && isWatchCandidate(e.name, folder.types)) out.push(p);
      }
    };
    walk(folder.path, 0);
    return out;
  }

  /** One polling pass. Exported for tests through `tickNow`. */
  async tick(now = Date.now()) {
    const s = this.deps.settings();
    if (!s.watchEnabled || this.scanning) return;
    this.scanning = true;
    try {
      for (const folder of s.watchFolders) {
        if (!folder.enabled || !fs.existsSync(folder.path)) continue;
        const files = this.list(folder);
        if (!folder.includeExisting && !this.baselined.has(folder.id)) {
          // First look at a new folder: what's already there is not "new".
          for (const f of files) {
            try {
              const st = fs.statSync(f);
              const key = processedKey(f, { size: st.size, mtimeMs: st.mtimeMs });
              if (!this.keys.has(key)) this.log.push({ key, path: f, folderId: folder.id, at: now, result: "skipped-existing" }), this.keys.add(key);
            } catch { /* gone */ }
          }
          this.log.push({ key: `baseline|${folder.id}`, path: folder.path, folderId: folder.id, at: now, result: "skipped-existing" });
          this.baselined.add(folder.id);
          this.save();
          continue;
        }
        for (const f of files) {
          let st: fs.Stats;
          try { st = fs.statSync(f); } catch { continue; }
          const snap = { size: st.size, mtimeMs: st.mtimeMs };
          const key = processedKey(f, snap);
          if (this.keys.has(key) || this.queue.some((q) => q.key === key) || this.running.has(key)) continue;
          if (!updateStability(this.seen, f, snap, now, s.watchStableSec * 1000)) continue;
          if (!canOpen(f)) continue;
          if (snap.size < MIN_WATCH_BYTES) {
            this.record({ key, path: f, folderId: folder.id, at: now, result: "skipped-small" });
            continue;
          }
          this.queue.push({ file: f, folder, key, size: snap.size, mtimeMs: snap.mtimeMs });
          this.activity.unshift({ path: f, folderId: folder.id, status: "waiting", percent: 0, at: now });
          this.activity = this.activity.slice(0, 50);
          this.deps.onLog(`Watch folder: ${path.basename(f)} is finished writing; queued.`);
        }
      }
      this.deps.onActivity(this.current);
      this.pump();
    } finally {
      this.scanning = false;
    }
  }

  private pump() {
    const s = this.deps.settings();
    const max = Math.max(1, s.parallelJobs || 1);
    while (this.running.size < max && this.queue.length) {
      const next = this.queue.shift()!;
      void this.run(next);
    }
  }

  private async run(item: { file: string; folder: WatchFolder; key: string; size: number }) {
    const hb = this.deps.handbrakePath();
    const act = this.activity.find((a) => a.path === item.file && a.status === "waiting");
    const finish = (patch: Partial<WatchActivity>, entry: Partial<WatchLogEntry>) => {
      if (act) Object.assign(act, patch);
      this.record({ key: item.key, path: item.file, folderId: item.folder.id, at: Date.now(), result: entry.result ?? "failed", ...entry });
      this.deps.onActivity(this.current);
      if (act) this.deps.onFinished({ ...act });
    };
    if (!hb) {
      finish({ status: "failed", error: "HandBrakeCLI isn't available." }, { result: "failed", error: "HandBrakeCLI isn't available." });
      return;
    }
    const placeholder: JobHandle = { done: Promise.resolve({} as JobState), cancel: () => undefined };
    this.running.set(item.key, placeholder);
    try {
      const info = await scanMkvFile(hb, item.file, true);
      if (info.error && !info.sizeBytes) throw new Error(info.error);
      const s = this.deps.settings();
      const preset = sizePresetById(item.folder.preset);
      let outDir = item.folder.outputDir || undefined;
      if (outDir && within(outDir, item.folder.path)) outDir = undefined; // never write back into the watched tree under the same name
      const handle = startShrinkQueue(
        {
          handbrakePath: hb,
          items: [info],
          outputDir: outDir,
          options: optionsFromSettings({ ...s, encoder: item.folder.encoder || s.encoder, sizePreset: item.folder.preset, quality: preset.quality, targetSizeGb: null }),
          deleteOriginal: item.folder.deleteOriginal === true,
        },
        {
          onState: (st) => {
            if (!act) return;
            act.status = st.stage === "encoding" || st.stage === "finishing" ? "encoding" : act.status;
            act.percent = Math.round(st.stagePercent || 0);
            act.eta = st.eta;
            this.deps.onActivity(this.current);
          },
          onLog: (l) => this.deps.onLog(l),
        },
      );
      this.running.set(item.key, handle);
      const end = await handle.done;
      const q = end.queue?.[0];
      if (end.stage === "done" && q?.status === "done") {
        // Remember the output too, in case it lands somewhere that is also watched.
        for (const o of end.outputs) {
          try { const st = fs.statSync(o); this.log.push({ key: processedKey(o, { size: st.size, mtimeMs: st.mtimeMs }), path: o, folderId: item.folder.id, at: Date.now(), result: "skipped-existing" }); this.keys.add(processedKey(o, { size: st.size, mtimeMs: st.mtimeMs })); } catch { /* fine */ }
        }
        finish({ status: "done", percent: 100, output: q.outputPath, savedPercent: q.savedPercent, eta: undefined }, { result: "done", output: q.outputPath, sourceBytes: q.sourceBytes, outputBytes: q.outputBytes });
      } else {
        const error = q?.error || end.error || (end.stage === "cancelled" ? "Cancelled." : "Couldn't shrink this file.");
        finish({ status: "failed", error }, { result: "failed", error });
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      finish({ status: "failed", error }, { result: "failed", error });
    } finally {
      this.running.delete(item.key);
      this.pump();
    }
  }
}

/** A file still being written by another program is usually locked on Windows. */
function canOpen(file: string): boolean {
  if (process.platform !== "win32") return true;
  try {
    const fd = fs.openSync(file, "r+");
    fs.closeSync(fd);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EBUSY = another program still has it open for writing. EPERM/EACCES = read-only file: fine to read.
    return code !== "EBUSY";
  }
}
