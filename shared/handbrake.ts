import { audioBitsPerSec, encoderPreset, videoBitrateForTarget } from "./size";
import type { EncodeOptions, EncoderId } from "./types";
import { parseDuration } from "./duration";

export type { EncodeOptions } from "./types";

const AUDIO_COPY_MASK = "ac3,eac3,dts,dtshd,truehd,aac,mp2,mp3,flac,opus";

/**
 * HandBrakeCLI arguments that re-encode video, keep every subtitle track
 * (not burned in) and chapter markers, and either copy or re-encode every
 * audio track.
 */
export function handbrakeArgs(input: string, output: string, opts: EncodeOptions): string[] {
  if (!opts.encoder) throw new Error("No video encoder was chosen");
  const args = [
    "-i", input,
    "-o", output,
    "--format", "av_mkv",
    "--markers",
    "--encoder", opts.encoder,
    "--encoder-preset", encoderPreset(opts.encoder, opts.quality, opts.speed),
  ];
  if (opts.targetSizeBytes && opts.targetSizeBytes > 0 && (opts.durationSec || 0) > 0) {
    const kbps = videoBitrateForTarget(opts.targetSizeBytes, opts.durationSec!, audioBitsPerSec(opts));
    args.push("--vb", String(kbps));
  } else {
    args.push("--quality", String(opts.quality ?? 24));
  }
  if (opts.deinterlace) args.push("--comb-detect", "--decomb");
  args.push("--all-audio");
  if (opts.audioMode === "aac") args.push("--aencoder", "av_aac", "--ab", "192", "--mixdown", "stereo");
  else if (opts.audioMode === "opus") args.push("--aencoder", "opus", "--ab", "128", "--mixdown", "stereo");
  else {
    args.push("--aencoder", "copy", "--audio-copy-mask", AUDIO_COPY_MASK, "--audio-fallback", "ac3");
  }
  args.push("--all-subtitles", "--subtitle-burned=none", "--subtitle-default=none");
  return args;
}

export function isNvencEncoder(id: EncoderId): boolean {
  return id.startsWith("nvenc_");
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

export interface ScanDetails extends ScanCounts {
  durationSec: number;
  width?: number;
  height?: number;
  displayWidth?: number;
  fps?: number;
  audioBitrates: number[];
}

function firstTitleBody(raw: string): string {
  const log = raw.replace(/\r/g, "");
  const titleStart = log.search(/^\+ title \d+:/m);
  const body = titleStart >= 0 ? log.slice(titleStart) : log;
  const next = body.slice(1).search(/^\+ title \d+:/m);
  return next >= 0 ? body.slice(0, next + 1) : body;
}

/**
 * Count audio tracks, subtitle tracks and chapters in the first title of a
 * `HandBrakeCLI --scan` log (used to double-check a finished MKV).
 */
export function parseScanCounts(raw: string): ScanCounts {
  const t = firstTitleBody(raw);
  const section = (name: string) => {
    const m = new RegExp(`^  \\+ ${name}:\\s*\\n((?:    .*\\n?)*)`, "m").exec(t);
    return m ? m[1] : "";
  };
  const items = (txt: string) => txt.split("\n").filter((l) => /^    \+ \d+, /.test(l)).length;
  const chapters = (/^  \+ chapters:\s*\n((?:    .*\n?)*)/m.exec(t)?.[1] ?? "").split("\n").filter((l) => /^    \+ \d+: duration/.test(l)).length;
  return { audio: items(section("audio tracks")), subtitles: items(section("subtitle tracks")), chapters };
}

/** Duration, size, fps and track bitrates from a `HandBrakeCLI --scan` log. */
export function parseScanDetails(raw: string): ScanDetails {
  const t = firstTitleBody(raw);
  const counts = parseScanCounts(raw);
  const durationText = /^  \+ duration:\s*(\S+)/m.exec(t)?.[1];
  const size = /^  \+ size:\s*(\d+)x(\d+),.*?display aspect:\s*([\d.]+),?\s*([\d.]+)?\s*fps/m.exec(t);
  const audioSection = /^  \+ audio tracks:\s*\n((?:    .*\n?)*)/m.exec(t)?.[1] ?? "";
  const audioBitrates: number[] = [];
  for (const line of audioSection.split("\n")) {
    const bps = /(\d+)\s*bps/.exec(line);
    if (/^    \+ \d+, /.test(line)) audioBitrates.push(bps ? +bps[1] : 0);
  }
  const width = size ? +size[1] : undefined;
  const height = size ? +size[2] : undefined;
  const aspect = size ? +size[3] : undefined;
  const displayWidth = width && height && aspect ? Math.round(height * aspect) : width;
  return {
    ...counts,
    durationSec: parseDuration(durationText),
    width,
    height,
    displayWidth,
    fps: size && size[4] ? +size[4] : undefined,
    audioBitrates,
  };
}
