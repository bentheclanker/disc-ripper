import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDiscInfo } from "../shared/makemkv";
import { startJob, type JobRequest } from "../electron/job";
import { handbrakeCandidates, makemkvCandidates, pathCandidates } from "../electron/tools";
import { lineSplitter } from "../electron/run";
import type { JobState } from "../shared/types";
import { fixture } from "./util";

const fakeDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake");
const title = parseDiscInfo(fixture("makemkv-info-simple.txt")).titles[0]; // 3 audio, 3 subs, 24 chapters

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
  preset: "none",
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
  it("rips to a named MKV and cleans up", async () => {
    const { h, states } = run(req());
    const end = await h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs).toEqual([path.join(out, "The Last Lighthouse.mkv")]);
    expect(fs.existsSync(end.outputs[0])).toBe(true);
    expect(fs.readdirSync(out).filter((f) => f.startsWith(".spindle-work"))).toEqual([]);
    expect(states.some((s) => s.stage === "ripping" && s.percent > 0)).toBe(true);
    expect(Math.max(...states.map((s) => s.percent))).toBe(100);
  });
  it("warns when the finished file has fewer tracks than the disc", async () => {
    // the fake scan log has 3 audio + 2 subtitle tracks; the disc title has 3 subtitle tracks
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
  it("re-encodes with HandBrake and can keep the lossless copy", async () => {
    const end = await run(req({ preset: "nvenc_h265_quality", keepLossless: true })).h.done;
    expect(end.stage).toBe("done");
    expect(end.outputs).toHaveLength(2);
    expect(fs.statSync(end.outputs[0]).size).toBe(2_000_000); // encoded
    expect(end.outputs[1]).toMatch(/\(original\)\.mkv$/);
    expect(fs.statSync(end.outputs[1]).size).toBe(3_000_000); // ripped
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
    const end = await run(req({ preset: "nvenc_h265_quality" })).h.done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/NVIDIA/);
    expect(fs.readdirSync(out)).toEqual([]);
  });
  it("refuses to encode without HandBrakeCLI", async () => {
    const end = await run(req({ preset: "nvenc_h264", handbrakePath: undefined })).h.done;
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
