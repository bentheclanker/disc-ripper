import { describe, expect, it } from "vitest";
import {
  handbrakeFinished, parseHandbrakeProgress, parseHandbrakeVersion, parseNvencEncoders, parseScanCounts, parseScanDetails,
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

describe("scan details", () => {
  it("counts tracks and chapters from a Windows-style log", () => {
    expect(parseScanCounts(fixture("handbrake-scan.txt"))).toEqual({ audio: 3, subtitles: 2, chapters: 3 });
  });
  it("reads duration, size, display width and audio bitrates", () => {
    const d = parseScanDetails(fixture("handbrake-scan.txt"));
    expect(d.durationSec).toBe(1 * 3600 + 52 * 60 + 36);
    expect(d.width).toBe(720);
    expect(d.height).toBe(480);
    expect(d.displayWidth).toBe(Math.round(480 * 1.78));
    expect(d.fps).toBeCloseTo(29.97);
    expect(d.audioBitrates).toEqual([448000, 448000, 192000]);
  });
  it("returns zeros for empty logs", () => {
    expect(parseScanCounts("")).toEqual({ audio: 0, subtitles: 0, chapters: 0 });
    expect(parseScanDetails("").durationSec).toBe(0);
  });
});
