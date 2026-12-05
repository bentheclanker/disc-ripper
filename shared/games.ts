import type { MatchStatus } from "./dat";

/** Platforms, dump formats, chdman/DolphinTool argument builders, emulator lookup. */

export type GamePlatform =
  | "pc"
  | "ps1"
  | "ps2"
  | "gamecube"
  | "wii"
  | "xbox"
  | "xbox360"
  | "ps3"
  | "ps4"
  | "ps5"
  | "saturn"
  | "dreamcast"
  | "segacd"
  | "other";

export interface PlatformInfo {
  id: GamePlatform;
  label: string;
  /** Can be read from a PC optical drive in this app, with no decryption. */
  ripFromDrive: boolean;
  /** Needs a dump made on the original console (or a user-supplied already-dumped image). */
  importOnly: boolean;
  importNote?: string;
  extensions: string[];
  /** folder dumps, e.g. a PS3 game folder */
  folderHints?: string[];
  canChd: boolean;
  canRvz: boolean;
}

export const PLATFORMS: PlatformInfo[] = [
  { id: "pc", label: "PC", ripFromDrive: true, importOnly: false, extensions: [".iso", ".cue", ".bin", ".img", ".chd"], canChd: true, canRvz: false },
  { id: "ps1", label: "PlayStation", ripFromDrive: true, importOnly: false, extensions: [".cue", ".bin", ".chd", ".img", ".ccd"], canChd: true, canRvz: false },
  { id: "ps2", label: "PlayStation 2", ripFromDrive: true, importOnly: false, extensions: [".iso", ".cue", ".bin", ".chd"], canChd: true, canRvz: false },
  {
    id: "gamecube",
    label: "GameCube",
    ripFromDrive: false,
    importOnly: true,
    importNote: "GameCube discs can't be read on a regular PC drive. Dump the disc on a GameCube or Wii (for example with CleanRip) and import the ISO or GCM here.",
    extensions: [".iso", ".gcm", ".rvz", ".ciso", ".wia"],
    canChd: false,
    canRvz: true,
  },
  {
    id: "wii",
    label: "Wii",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Wii discs can't be read on a regular PC drive. Dump the disc on a Wii (for example with CleanRip) and import the ISO or RVZ here.",
    extensions: [".iso", ".rvz", ".wbfs", ".wia", ".ciso"],
    canChd: false,
    canRvz: true,
  },
  {
    id: "xbox",
    label: "Xbox",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Original Xbox discs use protection a regular PC drive can't legally bypass. Dump the disc on an Xbox and import the XISO or extracted folder here. Spindle will not decrypt it or handle keys.",
    extensions: [".iso", ".xiso"],
    canChd: false,
    canRvz: false,
  },
  {
    id: "xbox360",
    label: "Xbox 360",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Xbox 360 discs use protection a regular PC drive can't legally bypass. Dump the disc on an Xbox 360 and import the image here. Spindle will not decrypt it or handle keys.",
    extensions: [".iso", ".god"],
    canChd: false,
    canRvz: false,
  },
  {
    id: "ps3",
    label: "PlayStation 3",
    ripFromDrive: false,
    importOnly: true,
    importNote: "PS3 discs are encrypted. Dump the game on a PS3 and import the folder (with PS3_GAME) or a decrypted ISO. Spindle will not decrypt it or handle keys.",
    extensions: [".iso"],
    folderHints: ["PS3_GAME", "PARAM.SFO"],
    canChd: false,
    canRvz: false,
  },
  {
    id: "ps4",
    label: "PlayStation 4",
    ripFromDrive: false,
    importOnly: true,
    importNote: "PS4 (and newer) discs are encrypted and can't be read usefully on a regular PC drive. Import only a dump you made on your own console. Spindle will not decrypt it or handle keys.",
    extensions: [".iso"],
    canChd: false,
    canRvz: false,
  },
  {
    id: "ps5",
    label: "PlayStation 5",
    ripFromDrive: false,
    importOnly: true,
    importNote: "PS5 discs are encrypted and can't be read usefully on a regular PC drive. Import only a dump you made on your own console. Spindle will not decrypt it or handle keys.",
    extensions: [".iso"],
    canChd: false,
    canRvz: false,
  },
  {
    id: "saturn",
    label: "Sega Saturn",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Import a Saturn dump you made yourself (BIN/CUE or ISO). Spindle will not decrypt anything.",
    extensions: [".cue", ".bin", ".iso", ".chd", ".img"],
    canChd: true,
    canRvz: false,
  },
  {
    id: "dreamcast",
    label: "Sega Dreamcast",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Dreamcast GD-ROMs can't be read on a regular PC drive. Import a dump you made on a Dreamcast (GDI, or CUE/BIN).",
    extensions: [".gdi", ".cue", ".bin", ".chd", ".cdi"],
    canChd: true,
    canRvz: false,
  },
  {
    id: "segacd",
    label: "Sega CD / Mega CD",
    ripFromDrive: false,
    importOnly: true,
    importNote: "Import a Sega CD / Mega CD dump you made yourself (BIN/CUE or ISO).",
    extensions: [".cue", ".bin", ".iso", ".chd"],
    canChd: true,
    canRvz: false,
  },
  { id: "other", label: "Other", ripFromDrive: false, importOnly: true, importNote: "Import a dump you already have. Spindle will not decrypt anything or handle keys.", extensions: [".iso", ".cue", ".bin", ".chd", ".img"], canChd: true, canRvz: false },
];

