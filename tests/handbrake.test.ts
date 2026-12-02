import { describe, expect, it } from "vitest";
import {
  PRESETS, handbrakeArgs, handbrakeFinished, parseHandbrakeProgress, parseHandbrakeVersion, parseNvencEncoders,
  parseScanCounts, presetById,
} from "../shared/handbrake";
import { fixture } from "./util";

describe("HandBrake progress", () => {
  it("returns the latest report in a \\r-separated chunk", () => {
    const p = parseHandbrakeProgress(fixture("handbrake-progress.txt"))!;
    expect(p.percent).toBeCloseTo(14.87);
    expect(p.fps).toBe(230.12);
    expect(p.eta).toBe("5m 2s");
  });
  it("scales multi-pass progress", () => {
    expect(parseHandbrakeProgress(fixture("handbrake-progress-2pass.txt"))!.percent).toBeCloseTo(75);
    expect(parseHandbrakeProgress(fixture("handbrake-progress-2pass.txt"))!.eta).toBe("1h 12m");
  });
  it("handles start-up chunks with no report", () => {
    expect(parseHandbrakeProgress("[22:14:03] hb_init")).toBeNull();
    expect(parseHandbrakeProgress("Encoding: task 1 of 1, 0.00 %")!.percent).toBe(0);
  });
});

describe("HandBrake capability detection", () => {
  it("finds NVENC encoders in --help", () => {
    expect(parseNvencEncoders(fixture("handbrake-help-nvenc.txt"))).toEqual(["nvenc_av1", "nvenc_av1_10bit", "nvenc_h264", "nvenc_h265", "nvenc_h265_10bit"]);
  });
  it("finds none on a CPU-only build", () => {
    expect(parseNvencEncoders(fixture("handbrake-help-cpu.txt"))).toEqual([]);
  });
  it("reads the version", () => {
    expect(parseHandbrakeVersion(fixture("handbrake-version.txt"))).toBe("1.9.2");
  });
});

describe("HandBrake result", () => {
  it("detects success", () => expect(handbrakeFinished(fixture("handbrake-done.txt"))).toBe(true));
  it("detects failure", () => expect(handbrakeFinished(fixture("handbrake-failed.txt"))).toBe(false));
});

describe("HandBrake arguments keep every track", () => {
  const args = handbrakeArgs("in.mkv", "out.mkv", presetById("nvenc_h265_quality"));
  it("uses the NVENC encoder with constant quality", () => {
    expect(args[args.indexOf("--encoder") + 1]).toBe("nvenc_h265");
    expect(args[args.indexOf("--quality") + 1]).toBe("20");
  });
  it("copies all audio, keeps all subtitles unburned, keeps chapters, writes MKV", () => {
    for (const a of ["--all-audio", "--all-subtitles", "--markers"]) expect(args).toContain(a);
    expect(args[args.indexOf("--aencoder") + 1]).toBe("copy");
    expect(args).toContain("--subtitle-burned=none");
    expect(args[args.indexOf("--format") + 1]).toBe("av_mkv");
  });
  it("refuses the no-re-encode preset", () => {
    expect(() => handbrakeArgs("a", "b", presetById("none"))).toThrow();
  });
  it("marks every GPU preset as needing NVENC and the CPU fallback as not", () => {
    expect(PRESETS.filter((p) => p.needsNvenc).every((p) => p.encoder?.startsWith("nvenc_"))).toBe(true);
    expect(presetById("x265_cpu").needsNvenc).toBeFalsy();
  });
});

describe("scan counts (verify a finished MKV)", () => {
  it("counts audio, subtitles and chapters from a Windows-style log", () => {
    expect(parseScanCounts(fixture("handbrake-scan.txt"))).toEqual({ audio: 3, subtitles: 2, chapters: 3 });
  });
  it("returns zeros for empty logs", () => {
    expect(parseScanCounts("")).toEqual({ audio: 0, subtitles: 0, chapters: 0 });
  });
});
