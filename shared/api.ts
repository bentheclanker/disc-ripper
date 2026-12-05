import type { BatchOptions, BatchState } from "./batch";
import type { FolderOptions, FolderState } from "./folderChd";
import type { DiscChoice, DiscPromptInfo } from "./background";
import type { HwDetect, HwTune } from "./hwtune";
import type { WatchActivity, WatchFolder, WatchLogEntry } from "./watch";
import type { SecretId } from "./secrets";
import type { EmulatorId, GameEntry, GamePlatform } from "./games";
import type { GameHit } from "./gameMeta";
import type { MovieDetails, MovieHit } from "./movieMeta";
import type { DiscInfo, DriveInfo, JobState, MainTitlePick, MkvInfo, Settings, ToolStatus } from "./types";
import type { AiOptions, SourceInfo } from "./aiUpscale";
import type { RtxAssessment } from "./player/rtx";
export interface GameJobState {
  stage: string;
  percent: number;
  stageLabel: string;
  title?: string;
  outputs: string[];
  error?: string;
  warnings: string[];
  startedAt?: number;
  entry?: import("./games").GameEntry;
}


export interface AppInfo {
  version: string;
  demo: boolean;
  demoScenario?: string;
  platform: string;
  settingsFile: string;
}

export interface ToolReport {
  tools: ToolStatus;
  trackRule: { keepsAll: boolean; rule?: string; file: string };
}

export interface DiscRead {
  disc: DiscInfo;
  pick: MainTitlePick;
}

export interface MovieMetaPayload {
  movieTitle?: string;
  movieYear?: number;
  posterFile?: string;
  posterUrl?: string;
  usePlexLayout?: boolean;
}

export interface StartJobArgs extends MovieMetaPayload {
  driveIndex: number;
  titleIndex: number;
  movieName: string;
}

export interface StartShrinkArgs {
  paths: string[];
  movies?: Record<string, MovieMetaPayload>;
}

export interface SecretStatus {
  available: boolean;
  keys: Record<SecretId, boolean>;
}

export interface GameStartArgs {
  platform: GamePlatform;
  name: string;
  source: string;
  mode: "rip-iso" | "rip-raw" | "import";
  inPlace?: boolean;
  compressToChd?: boolean;
  convertRvz?: boolean;
  year?: number;
  overview?: string;
  posterFile?: string;
  posterUrl?: string;
}

export interface OpticalDrive {
  id: string;
  letter?: string;
  path: string;
  name: string;
  media?: string;
}

export interface EmulatorStatus {
  id: EmulatorId;
  label: string;
  officialUrl: string;
  found: boolean;
  path?: string;
}

export type BrowseKind = "makemkv" | "freemkv" | "handbrake" | "chdman" | "dolphinTool" | EmulatorId;
export type DownloadKind = "makemkv" | "freemkv" | "handbrake" | "nvidia" | "dolphin" | "tmdb" | "igdb" | "screenscraper" | "retroachievements" | "mame" | EmulatorId;

export interface UserVlcInfo { found: boolean; dir?: string; hasDvdcss: boolean; is64bit?: boolean; note: string }

export interface PlayerSetup {
  available: boolean;
  origin?: "bundled" | "user" | "system";
  version?: string;
  error?: string;
  userVlc: UserVlcInfo;
  rtx: RtxAssessment;
  demo?: boolean;
}

export interface PlayResult {
  ok: boolean;
  error?: string;
  note?: string;
  title?: string;
  path?: string;
  mode?: "file" | "vobs" | "dvd";
  /** A protected disc that needs the user's own VLC (with libdvdcss). */
  needsUserVlc?: boolean;
}

export interface PlayDisc { letter?: string; path: string; name: string; hasVideo: boolean }

export interface VsrSource { ok: boolean; url?: string; reason?: string; note?: string }

export interface LibraryMovie {
  path: string;
  file: string;
  title: string;
  year?: number;
  sizeBytes: number;
  modified: number;
  poster?: string;
  upscaled?: boolean;
}

export interface AiToolsStatus { ok: boolean; ffmpeg?: string; realesrgan?: string; error?: string }

export interface AiJobView {
  stage: "idle" | "probing" | "upscaling" | "muxing" | "done" | "failed" | "cancelled";
  percent: number;
  source?: string;
  output?: string;
  framesDone: number;
  framesTotal: number;
  chunk?: number;
  chunks?: number;
  etaSec?: number;
  fps?: number;
  error?: string;
  startedAt?: number;
  log: string[];
}

