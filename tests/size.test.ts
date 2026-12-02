import { describe, expect, it } from "vitest";
import { handbrakeArgs } from "../shared/handbrake";
import {
  audioBytes, estimateOutputBytes, formatSaved, percentSaved, qualityScale, sizePresetById, videoBitrateForTarget,
} from "../shared/size";
import type { EncodeOptions } from "../shared/types";

const TWO_HOURS = 7200;
const dvd = { durationSec: TWO_HOURS, width: 720, height: 480, displayWidth: 720, audioTracks: 1, audioBitrates: [448_000] };

describe("quality scale", () => {
  it("halves the bitrate every +6 RF", () => {
    expect(qualityScale(24)).toBeCloseTo(1);
    expect(qualityScale(30)).toBeCloseTo(0.5);
    expect(qualityScale(18)).toBeCloseTo(2);
  });
});

describe("size estimates for a typical 2-hour DVD movie", () => {
  it("lands near 2 GB at Balanced (RF 24, H.265, one soundtrack)", () => {
    const e = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    expect(e.mode).toBe("quality");
    expect(e.bytes / 1e9).toBeCloseTo(2, 1);
  });
  it("lands near 1 GB at Small and 3–4 GB at High quality", () => {
    const small = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: sizePresetById("small").quality, audioMode: "copy" });
    const high = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: sizePresetById("high").quality, audioMode: "copy" });
    expect(small.bytes / 1e9).toBeCloseTo(1, 0);
    expect(high.bytes / 1e9).toBeGreaterThanOrEqual(3);
    expect(high.bytes / 1e9).toBeLessThanOrEqual(4.2);
    expect(small.bytes).toBeLessThan(high.bytes);
  });
  it("scales roughly linearly with duration", () => {
    const half = estimateOutputBytes({ ...dvd, durationSec: TWO_HOURS / 2, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    const full = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    expect(half.bytes / full.bytes).toBeCloseTo(0.5, 1);
  });
  it("grows with resolution", () => {
    const sd = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    const hd = estimateOutputBytes({ ...dvd, width: 1920, height: 1080, displayWidth: 1920, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    expect(hd.bytes).toBeGreaterThan(sd.bytes * 2);
  });
  it("H.264 is larger than H.265, and AV1 is smaller", () => {
    const h265 = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    const h264 = estimateOutputBytes({ ...dvd, encoder: "nvenc_h264", quality: 24, audioMode: "copy" });
    const av1 = estimateOutputBytes({ ...dvd, encoder: "nvenc_av1", quality: 24, audioMode: "copy" });
    expect(h264.bytes).toBeGreaterThan(h265.bytes);
    expect(av1.bytes).toBeLessThan(h265.bytes);
  });
  it("adding copied audio tracks increases the estimate, and a downmix reduces it", () => {
    const one = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy", audioTracks: 1 });
    const three = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy", audioTracks: 3, audioBitrates: [448_000, 448_000, 192_000] });
    const downmix = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "aac", audioTracks: 3 });
    expect(three.bytes).toBeGreaterThan(one.bytes);
    expect(downmix.bytes).toBeLessThan(three.bytes);
    expect(audioBytes({ durationSec: TWO_HOURS, audioMode: "aac", audioTracks: 3 })).toBeLessThan(
      audioBytes({ durationSec: TWO_HOURS, audioMode: "copy", audioTracks: 3, audioBitrates: [448_000, 448_000, 448_000] }),
    );
  });
  it("flags when the estimate is not smaller than the source", () => {
    const e = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 16, audioMode: "copy", sourceBytes: 1e9 });
    expect(e.mayNotShrink).toBe(true);
  });
  it("guesses a 2-hour length when duration is unknown", () => {
    const e = estimateOutputBytes({ durationSec: 0, encoder: "nvenc_h265", quality: 24, audioMode: "copy" });
    expect(e.note).toMatch(/2-hour/);
    expect(e.bytes).toBeGreaterThan(0);
  });
});

