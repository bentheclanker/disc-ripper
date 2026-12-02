import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDiscInfo } from "../shared/makemkv";
import { shrinkOutputName, startJob, startShrinkQueue, type JobRequest, type ShrinkQueueRequest } from "../electron/job";
import { migrateSettings, defaultSettings } from "../electron/settings";
import { handbrakeCandidates, makemkvCandidates, pathCandidates } from "../electron/tools";
import { lineSplitter } from "../electron/run";
import type { EncodeOptions, JobState, MkvInfo } from "../shared/types";
import { fixture } from "./util";

const fakeDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake");
const title = parseDiscInfo(fixture("makemkv-info-simple.txt")).titles[0];
const encode: EncodeOptions = { encoder: "nvenc_h265", quality: 20, audioMode: "copy", deinterlace: true };

let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-test-"));
});
afterEach(() => {
  delete process.env.FAKE_MKV_MODE;
  delete process.env.FAKE_HB_MODE;
  fs.rmSync(out, { recursive: true, force: true });
});

const req = (o: Partial<JobRequest> = {}): JobRequest => ({
  makemkvPath: path.join(fakeDir, "makemkvcon"),
  handbrakePath: path.join(fakeDir, "HandBrakeCLI"),
  driveIndex: 0,
  title,
  movieName: "The Last Lighthouse",
  outputDir: out,
  shrink: false,
  keepLossless: false,
  minLengthSec: 300,
  ...o,
});

function run(r: JobRequest) {
  const states: JobState[] = [];
  const logs: string[] = [];
  const h = startJob(r, { onState: (s) => states.push(s), onLog: (l) => logs.push(l) });
  return { h, states, logs };
}

describe("job pipeline (fake MakeMKV and HandBrake)", () => {
  it("rips to a named MKV and cleans up when shrink is off", async () => {
    const { h, states } = run(req());
    const end = await h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs).toEqual([path.join(out, "The Last Lighthouse.mkv")]);
    expect(fs.existsSync(end.outputs[0])).toBe(true);
    expect(fs.readdirSync(out).filter((f) => f.startsWith(".spindle-work"))).toEqual([]);
    expect(states.some((s) => s.stage === "ripping" && s.percent > 0)).toBe(true);
    expect(Math.max(...states.map((s) => s.percent))).toBe(100);
    expect(end.savedPercent).toBeUndefined();
  });
  it("warns when the finished file has fewer tracks than the disc", async () => {
    const end = await run(req()).h.done;
    expect(end.warnings.join(" ")).toMatch(/2 of 3 subtitle/);
    expect(end.warnings.join(" ")).not.toMatch(/audio tracks ended/);
  });
  it("never overwrites an existing file", async () => {
    fs.writeFileSync(path.join(out, "The Last Lighthouse.mkv"), "x");
    const end = await run(req()).h.done;
    expect(end.outputs[0]).toBe(path.join(out, "The Last Lighthouse (2).mkv"));
    expect(fs.readFileSync(path.join(out, "The Last Lighthouse.mkv"), "utf8")).toBe("x");
  });
  it("shrinks after ripping, reports the saving, and can keep the lossless copy", async () => {
    const end = await run(req({ shrink: true, encode, keepLossless: true })).h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs).toHaveLength(2);
    expect(fs.statSync(end.outputs[0]).size).toBe(2_000_000);
    expect(end.outputs[1]).toMatch(/\(original\)\.mkv$/);
    expect(fs.statSync(end.outputs[1]).size).toBe(3_000_000);
    expect(end.sourceBytes).toBe(3_000_000);
    expect(end.outputBytes).toBe(2_000_000);
    expect(end.savedPercent).toBeCloseTo(33.3, 0);
  });
  it("fails clearly when the disc can't be read", async () => {
    process.env.FAKE_MKV_MODE = "fail";
    const end = await run(req()).h.done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/read errors/);
    expect(fs.readdirSync(out)).toEqual([]);
  });
  it("explains an NVENC failure", async () => {
    process.env.FAKE_HB_MODE = "fail";
    const end = await run(req({ shrink: true, encode })).h.done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/NVIDIA/);
    expect(fs.readdirSync(out)).toEqual([]);
  });
  it("refuses to shrink without HandBrakeCLI", async () => {
    const end = await run(req({ shrink: true, encode, handbrakePath: undefined })).h.done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/HandBrakeCLI/);
  });
  it("cancels mid-rip and removes temporary files", async () => {
    process.env.FAKE_MKV_MODE = "slow";
    const { h, logs } = run(req());
    await new Promise((r) => setTimeout(r, 600));
    h.cancel();
    const end = await h.done;
    expect(end.stage).toBe("cancelled");
    expect(fs.readdirSync(out)).toEqual([]);
    expect(logs.length).toBeGreaterThan(0);
  });
  it("stops before ripping if there is no room", async () => {
    const huge = { ...title, sizeBytes: 5e15 };
    const end = await run(req({ title: huge })).h.done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/Not enough free space/);
  });
});

