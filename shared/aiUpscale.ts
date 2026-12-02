/**
 * "Upscale to a new file" planning: ffprobe parsing, the ffmpeg /
 * realesrgan-ncnn-vulkan argument lists, estimates and progress (pure, unit-tested).
 *
 * Pipeline per ~20 s chunk of frames (keeps temp space small):
 *   ffmpeg decode the chunk to PNG (accurate seek) → Real-ESRGAN
 *   → ffmpeg encode → delete frames. Then concat the encoded segments and
 *   mux with every audio, subtitle, attachment and chapter from the source.
 */

export interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  nb_frames?: string;
  field_order?: string;
  bit_rate?: string;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}

export interface ProbeJson {
  streams?: ProbeStream[];
  format?: { duration?: string; bit_rate?: string; size?: string; format_name?: string };
  chapters?: unknown[];
}

export interface SourceInfo {
  durationSec: number;
  width: number;
  height: number;
  sarNum: number;
  sarDen: number;
  fpsExpr: string;
  fps: number;
  frames: number;
  interlaced: boolean;
  videoCodec: string;
  audio: { index: number; codec: string; bitRate?: number; language?: string }[];
  subtitles: { index: number; codec: string; language?: string }[];
  attachments: number;
  chapters: number;
  sizeBytes?: number;
}

function ratio(s: string | undefined): [number, number] | null {
  if (!s) return null;
  const m = /^(\d+)[:/](\d+)$/.exec(s.trim());
  if (!m) return null;
  const a = parseInt(m[1], 10);
  const b = parseInt(m[2], 10);
  return a > 0 && b > 0 ? [a, b] : null;
}

export function parseProbe(j: ProbeJson): SourceInfo {
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v || !v.width || !v.height) throw new Error("No video stream was found in that file.");
  const durationSec = parseFloat(j.format?.duration ?? "0") || 0;
  const fr = ratio(v.avg_frame_rate) ?? ratio(v.r_frame_rate) ?? [25, 1];
  const fps = fr[0] / fr[1];
  const sar = ratio(v.sample_aspect_ratio) ?? [1, 1];
  const nb = parseInt(v.nb_frames ?? "", 10);
  const frames = nb > 0 ? nb : Math.max(1, Math.round(durationSec * fps));
  const fo = (v.field_order ?? "").toLowerCase();
  return {
    durationSec,
    width: v.width,
    height: v.height,
    sarNum: sar[0],
    sarDen: sar[1],
    fpsExpr: `${fr[0]}/${fr[1]}`,
    fps,
    frames,
    interlaced: ["tt", "bb", "tb", "bt"].includes(fo),
    videoCodec: v.codec_name ?? "",
    audio: streams.filter((s) => s.codec_type === "audio").map((s) => ({ index: s.index, codec: s.codec_name ?? "", bitRate: s.bit_rate ? parseInt(s.bit_rate, 10) : undefined, language: s.tags?.language })),
    subtitles: streams.filter((s) => s.codec_type === "subtitle").map((s) => ({ index: s.index, codec: s.codec_name ?? "", language: s.tags?.language })),
    attachments: streams.filter((s) => s.codec_type === "attachment").length,
    chapters: j.chapters?.length ?? 0,
    sizeBytes: j.format?.size ? parseInt(j.format.size, 10) : undefined,
  };
}

export function probeArgs(input: string): string[] {
  return ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", input];
}

export type AiModel = "realesr-animevideov3" | "realesrgan-x4plus" | "realesrgan-x4plus-anime";
export type AiTarget = "native" | "1080p" | "2160p";
/**
 * Encoders in the bundled FFmpeg. Spindle ships BtbN's LGPL build: the GPL build statically links
 * libdvdread/libdvdnav with libdvdcss, which Spindle must not bundle, so x264/x265 are not available.
 */
export type AiEncoder = "hevc_nvenc" | "av1_nvenc" | "h264_nvenc" | "libsvtav1";

