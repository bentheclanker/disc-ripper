import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseHandbrakeVersion, parseNvencEncoders } from "../shared/handbrake";
import type { EmulatorInfo } from "../shared/games";
import { emulatorCandidates } from "../shared/games";
import type { ToolStatus } from "../shared/types";
import { compareVersions, FREEMKV_TESTED_VERSION, parseFreemkvVersion } from "../shared/freemkv";
import { runCollect } from "./run";

export const MAKEMKV_DOWNLOAD_URL = "https://www.makemkv.com/download/";
export const HANDBRAKE_DOWNLOAD_URL = "https://handbrake.fr/downloads2.php";
export const NVIDIA_DRIVER_URL = "https://www.nvidia.com/Download/index.aspx";
export const DOLPHIN_DOWNLOAD_URL = "https://dolphin-emu.org/download/";
export const TMDB_API_URL = "https://www.themoviedb.org/settings/api";
export const IGDB_DEV_URL = "https://dev.twitch.tv/console";
export const SCREENSCRAPER_URL = "https://www.screenscraper.fr/";

type Env = Record<string, string | undefined>;

/** Places to look for makemkvcon, in order. Pure so it can be unit tested. */
export function makemkvCandidates(platform: string, env: Env, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (platform === "win32") {
    const pf = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["ProgramW6432"], "C:\\Program Files", "C:\\Program Files (x86)"].filter(Boolean) as string[];
    for (const base of new Set(pf)) for (const exe of ["makemkvcon64.exe", "makemkvcon.exe"]) out.push(path.win32.join(base, "MakeMKV", exe));
  } else {
    out.push("/usr/bin/makemkvcon", "/usr/local/bin/makemkvcon", "/opt/makemkv/bin/makemkvcon", path.posix.join(home, "bin", "makemkvcon"));
  }
  return out;
}

/** Places to look for HandBrakeCLI. */
export function handbrakeCandidates(platform: string, env: Env, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (platform === "win32") {
    const pf = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["ProgramW6432"], "C:\\Program Files", "C:\\Program Files (x86)"].filter(Boolean) as string[];
    for (const base of new Set(pf)) {
      out.push(path.win32.join(base, "HandBrake", "HandBrakeCLI.exe"), path.win32.join(base, "HandBrakeCLI", "HandBrakeCLI.exe"));
    }
    if (env["LOCALAPPDATA"]) out.push(path.win32.join(env["LOCALAPPDATA"], "Programs", "HandBrakeCLI", "HandBrakeCLI.exe"));
    out.push(path.win32.join(home, "Downloads", "HandBrakeCLI.exe"));
  } else {
    out.push("/usr/bin/HandBrakeCLI", "/usr/local/bin/HandBrakeCLI", "/usr/bin/handbrakecli");
  }
  return out;
}

/** Directories on PATH, joined with an exe name. */
export function pathCandidates(platform: string, envPath: string | undefined, names: string[]): string[] {
  const sep = platform === "win32" ? ";" : ":";
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const out: string[] = [];
  for (const dir of (envPath || "").split(sep).filter(Boolean)) for (const n of names) out.push(join(dir.replace(/^"|"$/g, ""), n));
  return out;
}

function firstExisting(list: string[]): string | undefined {
  for (const p of list) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* next */
    }
  }
  return undefined;
}

export function findMakemkv(override?: string): string | undefined {
  const names = process.platform === "win32" ? ["makemkvcon64.exe", "makemkvcon.exe"] : ["makemkvcon"];
  return firstExisting([
    ...makemkvCandidates(process.platform, process.env, os.homedir(), override),
    ...pathCandidates(process.platform, process.env.PATH || process.env.Path, names),
  ]);
}

export function findHandbrake(override?: string): string | undefined {
  const names = process.platform === "win32" ? ["HandBrakeCLI.exe"] : ["HandBrakeCLI"];
  return firstExisting([
    ...handbrakeCandidates(process.platform, process.env, os.homedir(), override),
    ...pathCandidates(process.platform, process.env.PATH || process.env.Path, names),
  ]);
}

/** freemkv is user-installed only (never bundled or downloaded by Spindle). */
export function freemkvCandidates(platform: string, env: Env, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (platform === "win32") {
    const pf = [env["ProgramFiles"], env["ProgramW6432"], "C:\\Program Files"].filter(Boolean) as string[];
    for (const base of new Set(pf)) out.push(path.win32.join(base, "freemkv", "freemkv.exe"));
    if (env["LOCALAPPDATA"]) out.push(path.win32.join(env["LOCALAPPDATA"], "Programs", "freemkv", "freemkv.exe"), path.win32.join(env["LOCALAPPDATA"], "freemkv", "freemkv.exe"));
  } else {
    out.push("/usr/local/bin/freemkv", "/usr/bin/freemkv", path.posix.join(home, ".cargo", "bin", "freemkv"), path.posix.join(home, ".local", "bin", "freemkv"));
  }
  return out;
}

