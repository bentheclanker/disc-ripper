// v0.6.1 "Compress folder": every PS1/PS2/Saturn/Dreamcast/Sega CD image in a folder → CHD, queued one at a time.
// Per image: estimate the saving from empty sectors (skip if below the threshold), createcd/createdvd, check the CHD
// against the original exactly as the single-game flow does, and only then (if asked) delete the originals.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GameEntry, GamePlatform } from "../shared/games";
import { CD_MAX_BYTES, chdmanCreateArgs, chdmanKindFor, detectPlatform, imageKind, platformById } from "../shared/games";
import { DEFAULT_FOLDER_OPTIONS, emptyFolderState, skipDirName, summariseFolder, type FolderItem, type FolderOptions, type FolderState } from "../shared/folderChd";
import { estimatedSavingPercent, skipForSaving } from "../shared/zeroscan";
import { cancelToken, dataFilesFor, hashFiles, runTool, verifyChdAgainstOriginal, type CancelToken } from "./gameFiles";
import { scanZeroSectors } from "./zeroScan";
import { hashFile } from "../shared/hash";

export interface FolderDeps {
  chdman: () => Promise<string | undefined>;
  library?: { list(): GameEntry[]; upsert(e: GameEntry): unknown };
  onState: (s: FolderState) => void;
  onLog: (l: string) => void;
  /** Where temporary extractions may go, best first. Default: the system temp folder. */
  tempRoots?: () => string[];
  cdMaxBytes?: number;
  /** Free bytes on the volume holding a folder. Default: fs.statfsSync. */
  freeBytes?: (dir: string) => number | undefined;
  /** Hours chdman may take for one image. */
  chdmanTimeoutMs?: number;
}

export function defaultFreeBytes(dir: string): number | undefined {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

/** Find the images to convert: .cue, .gdi and .iso files (tracks listed in a cue/gdi are not listed twice). */
export function findImages(root: string, recursive: boolean, opts: { platform?: GamePlatform | "auto"; cdMaxBytes?: number } = {}): FolderItem[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (recursive && !skipDirName(e.name)) walk(full, depth + 1); }
      else if (e.isFile()) files.push(full);
    }
  };
  walk(root, 0);
  const lowerSet = new Set(files.map((f) => f.toLowerCase()));
  const owned = new Set<string>();
  const sheets = files.filter((f) => /\.(cue|gdi)$/i.test(f));
  for (const sheet of sheets) for (const t of dataFilesFor(sheet)) owned.add(path.resolve(t).toLowerCase());
  const items: FolderItem[] = [];
  const forced = opts.platform && opts.platform !== "auto" ? opts.platform : undefined;
  const add = (image: string, size: number, note?: string, skip?: string) => {
    const kind0 = imageKind(image);
    const platform: GamePlatform = forced ?? detectPlatform(image) ?? "other";
    const kind = chdmanKindFor(platform, kind0, size, opts.cdMaxBytes ?? CD_MAX_BYTES);
    const it: FolderItem = { id: items.length, path: image, rel: path.relative(root, image) || path.basename(image), platform, kind, sizeBytes: size, status: "queued", percent: 0, message: note };
    if (skip) { it.status = "skipped"; it.message = skip; }
    else if (!kind) { it.status = "skipped"; it.message = `${platformById(platform).label} images aren't converted to CHD by Spindle.`; }
    else if (lowerSet.has(image.replace(/\.[^.\\/]+$/, ".chd").toLowerCase())) { it.status = "skipped"; it.message = "A CHD with this name is already next to it."; }
    items.push(it);
  };
  for (const f of files) {
    const e = path.extname(f).toLowerCase();
    if (e === ".cue" || e === ".gdi" || e === ".iso") {
      const parts = dataFilesFor(f);
      const size = parts.reduce((n, p) => n + fs.statSync(p).size, 0);
      if (!parts.length && e !== ".iso") add(f, 0, undefined, "The tracks listed in this sheet weren't found next to it.");
      else add(f, size);
    } else if (e === ".bin" && !owned.has(path.resolve(f).toLowerCase())) {
      add(f, fs.statSync(f).size, undefined, "A .bin without a .cue sheet can't be converted. Add its .cue file.");
    }
  }
  return items;
}

export class FolderCompressor {
  state: FolderState = emptyFolderState();
  private token: (CancelToken & { cancel: () => void }) | null = null;
  private lastPush = 0;

  constructor(private deps: FolderDeps) {}

  get running() { return this.state.phase === "running"; }

  private trailing: NodeJS.Timeout | null = null;

  /** Send the state to the window. Progress updates are throttled, but the last one is always sent shortly after. */
  private push(force = true) {
    const now = Date.now();
    if (!force && now - this.lastPush < 250) {
      this.trailing ??= setTimeout(() => { this.trailing = null; this.push(true); }, 260);
      return;
    }
    if (this.trailing) { clearTimeout(this.trailing); this.trailing = null; }
    this.lastPush = now;
    this.deps.onState({ ...this.state, items: this.state.items.map((i) => ({ ...i })) });
  }