export const AI_ENCODERS: { id: AiEncoder; label: string }[] = [
  { id: "hevc_nvenc", label: "H.265, NVIDIA NVENC (fast)" },
  { id: "av1_nvenc", label: "AV1, NVIDIA NVENC (RTX 40/50)" },
  { id: "h264_nvenc", label: "H.264, NVIDIA NVENC" },
  { id: "libsvtav1", label: "AV1, SVT-AV1 CPU (any PC, smaller)" },
];

/** SVT-AV1 CRF runs 0–63; the slider uses the NVENC/x265-style CQ scale, so shift it. */
export function svtCrf(quality: number): number {
  return Math.max(0, Math.min(63, Math.round(quality + 10)));
}

export const AI_MODELS: { id: AiModel; label: string; scales: number[]; note: string }[] = [
  { id: "realesr-animevideov3", label: "Real-ESRGAN Anime Video v3 (fast)", scales: [2, 3, 4], note: "Made for animation and cartoons. The fastest model." },
  { id: "realesrgan-x4plus", label: "Real-ESRGAN x4plus (general)", scales: [4], note: "General model for live action. Slow; best on a strong GPU." },
  { id: "realesrgan-x4plus-anime", label: "Real-ESRGAN x4plus anime (stills quality)", scales: [4], note: "Sharpest on animation, much slower than Anime Video v3." },
];

export interface AiOptions {
  model: AiModel;
  scale: number;
  target: AiTarget;
  encoder: AiEncoder;
  /** CRF / CQ. Lower is better quality and bigger. */
  quality: number;
  deinterlace: "auto" | "on" | "off";
  segmentSec?: number;
  gpuId?: number;
  tileSize?: number;
}

export const DEFAULT_AI: AiOptions = { model: "realesr-animevideov3", scale: 2, target: "1080p", encoder: "libsvtav1", quality: 20, deinterlace: "auto", segmentSec: 20 };

