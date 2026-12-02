// Works out an emulator's upscaling plan for one launch and writes the files it needs into Spindle's own folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EmulatorId } from "../shared/games";
import type { HwDetect } from "../shared/hwtune";
import { planEmuUpscale, serialFromSystemCnf, type EmuPlanContext, type EmuUpscaleOverride, type EmuUpscalePlan } from "../shared/emuUpscale";

/** Read SYSTEM.CNF from a PS1 .cue/.bin/.iso (ISO 9660, 2048 or 2352-byte sectors). CHD isn't read. */
export function readPs1Serial(image: string): string | undefined {
  try {
    let file = image;
    if (/\.cue$/i.test(file)) {
      const cue = fs.readFileSync(file, "utf8");
      const m = cue.match(/FILE\s+"([^"]+)"/i) || cue.match(/FILE\s+(\S+)/i);
      if (!m) return undefined;
      file = path.resolve(path.dirname(image), m[1]);
    }
    if (!/\.(bin|iso|img)$/i.test(file)) return undefined;
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      const raw = head[0] === 0 && head.subarray(1, 11).every((b) => b === 0xff) && head[11] === 0;
      const size = raw ? 2352 : 2048;
      const sector = (lba: number): Buffer => {
        const b = Buffer.alloc(size);
        fs.readSync(fd, b, 0, size, lba * size);
        if (!raw) return b;
        const off = b[15] === 2 ? 24 : 16;
        return b.subarray(off, off + 2048);
      };
      const pvd = sector(16);
      if (pvd.toString("latin1", 1, 6) !== "CD001") return undefined;
      const rootLba = pvd.readUInt32LE(156 + 2);
      const rootLen = pvd.readUInt32LE(156 + 10);
      for (let s = 0; s < Math.ceil(rootLen / 2048) && s < 16; s++) {
        const dir = sector(rootLba + s);
        let p = 0;
        while (p < 2048) {
          const len = dir[p];
          if (!len) break;
          const nameLen = dir[p + 32];
          const name = dir.toString("latin1", p + 33, p + 33 + nameLen).toUpperCase();
          if (name.startsWith("SYSTEM.CNF")) {
            const lba = dir.readUInt32LE(p + 2);
            const n = Math.min(dir.readUInt32LE(p + 10), 2048);
            return serialFromSystemCnf(sector(lba).toString("latin1", 0, n));
          }
          p += len;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    /* unreadable image: no serial */
  }
  return undefined;
}

const firstExisting = (list: string[]) => list.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
const home = () => os.homedir();

export function xemuConfigPath(exe?: string): string | undefined {
  const c: string[] = [];
  if (exe) c.push(path.join(path.dirname(exe), "xemu.toml"));
  if (process.platform === "win32") c.push(path.join(process.env.APPDATA || path.join(home(), "AppData", "Roaming"), "xemu", "xemu", "xemu.toml"));
  else c.push(path.join(home(), ".local", "share", "xemu", "xemu", "xemu.toml"));
  return firstExisting(c);
}

export function rpcs3ConfigPath(exe?: string): string | undefined {
  const c: string[] = [];
  if (exe) c.push(path.join(path.dirname(exe), "config", "config.yml"), path.join(path.dirname(exe), "config.yml"));
  if (process.platform !== "win32") c.push(path.join(home(), ".config", "rpcs3", "config.yml"));
  return firstExisting(c);
}

/** DuckStation's user folder: portable next to the exe, else Documents or Local AppData (whichever holds settings.ini). */
export function duckstationUserDir(exe?: string): string | undefined {
  const c: string[] = [];
  if (exe) {
    const d = path.dirname(exe);
    if (fs.existsSync(path.join(d, "portable.txt")) || fs.existsSync(path.join(d, "settings.ini"))) return d;
  }
  if (process.platform === "win32") {
    c.push(path.join(home(), "Documents", "DuckStation"), path.join(process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local"), "DuckStation"));
  } else c.push(path.join(process.env.XDG_DATA_HOME || path.join(home(), ".local", "share"), "duckstation"));
  return c.find((d) => fs.existsSync(path.join(d, "settings.ini")));
}

export interface PlanInput {
  emulator: EmulatorId;
  exe?: string;
  gamePath: string;
  hw?: HwDetect;
  override?: EmuUpscaleOverride;
  displayHeight?: number;
}

export function buildPlan(input: PlanInput): EmuUpscalePlan {
  const ctx: EmuPlanContext = { displayHeight: input.displayHeight };
  if (input.emulator === "xemu" || input.emulator === "rpcs3") {
    const p = input.emulator === "xemu" ? xemuConfigPath(input.exe) : rpcs3ConfigPath(input.exe);
    if (p) { try { ctx.baseConfig = fs.readFileSync(p, "utf8"); ctx.baseConfigPath = p; } catch { /* unreadable */ } }
  }
  if (input.emulator === "duckstation") {
    ctx.serial = readPs1Serial(input.gamePath);
    const dir = duckstationUserDir(input.exe);
    if (ctx.serial && dir) {
      ctx.perGamePath = path.join(dir, "gamesettings", `${ctx.serial}.ini`);
      ctx.perGameExists = fs.existsSync(ctx.perGamePath);
    } else if (ctx.serial && !dir) {
      ctx.serial = undefined; // nowhere known to put it
    }
  }
  return planEmuUpscale(input.emulator, input.hw, input.override, ctx);
}

/** Write what the plan needs. Temp configs go in Spindle's folder; a per-game file is only written when opted in and absent. */
export function materialisePlan(plan: EmuUpscalePlan, dir: string, gameId: string): string | undefined {
  if (plan.method === "per-game" && plan.perGame?.path) {
    if (fs.existsSync(plan.perGame.path)) throw new Error("A per-game settings file appeared meanwhile; Spindle won't overwrite it.");
    fs.mkdirSync(path.dirname(plan.perGame.path), { recursive: true });
    fs.writeFileSync(plan.perGame.path, plan.perGame.content, { flag: "wx" });
    return undefined;
  }
  if (plan.method !== "temp-config" || !plan.tempConfig) return undefined;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${plan.emulator}-${gameId.replace(/[^\w-]/g, "_")}.${plan.tempConfig.ext}`);
  fs.writeFileSync(file, plan.tempConfig.content);
  return file;
}
