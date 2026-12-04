// Save and save-state syncing to a user-chosen folder (OneDrive, Dropbox, NAS…). Each version is kept;
// conflicts between PCs are detected from the last content each file had in common.
import type { EmulatorId } from "./games";

export type SaveKind = "save" | "state";

export interface SaveRoot {
  emulator: EmulatorId;
  kind: SaveKind;
  /** Folder on this PC. */
  dir: string;
}

export interface SyncVersion {
  id: string;
  /** Relative path inside the sync folder. */
  file: string;
  sha1: string;
  size: number;
  /** When the save was last written on the PC it came from. */
  mtime: number;
  device: string;
  deviceName: string;
  addedAt: number;
}

export interface SyncItem {
  key: string;
  action: "push" | "pull" | "conflict" | "restore-deleted";
  reason: string;
  localPath?: string;
  remoteVersion?: string;
}

export interface SyncReport {
  at: number;
  pushed: number;
  pulled: number;
  unchanged: number;
  conflicts: SyncItem[];
  notes: string[];
  syncDir: string;
}

export interface SyncManifest {
  version: 1;
  devices: Record<string, { name: string; lastSync: number }>;
  files: Record<string, { versions: SyncVersion[] }>;
}

export function emptyManifest(): SyncManifest {
  return { version: 1, devices: {}, files: {} };
}

export type SyncAction =
  | { action: "none" }
  | { action: "push"; reason: string }
  | { action: "pull"; reason: string }
  | { action: "adopt" }
  | { action: "conflict"; reason: string };

/**
 * Decide what to do with one save.
 * - local/remote: content hashes now (undefined = missing)
 * - base: hash both sides had after the last sync of this file on this PC
 */
export function decideSync(local: string | undefined, remote: string | undefined, base: string | undefined): SyncAction {
  if (local === undefined && remote === undefined) return { action: "none" };
  if (local !== undefined && remote === undefined) return { action: "push", reason: "Only on this PC" };
  if (local === undefined && remote !== undefined) return { action: "pull", reason: "Only in the sync folder" };
  if (local === remote) return base === local ? { action: "none" } : { action: "adopt" };
  const localChanged = local !== base;
  const remoteChanged = remote !== base;
  if (localChanged && !remoteChanged) return { action: "push", reason: "Changed on this PC since the last sync" };
  if (!localChanged && remoteChanged) return { action: "pull", reason: "Changed on another PC since the last sync" };
  return { action: "conflict", reason: base ? "Changed on this PC and on another PC since the last sync" : "Different on this PC and in the sync folder, and they were never synced before" };
}

/** Key for one save file in the manifest: emulator/kind/relative path (forward slashes). */
export function syncKey(emulator: EmulatorId, kind: SaveKind, rel: string): string {
  return `${emulator}/${kind}/${rel.replace(/\\/g, "/").replace(/^\/+/, "")}`;
}

/** Where a version is stored in the sync folder. */
export function versionPath(key: string, device: string, stamp: string): string {
  const parts = key.split("/");
  const name = parts.pop() || "save";
  return ["versions", ...parts, ...pathOf(name).slice(0, -1), `${stamp}-${device}-${name}`].join("/");
}

function pathOf(p: string): string[] {
  return p.split("/");
}

export function stampFor(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** Keep the newest `keep` versions of a file. */
export function pruneVersions(versions: SyncVersion[], keep: number): { keep: SyncVersion[]; drop: SyncVersion[] } {
  const sorted = [...versions].sort((a, b) => b.addedAt - a.addedAt);
  return { keep: sorted.slice(0, Math.max(1, keep)), drop: sorted.slice(Math.max(1, keep)) };
}

export function formatPlaytime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return s ? `${s} s` : "Not played yet";
}

/** The newest version that isn't the local file's content, newest first. */
export function otherVersions(versions: SyncVersion[], localHash?: string): SyncVersion[] {
  const newestFirst = [...versions].sort((a, b) => b.addedAt - a.addedAt);
  const newest = newestFirst[0];
  // If the newest version is this PC's own content, the other side is the newest different one.
  if (newest && newest.sha1 === localHash) return newestFirst.filter((v) => v.sha1 !== localHash);
  return newestFirst;
}