/**
 * On Windows freemkv ships two images: freemkv.exe is the desktop app (it opens a window, and with piped output it
 * never exits), freemkv.com is the same program as a console build. Spindle must run the .com when it is there.
 */
export function preferConsoleBuild(file: string | undefined, exists: (p: string) => boolean = (p) => fs.existsSync(p)): string | undefined {
  if (!file || !/freemkv\.exe$/i.test(file)) return file;
  const com = file.replace(/\.exe$/i, ".com");
  return exists(com) ? com : file;
}

export function findFreemkv(override?: string): string | undefined {
  return preferConsoleBuild(findFreemkvRaw(override));
}

function findFreemkvRaw(override?: string): string | undefined {
  if (override) return firstExisting([override]);
  const names = process.platform === "win32" ? ["freemkv.exe", "freemkv-cli-x86_64-windows.exe"] : ["freemkv"];
  return firstExisting([
    ...pathCandidates(process.platform, process.env.PATH || process.env.Path, names),
    ...freemkvCandidates(process.platform, process.env, os.homedir()),
  ]);
}

/** Folder that holds a bundled tool in a packaged app or a source checkout. */
export function bundledResourceDir(kind: "handbrake" | "chdman", opts: { isPackaged: boolean; resourcesPath: string; appRoot: string }): string {
  return opts.isPackaged ? path.join(opts.resourcesPath, kind) : path.join(opts.appRoot, "vendor", kind);
}

export function bundledExe(
  kind: "handbrake" | "chdman",
  opts: { isPackaged: boolean; resourcesPath: string; appRoot: string; platform?: string },
): string {
  const win = (opts.platform ?? process.platform) === "win32";
  const exe = kind === "handbrake" ? (win ? "HandBrakeCLI.exe" : "HandBrakeCLI") : win ? "chdman.exe" : "chdman";
  return path.join(bundledResourceDir(kind, opts), exe);
}

export function resolveTool(opts: { override?: string; bundled?: string; preferBundled?: boolean; system?: string }): { path?: string; source?: "bundled" | "system" | "custom" } {
  if (opts.override && firstExisting([opts.override])) return { path: opts.override, source: "custom" };
  if (opts.preferBundled !== false && opts.bundled && firstExisting([opts.bundled])) return { path: opts.bundled, source: "bundled" };
  if (opts.system) return { path: opts.system, source: "system" };
  if (opts.bundled && firstExisting([opts.bundled])) return { path: opts.bundled, source: "bundled" };
  return {};
}

/** Places to look for DolphinTool (never bundled). */
export function dolphinToolCandidates(platform: string, env: Env, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (platform === "win32") {
    const pf = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["ProgramW6432"], "C:\\Program Files", "C:\\Program Files (x86)"].filter(Boolean) as string[];
    for (const base of new Set(pf)) {
      out.push(path.win32.join(base, "Dolphin", "DolphinTool.exe"), path.win32.join(base, "Dolphin-x64", "DolphinTool.exe"));
    }
    if (env["LOCALAPPDATA"]) out.push(path.win32.join(env["LOCALAPPDATA"], "Programs", "Dolphin", "DolphinTool.exe"));
    out.push(path.win32.join(home, "AppData", "Roaming", "Dolphin Emulator", "DolphinTool.exe"));
  } else {
    out.push("/usr/bin/dolphin-tool", "/usr/local/bin/dolphin-tool", path.posix.join(home, "Applications", "Dolphin", "dolphin-tool"));
  }
  return out;
}

export function findChdman(bundled?: string): string | undefined {
  const names = process.platform === "win32" ? ["chdman.exe"] : ["chdman"];
  return firstExisting([
    ...(bundled ? [bundled] : []),
    ...pathCandidates(process.platform, process.env.PATH || process.env.Path, names),
  ]);
}

export function findDolphinTool(override?: string): string | undefined {
  const names = process.platform === "win32" ? ["DolphinTool.exe", "dolphin-tool.exe"] : ["dolphin-tool", "DolphinTool"];
  return firstExisting([
    ...dolphinToolCandidates(process.platform, process.env, os.homedir(), override),
    ...pathCandidates(process.platform, process.env.PATH || process.env.Path, names),
  ]);
}

