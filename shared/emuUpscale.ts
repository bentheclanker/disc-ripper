// Per-emulator upscaling chosen from the detected GPU. Spindle only passes options each emulator
// documents (command-line flags, or a config file given on the command line), or writes a per-game
// file when the user opts in. It never edits an emulator's global settings. No DLSS: emulators
// don't expose the motion vectors DLSS needs, so it can't be injected.
import type { EmulatorId } from "./games";
import { guessVramMb, nvencFromName, type HwDetect } from "./hwtune";

export type GpuTier = "ultra" | "high" | "mid" | "low";

export interface TierInfo {
  tier: GpuTier;
  /** Output height Spindle aims the internal resolution at. */
  targetHeight: number;
  reason: string;
}

const TARGET: Record<GpuTier, number> = { ultra: 2160, high: 1440, mid: 1080, low: 720 };

export function gpuTier(hw?: HwDetect): TierInfo {
  const g = hw?.gpu;
  const name = g?.name || "";
  const vram = g?.vramMb ?? guessVramMb(name) ?? 0;
  const gb = vram ? `${Math.round(vram / 1024)} GB` : "unknown video memory";
  const mk = (tier: GpuTier, why: string): TierInfo => ({ tier, targetHeight: TARGET[tier], reason: `${name || "No GPU detected"} (${gb}): ${why}` });
  if (!g || g.vendor === "none") return mk("low", "no dedicated GPU found, so Spindle stays near native resolution.");
  if (g.vendor === "nvidia") {
    const nv = nvencFromName(name);
    const m = name.match(/RTX\s*\d{2}(\d{2})/i);
    const cls = m ? Number(m[1]) : 0;
    const gen = nv?.generation ?? 0;
    if (m && cls >= 80 && gen >= 7) return mk("ultra", "a high-end RTX card, aiming for 4K.");
    if (m && cls >= 70 && gen >= 8) return mk("ultra", "a fast RTX card, aiming for 4K.");
    if (m && vram >= 7500) return mk("high", "a mid-range RTX card, aiming for 1440p.");
    if (m || vram >= 6144) return mk("mid", "aiming for 1080p.");
    return mk("low", "an older card, staying near native resolution.");
  }
  if (g.vendor === "amd") {
    const m = name.match(/RX\s*(\d{4})/i);
    if (!m) return mk("low", "integrated Radeon graphics, staying near native resolution.");
    const n = Number(m[1]);
    const cls = n % 1000;
    if (cls >= 800 && n >= 6000) return mk("ultra", "a high-end Radeon, aiming for 4K.");
    if (cls >= 600 && n >= 6000 && vram >= 7500) return mk("high", "a mid-range Radeon, aiming for 1440p.");
    return mk("mid", "aiming for 1080p.");
  }
  if (g.vendor === "intel") return /arc/i.test(name) && vram >= 8192 ? mk("mid", "Intel Arc, aiming for 1080p.") : mk("low", "integrated graphics, staying near native resolution.");
  if (vram >= 12288) return mk("high", "aiming for 1440p.");
  if (vram >= 4096) return mk("mid", "aiming for 1080p.");
  return mk("low", "staying near native resolution.");
}

export type EmuMethod = "cli" | "temp-config" | "per-game" | "manual" | "off";

export interface EmuSpec {
  id: EmulatorId;
  /** Typical native output height of the console. */
  nativeHeight: number;
  scales: number[];
  /** Percent instead of a multiplier (RPCS3). */
  percent?: boolean;
  /** The emulator's own sharpening/upscale filter, if any. */
  sharpen?: string;
  how: string;
}