  /** List the images in a folder (nothing is read or changed). */
  scan(folder: string, options: Partial<FolderOptions> = {}): FolderState {
    if (this.running) return this.state;
    const opts = { ...DEFAULT_FOLDER_OPTIONS, ...options, deleteOriginals: false };
    const items = findImages(folder, opts.recursive, { platform: opts.platform, cdMaxBytes: this.deps.cdMaxBytes });
    const todo = items.filter((i) => i.status === "queued").length;
    this.state = { phase: "ready", folder, options: opts, items, current: -1, message: items.length ? `${todo} image${todo === 1 ? "" : "s"} to look at, ${items.length - todo} skipped up front.` : "No .cue, .gdi or .iso images found." };
    this.push();
    return this.state;
  }

  cancel() {
    if (!this.running) return;
    this.state.cancelRequested = true;
    this.state.message = "Cancelling…";
    this.token?.cancel();
    this.push();
  }

  reset() {
    if (this.running) return;
    this.state = emptyFolderState();
    this.push();
  }

  /** Convert the listed images, one at a time. Resolves when the queue is finished or cancelled. */
  async run(options: Partial<FolderOptions> = {}): Promise<FolderState> {
    if (this.running) return this.state;
    if (!this.state.items.length) return this.state;
    const opts: FolderOptions = { ...this.state.options, ...options };
    const chdman = await this.deps.chdman();
    if (!chdman) {
      this.state.message = "chdman wasn't found. It is bundled with Spindle; or set your own chdman in Options.";
      this.push();
      return this.state;
    }
    this.state = { ...this.state, options: opts, phase: "running", startedAt: Date.now(), cancelRequested: false, summary: undefined, message: "Starting…" };
    for (const i of this.state.items) if (i.status !== "skipped") { i.status = "queued"; i.percent = 0; i.message = i.message && /already next|tracks listed|without a/.test(i.message) ? i.message : undefined; }
    this.push();
    for (let idx = 0; idx < this.state.items.length; idx++) {
      const item = this.state.items[idx];
      if (item.status !== "queued") continue;
      if (this.state.cancelRequested) { item.status = "cancelled"; item.message = "Not started: cancelled."; continue; }
      this.state.current = idx;
      this.state.message = `${idx + 1} of ${this.state.items.length}: ${item.rel}`;
      this.token = cancelToken();
      try {
        await this.one(item, chdman, opts, this.token);
      } catch (err) {
        if (this.token.cancelled) { item.status = "cancelled"; item.message = "Cancelled."; }
        else { item.status = "failed"; item.message = (err as Error).message; }
      }
      this.token = null;
      this.deps.onLog(`Compress folder: ${item.rel} — ${item.status}${item.message ? `: ${item.message}` : ""}`);
      this.push();
    }
    this.state.current = -1;
    this.state.phase = "finished";
    this.state.summary = summariseFolder(this.state.items);
    this.state.message = this.state.cancelRequested ? "Cancelled." : "Finished.";
    this.push();
    return this.state;
  }

  private setStage(item: FolderItem, status: FolderItem["status"], label: string, percent = 0) {
    item.status = status;
    item.stageLabel = label;
    item.percent = Math.round(percent * 10) / 10;
    this.push(false);
  }