export function platformById(id: string): PlatformInfo {
  return PLATFORMS.find((p) => p.id === id) || PLATFORMS[PLATFORMS.length - 1];
}

export function extOf(file: string): string {
  const base = file.split(/[/\\]/).pop() || file;
  const i = base.lastIndexOf(".");
  return i >= 0 ? base.slice(i).toLowerCase() : "";
}

/** Guess a platform from a file or folder name. Conservative; the user can override. */
export function detectPlatform(pathName: string, listing?: string[]): GamePlatform | undefined {
  const lower = pathName.replace(/\\/g, "/").toLowerCase();
  const names = (listing || []).map((s) => s.toLowerCase());
  if (names.includes("ps3_game") || names.includes("param.sfo") || /\/ps3_game\b/.test(lower)) return "ps3";
  if (/\.(rvz|wbfs)$/.test(lower)) return /wii/i.test(lower) ? "wii" : "wii";
  if (/\.gcm$/.test(lower) || /game\s*cube|gamecube|\bgc\b/.test(lower)) return "gamecube";
  if (/\.xiso$/.test(lower) || /xbox[\s_-]?360/.test(lower)) return /360/.test(lower) ? "xbox360" : "xbox";
  if (/xbox[\s_-]?360/.test(lower)) return "xbox360";
  if (/\bxbox\b/.test(lower)) return "xbox";
  if (/\bps5\b|playstation\s*5/.test(lower)) return "ps5";
  if (/\bps4\b|playstation\s*4/.test(lower)) return "ps4";
  if (/\bps3\b|playstation\s*3/.test(lower)) return "ps3";
  if (/\bps2\b|playstation\s*2/.test(lower)) return "ps2";
  if (/\bps1\b|\bpsx\b|\bpsx\b|playstation\b/.test(lower)) return "ps1";
  if (/\bwii\b/.test(lower)) return "wii";
  if (/saturn/.test(lower)) return "saturn";
  if (/dreamcast/.test(lower) || /\.(gdi|cdi)$/.test(lower)) return "dreamcast";
  if (/sega[\s_-]?cd|mega[\s_-]?cd/.test(lower)) return "segacd";
  if (/\.(cue|bin)$/.test(lower)) return "ps1";
  if (/\.iso$/.test(lower)) return undefined; // too ambiguous
  return undefined;
}

export type ImageKind = "iso" | "cue" | "bin" | "gdi" | "chd" | "rvz" | "folder" | "other";

