import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { batchName, batchPick, isNewDisc, summariseBatch, uniqueBatchName, type BatchState } from "../shared/batch";
import { BatchRunner } from "../electron/batch";
import type { DiscRead } from "../shared/api";
import type { DriveInfo, JobState, TitleInfo } from "../shared/types";

describe("batch naming and picks", () => {
  const d = new Date(2026, 11, 2);
  it("fills the name tokens", () => {
    expect(batchName("{disc}", 1, "HIGH_PLAINS_DRIFTER_WS")).toBe("High Plains Drifter");
    expect(batchName("{nn} {disc}", 3, "STEEL_HARBOR")).toBe("03 Steel Harbor");
    expect(batchName("Box set {n} - {date}", 2, "X", d)).toBe("Box set 2 - 2026-12-02");
  });
  it("keeps names unique within a batch", () => {
    expect(uniqueBatchName("Movie", ["Movie", "Movie (2)"])).toBe("Movie (3)");
    expect(uniqueBatchName("Other", ["Movie"])).toBe("Other");
  });
  it("rips the best guess or skips when unsure", () => {
    const low = { index: 2, confidence: "low" as const, summary: "two similar titles", scores: [] };
    expect(batchPick(low, "rip-best")).toMatchObject({ index: 2 });
    expect(batchPick(low, "rip-best").note).toMatch(/best guess/);
    expect(batchPick(low, "skip").index).toBeNull();
    expect(batchPick({ index: null, confidence: "low", summary: "", scores: [] }, "rip-best").index).toBeNull();
    expect(batchPick({ ...low, confidence: "high" }, "skip").index).toBe(2);
  });
  it("only counts a disc as new after the drive was empty or the label changed", () => {
    expect(isNewDisc(undefined, { loaded: true })).toBe(true);
    expect(isNewDisc({ loaded: true, label: "A" }, { loaded: true, label: "A" })).toBe(false);
    expect(isNewDisc({ loaded: false }, { loaded: true, label: "A" })).toBe(true);
    expect(isNewDisc({ loaded: true, label: "A" }, { loaded: true, label: "B" })).toBe(true);
    expect(isNewDisc({ loaded: true }, { loaded: false })).toBe(false);
  });
  it("summarises", () => {
    const s = summariseBatch([
      { n: 1, name: "A", status: "done", sourceBytes: 100, outputBytes: 25, savedPercent: 75 },
      { n: 2, name: "B", status: "failed", error: "unreadable" },
      { n: 3, name: "C", status: "skipped", error: "unsure" },
    ]);
    expect([s.done, s.failed, s.skipped, s.sourceBytes, s.outputBytes]).toEqual([1, 1, 1, 100, 25]);
    expect(s.lines[0]).toBe("1. A — done, 75% smaller");
    expect(s.lines[1]).toBe("2. B — failed: unreadable");
  });
});

class FakeWatcher extends EventEmitter {
  supported = true;
  start() {}
  stop() {}
}

const title: TitleInfo = { index: 0, durationSec: 6000, durationText: "1:40:00", chapters: 20, sizeBytes: 5e9, sizeText: "5 GB", streams: [] };
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("BatchRunner", () => {
  it("rips, ejects, waits for the next disc, and finishes with a summary", async () => {
    const watcher = new FakeWatcher();
    let loaded: { label: string } | null = { label: "FIRST_DISC" };
    const states: BatchState[] = [];
    const rips: string[] = [];
    const notes: string[] = [];
    let ejects = 0;
    const runner = new BatchRunner({
      watcher: watcher as never,
      listDrives: async () => [{ index: 0, state: loaded ? "inserted" : "empty", driveName: "BD-RE", discName: loaded?.label ?? "", device: "D:" } as DriveInfo],
      readDisc: async () => ({ disc: { titles: [title], messages: [], problems: [], volumeName: loaded?.label }, pick: { index: 0, confidence: "high", summary: "", scores: [] } }) as DiscRead,
      startRip: async (a) => { rips.push(a.name); return { ok: true }; },
      eject: async () => { ejects++; loaded = null; return true; },
      onState: (s) => states.push(s),
      onLog: () => undefined,
      notify: (t) => notes.push(t),
    });
    await runner.start({ pattern: "{nn} {disc}", shrink: true, unsure: "rip-best" });
    expect(rips).toEqual(["01 First Disc"]);
    const done: JobState = { stage: "done", percent: 100, stagePercent: 100, stageLabel: "", outputs: ["/out/01 First Disc.mkv"], warnings: [], sourceBytes: 4e9, outputBytes: 1e9, savedPercent: 75 } as JobState;
    runner.onJob({ ...done, stage: "encoding", percent: 50 });
    runner.onJob(done);
    await tick();
    expect(ejects).toBe(1);
    expect(runner.state.phase).toBe("waiting");
    loaded = { label: "SECOND_DISC" };
    watcher.emit("inserted", { letter: "D", loaded: true, label: "SECOND_DISC" });
    await tick();
    expect(rips).toEqual(["01 First Disc", "02 Second Disc"]);
    runner.onJob({ ...done, stage: "failed", error: "read error" });
    await tick();
    expect(runner.state.items.map((i) => i.status)).toEqual(["done", "failed"]);
    runner.stop();
    expect(runner.state.phase).toBe("finished");
    expect(runner.state.message).toMatch(/1 done, 1 failed/);
    expect(notes[0]).toMatch(/1 of 2/);
    expect(states.some((s) => s.phase === "working")).toBe(true);
  });

  it("skips an unsure disc when asked, ejecting it without ripping", async () => {
    const watcher = new FakeWatcher();
    let ripped = 0;
    let ejected = 0;
    const runner = new BatchRunner({
      watcher: watcher as never,
      listDrives: async () => [{ index: 0, state: "inserted", driveName: "", discName: "X", device: "D:" } as DriveInfo],
      readDisc: async () => ({ disc: { titles: [title, { ...title, index: 1 }], messages: [], problems: [] }, pick: { index: 1, confidence: "low", summary: "two the same", scores: [] } }) as DiscRead,
      startRip: async () => { ripped++; return { ok: true }; },
      eject: async () => { ejected++; return true; },
      onState: () => undefined, onLog: () => undefined, notify: () => undefined,
    });
    await runner.start({ pattern: "{disc}", shrink: false, unsure: "skip" });
    await tick();
    expect(ripped).toBe(0);
    expect(ejected).toBe(1);
    expect(runner.state.items[0].status).toBe("skipped");
    expect(runner.state.phase).toBe("waiting");
  });
});