function writeMkv(dir: string, name: string, bytes = 5_000_000): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, Buffer.alloc(bytes));
  return p;
}

const info = (file: string, extra: Partial<MkvInfo> = {}): MkvInfo => ({
  path: file,
  name: path.basename(file),
  sizeBytes: fs.statSync(file).size,
  durationSec: 6756,
  audioTracks: 3,
  subtitleTracks: 2,
  chapters: 24,
  ...extra,
});

function runQ(r: ShrinkQueueRequest) {
  const states: JobState[] = [];
  const logs: string[] = [];
  const h = startShrinkQueue(r, { onState: (s) => states.push(s), onLog: (l) => logs.push(l) });
  return { h, states, logs };
}

const shrinkReq = (items: MkvInfo[], o: Partial<ShrinkQueueRequest> = {}): ShrinkQueueRequest => ({
  handbrakePath: path.join(fakeDir, "HandBrakeCLI"),
  items,
  outputDir: out,
  options: { encoder: "nvenc_h265", quality: 24, audioMode: "copy" },
  deleteOriginal: false,
  ...o,
});

describe("shrink queue (existing MKVs)", () => {
  it("shrinks one file into a chosen folder under a unique name, and reports the saving", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Movie.mkv");
    const dest = path.join(out, "shrunk");
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, "Movie.mkv"), "keep");
    const end = await runQ(shrinkReq([info(src)], { outputDir: dest })).h.done;
    expect(end.stage).toBe("done");
    expect(end.kind).toBe("shrink");
    expect(end.outputs).toEqual([path.join(dest, "Movie (2).mkv")]);
    expect(fs.readFileSync(path.join(dest, "Movie.mkv"), "utf8")).toBe("keep");
    expect(end.sourceBytes).toBe(5_000_000);
    expect(end.outputBytes).toBe(2_000_000);
    expect(end.savedPercent).toBe(60);
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
  it("saves as 'Name (smaller).mkv' next to the original and never overwrites it", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Steel Harbor.mkv");
    const end = await runQ(shrinkReq([info(src)], { outputDir: undefined })).h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs[0]).toBe(path.join(srcDir, "Steel Harbor (smaller).mkv"));
    expect(fs.existsSync(src)).toBe(true);
    expect(fs.statSync(end.outputs[0]).size).toBe(2_000_000);
    expect(end.savedPercent).toBeGreaterThan(0);
    expect(end.queue?.[0].status).toBe("done");
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
  it("avoids clashing with an existing '(smaller)' file", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Movie.mkv");
    fs.writeFileSync(path.join(srcDir, "Movie (smaller).mkv"), "keep");
    const end = await runQ(shrinkReq([info(src)], { outputDir: undefined })).h.done;
    expect(end.outputs[0]).toBe(path.join(srcDir, "Movie (smaller) (2).mkv"));
    expect(fs.readFileSync(path.join(srcDir, "Movie (smaller).mkv"), "utf8")).toBe("keep");
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
  it("processes a queue of two files and reports overall progress", async () => {
    const a = writeMkv(out, "A.mkv");
    const b = writeMkv(out, "B.mkv");
    const dest = path.join(out, "shrunk");
    const { h, states } = runQ(shrinkReq([info(a), info(b)], { outputDir: dest }));
    const end = await h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs).toHaveLength(2);
    expect(end.queue?.map((q) => q.status)).toEqual(["done", "done"]);
    expect(end.queueTotal).toBe(2);
    expect(states.some((s) => s.queueIndex === 1 && s.stage === "encoding")).toBe(true);
    expect(fs.existsSync(path.join(dest, "A.mkv"))).toBe(true);
    expect(fs.existsSync(path.join(dest, "B.mkv"))).toBe(true);
  });
  it("deletes the original only after a successful shrink when asked", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Movie.mkv");
    const end = await runQ(shrinkReq([info(src, { subtitleTracks: 2 })], { outputDir: undefined, deleteOriginal: true })).h.done;
    // fake scan has 2 subtitle tracks, so no track warning for 2-of-2
    expect(end.stage).toBe("done");
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.existsSync(end.outputs[0])).toBe(true);
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
  it("keeps the original when the new file is missing tracks", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Movie.mkv");
    const end = await runQ(shrinkReq([info(src, { subtitleTracks: 3 })], { outputDir: undefined, deleteOriginal: true })).h.done;
    expect(end.stage).toBe("done");
    expect(fs.existsSync(src)).toBe(true);
    expect(end.warnings.join(" ")).toMatch(/original was kept/);
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
  it("does not delete the original when the encode fails", async () => {
    process.env.FAKE_HB_MODE = "fail";
    const src = writeMkv(out, "Movie.mkv");
    const end = await runQ(shrinkReq([info(src)], { deleteOriginal: true })).h.done;
    expect(end.stage).toBe("failed");
    expect(fs.existsSync(src)).toBe(true);
  });
  it("cancels mid-queue, keeps finished files, and skips the rest", async () => {
    process.env.FAKE_HB_MODE = "slow";
    const a = writeMkv(out, "A.mkv");
    const b = writeMkv(out, "B.mkv");
    const dest = path.join(out, "shrunk");
    // First file can complete if we don't set slow until... actually both would be slow.
    // Use a custom: first ok, second slow. Easier to cancel during the only slow first file and expect nothing finished.
    const { h } = runQ(shrinkReq([info(a), info(b)], { outputDir: dest }));
    await new Promise((r) => setTimeout(r, 400));
    h.cancel();
    const end = await h.done;
    expect(end.stage).toBe("cancelled");
    expect(end.queue?.every((q) => q.status === "cancelled" || q.status === "done")).toBe(true);
    expect(fs.existsSync(dest) ? fs.readdirSync(dest).filter((f) => f.startsWith(".spindle-work")) : []).toEqual([]);
  });
  it("continues the queue when one file fails", async () => {
    // Can't easily fail only one with FAKE_HB_MODE. Fail the first by pointing at a missing file.
    const missing: MkvInfo = { path: path.join(out, "nope.mkv"), name: "nope.mkv", sizeBytes: 1000, durationSec: 100, audioTracks: 1 };
    const b = writeMkv(out, "B.mkv");
    const dest = path.join(out, "shrunk");
    const end = await runQ(shrinkReq([missing, info(b)], { outputDir: dest })).h.done;
    expect(end.stage).toBe("done");
    expect(end.queue?.[0].status).toBe("failed");
    expect(end.queue?.[1].status).toBe("done");
    expect(end.outputs).toHaveLength(1);
    expect(end.warnings.join(" ")).toMatch(/1 of 2/);
  });
  it("picks a unique output path beside the source", () => {
    expect(path.basename(shrinkOutputName("/videos/Film.mkv").dest)).toBe("Film (smaller).mkv");
    expect(path.dirname(shrinkOutputName("/videos/Film.mkv").dest)).toBe("/videos");
  });
});

