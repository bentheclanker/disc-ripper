import type { AudioMode, EncodeOptions, EncoderId, SizePresetId } from "./types";

/**
 * Size presets are calibrated so a typical 2-hour DVD-resolution movie
 * (720×480, one 448 kbps soundtrack, H.265) lands near the labelled size.
 * Extra audio tracks, a higher resolution, or H.264/AV1 change the estimate.
 */
export interface SizePreset {
  id: SizePresetId;
  label: string;
  detail: string;
  quality: number;
  typicalGb: number;
}

export const SIZE_PRESETS: SizePreset[] = [
  { id: "small", label: "Small", typicalGb: 1, quality: 30, detail: "About 1 GB for a typical 2-hour movie. Noticeably softer." },
  { id: "balanced", label: "Balanced", typicalGb: 2, quality: 24, detail: "About 2 GB. Good for most movies." },
  { id: "high", label: "High quality", typicalGb: 3.5, quality: 18, detail: "About 3–4 GB. Very close to the original." },
  { id: "custom", label: "Custom", typicalGb: 2, quality: 24, detail: "Set the quality yourself, or aim for a target file size." },
];

export function sizePresetById(id: SizePresetId): SizePreset {
  return SIZE_PRESETS.find((p) => p.id === id) || SIZE_PRESETS[1];
}

export const ENCODERS: { id: EncoderId; label: string; detail: string; needsNvenc?: boolean }[] = [
  { id: "nvenc_h265", label: "H.265 NVENC", detail: "NVIDIA GPU. Best balance of size and quality.", needsNvenc: true },
  { id: "nvenc_h264", label: "H.264 NVENC", detail: "NVIDIA GPU. Plays on older TVs and devices, larger files.", needsNvenc: true },
  { id: "nvenc_av1", label: "AV1 NVENC", detail: "RTX 40/50 series. Smallest files, needs a newer player.", needsNvenc: true },
  { id: "x265", label: "H.265 on CPU", detail: "No GPU needed. Much slower than NVENC." },
];

export const AUDIO_MODES: { id: AudioMode; label: string; detail: string }[] = [
  { id: "copy", label: "Keep audio as it is", detail: "Copies every soundtrack untouched. Safest, slightly larger." },
  { id: "aac", label: "Shrink audio to AAC stereo", detail: "Re-encodes every soundtrack to AAC at 192 kbps stereo, to save more." },
  { id: "opus", label: "Shrink audio to Opus stereo", detail: "Re-encodes every soundtrack to Opus at 128 kbps stereo, smallest audio." },
];

export const QUALITY_MIN = 16;
export const QUALITY_MAX = 36;

const REF_DURATION = 7200;
const REF_PIXELS = 720 * 480;
const REF_AUDIO_BPS = 448_000;
/** H.265 video bytes at RF 24 for a 2-hour 720×480 film, calibrated so total with one 448 kbps track is 2 GB. */
const REF_VIDEO_BYTES = 2e9 - (REF_AUDIO_BPS / 8) * REF_DURATION;

const ENCODER_SCALE: Record<EncoderId, number> = {
  nvenc_h265: 1,
  x265: 1,
  nvenc_h264: 1.6,
  nvenc_av1: 0.75,
};

const AUDIO_ENCODE_BPS: Record<Exclude<AudioMode, "copy">, number> = { aac: 192_000, opus: 128_000 };

/** Each +6 on the RF/CQ scale roughly halves the video bitrate. */
export function qualityScale(quality: number, ref = 24): number {
  return Math.pow(2, (ref - quality) / 6);
}

export function encoderPreset(encoder: EncoderId, quality: number, speed?: "slow" | "medium" | "fast"): string {
  if (speed) return speed;
  if (encoder === "x265") return quality <= 20 ? "slow" : quality >= 28 ? "fast" : "medium";
  return quality <= 20 ? "slow" : quality >= 28 ? "fast" : "medium";
}

export function audioBytes(opts: { durationSec: number; audioMode: AudioMode; audioTracks?: number; audioBitrates?: number[] }): number {
  const duration = Math.max(0, opts.durationSec);
  const tracks = Math.max(1, opts.audioTracks ?? (opts.audioBitrates?.length || 1));
  if (opts.audioMode === "copy") {
    if (opts.audioBitrates && opts.audioBitrates.length) {
      const sum = opts.audioBitrates.reduce((a, b) => a + (b > 0 ? b : REF_AUDIO_BPS), 0);
      return (sum / 8) * duration;
    }
    return (REF_AUDIO_BPS / 8) * duration * tracks;
  }
  return (AUDIO_ENCODE_BPS[opts.audioMode] / 8) * duration * tracks;
}

