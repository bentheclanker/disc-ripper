import type { EncodePreset, EncodePresetId } from "./types";

export const PRESETS: EncodePreset[] = [
  { id: "none", label: "Keep original (no re-encode)", detail: "Fastest. Lossless copy of the disc video, about 4-8 GB per movie." },
  {
    id: "nvenc_h265_quality",
    label: "H.265 NVENC, high quality",
    detail: "NVIDIA GPU. About 1-2 GB, very close to the original.",
    encoder: "nvenc_h265",
    quality: 20,
    speed: "slow",
    needsNvenc: true,
  },
  {
    id: "nvenc_h265_fast",
    label: "H.265 NVENC, fast",
    detail: "NVIDIA GPU. Quicker and a bit smaller, slightly softer.",
    encoder: "nvenc_h265",
    quality: 24,
    speed: "fast",
    needsNvenc: true,
  },
  {
    id: "nvenc_h264",
    label: "H.264 NVENC, plays anywhere",
    detail: "NVIDIA GPU. Widest compatibility with old TVs and devices.",
    encoder: "nvenc_h264",
    quality: 21,
    speed: "slow",
    needsNvenc: true,
  },
  {
    id: "nvenc_av1",
    label: "AV1 NVENC, smallest",
    detail: "RTX 40/50 series only. Smallest files, newer players needed.",
    encoder: "nvenc_av1",
    quality: 30,
    speed: "slow",
    needsNvenc: true,
  },
  {
    id: "x265_cpu",
    label: "H.265 on CPU (no GPU)",
    detail: "Fallback when NVENC isn't available. Much slower.",
    encoder: "x265",
    quality: 20,
    speed: "medium",
  },
];

export function presetById(id: EncodePresetId): EncodePreset {
  return PRESETS.find((p) => p.id === id) || PRESETS[0];
}

/**
 * HandBrakeCLI arguments that re-encode video only, and keep every audio
 * track (passed through untouched where MKV allows), every subtitle track
 * (not burned in) and chapter markers.
 */
export function handbrakeArgs(input: string, output: string, preset: EncodePreset): string[] {
  if (!preset.encoder) throw new Error("This preset does not re-encode");
  return [
    "-i", input,
    "-o", output,
    "--format", "av_mkv",
    "--markers",
    "--encoder", preset.encoder,
    "--encoder-preset", preset.speed || "medium",
    "--quality", String(preset.quality ?? 22),
    "--comb-detect", "--decomb", // most DVDs are interlaced or telecined
    "--all-audio",
    "--aencoder", "copy",
    "--audio-copy-mask", "ac3,eac3,dts,dtshd,truehd,aac,mp2,mp3,flac,opus",
    "--audio-fallback", "ac3",
    "--all-subtitles",
    "--subtitle-burned=none",
    "--subtitle-default=none",
  ];
}

export interface HbProgress {
  percent: number;
  fps?: number;
  avgFps?: number;
  eta?: string;
  task?: number;
  tasks?: number;
}

const PROGRESS_RE =
  /Encoding: task (\d+) of (\d+), (\d+(?:\.\d+)?) %(?: \((\d+(?:\.\d+)?) fps, avg (\d+(?:\.\d+)?) fps, ETA (\d+)h(\d+)m(\d+)s\))?/g;

/** Returns the last progress report in a chunk of HandBrakeCLI stdout (chunks are \r-separated). */
export function parseHandbrakeProgress(chunk: string): HbProgress | null {
  let last: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  PROGRESS_RE.lastIndex = 0;
  while ((m = PROGRESS_RE.exec(chunk))) last = m;
  if (!last) return null;
  const task = +last[1];
  const tasks = +last[2];
  const pct = +last[3];
  const overall = tasks > 1 ? ((task - 1) * 100 + pct) / tasks : pct;
  const p: HbProgress = { percent: Math.min(100, overall), task, tasks };
  if (last[4]) {
    p.fps = +last[4];
    p.avgFps = +last[5];
    const h = +last[6];
    const mm = +last[7];
    const s = +last[8];
    p.eta = h > 0 ? `${h}h ${mm}m` : mm > 0 ? `${mm}m ${s}s` : `${s}s`;
  }
  return p;
}

/** Pull the list of video encoders from `HandBrakeCLI --help` and return the NVENC ones. */
export function parseNvencEncoders(helpText: string): string[] {
  const found = new Set<string>();
  for (const m of helpText.matchAll(/\bnvenc_(h264|h265|h265_10bit|av1|av1_10bit)\b/g)) found.add(`nvenc_${m[1]}`);
  return [...found].sort();
}

/** "HandBrake 1.9.2" from `HandBrakeCLI --version`. */
export function parseHandbrakeVersion(text: string): string | undefined {
  return /HandBrake\s+(\d+\.\d+(?:\.\d+)?(?:[-\w.]*)?)/.exec(text)?.[1];
}

/** True if the run finished cleanly according to HandBrake's log. */
export function handbrakeFinished(log: string): boolean {
  return /Encode done!/.test(log) && !/Encode failed|error: /i.test(log.split("Encode done!").pop() || "");
}

export interface ScanCounts {
  audio: number;
  subtitles: number;
  chapters: number;
}

/**
 * Count audio tracks, subtitle tracks and chapters in the first title of a
 * `HandBrakeCLI --scan` log (used to double-check a finished MKV).
 */
export function parseScanCounts(raw: string): ScanCounts {
  const log = raw.replace(/\r/g, "");
  const titleStart = log.search(/^\+ title \d+:/m);
  const body = titleStart >= 0 ? log.slice(titleStart) : log;
  const next = body.slice(1).search(/^\+ title \d+:/m);
  const t = next >= 0 ? body.slice(0, next + 1) : body;
  const section = (name: string) => {
    const m = new RegExp(`^  \\+ ${name}:\\s*\\n((?:    .*\\n?)*)`, "m").exec(t);
    return m ? m[1] : "";
  };
  const items = (txt: string) => txt.split("\n").filter((l) => /^    \+ \d+, /.test(l)).length;
  const chapters = (/^  \+ chapters:\s*\n((?:    .*\n?)*)/m.exec(t)?.[1] ?? "").split("\n").filter((l) => /^    \+ \d+: duration/.test(l)).length;
  return { audio: items(section("audio tracks")), subtitles: items(section("subtitle tracks")), chapters };
}