  private async one(item: FolderItem, chdman: string, opts: FolderOptions, token: CancelToken & { cancel: () => void }) {
    const free = this.deps.freeBytes ?? defaultFreeBytes;
    const dir = path.dirname(item.path);
    if (!item.kind) throw new Error("This image type can't be converted.");

    // 1. Estimate the saving from empty sectors.
    let saving: number | undefined;
    if (!opts.tryEverything) {
      this.setStage(item, "scanning", opts.scanMode === "full" ? "Scanning for empty sectors" : "Quick scan for empty sectors");
      const z = await scanZeroSectors(item.path, opts.scanMode, { onProgress: (p) => this.setStage(item, "scanning", item.stageLabel || "Scanning", p), isCancelled: () => token.cancelled });
      item.zeroPercent = Math.round(z.zeroPercent * 10) / 10;
      item.sampled = z.sampled;
      saving = estimatedSavingPercent(z);
      item.estSavedPercent = saving;
      const d = skipForSaving(saving, opts.thresholdPercent, false);
      if (d.skip) { item.status = "skipped"; item.message = d.reason; item.percent = 100; return; }
    }

    // 2. Room for the CHD, and room to extract it for the check.
    const originals = dataFilesFor(item.path);
    const needChd = Math.round(item.sizeBytes * (1 - (saving ?? 0) / 100) * 1.05) + 64 * 1024 * 1024;
    const freeOut = free(dir);
    if (freeOut !== undefined && freeOut < needChd) throw new Error(`Not enough free space next to the image for the CHD (needs about ${gb(needChd)}, ${gb(freeOut)} free).`);
    const needTmp = item.sizeBytes + 64 * 1024 * 1024;
    const roots = [...(this.deps.tempRoots?.() ?? [os.tmpdir()]), dir];
    const tmpRoot = roots.find((r) => { const f = free(r); return f === undefined || f >= needTmp; });
    if (!tmpRoot) throw new Error(`Not enough free space to check the CHD afterwards (needs about ${gb(needTmp)} of temporary space).`);

    // 3. Compress to a partial file, so a stopped run never leaves something that looks like a finished CHD.
    const base = item.path.replace(/\.[^.\\/]+$/, "");
    let finalChd = `${base}.chd`;
    for (let n = 2; fs.existsSync(finalChd); n++) finalChd = `${base} (${n}).chd`;
    const partial = `${finalChd}.spindle-part`;
    fs.rmSync(partial, { force: true });
    try {
      this.setStage(item, "compressing", item.kind === "dvd" ? "Compressing (createdvd)" : "Compressing (createcd)");
      const args = chdmanCreateArgs(item.path, partial, item.kind);
      this.deps.onLog(`chdman ${args[0]} ${item.rel}`);
      const r = await runTool(chdman, args, { timeoutMs: this.deps.chdmanTimeoutMs ?? 12 * 3600 * 1000, token, onPercent: (p) => this.setStage(item, "compressing", item.stageLabel || "Compressing", p) });
      if (r.cancelled) throw new Error("cancelled");
      if (r.timedOut) throw new Error("chdman took too long and was stopped.");
      if (r.code !== 0 || !fs.existsSync(partial)) throw new Error(`chdman couldn't create the CHD: ${r.output.trim().split(/\r?\n/).filter(Boolean).pop() || "no message"}`);

      // 4. The same check as the single-game flow: hash the originals, extract the CHD, compare.
      this.setStage(item, "verifying", "Hashing the original", 0);
      const total = item.sizeBytes || 1;
      let done = 0;
      const hashes = [];
      for (const f of originals) {
        let last = 0;
        hashes.push(await hashFile(f, { onProgress: (b) => { done += b - last; last = b; this.setStage(item, "verifying", "Hashing the original", (done / total) * 100); }, isCancelled: () => token.cancelled }));
      }
      const check = await verifyChdAgainstOriginal(chdman, partial, hashes, tmpRoot, {
        token,
        verifyTimeoutMs: 4 * 3600 * 1000,
        extractTimeoutMs: 4 * 3600 * 1000,
        onStage: (st, p) => this.setStage(item, "verifying", st === "verifying" ? "Checking the CHD (chdman verify)" : st === "extracting" ? "Extracting the CHD to compare" : "Hashing the extracted data", p ?? 0),
      });
      if (check.cancelled || token.cancelled) throw new Error("cancelled");
      if (!check.ok) throw new Error(`The CHD didn't match the original, so it was removed and the original kept. ${check.message}`);

      const chdBytes = fs.statSync(partial).size;
      if (chdBytes >= item.sizeBytes) {
        fs.rmSync(partial, { force: true });
        item.status = "skipped";
        item.message = `The CHD (${gb(chdBytes)}) wasn't smaller than the original (${gb(item.sizeBytes)}), so it was removed and the original kept.`;
        item.percent = 100;
        return;
      }
      fs.renameSync(partial, finalChd);
      item.chdPath = finalChd;
      item.chdBytes = chdBytes;
      item.savedBytes = item.sizeBytes - chdBytes;

      // 5. Only now, and only if asked: delete the originals.
      let msg = `${check.message} ${gb(item.sizeBytes)} → ${gb(chdBytes)}.`;
      if (opts.deleteOriginals) {
        const deleted: string[] = [];
        const kept: string[] = [];
        for (const f of new Set([item.path, ...originals])) {
          if (path.resolve(f).toLowerCase() === path.resolve(finalChd).toLowerCase() || !fs.existsSync(f)) continue;
          try { fs.rmSync(f); deleted.push(f); } catch { kept.push(f); }
        }
        item.deleted = deleted;
        msg += kept.length ? ` Deleted ${deleted.length} original file${deleted.length === 1 ? "" : "s"}; couldn't delete ${kept.map((k) => path.basename(k)).join(", ")}.` : ` Deleted ${deleted.length} original file${deleted.length === 1 ? "" : "s"}.`;
      } else msg += " The original was kept.";
      item.message = msg;
      item.status = "done";
      item.percent = 100;
      this.updateLibrary(item, finalChd, chdBytes);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  }

  private updateLibrary(item: FolderItem, chd: string, chdBytes: number) {
    const lib = this.deps.library;
    if (!lib) return;
    const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    for (const g of lib.list()) {
      if (!same(g.path, item.path)) continue;
      lib.upsert({ ...g, chdPath: chd, ...(item.deleted?.length ? { path: chd, sizeBytes: chdBytes } : {}) });
    }
  }
}

function gb(n: number): string {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
}