export const EMU_SPECS: Record<EmulatorId, EmuSpec> = {
  duckstation: { id: "duckstation", nativeHeight: 240, scales: [1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 16], how: "Per-game settings file (gamesettings/<serial>.ini, [GPU] ResolutionScale). DuckStation has no command-line setting overrides." },
  pcsx2: { id: "pcsx2", nativeHeight: 448, scales: [1, 2, 3, 4, 5, 6, 8], sharpen: "FidelityFX CAS (sharpen only)", how: "pcsx2-qt -gamecfg <file>: a Spindle-made game-settings INI ([EmuCore/GS] upscale_multiplier, CASMode, CASSharpness)." },
  dolphin: { id: "dolphin", nativeHeight: 528, scales: [1, 2, 3, 4, 5, 6, 8], how: "Dolphin -C GFX.Settings.InternalResolution=N (a documented config override for this launch only)." },
  xemu: { id: "xemu", nativeHeight: 480, scales: [1, 2, 3, 4, 5, 6], how: "xemu -config_path <copy>: a copy of your xemu.toml with [display.quality] surface_scale changed. Your own xemu.toml is not touched." },
  xenia: { id: "xenia", nativeHeight: 720, scales: [1, 2, 3], sharpen: "AMD FidelityFX Super Resolution (FSR 1)", how: "Xenia command-line cvars: --draw_resolution_scale_x/y and --postprocess_scaling_and_sharpening=fsr." },
  rpcs3: { id: "rpcs3", nativeHeight: 720, scales: [100, 150, 200, 250, 300], percent: true, sharpen: "FidelityFX Super Resolution output scaling (with CAS)", how: "rpcs3 --config <copy>: a copy of your config.yml with Video › Resolution Scale and Output Scaling Mode changed. Your own config.yml is not touched." },
};

export function scaleLabel(emu: EmulatorId, n: number): string {
  const s = EMU_SPECS[emu];
  if (s.percent) return `${n}%`;
  return n === 1 ? "1× (native)" : `${n}×`;
}

export function outputHeight(emu: EmulatorId, n: number): number {
  const s = EMU_SPECS[emu];
  return Math.round(s.nativeHeight * (s.percent ? n / 100 : n));
}

/** Scale nearest the tier's target height, from the emulator's allowed list. */
export function autoScale(emu: EmulatorId, tier: TierInfo, displayHeight?: number): number {
  const s = EMU_SPECS[emu];
  let target = tier.targetHeight;
  // Rendering far above the screen costs a lot for little gain; allow a little supersampling.
  if (displayHeight && displayHeight > 0) target = Math.min(target, Math.max(720, Math.round(displayHeight * 1.5)));
  let best = s.scales[0];
  for (const n of s.scales) if (Math.abs(outputHeight(emu, n) - target) < Math.abs(outputHeight(emu, best) - target)) best = n;
  if (emu === "xenia" && tier.tier !== "ultra" && tier.tier !== "high") best = 1;
  if (emu === "rpcs3" && tier.tier === "low") best = 100;
  return best;
}

export interface EmuUpscaleOverride {
  mode: "auto" | "custom" | "off";
  scale?: number;
  sharpen?: boolean;
  /** Allow writing a per-game settings file the emulator keeps (DuckStation). */
  allowPerGame?: boolean;
}

export interface EmuPlanContext {
  displayHeight?: number;
  /** Text of the emulator's own config, for xemu/RPCS3 copies. */
  baseConfig?: string;
  baseConfigPath?: string;
  /** PS1 serial (e.g. SLUS-00594) for DuckStation per-game settings. */
  serial?: string;
  /** A per-game file for this serial already exists (never overwritten). */
  perGameExists?: boolean;
  perGamePath?: string;
}

export interface EmuUpscalePlan {
  emulator: EmulatorId;
  tier: TierInfo;
  mode: EmuUpscaleOverride["mode"];
  auto: number;
  scale: number;
  scaleText: string;
  outputHeight: number;
  sharpen: boolean;
  sharpenLabel?: string;
  method: EmuMethod;
  /** Arguments before the game; "{config}" is replaced with the generated file's path. */
  args: string[];
  /** File Spindle generates for this launch only (kept in Spindle's own folder). */
  tempConfig?: { ext: string; content: string };
  /** File the emulator keeps (opt-in only, never overwrites). */
  perGame?: { path?: string; content: string };
  summary: string;
  notes: string[];
}

export function pcsx2GameCfg(scale: number, cas: boolean): string {
  return ["; Written by Spindle for one launch (pcsx2-qt -gamecfg). Your PCSX2 settings are unchanged.", "[EmuCore/GS]", `upscale_multiplier = ${scale}`, `CASMode = ${cas ? 1 : 0}`, `CASSharpness = ${cas ? 50 : 0}`, ""].join("\n");
}

