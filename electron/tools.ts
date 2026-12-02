import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseHandbrakeVersion, parseNvencEncoders } from "../shared/handbrake";
import type { ToolStatus } from "../shared/types";
import { runCollect } from "./run";

export const MAKEMKV_DOWNLOAD_URL = "https://www.makemkv.com/download/";
export const HANDBRAKE_DOWNLOAD_URL = "https://handbrake.fr/downloads2.php";
export const NVIDIA_DRIVER_URL = "https://www.nvidia.com/Download/index.aspx";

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

export async function detectTools(overrides: { makemkvPath?: string; handbrakePath?: string }): Promise<ToolStatus> {
  const status: ToolStatus = {
    makemkv: { found: false },
    handbrake: { found: false, nvencEncoders: [] },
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
  const hb = findHandbrake(overrides.handbrakePath);
  if (hb) {
    status.handbrake = { found: true, path: hb, nvencEncoders: [] };
    const help = await runCollect(hb, ["--help"], 15000);
    status.handbrake.nvencEncoders = parseNvencEncoders(help.stdout + help.stderr);
    const ver = await runCollect(hb, ["--version"], 15000);
    status.handbrake.version = parseHandbrakeVersion(ver.stdout + ver.stderr);
  }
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