describe("BatchRunner: drive not ready yet", () => {
  const mk = (states: DriveInfo["state"][], extra: Record<string, unknown> = {}) => {
    const watcher = new FakeWatcher();
    let i = 0;
    const rips: string[] = [];
    let reads = 0;
    const readResults: (DiscRead & { error?: string })[] = [];
    const runner = new BatchRunner({
      watcher: watcher as never,
      listDrives: async () => [{ index: 0, state: states[Math.min(i++, states.length - 1)], driveName: "DVD", discName: "MOVIE_DISC", device: "D:" } as DriveInfo],
      readDisc: async () => { reads++; return readResults.shift() ?? ({ disc: { titles: [title], messages: [], problems: [], volumeName: "MOVIE_DISC" }, pick: { index: 0, confidence: "high", summary: "", scores: [] } } as DiscRead); },
      startRip: async (a) => { rips.push(a.name); return { ok: true }; },
      eject: async () => true,
      onState: () => undefined,
      onLog: () => undefined,
      notify: () => undefined,
      sleep: async () => undefined,
      readyPollMs: 1,
      ...extra,
    });
    return { watcher, runner, rips, readResults, reads: () => reads };
  };

  it("waits for a disc that MakeMKV still reports as loading instead of ignoring it", async () => {
    const { watcher, runner, rips } = mk(["empty", "loading", "loading", "inserted"]);
    await runner.start({ pattern: "{disc}", shrink: false, unsure: "rip-best" });
    expect(runner.state.phase).toBe("waiting");
    watcher.emit("inserted", { letter: "D", loaded: true, label: "MOVIE_DISC" });
    await tick(); await tick();
    expect(rips).toEqual(["Movie Disc"]);
  });

  it("says clearly when the drive never becomes ready, and keeps the batch alive", async () => {
    let t = 0;
    const { watcher, runner, rips } = mk(["loading"], { driveReadyMs: () => 30, readyPollMs: 10, sleep: async () => { await new Promise((r) => setTimeout(r, 12)); t++; } });
    await runner.start({ pattern: "{disc}", shrink: false, unsure: "rip-best" });
    // start() found a loading drive and waited; it should end with a failed item and go back to waiting.
    expect(runner.state.phase).toBe("waiting");
    expect(runner.state.items[0].status).toBe("failed");
    expect(runner.state.items[0].error).toMatch(/still wasn't ready/);
    expect(rips).toEqual([]);
    void watcher; void t;
  });

  it("retries a disc read that failed because the drive wasn't ready", async () => {
    const { runner, rips, readResults, reads } = mk(["inserted"], { readRetries: 2 });
    const bad = { disc: { titles: [], messages: [], problems: ["MakeMKV couldn't open the disc. Check it's inserted and readable."] }, pick: { index: null, confidence: "low", summary: "", scores: [] }, error: "MakeMKV couldn't open the disc. Check it's inserted and readable." } as DiscRead & { error?: string };
    readResults.push(bad, bad);
    await runner.start({ pattern: "{disc}", shrink: false, unsure: "rip-best" });
    await tick();
    expect(reads()).toBe(3);
    expect(rips).toEqual(["Movie Disc"]);
  });

  it("does not retry a read that failed for another reason", async () => {
    const { runner, rips, readResults, reads } = mk(["inserted"], { readRetries: 2 });
    readResults.push({ disc: { titles: [], messages: [], problems: [] }, pick: { index: null, confidence: "low", summary: "", scores: [] }, error: "Reading the disc took longer than 30 minutes, so Spindle stopped it." } as DiscRead & { error?: string });
    await runner.start({ pattern: "{disc}", shrink: false, unsure: "rip-best" });
    await tick();
    expect(reads()).toBe(1);
    expect(rips).toEqual([]);
    expect(runner.state.items[0].status).toBe("failed");
  });
});
