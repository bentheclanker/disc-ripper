// "Compress folder": convert every CD/DVD image in a folder to CHD, one at a time (v0.6.1). Shared types and
// pure helpers; the work is in electron/folderCompress.ts.
import type { GamePlatform } from "./games";
import type { ScanMode } from "./zeroscan";

export type FolderItemStatus = "queued" | "scanning" | "compressing" | "verifying" | "done" | "skipped" | "failed" | "cancelled";

export interface FolderItem {
  id: number;
  /** The image to convert (.cue, .gdi or .iso). */
  path: string;
  /** Path relative to the chosen folder, for display. */
  rel: string;
  platform: GamePlatform;
  /** createcd for CD images, createdvd for DVD images. */
  kind: "cd" | "dvd" | null;
  /** Total size of the image's data files (all tracks). */
  sizeBytes: number;
  status: FolderItemStatus;
  /** Progress inside the current stage, 0–100. */
  percent: number;
  stageLabel?: string;
  /** Share of empty sectors found by the scan (0–100), and whether only a sample was read. */
  zeroPercent?: number;
  sampled?: boolean;
  estSavedPercent?: number;
  chdPath?: string;
  chdBytes?: number;
  savedBytes?: number;
  deleted?: string[];
  /** Why it was skipped or failed, or a note on what happened. */
  message?: string;
}

export interface FolderOptions {
  recursive: boolean;
  /** "auto" reads the platform from folder and file names. */
  platform: GamePlatform | "auto";
  /** Skip an image when the estimated saving is below this percent. */
  thresholdPercent: number;
  /** Convert everything, whatever the estimate says. */
  tryEverything: boolean;
  scanMode: ScanMode;
  /** Delete the original image files after the CHD has been verified. Never on by default. */
  deleteOriginals: boolean;
}

export const DEFAULT_FOLDER_OPTIONS: FolderOptions = { recursive: false, platform: "auto", thresholdPercent: 5, tryEverything: false, scanMode: "quick", deleteOriginals: false };

export type FolderPhase = "idle" | "listing" | "ready" | "running" | "finished";

export interface FolderSummary {
  converted: number;
  skipped: number;
  failed: number;
  cancelled: number;
  /** Original and CHD sizes of the converted images. */
  originalBytes: number;
  chdBytes: number;
  /** originalBytes − chdBytes. */
  savedBytes: number;
  /** Bytes actually freed because originals were deleted. */
  freedBytes: number;
}

export interface FolderState {
  phase: FolderPhase;
  folder?: string;
  options: FolderOptions;
  items: FolderItem[];
  /** Index of the item being worked on, or -1. */
  current: number;
  message: string;
  summary?: FolderSummary;
  startedAt?: number;
  cancelRequested?: boolean;
}

export function emptyFolderState(): FolderState {
  return { phase: "idle", options: { ...DEFAULT_FOLDER_OPTIONS }, items: [], current: -1, message: "" };
}

export function summariseFolder(items: FolderItem[]): FolderSummary {
  const s: FolderSummary = { converted: 0, skipped: 0, failed: 0, cancelled: 0, originalBytes: 0, chdBytes: 0, savedBytes: 0, freedBytes: 0 };
  for (const i of items) {
    if (i.status === "done") {
      s.converted++;
      s.originalBytes += i.sizeBytes;
      s.chdBytes += i.chdBytes ?? 0;
      if (i.deleted?.length) s.freedBytes += Math.max(0, i.sizeBytes - (i.chdBytes ?? 0));
    } else if (i.status === "skipped") s.skipped++;
    else if (i.status === "failed") s.failed++;
    else if (i.status === "cancelled" || i.status === "queued") s.cancelled++;
  }
  s.savedBytes = s.originalBytes - s.chdBytes;
  return s;
}

export function summaryLines(s: FolderSummary, fmt: (n: number) => string): string[] {
  return [
    `${s.converted} converted, ${s.skipped} skipped, ${s.failed} failed${s.cancelled ? `, ${s.cancelled} not done (cancelled)` : ""}.`,
    `Space saved: ${fmt(s.savedBytes)} (${fmt(s.originalBytes)} → ${fmt(s.chdBytes)}).${s.freedBytes ? ` Originals deleted, so ${fmt(s.freedBytes)} is actually freed.` : s.converted ? " Originals were kept, so nothing is freed until you delete them." : ""}`,
  ];
}

/** Folders Spindle never looks into. */
export function skipDirName(name: string): boolean {
  return /^\$recycle\.bin$|^system volume information$|^\./i.test(name);
}