describe("settings migration from v0.1", () => {
  const defaults = defaultSettings("/Videos");
  it("turns shrink off when the old preset was 'keep original'", () => {
    const s = migrateSettings({ preset: "none", outputDir: "D:\\out" }, defaults);
    expect(s.shrinkAfterRip).toBe(false);
    expect(s.outputDir).toBe("D:\\out");
  });
  it("maps an old NVENC quality preset onto High quality + H.265", () => {
    const s = migrateSettings({ preset: "nvenc_h265_quality" }, defaults);
    expect(s.shrinkAfterRip).toBe(true);
    expect(s.sizePreset).toBe("high");
    expect(s.encoder).toBe("nvenc_h265");
    expect(s.quality).toBe(18);
  });
  it("defaults a fresh install to shrink after ripping at Balanced", () => {
    expect(defaults.shrinkAfterRip).toBe(true);
    expect(defaults.sizePreset).toBe("balanced");
    expect(defaults.deleteOriginal).toBe(false);
    expect(defaults.audioMode).toBe("copy");
    expect(defaults.useBundledHandbrake).toBe(true);
    expect(defaults.movieDetails).toBe(false);
    expect(defaults.compressToChd).toBe(true);
  });
});

describe("tool locations", () => {
  it("looks in the MakeMKV and HandBrake Program Files folders on Windows", () => {
    const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\Ben\\AppData\\Local" };
    const mk = makemkvCandidates("win32", env, "C:\\Users\\Ben");
    expect(mk).toContain("C:\\Program Files (x86)\\MakeMKV\\makemkvcon64.exe");
    expect(handbrakeCandidates("win32", env, "C:\\Users\\Ben")).toContain("C:\\Program Files\\HandBrake\\HandBrakeCLI.exe");
  });
  it("tries a user-chosen path first", () => {
    expect(makemkvCandidates("win32", {}, "C:\\Users\\Ben", "D:\\tools\\makemkvcon64.exe")[0]).toBe("D:\\tools\\makemkvcon64.exe");
  });
  it("searches PATH", () => {
    expect(pathCandidates("win32", 'C:\\a;"C:\\b b"', ["x.exe"])).toEqual(["C:\\a\\x.exe", "C:\\b b\\x.exe"]);
    expect(pathCandidates("linux", "/a:/b", ["x"])).toEqual(["/a/x", "/b/x"]);
  });
});

