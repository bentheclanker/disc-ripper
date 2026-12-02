import type { DiscInfo, DriveInfo, JobState, MainTitlePick, MkvInfo, Settings, ToolStatus } from "./types";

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

export interface StartJobArgs {
  driveIndex: number;
  titleIndex: number;
  movieName: string;
}

export interface StartShrinkArgs {
  paths: string[];
}

export interface SpindleApi {
  info(): Promise<AppInfo>;
  detectTools(): Promise<ToolReport>;
  keepAllTracks(): Promise<{ ok: boolean; backup?: string; error?: string }>;
  browseTool(kind: "makemkv" | "handbrake"): Promise<ToolReport | null>;
  openDownload(kind: "makemkv" | "handbrake" | "nvidia"): Promise<void>;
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
  /** Resolve a dropped File to a path. Returns "" if it isn't available. */
  pathForFile(file: File): string;
  onJobState(cb: (s: JobState) => void): () => void;
  onLog(cb: (line: string) => void): () => void;
}