describe("target size", () => {
  it("picks a video bitrate that leaves room for audio and lands near the target", () => {
    const target = 1.5e9;
    const audioBps = 448_000;
    const kbps = videoBitrateForTarget(target, TWO_HOURS, audioBps);
    expect(kbps).toBeGreaterThan(200);
    const total = (kbps * 1000 * TWO_HOURS) / 8 + (audioBps / 8) * TWO_HOURS;
    expect(total / target).toBeGreaterThan(0.9);
    expect(total / target).toBeLessThan(1.05);
  });
  it("uses the target size as the estimate and returns the bitrate", () => {
    const e = estimateOutputBytes({ ...dvd, encoder: "nvenc_h265", quality: 24, audioMode: "copy", targetSizeBytes: 1e9 });
    expect(e.mode).toBe("target");
    expect(e.videoKbps).toBeGreaterThan(200);
    expect(e.bytes / 1e9).toBeCloseTo(1, 1);
  });
  it("never asks for a bitrate under 200 kbps", () => {
    expect(videoBitrateForTarget(1, TWO_HOURS, 448_000)).toBe(200);
  });
});

describe("percent saved", () => {
  it("rounds to one decimal and describes the saving", () => {
    expect(percentSaved(10_000, 4_000)).toBe(60);
    expect(percentSaved(10_000, 3_333)).toBe(66.7);
    expect(formatSaved(10_000, 4_000)).toBe("60% smaller");
    expect(formatSaved(10_000, 10_000)).toBe("about the same size");
    expect(percentSaved(0, 100)).toBe(0);
  });
});

const baseOpts = (): EncodeOptions => ({ encoder: "nvenc_h265", quality: 20, audioMode: "copy", deinterlace: true });

describe("HandBrake arguments", () => {
  it("uses constant quality, NVENC, copies all audio, keeps all subtitles and chapters, writes MKV", () => {
    const args = handbrakeArgs("in.mkv", "out.mkv", baseOpts());
    expect(args[args.indexOf("--encoder") + 1]).toBe("nvenc_h265");
    expect(args[args.indexOf("--quality") + 1]).toBe("20");
    expect(args).toContain("--all-audio");
    expect(args).toContain("--all-subtitles");
    expect(args).toContain("--markers");
    expect(args[args.indexOf("--aencoder") + 1]).toBe("copy");
    expect(args).toContain("--subtitle-burned=none");
    expect(args[args.indexOf("--format") + 1]).toBe("av_mkv");
    expect(args).toContain("--decomb");
    expect(args).not.toContain("--vb");
  });
  it("uses average bitrate when a target size and duration are set", () => {
    const args = handbrakeArgs("in.mkv", "out.mkv", { ...baseOpts(), targetSizeBytes: 1e9, durationSec: TWO_HOURS, audioTracks: 1, audioBitrates: [448_000] });
    expect(args).toContain("--vb");
    expect(args).not.toContain("--quality");
    const kbps = +args[args.indexOf("--vb") + 1];
    expect(kbps).toBe(videoBitrateForTarget(1e9, TWO_HOURS, 448_000));
  });
  it("downmixes every audio track to AAC or Opus stereo", () => {
    const aac = handbrakeArgs("in.mkv", "out.mkv", { ...baseOpts(), audioMode: "aac" });
    expect(aac).toContain("--all-audio");
    expect(aac[aac.indexOf("--aencoder") + 1]).toBe("av_aac");
    expect(aac[aac.indexOf("--ab") + 1]).toBe("192");
    expect(aac).toContain("--mixdown");
    const opus = handbrakeArgs("in.mkv", "out.mkv", { ...baseOpts(), audioMode: "opus" });
    expect(opus[opus.indexOf("--aencoder") + 1]).toBe("opus");
    expect(opus[opus.indexOf("--ab") + 1]).toBe("128");
  });
  it("skips deinterlace for an already-progressive MKV", () => {
    const args = handbrakeArgs("in.mkv", "out.mkv", { ...baseOpts(), deinterlace: false });
    expect(args).not.toContain("--decomb");
  });
  it("picks a slower encoder preset at high quality", () => {
    const high = handbrakeArgs("a", "b", { ...baseOpts(), quality: 18 });
    const small = handbrakeArgs("a", "b", { ...baseOpts(), quality: 30 });
    expect(high[high.indexOf("--encoder-preset") + 1]).toBe("slow");
    expect(small[small.indexOf("--encoder-preset") + 1]).toBe("fast");
  });
});