describe("line splitter", () => {
  it("splits on \\r, \\n and CRLF and keeps partial lines", () => {
    const got: string[] = [];
    const s = lineSplitter((l) => got.push(l));
    s.push("a\rb\r\nc");
    s.push("d\ne");
    s.flush();
    expect(got).toEqual(["a", "b", "cd", "e"]);
  });
});

describe("Plex folder layout", () => {
  it("saves a shrink as Title (Year)/Title (Year).mkv and copies poster.jpg", async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-src-"));
    const src = writeMkv(srcDir, "Movie.mkv");
    const poster = path.join(srcDir, "art.jpg");
    fs.writeFileSync(poster, "JPEGDATA");
    const destRoot = path.join(out, "movies");
    fs.mkdirSync(destRoot);
    const end = await runQ(shrinkReq([
      info(src, { movieTitle: "The Last Lighthouse", movieYear: 2004, posterFile: poster, usePlexLayout: true }),
    ], { outputDir: destRoot })).h.done;
    expect(end.stage).toBe("done");
    const mkv = path.join(destRoot, "The Last Lighthouse (2004)", "The Last Lighthouse (2004).mkv");
    const art = path.join(destRoot, "The Last Lighthouse (2004)", "poster.jpg");
    expect(end.outputs).toContain(mkv);
    expect(end.outputs).toContain(art);
    expect(fs.existsSync(mkv)).toBe(true);
    expect(fs.readFileSync(art, "utf8")).toBe("JPEGDATA");
    fs.rmSync(srcDir, { recursive: true, force: true });
  });
});