export function duckstationGameIni(scale: number): string {
  return ["[GPU]", `ResolutionScale = ${scale}`, ""].join("\n");
}

/** Set one key inside a TOML table, adding the table or key if needed. Line-based; leaves everything else as is. */
export function setTomlKey(src: string, table: string, key: string, value: string): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const head = new RegExp(`^\\s*\\[\\s*${table.replace(/\./g, "\\.")}\\s*\\]\\s*(#.*)?$`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push("", `[${table}]`, `${key} = ${value}`, "");
    return lines.join("\n");
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^\s*\[/.test(lines[i])) { end = i; break; }
  const keyRe = new RegExp(`^(\\s*)${key}\\s*=`);
  for (let i = start + 1; i < end; i++) {
    const m = lines[i].match(keyRe);
    if (m) { lines[i] = `${m[1]}${key} = ${value}`; return lines.join("\n"); }
  }
  lines.splice(start + 1, 0, `${key} = ${value}`);
  return lines.join("\n");
}

/** Set keys in a top-level YAML block ("Video:") as RPCS3 writes it (two-space indent). */
export function setYamlBlockKeys(src: string, block: string, values: Record<string, string>): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let start = lines.findIndex((l) => l.trimEnd() === `${block}:`);
  if (start < 0) {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push(`${block}:`);
    start = lines.length - 1;
    lines.push("");
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (lines[i].trim() !== "" && !/^\s/.test(lines[i])) { end = i; break; }
  for (const [k, v] of Object.entries(values)) {
    let done = false;
    for (let i = start + 1; i < end; i++) {
      if (lines[i].startsWith(`  ${k}:`)) { lines[i] = `  ${k}: ${v}`; done = true; break; }
    }
    if (!done) { lines.splice(start + 1, 0, `  ${k}: ${v}`); end++; }
  }
  return lines.join("\n");
}

