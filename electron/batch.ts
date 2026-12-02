// Batch mode: rip disc after disc. After each one: eject, wait for the next disc, read it, pick the movie, rip.
import { batchName, batchPick, summariseBatch, uniqueBatchName, type BatchItem, type BatchOptions, type BatchState } from "../shared/batch";
import type { DiscRead } from "../shared/api";
import type { DriveInfo, JobState } from "../shared/types";
import type { DiscWatcher, DriveMedia } from "./discWatch";

export interface BatchDeps {
  watcher: DiscWatcher;
  listDrives: () => Promise<DriveInfo[]>;
  readDisc: (driveIndex: number) => Promise<DiscRead & { error?: string }>;
  startRip: (a: { driveIndex: number; titleIndex: number; name: string; shrink: boolean }) => Promise<{ ok: boolean; error?: string }>;
  eject: (driveIndex: number) => Promise<boolean>;
  onState: (s: BatchState) => void;
  onLog: (l: string) => void;
  notify: (title: string, body: string) => void;
  /** Poll interval when there is no disc watcher (e.g. Linux dev builds). */
  pollMs?: number;
}

export class BatchRunner {
  state: BatchState = { phase: "off", options: { pattern: "{disc}", shrink: true, unsure: "rip-best" }, items: [], message: "" };
  private current: BatchItem | null = null;
  private currentDrive = -1;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastSeen = new Map<number, string>();
  private onInserted = (d: DriveMedia) => void this.discArrived(d.letter, d.label);

  constructor(private deps: BatchDeps) {}

  get active() { return this.state.phase === "waiting" || this.state.phase === "working" || this.state.phase === "stopping"; }

  private push(patch: Partial<BatchState> = {}) {
    Object.assign(this.state, patch);
    this.deps.onState({ ...this.state, items: this.state.items.map((i) => ({ ...i })) });
  }

  async start(options: BatchOptions) {
    if (this.active) return;
    this.state = { phase: "working", options, items: [], message: "Looking for a disc…", startedAt: Date.now() };
    this.lastSeen.clear();
    this.push();
    this.deps.watcher.on("inserted", this.onInserted);
    this.deps.watcher.start();
    if (!this.deps.watcher.supported) this.pollTimer = setInterval(() => void this.poll(), this.deps.pollMs ?? 8000);
    await this.takeAnyLoaded();
  }

  /** Finish after the current disc. */
  stop() {
    if (!this.active) return;
    if (this.current) this.push({ phase: "stopping", message: "Finishing the current disc, then stopping." });
    else this.finish("Batch stopped.");
  }

  private async takeAnyLoaded() {
    const drives = await this.deps.listDrives();
    const d = drives.find((x) => x.state === "inserted");
    if (d) await this.process(d);
    else this.push({ phase: "waiting", message: this.state.items.length ? "Insert the next disc." : "Insert the first disc." });
  }

  private async poll() {
    if (this.current || this.state.phase !== "waiting") return;
    const drives = await this.deps.listDrives();
    for (const d of drives) {
      const key = d.state === "inserted" ? d.discName || "disc" : "";
      const prev = this.lastSeen.get(d.index);
      this.lastSeen.set(d.index, key);
      if (key && prev !== key && prev !== undefined) return void this.process(d);
    }
  }

  private async discArrived(letter: string, label?: string) {
    if (this.current || this.state.phase !== "waiting") return;
    const drives = await this.deps.listDrives();
    const d = drives.find((x) => x.device.replace(/[^A-Za-z]/g, "").toUpperCase().startsWith(letter.toUpperCase()) && x.state === "inserted")
      ?? drives.find((x) => x.state === "inserted");
    if (d) await this.process(d, label);
  }

  private async process(d: DriveInfo, label?: string) {
    const n = this.state.items.length + 1;
    const item: BatchItem = { n, discLabel: label || d.discName, name: `Disc ${n}`, status: "reading", startedAt: Date.now() };
    this.current = item;
    this.currentDrive = d.index;
    this.state.items.push(item);
    this.push({ phase: "working", message: `Reading disc ${n}…` });
    const r = await this.deps.readDisc(d.index);
    item.discLabel = r.disc.volumeName || r.disc.name || item.discLabel;
    item.name = uniqueBatchName(batchName(this.state.options.pattern, n, item.discLabel), this.state.items.slice(0, -1).map((i) => i.name));
    if (r.error || !r.disc.titles.length) return this.itemEnded("failed", r.error || "No titles found.");
    const pick = batchPick(r.pick, this.state.options.unsure);
    item.confidence = r.pick.confidence;
    if (pick.index === null) return this.itemEnded("skipped", pick.skipReason);
    item.titleIndex = pick.index;
    if (pick.note) item.warnings = [pick.note];
    item.status = "ripping";
    this.push({ message: `Ripping disc ${n}: ${item.name}` });
    const s = await this.deps.startRip({ driveIndex: d.index, titleIndex: pick.index, name: item.name, shrink: this.state.options.shrink });
    if (!s.ok) return this.itemEnded("failed", s.error);
  }

  /** Main forwards rip job states here while a batch item is running. */
  onJob(js: JobState) {
    const item = this.current;
    if (!item || item.status === "reading") return;
    if (js.stage === "ripping" || js.stage === "encoding" || js.stage === "finishing") {
      item.status = js.stage === "ripping" ? "ripping" : "encoding";
      item.percent = Math.round(js.percent);
      this.push();
      return;
    }
    if (js.stage === "done") {
      item.output = js.outputs[0];
      item.sourceBytes = js.sourceBytes;
      item.outputBytes = js.outputBytes;
      item.savedPercent = js.savedPercent;
      item.warnings = [...(item.warnings ?? []), ...js.warnings];
      void this.itemEnded("done");
    } else if (js.stage === "failed") void this.itemEnded("failed", js.error);
    else if (js.stage === "cancelled") void this.itemEnded("cancelled", "Cancelled.");
  }

  private async itemEnded(status: BatchItem["status"], error?: string) {
    const item = this.current;
    if (!item) return;
    item.status = status;
    item.error = error;
    item.endedAt = Date.now();
    item.percent = status === "done" ? 100 : item.percent;
    this.current = null;
    this.deps.onLog(`Batch disc ${item.n} (${item.name}): ${status}${error ? ` — ${error}` : ""}`);
    const ejected = await this.deps.eject(this.currentDrive);
    if (status === "cancelled" || this.state.phase === "stopping") return this.finish(status === "cancelled" ? "Batch cancelled." : "Batch stopped.");
    this.push({ phase: "waiting", message: `${ejected ? "Disc ejected. " : ""}Disc ${item.n} ${status === "done" ? "done" : status}. Insert the next disc, or press Finish batch.` });
  }

  private finish(message: string) {
    this.deps.watcher.off("inserted", this.onInserted);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    const sum = summariseBatch(this.state.items);
    this.push({ phase: "finished", message: `${message} ${sum.done} done, ${sum.failed} failed, ${sum.skipped} skipped.` });
    if (this.state.items.length) this.deps.notify(`Batch finished: ${sum.done} of ${this.state.items.length} discs`, sum.lines.slice(0, 4).join("\n"));
  }

  reset() {
    if (this.active) return;
    this.state = { ...this.state, phase: "off", items: [], message: "" };
    this.push();
  }
}
