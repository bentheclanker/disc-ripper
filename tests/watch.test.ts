import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { isSkippedDir, isWatchCandidate, newWatchFolder, processedKey, trimLog, updateStability, type Seen } from "../shared/watch";
import { WatchService } from "../electron/watchFolders";
import { defaultSettings } from "../electron/settings";

describe("watch folder rules", () => {
  it("accepts finished videos and skips partial files, hidden files and Spindle's own outputs", () => {
    expect(isWatchCandidate("Match.mkv", "mkv")).toBe(true);
    expect(isWatchCandidate("Match.mp4", "mkv")).toBe(false);
    expect(isWatchCandidate("Match.mp4", "video")).toBe(true);
    expect(isWatchCandidate("Match.mkv.part", "video")).toBe(false);
    expect(isWatchCandidate("Match.crdownload", "video")).toBe(false);
    expect(isWatchCandidate(".hidden.mkv", "mkv")).toBe(false);
    expect(isWatchCandidate("Match (smaller).mkv", "mkv")).toBe(false);
    expect(isWatchCandidate("Match (smaller) (2).mkv", "mkv")).toBe(false);
    expect(isWatchCandidate("Match (AI 2x Real-ESRGAN).mkv", "mkv")).toBe(false);
    expect(isSkippedDir(".spindle-work-1")).toBe(true);
    expect(isSkippedDir("$RECYCLE.BIN")).toBe(true);
    expect(isSkippedDir("Season 1")).toBe(false);
  });
  it("waits until size and time stop changing", () => {
    const seen = new Map<string, Seen>();
    const t0 = 1_000_000;
    expect(updateStability(seen, "a", { size: 10, mtimeMs: t0 }, t0, 30_000)).toBe(false);
    expect(updateStability(seen, "a", { size: 20, mtimeMs: t0 + 5000 }, t0 + 5000, 30_000)).toBe(false);
    expect(updateStability(seen, "a", { size: 20, mtimeMs: t0 + 5000 }, t0 + 20_000, 30_000)).toBe(false);
    expect(updateStability(seen, "a", { size: 20, mtimeMs: t0 + 5000 }, t0 + 36_000, 30_000)).toBe(true);
    expect(updateStability(seen, "b", { size: 0, mtimeMs: 0 }, 0, 0)).toBe(false);
  });
  it("keys files by path, size and time so a replaced file counts as new", () => {
    expect(processedKey("C:\\A.mkv", { size: 1, mtimeMs: 2.4 })).toBe("c:\\a.mkv|1|2");
    expect(processedKey("C:\\A.mkv", { size: 1, mtimeMs: 2 })).not.toBe(processedKey("C:\\A.mkv", { size: 2, mtimeMs: 2 }));
  });
  it("new folders never delete originals and skip existing files by default", () => {
    const f = newWatchFolder("D:\\Rec", "w1");
    expect(f.deleteOriginal).toBe(false);
    expect(f.includeExisting).toBe(false);
  });
  it("bounds the log", () => {
    const log = Array.from({ length: 12 }, (_, i) => ({ key: String(i), path: "", folderId: "", at: i, result: "done" as const }));
    expect(trimLog(log, 5).map((e) => e.key)).toEqual(["7", "8", "9", "10", "11"]);
  });
});

describe("WatchService (real files, fake HandBrakeCLI)", () => {
  const hb = path.resolve("tests/fake/HandBrakeCLI");
  const sparse = (f: string, mb: number) => { const fd = fs.openSync(f, "w"); fs.ftruncateSync(fd, mb * 1024 * 1024); fs.closeSync(fd); };
  const settle = async (svc: WatchService) => { for (let i = 0; i < 200 && svc.busy; i++) await new Promise((r) => setTimeout(r, 25)); };

  it("leaves existing files, shrinks a new finished file once, keeps the original and remembers across restarts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-watch-"));
    const watched = path.join(dir, "rec");
    fs.mkdirSync(watched);
    sparse(path.join(watched, "Old.mkv"), 60);
    const folder = { ...newWatchFolder(watched, "w1") };
    const settings = { ...defaultSettings(dir), watchEnabled: true, watchFolders: [folder], watchStableSec: 5, encoder: "x265" as const, hwAuto: false };
    const finished: string[] = [];
    const make = () => new WatchService({ settings: () => settings, handbrakePath: () => hb, logFile: path.join(dir, "watch-log.json"), onActivity: () => undefined, onLog: () => undefined, onFinished: (a) => finished.push(`${path.basename(a.path)}:${a.status}`) });
    const svc = make();
    const t = Date.now() + 60_000;
    await svc.tick(t); // baseline
    sparse(path.join(watched, "New.mkv"), 60);
    sparse(path.join(watched, "Tiny.mkv"), 1);
    await svc.tick(t + 1000); // first sight
    await svc.tick(t + 2000); // not stable yet
    expect(svc.busy).toBe(false);
    await svc.tick(t + 9000); // stable → queued
    await settle(svc);
    expect(finished).toEqual(["New.mkv:done"]);
    const files = fs.readdirSync(watched).sort();
    expect(files).toEqual(["New (smaller).mkv", "New.mkv", "Old.mkv", "Tiny.mkv"]);
    expect(svc.processed.some((e) => e.result === "skipped-small" && e.path.endsWith("Tiny.mkv"))).toBe(true);
    // Later passes don't redo anything, including our own output.
    await svc.tick(t + 20_000);
    await svc.tick(t + 40_000);
    await settle(svc);
    expect(finished).toHaveLength(1);
    // A fresh service (app restart) reads the log.
    const again = make();
    await again.tick(t + 60_000);
    await again.tick(t + 90_000);
    await settle(again);
    expect(finished).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("deletes originals only when the folder says so, and writes to a chosen output folder", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-watch-"));
    const watched = path.join(dir, "rec");
    const out = path.join(dir, "smaller");
    fs.mkdirSync(watched);
    const folder = { ...newWatchFolder(watched, "w2"), includeExisting: true, deleteOriginal: true, outputDir: out };
    sparse(path.join(watched, "Show.mkv"), 60);
    const settings = { ...defaultSettings(dir), watchEnabled: true, watchFolders: [folder], watchStableSec: 5, encoder: "x265" as const };
    const svc = new WatchService({ settings: () => settings, handbrakePath: () => hb, logFile: path.join(dir, "log.json"), onActivity: () => undefined, onLog: () => undefined, onFinished: () => undefined });
    const t = Date.now() + 60_000;
    await svc.tick(t);
    await svc.tick(t + 10_000);
    await settle(svc);
    expect(fs.existsSync(path.join(out, "Show (smaller).mkv")) || fs.readdirSync(out).some((f) => f.startsWith("Show"))).toBe(true);
    expect(fs.existsSync(path.join(watched, "Show.mkv"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
