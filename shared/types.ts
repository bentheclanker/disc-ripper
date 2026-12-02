export type StreamKind = "video" | "audio" | "subtitle" | "other";

export interface StreamInfo {
  index: number;
  kind: StreamKind;
  codec?: string;
  codecId?: string;
  langCode?: string;
  langName?: string;
  channels?: number;
  description?: string;
  resolution?: string;
  aspect?: string;
  frameRate?: string;
}

export interface TitleInfo {
  index: number;
  name?: string;
  sourceTitleId?: string;
  durationText: string;
  durationSec: number;
  chapters: number;
  sizeText?: string;
  sizeBytes?: number;
  segmentCount?: number;
  segmentMap?: string;
  outputFile?: string;
  angle?: string;
  streams: StreamInfo[];
}

export interface DriveInfo {
  index: number;
  state: "empty" | "open" | "inserted" | "loading" | "unknown";
  driveName: string;
  discName: string;
  device: string;
  isDvd?: boolean;
  isBluray?: boolean;
}

export interface RobotMessage {
  code: number;
  text: string;
  params: string[];
}

export interface DiscInfo {
  discType?: string;
  name?: string;
  volumeName?: string;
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

export type SizePresetId = "small" | "balanced" | "high" | "custom";
export type EncoderId = "nvenc_h265" | "nvenc_h264" | "nvenc_av1" | "x265";
export type AudioMode = "copy" | "aac" | "opus";

export interface EncodeOptions {
  encoder: EncoderId;
  quality: number;
  /** When set, use average bitrate aimed at this total file size instead of constant quality. */
  targetSizeBytes?: number;
  /** Needed to turn a target size into a video bitrate. */
  durationSec?: number;
  audioMode: AudioMode;
  /** Number of audio tracks, used to budget bitrate and estimate size. */
  audioTracks?: number;
  /** Known audio bitrates in bits/s (one per track) when copying. */
  audioBitrates?: number[];
  /** Apply comb detect / decomb (typical for a DVD rip). */
  deinterlace?: boolean;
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
  ejectWhenDone: boolean;
  minLengthSec: number;
  acknowledgedNotice: boolean;
  /** Shrink the movie after ripping from the disc. On by default. */
  shrinkAfterRip: boolean;
  /** Keep the lossless MakeMKV file as well as the shrunk one. */
  keepLossless: boolean;
  sizePreset: SizePresetId;
  encoder: EncoderId;
  quality: number;
  /** Target size in GB for the Custom preset. Empty/undefined = use the quality slider. */
  targetSizeGb?: number | null;
  audioMode: AudioMode;
  /** Where shrunk MKVs are saved. Empty/undefined = beside the original. */
  shrinkOutputDir?: string | null;
  /** Permanently delete the source MKV after a successful shrink. Off by default. */
  deleteOriginal: boolean;
}

export type JobKind = "rip" | "shrink";
export type JobStage = "idle" | "ripping" | "encoding" | "finishing" | "done" | "failed" | "cancelled";
export type QueueStatus = "waiting" | "encoding" | "done" | "failed" | "cancelled";

export interface QueueItemState {
  path: string;
  name: string;
  status: QueueStatus;
  sourceBytes: number;
  outputBytes?: number;
  outputPath?: string;
  savedPercent?: number;
  error?: string;
}

export interface JobState {
  stage: JobStage;
  kind?: JobKind;
  title?: number;
  movieName?: string;
  currentFile?: string;
  percent: number;
  stagePercent: number;
  stageLabel: string;
  fps?: number;
  eta?: string;
  outputs: string[];
  error?: string;
  warnings: string[];
  startedAt?: number;
  sourceBytes?: number;
  outputBytes?: number;
  savedPercent?: number;
  queueIndex?: number;
  queueTotal?: number;
  queue?: QueueItemState[];
}

export interface MkvInfo {
  path: string;
  name: string;
  sizeBytes: number;
  durationSec?: number;
  width?: number;
  height?: number;
  displayWidth?: number;
  fps?: number;
  audioTracks?: number;
  subtitleTracks?: number;
  chapters?: number;
  audioBitrates?: number[];
  error?: string;
}