export interface SpindleApi {
  info(): Promise<AppInfo>;
  detectTools(): Promise<ToolReport>;
  keepAllTracks(): Promise<{ ok: boolean; backup?: string; error?: string }>;
  browseTool(kind: BrowseKind): Promise<ToolReport | null>;
  openDownload(kind: DownloadKind): Promise<void>;
  listDrives(): Promise<{ drives: DriveInfo[]; error?: string }>;
  readDisc(driveIndex: number): Promise<DiscRead & { error?: string }>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  chooseFolder(): Promise<string | null>;
  pickMkvs(): Promise<string[] | null>;
  scanMkv(path: string): Promise<MkvInfo>;
  startJob(args: StartJobArgs): Promise<{ ok: boolean; error?: string }>;
  startShrink(args: StartShrinkArgs): Promise<{ ok: boolean; error?: string }>;
  cancelJob(): Promise<void>;
  reveal(path: string): Promise<void>;
  eject(driveIndex: number): Promise<boolean>;
  pathForFile(file: File): string;
  onJobState(cb: (s: JobState) => void): () => void;
  onLog(cb: (line: string) => void): () => void;
  secretStatus(): Promise<SecretStatus>;
  setSecret(id: SecretId, value: string): Promise<{ ok: boolean; error?: string }>;
  searchMovies(query: string, year?: number, durationSec?: number): Promise<{ hits: MovieHit[]; error?: string }>;
  loadMovie(id: number, durationSec?: number): Promise<{ movie?: MovieDetails; posterFile?: string; error?: string }>;
  listGames(): Promise<GameEntry[]>;
  removeGame(id: string): Promise<boolean>;
  updateGame(id: string, patch: Partial<GameEntry>): Promise<GameEntry | null>;
  importDat(): Promise<{ ok: boolean; name?: string; version?: string; games?: number; error?: string }>;
  listDats(): Promise<{ name: string; version?: string; games: number; file: string }[]>;
  searchGameMeta(query: string, platform?: GamePlatform): Promise<{ hits: GameHit[]; error?: string }>;
  listOpticalDrives(): Promise<{ drives: OpticalDrive[]; error?: string }>;
  pickGameFiles(): Promise<string[] | null>;
  startGameJob(args: GameStartArgs): Promise<{ ok: boolean; error?: string }>;
  cancelGameJob(): Promise<void>;
  listEmulators(): Promise<EmulatorStatus[]>;
  launchGame(id: string, emulatorId?: EmulatorId, upscale?: import("./emuUpscale").EmuUpscaleOverride): Promise<{ ok: boolean; error?: string }>;
  upscalePlan(id: string, emulatorId: EmulatorId, upscale?: import("./emuUpscale").EmuUpscaleOverride): Promise<{ ok: boolean; error?: string; plan?: import("./emuUpscale").EmuUpscalePlan }>;
  onGameJobState(cb: (s: GameJobState) => void): () => void;
  // v0.6 game features
  verifyGame(id: string): Promise<{ ok: boolean; label?: import("./redump").VerifyLabel; summary?: string; error?: string }>;
  verifyAllGames(): Promise<Record<string, { label: string; summary: string }>>;
  redumpSystems(): Promise<import("./redump").RedumpSystem[]>;
  downloadDat(code: string): Promise<{ ok: boolean; name?: string; version?: string; games?: number; error?: string }>;
  openRedumpDownloads(): Promise<void>;
  compressGameToChd(id: string, deleteOriginal: boolean): Promise<{ ok: boolean; chdPath?: string; verified?: boolean; deleted?: string[]; message?: string; error?: string }>;
  discSets(): Promise<import("./discset").DiscSet[]>;
  createM3u(key: string): Promise<{ ok: boolean; file?: string; content?: string; error?: string }>;
  searchMetaV6(source: "igdb" | "screenscraper", query: string, platform?: GamePlatform): Promise<{ ok: boolean; hits?: GameHit[]; error?: string }>;
  applyMeta(id: string, hit: GameHit): Promise<{ ok: boolean; entry?: GameEntry; error?: string }>;
  gamePosterData(file: string): Promise<string | null>;
  setGameProfile(id: string, profile: import("./gameProfile").GameProfile | null): Promise<GameEntry | null>;
  launchPlanV6(id: string, emulatorId: EmulatorId, upscale?: import("./emuUpscale").EmuUpscaleOverride, profile?: import("./gameProfile").GameProfile): Promise<{ ok: boolean; error?: string; plan?: import("./emuUpscale").EmuUpscalePlan; extra?: { kv: import("./gameProfile").SettingKV[]; cli: string[]; notes: string[] }; launchPath?: string; m3u?: boolean }>;
  launchGameV6(id: string, emulatorId?: EmulatorId, upscale?: import("./emuUpscale").EmuUpscaleOverride, profile?: import("./gameProfile").GameProfile): Promise<{ ok: boolean; error?: string }>;
  playtimeRecords(): Promise<{ gameId: string; emulator: EmulatorId; startedAt: number; endedAt: number; seconds: number }[]>;
  syncNow(): Promise<{ ok: boolean; error?: string; report?: import("./savesync").SyncReport }>;
  syncConflicts(): Promise<import("./savesync").SyncItem[]>;
  resolveConflict(key: string, choice: "local" | "remote"): Promise<{ ok: boolean; error?: string }>;
  detectSaveRoots(): Promise<import("./savesync").SaveRoot[]>;
  chooseSyncDir(): Promise<string | null>;
  chooseSaveRoot(): Promise<string | null>;
  raCheck(): Promise<{ ok: boolean; error?: string; profile?: import("./retroachievements").RaProfile }>;
  steamInfo(): Promise<{ steamDir?: string; users: { id: string; shortcutsFile: string; shortcuts: number }[]; running: boolean }>;
  steamExport(userId: string, gameIds: string[], emulatorId?: EmulatorId): Promise<{ ok: boolean; error?: string; backup?: string; results?: { gameId: string; appName: string; appid: number; updated: boolean; art: string[] }[] }>;
  chooseSteam(): Promise<string | null>;
  onHubProgress(cb: (p: { id: string; stage: string; label: string }) => void): () => void;
  playerSetup(): Promise<PlayerSetup>;
  playerConnect(): Promise<{ ok: boolean; error?: string; origin?: string; version?: string }>;
  playerOpenFile(): Promise<PlayResult | null>;
  playerPlay(path: string, startMs?: number): Promise<PlayResult>;
  playerDiscs(): Promise<{ discs: PlayDisc[]; error?: string }>;
  playerPlayDisc(path: string, useUserVlc?: boolean): Promise<PlayResult>;
  playerPickDiscFolder(): Promise<string | null>;
  playerStop(): Promise<void>;
  playerVsrSource(path: string): Promise<VsrSource>;
  onPlayerExit(cb: (why: string) => void): () => void;
  listLibrary(): Promise<LibraryMovie[]>;
  aiTools(): Promise<AiToolsStatus>;
  aiProbe(path: string): Promise<{ ok: boolean; source?: SourceInfo; error?: string }>;
  aiStart(path: string, options: AiOptions): Promise<{ ok: boolean; error?: string }>;
  aiCancel(): Promise<void>;
  onAiState(cb: (s: AiJobView) => void): () => void;
  // v0.5
  hardware(refresh?: boolean): Promise<HardwareInfo>;
  applyHardware(): Promise<Settings>;
  watchState(): Promise<WatchInfo>;
  addWatchFolder(): Promise<Settings | null>;
  updateWatchFolder(id: string, patch: Partial<WatchFolder>): Promise<Settings>;
  removeWatchFolder(id: string): Promise<Settings>;
  chooseWatchOutput(id: string): Promise<Settings>;
  watchScanNow(): Promise<WatchInfo>;
  onWatchState(cb: (s: WatchInfo) => void): () => void;
  // v0.6.1 Compress folder
  folderPick(): Promise<string | null>;
  folderScan(folder: string, options?: Partial<FolderOptions>): Promise<FolderState>;
  folderState(): Promise<FolderState>;
  folderRun(options?: Partial<FolderOptions>): Promise<{ ok: boolean; error?: string }>;
  folderCancel(): Promise<void>;
  folderReset(): Promise<void>;
  onFolderState(cb: (s: FolderState) => void): () => void;
  batchState(): Promise<BatchState>;
  batchStart(o: BatchOptions): Promise<{ ok: boolean; error?: string }>;
  batchStop(): Promise<void>;
  batchReset(): Promise<void>;
  onBatchState(cb: (s: BatchState) => void): () => void;
  discPrompt(): Promise<DiscPromptInfo | null>;
  chooseDisc(choice: DiscChoice): Promise<void>;
  onDiscPrompt(cb: (p: DiscPromptInfo | null) => void): () => void;
  onOpenDisc(cb: (letter: string) => void): () => void;
  hideToTray(): Promise<void>;
}

export interface HardwareInfo { detect: HwDetect; tune: HwTune; source: string; settings: Settings }

export interface WatchInfo { folders: WatchFolder[]; activity: WatchActivity[]; log: WatchLogEntry[]; enabled: boolean }