export function imageKind(pathName: string, isDir = false): ImageKind {
  if (isDir) return "folder";
  const e = extOf(pathName);
  if (e === ".iso" || e === ".gcm" || e === ".xiso") return "iso";
  if (e === ".cue" || e === ".ccd") return "cue";
  if (e === ".gdi") return "gdi";
  if (e === ".bin" || e === ".img") return "bin";
  if (e === ".chd") return "chd";
  if (e === ".rvz" || e === ".wbfs" || e === ".wia") return "rvz";
  return "other";
}

/** chdman createcd (for CUE/BIN / CD) or createdvd (for ISO / DVD). */
export function chdmanCreateArgs(input: string, output: string, kind: "cd" | "dvd"): string[] {
  const cmd = kind === "cd" ? "createcd" : "createdvd";
  return [cmd, "-i", input, "-o", output];
}

/** An 80-minute CD holds 360,000 sectors of 2048 bytes. A bigger ISO can only be a DVD. */
export const CD_MAX_BYTES = 360_000 * 2048;

/**
 * Which chdman command fits an image: createcd for CD images, createdvd for DVD images.
 * PS1, Saturn, Mega CD and Dreamcast ISOs are always CDs. A PS2 (or PC/other) ISO is a DVD unless it is small
 * enough to fit on a CD (v0.6.1: before, every PS2 ISO was treated as a DVD). Without a size it stays "dvd".
 */
export function chdmanKindFor(platform: GamePlatform, kind: ImageKind, sizeBytes?: number, cdMaxBytes = CD_MAX_BYTES): "cd" | "dvd" | null {
  const p = platformById(platform);
  if (!p.canChd) return null;
  if (kind === "chd") return null;
  if (kind === "cue" || kind === "bin" || kind === "gdi") return "cd";
  if (kind === "iso") {
    if (platform === "ps1" || platform === "saturn" || platform === "segacd" || platform === "dreamcast") return "cd";
    return sizeBytes !== undefined && sizeBytes > 0 && sizeBytes <= cdMaxBytes ? "cd" : "dvd";
  }
  return null;
}

/** Official DolphinTool convert command for GameCube/Wii RVZ. */
export function dolphinConvertArgs(input: string, output: string): string[] {
  return ["convert", "-i", input, "-o", output, "-f", "rvz"];
}

export type EmulatorId = "duckstation" | "pcsx2" | "dolphin" | "xemu" | "xenia" | "rpcs3";

export interface EmulatorInfo {
  id: EmulatorId;
  label: string;
  platforms: GamePlatform[];
  officialUrl: string;
  exeNames: { win32: string[]; linux: string[] };
  /** Extra folders under Program Files / home, besides PATH. */
  folders: { win32: string[]; linux: string[] };
}

export const EMULATORS: EmulatorInfo[] = [
  { id: "duckstation", label: "DuckStation", platforms: ["ps1"], officialUrl: "https://www.duckstation.org/", exeNames: { win32: ["duckstation-qt-x64-ReleaseLTCG.exe", "duckstation.exe"], linux: ["duckstation-qt", "duckstation"] }, folders: { win32: ["DuckStation"], linux: [".local/share/duckstation"] } },
  { id: "pcsx2", label: "PCSX2", platforms: ["ps2"], officialUrl: "https://pcsx2.net/", exeNames: { win32: ["pcsx2-qt.exe", "pcsx2.exe"], linux: ["pcsx2-qt", "pcsx2"] }, folders: { win32: ["PCSX2", "PCSX2 v2.0"], linux: [] } },
  { id: "dolphin", label: "Dolphin", platforms: ["gamecube", "wii"], officialUrl: "https://dolphin-emu.org/download/", exeNames: { win32: ["Dolphin.exe", "DolphinTool.exe"], linux: ["dolphin-emu", "dolphin-tool"] }, folders: { win32: ["Dolphin", "Dolphin Emulator"], linux: [] } },
  { id: "xemu", label: "xemu", platforms: ["xbox"], officialUrl: "https://xemu.app/", exeNames: { win32: ["xemu.exe"], linux: ["xemu"] }, folders: { win32: ["xemu"], linux: [] } },
  { id: "xenia", label: "Xenia", platforms: ["xbox360"], officialUrl: "https://xenia.jp/", exeNames: { win32: ["xenia_canary.exe", "xenia.exe"], linux: ["xenia"] }, folders: { win32: ["Xenia", "xenia-canary"], linux: [] } },
  { id: "rpcs3", label: "RPCS3", platforms: ["ps3"], officialUrl: "https://rpcs3.net/download", exeNames: { win32: ["rpcs3.exe"], linux: ["rpcs3"] }, folders: { win32: ["RPCS3", "rpcs3"], linux: [] } },
];

