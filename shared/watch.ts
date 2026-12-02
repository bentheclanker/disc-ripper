// Watch folders: shrink new, finished video files automatically, once each.
import type { EncoderId, SizePresetId } from "./types";

export const WATCH_VIDEO_EXTS = [".mkv", ".mp4", ".m4v", ".avi", ".mov", ".ts", ".m2ts", ".mts", ".wmv", ".mpg", ".mpeg", ".webm", ".vob"];

export interface WatchFolder {
  id: string;
  path: string;
  enabled: boolean;
  /** Size preset for files from this folder. */
  preset: SizePresetId;
  /** Override the encoder (else the main setting / auto-tuned one). */
  encoder?: EncoderId | null;
  /** Where shrunk files go. Null = beside the original as "<name> (smaller).mkv". */
  outputDir?: string | null;
  /** Only MKV files, or any common video file. */
  types: "mkv" | "video";
  includeSubfolders: boolean;
  /** Delete the original after a successful shrink. Off unless the user turns it on for this folder. */
  deleteOriginal: boolean;
  /** Also shrink files that were already there when the folder was added. */
  includeExisting: boolean;
}

export interface FileSnap { size: number; mtimeMs: number }

export interface Seen { size: number; mtimeMs: number; since: number }

export const DEFAULT_STABLE_MS = 30_000;

export function newWatchFolder(p: string, id: string): WatchFolder {
  return { id, path: p, enabled: true, preset: "balanced", encoder: null, outputDir: null, types: "mkv", includeSubfolders: false, deleteOriginal: false, includeExisting: false };
}

/** Skip our own outputs, temp/partial files and hidden files. */
export function isWatchCandidate(name: string, types: WatchFolder["types"]): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(".") || lower.startsWith("~")) return false;
  if (/\.(part|tmp|crdownload|partial|!qb|download)$/.test(lower)) return false;
  if (/\((smaller|original)\)(\s\(\d+\))?\.mkv$/.test(lower)) return false;
  if (/\(ai [^)]*\)(\s\(\d+\))?\.mkv$/.test(lower)) return false;
  const ext = lower.slice(lower.lastIndexOf("."));
  return types === "mkv" ? ext === ".mkv" : WATCH_VIDEO_EXTS.includes(ext);
}

export function isSkippedDir(name: string): boolean {
  return name.startsWith(".") || name.startsWith("spindle-ai-") || name.startsWith(".spindle-work") || /^\$recycle\.bin$/i.test(name) || name === "System Volume Information";
}

/**
 * A file is stable once its size and modified time haven't changed for `stableMs`
 * (and it isn't empty). Updates `seen` in place.
 */
export function updateStability(seen: Map<string, Seen>, file: string, snap: FileSnap, now: number, stableMs = DEFAULT_STABLE_MS): boolean {
  const prev = seen.get(file);
  if (!prev || prev.size !== snap.size || prev.mtimeMs !== snap.mtimeMs) {
    seen.set(file, { size: snap.size, mtimeMs: snap.mtimeMs, since: now });
    return false;
  }
  return snap.size > 0 && now - prev.since >= stableMs && now - snap.mtimeMs >= Math.min(stableMs, 10_000);
}

/** Same path + size + mtime = same file; anything else (replaced or re-written) counts as new. */
export function processedKey(file: string, snap: FileSnap): string {
  return `${file.toLowerCase()}|${snap.size}|${Math.round(snap.mtimeMs)}`;
}

export type WatchResult = "done" | "failed" | "skipped-existing" | "skipped-small";

export interface WatchLogEntry {
  key: string;
  path: string;
  folderId: string;
  at: number;
  result: WatchResult;
  output?: string;
  sourceBytes?: number;
  outputBytes?: number;
  error?: string;
}

/** Files below this aren't worth shrinking (samples, trailers, broken files). */
export const MIN_WATCH_BYTES = 50 * 1024 * 1024;

/** Keep the log bounded. Newest last. */
export function trimLog(entries: WatchLogEntry[], max = 5000): WatchLogEntry[] {
  return entries.length > max ? entries.slice(entries.length - max) : entries;
}

export interface WatchActivity {
  path: string;
  folderId: string;
  status: "waiting" | "encoding" | "done" | "failed";
  percent: number;
  eta?: string;
  output?: string;
  savedPercent?: number;
  error?: string;
  at: number;
}
