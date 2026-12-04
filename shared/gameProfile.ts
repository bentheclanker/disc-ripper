// Per-game profiles: resolution, sharpening, controller type and widescreen for one game, layered on top of
// the hardware auto-tune and the per-emulator upscaling choice, written through the same override files/flags.
import type { EmulatorId } from "./games";
import type { EmuUpscaleOverride, EmuUpscalePlan } from "./emuUpscale";

export type WidescreenChoice = "auto" | "4:3" | "16:9" | "stretch";

export interface GameProfile {
  /** Internal resolution scale (percent for RPCS3). Unset = follow the emulator's upscaling choice. */
  scale?: number;
  /** Sharpening / FSR. Unset = follow the emulator's choice. */
  sharpen?: boolean;
  widescreen?: WidescreenChoice;
  /** Controller type for port 1, e.g. "AnalogController" (DuckStation) or "DualShock2" (PCSX2). */
  controller?: string;
  /** RetroAchievements mode for this game. Unset = follow Options › RetroAchievements. */
  achievements?: "default" | "off" | "softcore" | "hardcore";
  /** Launch through the .m3u of the disc set. */
  useM3u?: boolean;
}

export interface SettingKV {
  section: string;
  key: string;
  value: string;
}

export interface ProfileCaps {
  /** How settings reach the emulator for one launch. */
  channel: "cli" | "gamecfg" | "config-copy" | "per-game-file";
  widescreen: boolean;
  controllers: string[];
  achievements: boolean;
  note?: string;
}

export const PROFILE_CAPS: Record<EmulatorId, ProfileCaps> = {
  duckstation: { channel: "per-game-file", widescreen: true, controllers: ["DigitalController", "AnalogController", "AnalogJoystick", "NamcoGunCon", "PlayStationMouse", "NeGcon"], achievements: true, note: "DuckStation reads these from its per-game settings file (gamesettings/<serial>.ini)." },
  pcsx2: { channel: "gamecfg", widescreen: true, controllers: ["DualShock2", "Guitar", "Jogcon", "NeGcon"], achievements: true },
  dolphin: { channel: "cli", widescreen: true, controllers: [], achievements: false, note: "Dolphin keeps RetroAchievements in its own RetroAchievements.ini, which has no per-launch override." },
  xemu: { channel: "config-copy", widescreen: false, controllers: [], achievements: false },
  xenia: { channel: "cli", widescreen: false, controllers: [], achievements: false },
  rpcs3: { channel: "config-copy", widescreen: false, controllers: [], achievements: false },
};

export const CONTROLLER_LABEL: Record<string, string> = {
  DigitalController: "Digital controller",
  AnalogController: "Analog controller (DualShock)",
  AnalogJoystick: "Analog joystick",
  NamcoGunCon: "GunCon",
  PlayStationMouse: "PlayStation Mouse",
  NeGcon: "NeGcon",
  DualShock2: "DualShock 2",
  Guitar: "Guitar",
  Jogcon: "Jogcon",
};

/** Combine the per-emulator upscaling choice with a per-game profile: the profile wins where it sets something. */
export function layeredUpscale(emuOverride: EmuUpscaleOverride | undefined, profile: GameProfile | undefined): EmuUpscaleOverride {
  const base: EmuUpscaleOverride = { ...(emuOverride || { mode: "auto" }) };
  if (!profile) return base;
  if (profile.scale !== undefined) return { ...base, mode: "custom", scale: profile.scale, sharpen: profile.sharpen ?? base.sharpen };
  if (profile.sharpen !== undefined) return { ...base, mode: base.mode === "off" ? "auto" : base.mode, sharpen: profile.sharpen };
  return base;
}