export function emulatorsFor(platform: GamePlatform): EmulatorInfo[] {
  return EMULATORS.filter((e) => e.platforms.includes(platform));
}

/** Candidate absolute paths for an emulator, not including PATH (handled separately). */
export function emulatorCandidates(info: EmulatorInfo, platform: string, env: Record<string, string | undefined>, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  const names = platform === "win32" ? info.exeNames.win32 : info.exeNames.linux;
  if (platform === "win32") {
    const pf = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["ProgramW6432"], "C:\\Program Files", "C:\\Program Files (x86)"].filter(Boolean) as string[];
    const local = env["LOCALAPPDATA"];
    const join = (...p: string[]) => p.join("\\").replace(/\\+/g, "\\");
    for (const base of new Set(pf)) for (const folder of info.folders.win32) for (const exe of names) out.push(join(base, folder, exe));
    if (local) for (const folder of info.folders.win32) for (const exe of names) out.push(join(local, "Programs", folder, exe), join(local, folder, exe));
    for (const exe of names) out.push(join(home, "Downloads", exe), join(home, "AppData", "Local", info.folders.win32[0] || info.label, exe));
  } else {
    const join = (...p: string[]) => p.join("/").replace(/\/+/g, "/");
    for (const exe of names) out.push(join("/usr/bin", exe), join("/usr/local/bin", exe), join(home, ".local", "bin", exe));
  }
  return out;
}

/**
 * Build a simple CUE for a single-track raw CD dump (MODE2/2352 for PS1,
 * MODE1/2352 for a typical data CD when `mode` is 1).
 */
export function singleTrackCue(binFileName: string, mode: 1 | 2 = 2): string {
  const safe = binFileName.replace(/"/g, "");
  return `FILE "${safe}" BINARY\n  TRACK 01 MODE${mode}/2352\n    INDEX 01 00:00:00\n`;
}

/** Parse FILE and TRACK lines out of a CUE sheet, enough to find the BIN files to hash. */
export function cueBinFiles(cueText: string, cueDir = ""): string[] {
  const files: string[] = [];
  const join = (a: string, b: string) => (a ? a.replace(/[/\\]+$/, "") + "/" + b : b);
  for (const line of cueText.split(/\r?\n/)) {
    const m = /^\s*FILE\s+"([^"]+)"\s+/i.exec(line) || /^\s*FILE\s+(\S+)\s+/i.exec(line);
    if (m) files.push(join(cueDir, m[1]).replace(/\\/g, "/"));
  }
  return files;
}

export type GameJobStage = "idle" | "ripping" | "hashing" | "compressing" | "finishing" | "done" | "failed" | "cancelled";

export interface GameEntry {
  id: string;
  platform: GamePlatform;
  title: string;
  year?: number;
  overview?: string;
  path: string;
  extraPaths?: string[];
  posterPath?: string;
  sizeBytes: number;
  crc32?: string;
  md5?: string;
  sha1?: string;
  datMatch?: { datName?: string; gameName?: string; status: MatchStatus; summary: string };
  addedAt: number;
  source: "rip" | "import";
  /** v0.6: Redump verification label (verified / unknown / bad). */
  verify?: import("./redump").VerifyLabel;
  /** v0.6: playlist for this game's disc set. */
  m3uPath?: string;
  /** v0.6: per-game profile (resolution, widescreen, controller, achievements). */
  profile?: import("./gameProfile").GameProfile;
  /** v0.6: playtime from launch to exit, in seconds. */
  playSeconds?: number;
  lastPlayedAt?: number;
  playSessions?: number;
  /** v0.6: CHD made from this image by "Compress to CHD". */
  chdPath?: string;
}