async function detectGpu(): Promise<{ name?: string; nvidia: boolean }> {
  const smi = await runCollect("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], 8000);
  const name = smi.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (name) return { name, nvidia: true };
  if (process.platform === "win32") {
    const r = await runCollect(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '|'"],
      12000,
    );
    const names = r.stdout.trim().split("|").map((s) => s.trim()).filter(Boolean);
    const nv = names.find((n) => /nvidia|geforce|rtx|gtx/i.test(n));
    return { name: nv || names[0], nvidia: Boolean(nv) };
  }
  return { nvidia: false };
}

export async function detectTools(overrides: {
  makemkvPath?: string;
  handbrakePath?: string;
  useBundledHandbrake?: boolean;
  bundledHandbrake?: string;
  bundledChdman?: string;
  dolphinToolPath?: string;
  freemkvPath?: string;
  chdmanPath?: string;
}): Promise<ToolStatus> {
  const status: ToolStatus = {
    makemkv: { found: false },
    handbrake: { found: false, nvencEncoders: [] },
    chdman: { found: false },
    dolphinTool: { found: false },
    gpu: { nvidia: false },
    platform: process.platform,
  };
  const mk = findMakemkv(overrides.makemkvPath);
  if (mk) {
    status.makemkv = { found: true, path: mk };
    // `makemkvcon` with no args prints "MakeMKV vX.Y.Z ..." in its usage banner.
    const r = await runCollect(mk, [], 10000);
    const v = /MakeMKV v([\d.]+)/.exec(r.stdout + r.stderr);
    if (v) status.makemkv.version = v[1];
  }
  const fm = findFreemkv(overrides.freemkvPath);
  status.freemkv = { found: false };
  if (fm) {
    status.freemkv = { found: true, path: fm };
    const r = await runCollect(fm, ["--version"], 10000);
    const v = parseFreemkvVersion(r.stdout + r.stderr);
    if (v) {
      status.freemkv.version = v;
      status.freemkv.untested = compareVersions(v, FREEMKV_TESTED_VERSION) !== 0;
    } else {
      status.freemkv.problem = "This program didn't report a freemkv version. Check it is the freemkv CLI.";
    }
  } else if (overrides.freemkvPath) {
    status.freemkv.problem = "The freemkv path you chose no longer exists.";
  }
  const sysHb = findHandbrake();
  const hb = resolveTool({
    override: overrides.handbrakePath,
    bundled: overrides.bundledHandbrake,
    preferBundled: overrides.useBundledHandbrake !== false,
    system: sysHb,
  });
  if (hb.path) {
    status.handbrake = { found: true, path: hb.path, nvencEncoders: [], source: hb.source };
    const help = await runCollect(hb.path, ["--help"], 15000);
    status.handbrake.nvencEncoders = parseNvencEncoders(help.stdout + help.stderr);
    const ver = await runCollect(hb.path, ["--version"], 15000);
    status.handbrake.version = parseHandbrakeVersion(ver.stdout + ver.stderr);
  }
  const chd = resolveTool({ override: overrides.chdmanPath, bundled: overrides.bundledChdman, preferBundled: true, system: findChdman() });
  if (chd.path) {
    status.chdman = { found: true, path: chd.path, source: chd.source };
    const ver = await runCollect(chd.path, [], 8000);
    const m = /(?:chdman|MAME).*?v?(\d[\d.]+)/i.exec(ver.stdout + ver.stderr) || /(\d+\.\d+)/.exec(ver.stdout + ver.stderr);
    if (m) status.chdman.version = m[1];
  }
  const dol = findDolphinTool(overrides.dolphinToolPath);
  if (dol) status.dolphinTool = { found: true, path: dol };
  status.gpu = await detectGpu();
  return status;
}

/* ---------- MakeMKV settings.conf ---------- */

export function makemkvSettingsPath(): string {
  return path.join(os.homedir(), ".MakeMKV", "settings.conf");
}

export function readMakemkvSettings(file = makemkvSettingsPath()): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Back up then write settings.conf. Returns the backup path (if there was a file). */
export function writeMakemkvSettings(next: string, file = makemkvSettingsPath()): string | undefined {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (fs.existsSync(file)) {
    backup = `${file}.spindle-backup`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  }
  fs.writeFileSync(file, next, "utf8");
  return backup;
}


export function findExisting(list: string[]): string | undefined {
  return firstExisting(list);
}

export function findEmulator(info: EmulatorInfo, override?: string): string | undefined {
  return firstExisting(emulatorCandidates(info, process.platform, process.env, os.homedir(), override));
}
