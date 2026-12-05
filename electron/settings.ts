import * as fs from "node:fs";
import * as path from "node:path";
import { sizePresetById } from "../shared/size";
import type { AudioMode, EncoderId, Settings, SizePresetId } from "../shared/types";

export function defaultSettings(videosDir: string): Settings {
  return {
    outputDir: path.join(videosDir, "Spindle"),
    ejectWhenDone: true,
    minLengthSec: 300,
    acknowledgedNotice: false,
    shrinkAfterRip: true,
    keepLossless: false,
    sizePreset: "balanced",
    encoder: "nvenc_h265",
    quality: sizePresetById("balanced").quality,
    targetSizeGb: null,
    audioMode: "copy",
    shrinkOutputDir: null,
    deleteOriginal: false,
    useBundledHandbrake: true,
    movieDetails: false,
    plexFolders: true,
    gamesDir: path.join(videosDir, "Spindle", "Games"),
    compressToChd: true,
    emulatorPaths: {},
    emuUpscale: {},
    ripEngine: "makemkv",
    hwAuto: true,
    encoderSpeed: "auto",
    parallelJobs: 1,
    esrganTile: 0,
    watchEnabled: true,
    watchFolders: [],
    watchStableSec: 30,
    closeToTray: true,
    startWithWindows: true,
    discPrompt: true,
    notifications: true,
    batchPattern: "{disc}",
    batchUnsure: "rip-best",
    chdDeleteOriginal: false,
    raEnabled: false,
    raHardcore: false,
    saveSyncKeep: 10,
    saveRoots: [],
  };
}

const OLD_PRESET: Record<string, { shrinkAfterRip: boolean; sizePreset?: SizePresetId; encoder?: EncoderId; quality?: number }> = {
  none: { shrinkAfterRip: false },
  nvenc_h265_quality: { shrinkAfterRip: true, sizePreset: "high", encoder: "nvenc_h265", quality: 20 },
  nvenc_h265_fast: { shrinkAfterRip: true, sizePreset: "small", encoder: "nvenc_h265", quality: 24 },
  nvenc_h264: { shrinkAfterRip: true, sizePreset: "balanced", encoder: "nvenc_h264", quality: 21 },
  nvenc_av1: { shrinkAfterRip: true, sizePreset: "small", encoder: "nvenc_av1", quality: 30 },
  x265_cpu: { shrinkAfterRip: true, sizePreset: "high", encoder: "x265", quality: 20 },
};

/** Fold a v0.1 settings.json (which used `preset`) into the v0.2 shape. Exported for tests. */
export function migrateSettings(raw: Record<string, unknown>, defaults: Settings): Settings {
  const merged: Settings = { ...defaults, ...(raw as Partial<Settings>) };
  if (raw.preset && raw.shrinkAfterRip === undefined) {
    const mapped = OLD_PRESET[String(raw.preset)] || { shrinkAfterRip: true };
    Object.assign(merged, mapped);
  }
  if (merged.sizePreset !== "custom") {
    if (!raw.quality) merged.quality = sizePresetById(merged.sizePreset).quality;
    merged.targetSizeGb = null;
  }
  if (!(["small", "balanced", "high", "custom"] as SizePresetId[]).includes(merged.sizePreset)) merged.sizePreset = "balanced";
  if (!(["nvenc_h265", "nvenc_h264", "nvenc_av1", "x265"] as EncoderId[]).includes(merged.encoder)) merged.encoder = "nvenc_h265";
  if (!(["copy", "aac", "opus"] as AudioMode[]).includes(merged.audioMode)) merged.audioMode = "copy";
  if (typeof merged.quality !== "number" || merged.quality < 16 || merged.quality > 36) merged.quality = 24;
  if (merged.ripEngine !== "freemkv") merged.ripEngine = "makemkv";
  if (!["auto", "slow", "medium", "fast"].includes(merged.encoderSpeed)) merged.encoderSpeed = "auto";
  merged.parallelJobs = Math.max(1, Math.min(4, Math.round(Number(merged.parallelJobs) || 1)));
  merged.esrganTile = Math.max(0, Math.min(1024, Math.round(Number(merged.esrganTile) || 0)));
  merged.watchStableSec = Math.max(5, Math.min(3600, Math.round(Number(merged.watchStableSec) || 30)));
  if (!Array.isArray(merged.watchFolders)) merged.watchFolders = [];
  merged.watchFolders = merged.watchFolders.filter((w) => w && typeof w.path === "string" && typeof w.id === "string").map((w) => ({ ...w, deleteOriginal: w.deleteOriginal === true }));
  if (merged.folderThresholdPct !== undefined) merged.folderThresholdPct = Math.max(0, Math.min(100, Number(merged.folderThresholdPct) || 0));
  if (merged.batchUnsure !== "skip") merged.batchUnsure = "rip-best";
  if (typeof merged.batchPattern !== "string" || !merged.batchPattern.trim()) merged.batchPattern = "{disc}";
  return merged;
}

export const SETTINGS_KEYS: (keyof Settings)[] = [
  "outputDir", "ejectWhenDone", "minLengthSec", "acknowledgedNotice",
  "shrinkAfterRip", "keepLossless", "sizePreset", "encoder", "quality",
  "targetSizeGb", "audioMode", "shrinkOutputDir", "deleteOriginal",
  "useBundledHandbrake", "movieDetails", "plexFolders", "gamesDir", "compressToChd", "emulatorPaths", "emuUpscale",
  "ripEngine", "freemkvPath", "driveListTimeoutSec", "discScanTimeoutSec", "driveReadyWaitSec", "folderThresholdPct", "folderTryEverything", "folderRecursive", "folderFullScan", "hwAuto", "encoderSpeed", "parallelJobs", "esrganTile",
  "watchEnabled", "watchFolders", "watchStableSec", "closeToTray", "startWithWindows", "discPrompt", "notifications",
  "batchPattern", "batchUnsure",
  "chdmanPath", "chdDeleteOriginal", "raEnabled", "raHardcore", "raUser", "saveSyncDir", "saveSyncKeep", "deviceName", "saveRoots", "steamPath",
];

export class SettingsStore {
  private data: Settings;
  constructor(private file: string, defaults: Settings) {
    this.data = { ...defaults };
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      this.data = migrateSettings(raw, defaults);
    } catch {
      /* first run or unreadable: defaults */
    }
  }
  get(): Settings {
    return { ...this.data };
  }
  set(patch: Partial<Settings>): Settings {
    this.data = { ...this.data, ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}