/** Extra emulator settings (besides resolution) for one launch, from the profile and RetroAchievements options. */
export function profileSettings(emu: EmulatorId, profile: GameProfile | undefined, ra?: { enabled: boolean; hardcore: boolean }): { kv: SettingKV[]; cli: string[]; notes: string[] } {
  const caps = PROFILE_CAPS[emu];
  const kv: SettingKV[] = [];
  const cli: string[] = [];
  const notes: string[] = [];
  const ws = profile?.widescreen && profile.widescreen !== "auto" ? profile.widescreen : undefined;
  if (ws) {
    if (emu === "duckstation") kv.push({ section: "Display", key: "AspectRatio", value: ws === "stretch" ? "Stretch To Fill" : ws });
    else if (emu === "pcsx2") kv.push({ section: "EmuCore/GS", key: "AspectRatio", value: ws === "stretch" ? "Stretch" : ws });
    else if (emu === "dolphin") cli.push("-C", `GFX.Settings.AspectRatio=${ws === "16:9" ? 1 : ws === "4:3" ? 2 : 3}`);
    else notes.push(`${emu} has no documented per-launch widescreen setting; set it in the emulator.`);
  }
  if (profile?.controller) {
    if (caps.controllers.includes(profile.controller)) kv.push({ section: "Pad1", key: "Type", value: profile.controller });
    else notes.push(`Controller type "${profile.controller}" isn't available for ${emu}.`);
  }
  let mode = profile?.achievements && profile.achievements !== "default" ? profile.achievements : ra ? (ra.enabled ? (ra.hardcore ? "hardcore" : "softcore") : "off") : undefined;
  if (mode) {
    const on = mode !== "off";
    const hard = mode === "hardcore";
    if (emu === "duckstation") kv.push({ section: "Cheevos", key: "Enabled", value: String(on) }, { section: "Cheevos", key: "ChallengeMode", value: String(hard) });
    else if (emu === "pcsx2") kv.push({ section: "Achievements", key: "Enabled", value: String(on) }, { section: "Achievements", key: "ChallengeMode", value: String(hard) });
    else if (on || profile?.achievements) notes.push(`${emu === "dolphin" ? "Dolphin" : emu === "rpcs3" ? "RPCS3" : emu === "xemu" ? "xemu" : "Xenia"}: RetroAchievements settings can't be passed for one launch. Sign in and choose hardcore in ${emu === "dolphin" ? "Dolphin" : emu === "rpcs3" ? "RPCS3" : emu === "xemu" ? "xemu" : "Xenia"} itself.`);
  }
  return { kv, cli, notes };
}

/** Set keys in INI sections; adds the section or key when missing. Keeps other lines. */
export function setIniKeys(src: string, items: SettingKV[]): string {
  let lines = src.replace(/\r\n/g, "\n").split("\n");
  for (const it of items) {
    const head = new RegExp(`^\\s*\\[${it.section.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&")}\\]\\s*$`, "i");
    let start = lines.findIndex((l) => head.test(l));
    if (start < 0) {
      while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
      lines.push("", `[${it.section}]`, `${it.key} = ${it.value}`);
      continue;
    }
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) if (/^\s*\[/.test(lines[i])) { end = i; break; }
    const keyRe = new RegExp(`^(\\s*)${it.key.replace(/[/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*=`, "i");
    let done = false;
    for (let i = start + 1; i < end; i++) {
      const m = lines[i].match(keyRe);
      if (m) { lines[i] = `${m[1]}${it.key} = ${it.value}`; done = true; break; }
    }
    if (!done) {
      let at = end;
      while (at > start + 1 && lines[at - 1].trim() === "") at--;
      lines.splice(at, 0, `${it.key} = ${it.value}`);
    }
  }
  return lines.join("\n").replace(/\n*$/, "\n");
}

export interface ProfileApplyResult {
  plan: EmuUpscalePlan;
  /** Settings for a per-game file (DuckStation). */
  duckPerGame?: SettingKV[];
  applied: string[];
}

/** Layer profile settings onto an upscaling plan (Dolphin/Xenia flags, PCSX2 -gamecfg INI, copied configs). */
export function applyProfileToPlan(plan: EmuUpscalePlan, extra: { kv: SettingKV[]; cli: string[]; notes: string[] }): EmuUpscalePlan {
  const emu = plan.emulator;
  const next: EmuUpscalePlan = { ...plan, args: [...plan.args], notes: [...plan.notes, ...extra.notes] };
  if (emu === "dolphin" || emu === "xenia") next.args = [...next.args, ...extra.cli];
  else if ((emu === "pcsx2") && extra.kv.length) {
    const content = plan.tempConfig?.content ?? "; Written by Spindle for one launch (pcsx2-qt -gamecfg). Your PCSX2 settings are unchanged.\n";
    next.tempConfig = { ext: "ini", content: setIniKeys(content, extra.kv) };
    if (!next.args.includes("-gamecfg")) next.args = ["-gamecfg", "{config}", ...next.args];
    if (next.method === "off") next.method = "temp-config";
  }
  return next;
}
