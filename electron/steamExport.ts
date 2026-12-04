// Export games as non-Steam shortcuts: find Steam's userdata folders, back up shortcuts.vdf, add entries, copy grid art.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addOrUpdateShortcut, gridArtNames, listShortcuts, parseBinaryVdf, writeBinaryVdf } from "../shared/steam";

export interface SteamUser {
  id: string;
  configDir: string;
  shortcutsFile: string;
  gridDir: string;
  shortcuts: number;
}

export function steamCandidates(platform: string, env: Record<string, string | undefined>, home: string, override?: string): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (platform === "win32") {
    for (const base of [env["ProgramFiles(x86)"], env["ProgramFiles"], "C:\\Program Files (x86)", "C:\\Program Files"]) if (base) out.push(path.win32.join(base, "Steam"));
  } else {
    out.push(path.posix.join(home, ".steam", "steam"), path.posix.join(home, ".local", "share", "Steam"), path.posix.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"));
  }
  return [...new Set(out)];
}

export function findSteamUsers(steamDir?: string): { steamDir?: string; users: SteamUser[] } {
  const dir = steamCandidates(process.platform, process.env, os.homedir(), steamDir).find((d) => fs.existsSync(path.join(d, "userdata")));
  if (!dir) return { users: [] };
  const users: SteamUser[] = [];
  for (const id of fs.readdirSync(path.join(dir, "userdata"))) {
    if (!/^\d+$/.test(id) || id === "0") continue;
    const configDir = path.join(dir, "userdata", id, "config");
    const shortcutsFile = path.join(configDir, "shortcuts.vdf");
    let shortcuts = 0;
    try { shortcuts = listShortcuts(parseBinaryVdf(fs.readFileSync(shortcutsFile))).length; } catch { /* unreadable */ }
    users.push({ id, configDir, shortcutsFile, gridDir: path.join(configDir, "grid"), shortcuts });
  }
  return { steamDir: dir, users };
}

export async function steamRunning(): Promise<boolean> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile("tasklist", ["/FI", "IMAGENAME eq steam.exe", "/NH"], { windowsHide: true }, (err, out) => resolve(!err && /steam\.exe/i.test(out)));
    } else {
      execFile("pgrep", ["-x", "steam"], {}, (err, out) => resolve(!err && out.trim().length > 0));
    }
  });
}

export interface SteamExportItem {
  gameId: string;
  appName: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  /** Local cover image (portrait) and optional wide image. */
  coverPath?: string;
}

export interface SteamExportResult {
  gameId: string;
  appName: string;
  appid: number;
  updated: boolean;
  art: string[];
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** Back up shortcuts.vdf (and nothing else) and add/update the shortcuts. */
export function exportToSteam(user: SteamUser, items: SteamExportItem[]): { backup?: string; results: SteamExportResult[] } {
  fs.mkdirSync(user.configDir, { recursive: true });
  let backup: string | undefined;
  const existed = fs.existsSync(user.shortcutsFile);
  if (existed) {
    backup = `${user.shortcutsFile}.spindle-backup-${stamp()}`;
    fs.copyFileSync(user.shortcutsFile, backup);
  }
  const root = parseBinaryVdf(existed ? fs.readFileSync(user.shortcutsFile) : Buffer.alloc(0));
  const results: SteamExportResult[] = [];
  for (const it of items) {
    const r = addOrUpdateShortcut(root, { appName: it.appName, exe: it.exe, startDir: it.startDir, launchOptions: it.launchOptions, tags: ["Spindle"] });
    const art: string[] = [];
    if (it.coverPath && fs.existsSync(it.coverPath)) {
      fs.mkdirSync(user.gridDir, { recursive: true });
      const ext = path.extname(it.coverPath).toLowerCase() === ".jpg" || path.extname(it.coverPath).toLowerCase() === ".jpeg" ? "jpg" : "png";
      const names = gridArtNames(r.appid);
      const portrait = names.portrait.find((n) => n.endsWith(`.${ext}`))!;
      const dest = path.join(user.gridDir, portrait);
      // Don't replace artwork the user set in Steam themselves.
      if (!names.portrait.some((n) => fs.existsSync(path.join(user.gridDir, n)))) {
        fs.copyFileSync(it.coverPath, dest);
        art.push(dest);
      }
    }
    results.push({ gameId: it.gameId, appName: it.appName, appid: r.appid, updated: r.updated, art });
  }
  const tmp = `${user.shortcutsFile}.spindle-tmp`;
  fs.writeFileSync(tmp, writeBinaryVdf(root));
  fs.renameSync(tmp, user.shortcutsFile);
  return { backup, results };
}
