export type StreamKind = "video" | "audio" | "subtitle" | "other";

export interface StreamInfo {
  index: number;
  kind: StreamKind;
  codec?: string; // short codec name, e.g. "DD", "Mpeg2"
  codecId?: string; // e.g. "A_AC3"
  langCode?: string;
  langName?: string;
  channels?: number;
  description?: string; // e.g. "Surround 5.1"
  resolution?: string;
  aspect?: string;
  frameRate?: string;
}

export interface TitleInfo {
  index: number; // makemkv title index (used for `mkv disc:N <index>`)
  name?: string;
  sourceTitleId?: string; // TINFO 24, the DVD's own title number
  durationText: string;
  durationSec: number;
  chapters: number;
  sizeText?: string;
  sizeBytes?: number;
  segmentCount?: number;
  segmentMap?: string; // TINFO 26, e.g. "1-25" or "3,1,2"
  outputFile?: string; // TINFO 27
  angle?: string; // TINFO 15
  streams: StreamInfo[];
}

export interface DriveInfo {
  index: number; // makemkv drive index (disc:N)
  state: "empty" | "open" | "inserted" | "loading" | "unknown";
  driveName: string;
  discName: string;
  device: string; // "E:" on Windows, "/dev/sr0" on Linux
  isDvd?: boolean;
  isBluray?: boolean;
}

export interface RobotMessage {
  code: number;
  text: string;
  params: string[];
}

export interface DiscInfo {
  discType?: string; // "DVD disc"
  name?: string; // CINFO 2
  volumeName?: string; // CINFO 32
  langName?: string;
  titles: TitleInfo[];
  messages: RobotMessage[];
  problems: string[];
}

export type Confidence = "high" | "medium" | "low";

export interface TitleScore {
  index: number;
  score: number;
  reasons: string[];
  candidate: boolean;
}

export interface MainTitlePick {
  index: number | null;
  confidence: Confidence;
  summary: string;
  scores: TitleScore[];
}

export type EncodePresetId = "none" | "nvenc_h265_quality" | "nvenc_h265_fast" | "nvenc_h264" | "nvenc_av1" | "x265_cpu";

export interface EncodePreset {
  id: EncodePresetId;
  label: string;
  detail: string;
  encoder?: string;
  quality?: number;
  speed?: string;
  needsNvenc?: boolean;
}

export interface ToolStatus {
  makemkv: { found: boolean; path?: string; version?: string; problem?: string };
  handbrake: { found: boolean; path?: string; version?: string; nvencEncoders: string[]; problem?: string };
  gpu: { name?: string; nvidia: boolean };
  platform: string;
}

export interface Settings {
  outputDir: string;
  makemkvPath?: string;
  handbrakePath?: string;
  preset: EncodePresetId;
  keepLossless: boolean;
  ejectWhenDone: boolean;
  minLengthSec: number;
  acknowledgedNotice: boolean;
}

export type JobStage = "idle" | "ripping" | "encoding" | "finishing" | "done" | "failed" | "cancelled";

export interface JobState {
  stage: JobStage;
  title?: number;
  movieName?: string;
  percent: number; // overall 0-100
  stagePercent: number; // 0-100
  stageLabel: string;
  fps?: number;
  eta?: string;
  outputs: string[];
  error?: string;
  warnings: string[];
  startedAt?: number;
}