export function audioBitsPerSec(opts: { audioMode: AudioMode; audioTracks?: number; audioBitrates?: number[] }): number {
  const tracks = Math.max(1, opts.audioTracks ?? (opts.audioBitrates?.length || 1));
  if (opts.audioMode === "copy") {
    if (opts.audioBitrates && opts.audioBitrates.length) return opts.audioBitrates.reduce((a, b) => a + (b > 0 ? b : REF_AUDIO_BPS), 0);
    return REF_AUDIO_BPS * tracks;
  }
  return AUDIO_ENCODE_BPS[opts.audioMode] * tracks;
}

/**
 * Video bitrate in kbps that should produce `targetBytes` for the whole file
 * after audio and a small container overhead are taken out.
 */
export function videoBitrateForTarget(targetBytes: number, durationSec: number, audioBps: number): number {
  const duration = Math.max(1, durationSec);
  const overhead = 0.02;
  const audioBytesTotal = (audioBps / 8) * duration;
  const videoBytes = Math.max(0, targetBytes * (1 - overhead) - audioBytesTotal);
  const kbps = (videoBytes * 8) / duration / 1000;
  return Math.max(200, Math.round(kbps));
}

export interface SizeEstimate {
  bytes: number;
  videoKbps?: number;
  mode: "quality" | "target";
  /** True when the estimate is at least as big as the source, so shrinking may not help. */
  mayNotShrink?: boolean;
  note?: string;
}

export interface EstimateInput {
  durationSec: number;
  width?: number;
  height?: number;
  /** Anamorphic display width, if known. Beats stored width for bitrate estimates. */
  displayWidth?: number;
  encoder: EncoderId;
  quality: number;
  targetSizeBytes?: number;
  audioMode: AudioMode;
  audioTracks?: number;
  audioBitrates?: number[];
  sourceBytes?: number;
}

export function estimateOutputBytes(input: EstimateInput): SizeEstimate {
  const duration = Math.max(0, input.durationSec);
  if (input.targetSizeBytes && input.targetSizeBytes > 0 && duration > 0) {
    const audioBps = audioBitsPerSec(input);
    const videoKbps = videoBitrateForTarget(input.targetSizeBytes, duration, audioBps);
    const bytes = Math.round((videoKbps * 1000 * duration) / 8 + (audioBps / 8) * duration);
    const mayNotShrink = input.sourceBytes !== undefined && bytes >= input.sourceBytes * 0.98;
    return { bytes, videoKbps, mode: "target", mayNotShrink };
  }
  if (duration <= 0) {
    // No length known: fall back to a 2-hour typical estimate, flagged as rough.
    const typical = estimateOutputBytes({ ...input, durationSec: REF_DURATION });
    return { ...typical, note: "Length unknown, so this is a 2-hour guess." };
  }
  const w = input.displayWidth || input.width || 720;
  const h = input.height || 480;
  const pixels = Math.max(1, w * h);
  const video = REF_VIDEO_BYTES * (duration / REF_DURATION) * (pixels / REF_PIXELS) * qualityScale(input.quality) * ENCODER_SCALE[input.encoder];
  const audio = audioBytes(input);
  const bytes = Math.round(video + audio);
  const mayNotShrink = input.sourceBytes !== undefined && bytes >= input.sourceBytes * 0.98;
  return { bytes, mode: "quality", mayNotShrink };
}

export function percentSaved(sourceBytes: number, outputBytes: number): number {
  if (!sourceBytes || sourceBytes <= 0) return 0;
  return Math.round((1 - outputBytes / sourceBytes) * 1000) / 10;
}

export function formatSaved(sourceBytes: number, outputBytes: number): string {
  const pct = percentSaved(sourceBytes, outputBytes);
  if (pct <= 0) return "about the same size";
  return `${pct}% smaller`;
}

export function optionsFromSettings(s: {
  encoder: EncoderId;
  quality: number;
  sizePreset: SizePresetId;
  targetSizeGb?: number | null;
  audioMode: AudioMode;
  encoderSpeed?: "auto" | "slow" | "medium" | "fast";
}, extra: Partial<EncodeOptions> = {}): EncodeOptions {
  const target = s.sizePreset === "custom" && s.targetSizeGb && s.targetSizeGb > 0 ? Math.round(s.targetSizeGb * 1e9) : undefined;
  return {
    encoder: s.encoder,
    quality: s.quality,
    audioMode: s.audioMode,
    targetSizeBytes: target,
    speed: s.encoderSpeed && s.encoderSpeed !== "auto" ? s.encoderSpeed : undefined,
    ...extra,
  };
}

export function defaultEncoder(nvenc: string[], prefer: EncoderId = "nvenc_h265"): EncoderId {
  if (prefer.startsWith("nvenc_") && nvenc.includes(prefer)) return prefer;
  if (nvenc.includes("nvenc_h265")) return "nvenc_h265";
  if (nvenc.includes("nvenc_h264")) return "nvenc_h264";
  return "x265";
}

export function encoderAvailable(id: EncoderId, nvenc: string[]): boolean {
  if (!id.startsWith("nvenc_")) return true;
  return nvenc.includes(id);
}