export function planEmuUpscale(emu: EmulatorId, hw: HwDetect | undefined, override: EmuUpscaleOverride = { mode: "auto" }, ctx: EmuPlanContext = {}): EmuUpscalePlan {
  const spec = EMU_SPECS[emu];
  const tier = gpuTier(hw);
  const auto = autoScale(emu, tier, ctx.displayHeight);
  const mode = override.mode;
  const scale = mode === "custom" && override.scale && spec.scales.includes(override.scale) ? override.scale : auto;
  const sharpen = !!spec.sharpen && (mode === "custom" ? override.sharpen !== false : true);
  const notes: string[] = ["No DLSS: emulators don't give DLSS the motion vectors it needs, so it can't be added to them. Spindle uses each emulator's own resolution scale and FSR or sharpening instead."];
  const base: Omit<EmuUpscalePlan, "method" | "args" | "summary"> = {
    emulator: emu, tier, mode, auto, scale, scaleText: scaleLabel(emu, scale), outputHeight: outputHeight(emu, scale),
    sharpen, sharpenLabel: spec.sharpen, notes,
  };
  if (mode === "off") return { ...base, method: "off", args: [], summary: "Upscaling off: the emulator uses its own settings." };
  const want = `${scaleLabel(emu, scale)} internal resolution (about ${outputHeight(emu, scale)}p)${sharpen ? ` + ${spec.sharpen}` : ""}`;
  switch (emu) {
    case "dolphin":
      notes.push("Dolphin has no built-in FSR; only the internal resolution is set, for this launch.");
      return { ...base, method: "cli", args: ["-C", `GFX.Settings.InternalResolution=${scale}`], summary: want };
    case "xenia":
      if (scale > 1) notes.push("Resolution scaling above 1× needs a GPU with tiled resources (Direct3D 12) and can glitch in some games.");
      return {
        ...base, method: "cli",
        args: [...(scale > 1 ? [`--draw_resolution_scale_x=${scale}`, `--draw_resolution_scale_y=${scale}`] : []), ...(sharpen ? ["--postprocess_scaling_and_sharpening=fsr"] : [])],
        summary: want,
      };
    case "pcsx2":
      notes.push("-gamecfg replaces any per-game settings you saved for this game in PCSX2, for this launch only. Your global settings still apply.");
      return { ...base, method: "temp-config", args: ["-gamecfg", "{config}"], tempConfig: { ext: "ini", content: pcsx2GameCfg(scale, sharpen) }, summary: want };
    case "rpcs3": {
      const values: Record<string, string> = { "Resolution Scale": String(scale), "Output Scaling Mode": sharpen ? "FidelityFX Super Resolution" : "Bilinear" };
      if (sharpen) values["FidelityFX CAS Sharpening Intensity"] = "50";
      const content = setYamlBlockKeys(ctx.baseConfig ?? "", "Video", values);
      notes.push(ctx.baseConfig ? `Copied from ${ctx.baseConfigPath || "your config.yml"}; changes you make while playing go to the copy, not your config.` : "Your RPCS3 config.yml wasn't found, so the copy has only these video settings and RPCS3 defaults for everything else.");
      return { ...base, method: "temp-config", args: ["--config", "{config}"], tempConfig: { ext: "yml", content }, summary: want };
    }
    case "xemu": {
      if (!ctx.baseConfig) {
        notes.push("xemu.toml wasn't found. A fresh config would lose your BIOS and hard-disk paths, so set it yourself: Settings › Display › Internal resolution scale.");
        return { ...base, method: "manual", args: [], summary: `Set ${want} in xemu yourself` };
      }
      notes.push(`Copied from ${ctx.baseConfigPath || "your xemu.toml"}; changes you make while playing go to the copy, not your config.`);
      return { ...base, method: "temp-config", args: ["-config_path", "{config}"], tempConfig: { ext: "toml", content: setTomlKey(ctx.baseConfig, "display.quality", "surface_scale", String(scale)) }, summary: want };
    }
    case "duckstation": {
      notes.push("DuckStation has no command-line setting overrides; its own per-game settings file is the documented way.");
      if (!ctx.serial) {
        notes.push("Spindle couldn't read this disc's serial, so set it yourself: Game Properties › Enhancements › Internal Resolution.");
        return { ...base, method: "manual", args: [], summary: `Set ${want} in DuckStation yourself` };
      }
      if (ctx.perGameExists) {
        notes.push(`You already have per-game settings for ${ctx.serial}; Spindle leaves them alone.`);
        return { ...base, method: "manual", args: [], summary: `Your DuckStation per-game settings for ${ctx.serial} are used` };
      }
      if (!override.allowPerGame) {
        notes.push(`Tick "Save DuckStation per-game settings" to write gamesettings/${ctx.serial}.ini. It stays after the game closes; delete it to undo.`);
        return { ...base, method: "manual", args: [], perGame: { path: ctx.perGamePath, content: duckstationGameIni(scale) }, summary: `Needs your OK to save per-game settings for ${ctx.serial}` };
      }
      return { ...base, method: "per-game", args: [], perGame: { path: ctx.perGamePath, content: duckstationGameIni(scale) }, summary: want };
    }
  }
}

/** Full argument list for spawning the emulator. */
export function emulatorLaunchArgs(emu: EmulatorId, gamePath: string, plan?: EmuUpscalePlan, configPath?: string): string[] {
  const extra = (plan?.args || []).map((a) => (a === "{config}" ? configPath || "" : a));
  if (extra.includes("")) throw new Error("Missing generated config path.");
  switch (emu) {
    case "pcsx2": return [...extra, "--", gamePath];
    case "xemu": return [...extra, "-dvd_path", gamePath];
    default: return [...extra, gamePath];
  }
}

/** PS1 serial from SYSTEM.CNF's BOOT line, e.g. "cdrom:\\SLUS_005.94;1" → "SLUS-00594". */
export function serialFromSystemCnf(text: string): string | undefined {
  const m = text.match(/BOOT\s*=\s*cdrom0?:\\*([A-Z]{4})[_-](\d{3})\.?(\d{2})/i);
  return m ? `${m[1].toUpperCase()}-${m[2]}${m[3]}` : undefined;
}