export interface AiPlan {
  /** Size Real-ESRGAN writes. */
  upW: number;
  upH: number;
  /** Final encoded size. */
  outW: number;
  outH: number;
  /** Final pixels are square (true when a target height is applied). */
  squarePixels: boolean;
  sar: string;
  deinterlace: boolean;
  scale: number;
  videoFilter: string;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export function validScale(model: AiModel, scale: number): number {
  const m = AI_MODELS.find((x) => x.id === model)!;
  return m.scales.includes(scale) ? scale : m.scales[0];
}

export function planUpscale(src: SourceInfo, o: AiOptions): AiPlan {
  const scale = validScale(o.model, o.scale);
  const upW = src.width * scale;
  const upH = src.height * scale;
  const deinterlace = o.deinterlace === "on" || (o.deinterlace === "auto" && src.interlaced);
  let outW = upW;
  let outH = upH;
  let square = false;
  if (o.target !== "native") {
    const targetH = o.target === "1080p" ? 1080 : 2160;
    const dar = (src.width * (src.sarNum / src.sarDen)) / src.height;
    outH = targetH;
    outW = even(outH * dar);
    square = true;
  }
  const sar = square ? "1" : `${src.sarNum}/${src.sarDen}`;
  const filters: string[] = [];
  if (outW !== upW || outH !== upH) filters.push(`scale=${outW}:${outH}:flags=lanczos`);
  filters.push(`setsar=${sar}`, "format=yuv420p");
  return { upW, upH, outW, outH, squarePixels: square, sar, deinterlace, scale, videoFilter: filters.join(",") };
}

const FRAME_PATTERN = "%08d.png";

export interface Segment { index: number; startFrame: number; frames: number; ss: number }

/**
 * Split the film into chunks of whole frames. Each chunk is decoded straight
 * from the source with an accurate input seek, so no frames are lost at the
 * joins (stream-copy cutting would drop open-GOP B-frames on DVDs).
 */
export function segmentRanges(totalFrames: number, fps: number, segmentSec = 20): Segment[] {
  const per = Math.max(1, Math.round(segmentSec * fps));
  const out: Segment[] = [];
  for (let start = 0, i = 0; start < totalFrames; start += per, i++) {
    // half a frame early so the wanted frame is never dropped by rounding
    const ss = Math.max(0, (start - 0.5) / fps);
    out.push({ index: i, startFrame: start, frames: Math.min(per, totalFrames - start), ss: Math.round(ss * 1e6) / 1e6 });
  }
  return out;
}

export function extractArgs(source: string, framesDir: string, seg: Segment, plan: Pick<AiPlan, "deinterlace">, last = false): string[] {
  const a = ["-hide_banner", "-v", "error", "-y"];
  if (seg.ss > 0) a.push("-ss", seg.ss.toFixed(6));
  a.push("-i", source, "-map", "0:v:0", "-an", "-sn", "-dn");
  if (plan.deinterlace) a.push("-vf", "bwdif=mode=send_frame");
  // The last chunk runs to the end so a short frame-count guess never cuts the film.
  if (!last) a.push("-frames:v", String(seg.frames));
  a.push("-fps_mode", "passthrough", "-start_number", "1", `${framesDir}/${FRAME_PATTERN}`);
  return a;
}

export function realesrganArgs(framesDir: string, upDir: string, modelsDir: string, o: AiOptions): string[] {
  const scale = validScale(o.model, o.scale);
  const a = ["-i", framesDir, "-o", upDir, "-n", o.model, "-s", String(scale), "-f", "png", "-m", modelsDir];
  if (o.gpuId !== undefined) a.push("-g", String(o.gpuId));
  if (o.tileSize) a.push("-t", String(o.tileSize));
  a.push("-j", "1:2:2");
  return a;
}

export function encoderArgs(o: AiOptions): string[] {
  switch (o.encoder) {
    case "hevc_nvenc":
    case "av1_nvenc":
    case "h264_nvenc": return ["-c:v", o.encoder, "-preset", "p5", "-rc", "vbr", "-cq", String(o.quality), "-b:v", "0", "-pix_fmt", "yuv420p"];
    case "libsvtav1":
    default: return ["-c:v", "libsvtav1", "-preset", "6", "-crf", String(svtCrf(o.quality)), "-pix_fmt", "yuv420p"];
  }
}

export function encodeArgs(upDir: string, fpsExpr: string, outSegment: string, plan: AiPlan, o: AiOptions): string[] {
  return ["-hide_banner", "-v", "error", "-y", "-framerate", fpsExpr, "-start_number", "1", "-i", `${upDir}/${FRAME_PATTERN}`, "-vf", plan.videoFilter, ...encoderArgs(o), "-an", "-sn", outSegment];
}

/** ffmpeg concat-demuxer list. Paths are quoted the way the demuxer expects. */
export function concatList(files: string[]): string {
  return files.map((f) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

export function concatArgs(listFile: string, out: string): string[] {
  return ["-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", out];
}

/** Audio codecs Matroska can't carry by stream copy are re-encoded losslessly to FLAC. */
const AUDIO_NEEDS_FLAC = new Set(["pcm_dvd", "pcm_bluray"]);
/** MP4 text subtitles become SRT in MKV. */
const SUB_TO_SRT = new Set(["mov_text"]);

export function muxArgs(video: string, source: string, out: string, src: SourceInfo, title?: string): string[] {
  const a = ["-hide_banner", "-v", "error", "-y", "-i", video, "-i", source, "-map", "0:v:0", "-map", "1:a?", "-map", "1:s?", "-map", "1:t?", "-map_metadata", "1", "-map_chapters", "1", "-c", "copy"];
  src.audio.forEach((s, i) => {
    if (AUDIO_NEEDS_FLAC.has(s.codec)) a.push(`-c:a:${i}`, "flac");
  });
  src.subtitles.forEach((s, i) => {
    if (SUB_TO_SRT.has(s.codec)) a.push(`-c:s:${i}`, "srt");
  });
  if (title) a.push("-metadata", `title=${title}`);
  a.push("-disposition:v:0", "default", out);
  return a;
}

export function outputName(sourceBase: string, plan: AiPlan): string {
  const stem = sourceBase.replace(/\.[^.]+$/, "");
  const tag = plan.squarePixels ? `${plan.outH}p` : `${plan.scale}x`;
  return `${stem} (AI ${tag}).mkv`;
}

export interface AiEstimate {
  frames: number;
  seconds: number;
  bytes: number;
  tempBytes: number;
  note: string;
}

/**
 * Throughput of Real-ESRGAN ncnn-vulkan in output megapixels per second on a
 * mid-range desktop GPU (RTX 3060 class). Rough; refined live from the real rate.
 */
export const MODEL_MPX_PER_SEC: Record<AiModel, number> = {
  "realesr-animevideov3": 40,
  "realesrgan-x4plus": 6,
  "realesrgan-x4plus-anime": 6,
};

/** HEVC/H.264 bits per pixel per frame at the given CRF / CQ (rough). */
export function bitsPerPixel(encoder: AiEncoder, quality: number): number {
  const base = encoder === "h264_nvenc" ? 0.09 : encoder === "hevc_nvenc" ? 0.055 : 0.045;
  return base * Math.pow(2, (20 - quality) / 6);
}

export function estimateAi(src: SourceInfo, o: AiOptions, gpuFactor = 1): AiEstimate {
  const plan = planUpscale(src, o);
  const frames = src.frames;
  const upMpx = (plan.upW * plan.upH) / 1e6;
  const perFrame = upMpx / (MODEL_MPX_PER_SEC[o.model] * gpuFactor);
  const encodePerFrame = o.encoder.endsWith("nvenc") ? 0.004 : ((plan.outW * plan.outH) / 1e6) * 0.02;
  const extractPerFrame = 0.004 + upMpx * 0.004;
  const seconds = Math.round(frames * (perFrame + encodePerFrame + extractPerFrame) + 10);
  const videoBytes = (bitsPerPixel(o.encoder, o.quality) * plan.outW * plan.outH * src.fps * src.durationSec) / 8;
  const audioBytes = src.audio.reduce((t, a) => t + ((a.bitRate ?? 448000) * src.durationSec) / 8, 0);
  const bytes = Math.round(videoBytes + audioBytes);
  const segFrames = Math.ceil((o.segmentSec ?? 20) * src.fps) + Math.ceil(src.fps * 10);
  const pngIn = src.width * src.height * 3 * 0.6;
  const pngUp = plan.upW * plan.upH * 3 * 0.5;
  const tempBytes = Math.round(segFrames * (pngIn + pngUp) + videoBytes * 2.1);
  return { frames, seconds, bytes, tempBytes, note: "Rough guess for an RTX 3060-class GPU; the ETA updates from the real speed once it starts." };
}

export interface AiProgress {
  percent: number;
  etaSec?: number;
  fps?: number;
}

/** Upscaling is ~95 % of the work; the final concat + mux is the rest. */
export function aiProgress(doneFrames: number, totalFrames: number, elapsedMs: number, muxFraction = 0): AiProgress {
  const f = totalFrames > 0 ? Math.min(1, doneFrames / totalFrames) : 0;
  const percent = Math.min(100, Math.round((f * 95 + muxFraction * 5) * 10) / 10);
  if (doneFrames < 3 || elapsedMs < 2000) return { percent };
  const fps = doneFrames / (elapsedMs / 1000);
  const left = Math.max(0, totalFrames - doneFrames);
  return { percent, fps: Math.round(fps * 100) / 100, etaSec: Math.round(left / fps + 5) };
}

export function formatEta(sec?: number): string {
  if (sec === undefined || !isFinite(sec)) return "working out…";
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
