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
  /** Encoder speed preset (from hardware auto-tuning or the user). Undefined = derived from quality. */
  speed?: "slow" | "medium" | "fast";
}

export type ToolSource = "bundled" | "system" | "custom";

export type RipEngine = "makemkv" | "freemkv";

export interface ToolStatus {
  makemkv: { found: boolean; path?: string; version?: string; problem?: string };
  /** freemkv is never bundled or downloaded; this is the user's own install, if any. */
  freemkv?: { found: boolean; path?: string; version?: string; problem?: string; untested?: boolean };
  handbrake: { found: boolean; path?: string; version?: string; nvencEncoders: string[]; problem?: string; source?: ToolSource };
  chdman: { found: boolean; path?: string; version?: string; source?: ToolSource };
  dolphinTool: { found: boolean; path?: string };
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
  /** Prefer the HandBrakeCLI shipped with Spindle. On by default. */
  useBundledHandbrake: boolean;
  /** Look up title, year, overview and poster (needs a TMDb key). Off by default. */
  movieDetails: boolean;
  /** When movie details are applied, name the output Title (Year)/Title (Year).mkv. On with movie details. */
  plexFolders: boolean;
  /** Folder for ripped and imported games. */
  gamesDir: string;
  /** After a CD/DVD rip, compress to CHD with the bundled chdman. On by default. */
  compressToChd: boolean;
  /** User-chosen paths for emulators and DolphinTool, keyed by id. */
  emulatorPaths: Record<string, string>;
  /** Upscaling choice per emulator for launches (auto from the GPU, custom or off). */
  emuUpscale: Record<string, import("./emuUpscale").EmuUpscaleOverride>;
  /** Which installed program reads the disc. Both are user-installed; neither is bundled. */
  ripEngine: RipEngine;
  freemkvPath?: string;
  /** v0.6.1: disc reading timeouts in seconds (see shared/driveWait.ts for defaults and limits). */
  /** Compress folder (v0.6.1): skip images whose estimated saving is below this percent. */
  folderThresholdPct?: number;
  folderTryEverything?: boolean;
  folderRecursive?: boolean;
  folderFullScan?: boolean;
  driveListTimeoutSec?: number;
  discScanTimeoutSec?: number;
  driveReadyWaitSec?: number;
  /** Pick encoder, preset, parallel jobs and Real-ESRGAN tile size from the hardware. */
  hwAuto: boolean;
  encoderSpeed: "auto" | "slow" | "medium" | "fast";
  parallelJobs: number;
  /** Real-ESRGAN tile size, 0 = automatic. */
  esrganTile: number;
  watchEnabled: boolean;
  watchFolders: import("./watch").WatchFolder[];
  /** Seconds a file must stay unchanged before it counts as finished. */
  watchStableSec: number;
  /** Closing the window keeps Spindle in the tray. */
  closeToTray: boolean;
  /** Start with Windows, minimised to the tray. */
  startWithWindows: boolean;
  /** When a disc goes in while Spindle is in the background, ask what to do. */
  discPrompt: boolean;
  notifications: boolean;
  batchPattern: string;
  batchUnsure: "rip-best" | "skip";
  /** v0.6: use a chdman the user installed instead of the bundled one. */
  chdmanPath?: string;
  /** v0.6: delete the original image after a CHD made from it passes verification. Off by default. */
  chdDeleteOriginal: boolean;
  /** v0.6: RetroAchievements mode passed to emulators that accept it per launch. */
  raEnabled: boolean;
  raHardcore: boolean;
  raUser?: string;
  /** v0.6: folder for save and save-state backups (OneDrive, Dropbox, NAS…). */
  saveSyncDir?: string;
  /** v0.6: versions kept per save file. */
  saveSyncKeep: number;
  /** v0.6: a name for this PC in the sync folder. */
  deviceName?: string;
  /** v0.6: folders holding saves / save states, per emulator. */
  saveRoots: import("./savesync").SaveRoot[];
  /** v0.6: Steam folder (auto-detected if empty). */
  steamPath?: string;
}

export type JobKind = "rip" | "shrink" | "game";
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
  /** The engine reports bytes but no total, so the bar can't show a percentage. */
  indeterminate?: boolean;
  engine?: RipEngine;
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
  /** Optional TMDb pick used when saving as Title (Year)/Title (Year).mkv. */
  movieTitle?: string;
  movieYear?: number;
  posterFile?: string;
  usePlexLayout?: boolean;
}
