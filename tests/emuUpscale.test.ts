import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { autoScale, emulatorLaunchArgs, gpuTier, pcsx2GameCfg, planEmuUpscale, serialFromSystemCnf, setTomlKey, setYamlBlockKeys } from "../shared/emuUpscale";
import type { HwDetect } from "../shared/hwtune";
import { buildPlan, materialisePlan, readPs1Serial } from "../electron/emuLaunch";

const hw = (name: string, vendor: HwDetect["gpu"]["vendor"], vramMb?: number): HwDetect => ({ gpu: { name, vendor, vramMb }, cpuThreads: 16, ramGb: 32 });
const RTX5060 = hw("NVIDIA GeForce RTX 5060", "nvidia", 8151);

describe("GPU tier for emulator upscaling", () => {
  it("puts the RTX 5060 in the 1440p class", () => {
    expect(gpuTier(RTX5060).tier).toBe("high");
    expect(gpuTier(RTX5060).targetHeight).toBe(1440);
  });
  it("ranks other cards", () => {
    expect(gpuTier(hw("NVIDIA GeForce RTX 4080", "nvidia", 16376)).tier).toBe("ultra");
    expect(gpuTier(hw("NVIDIA GeForce RTX 5070", "nvidia", 12227)).tier).toBe("ultra");
    expect(gpuTier(hw("NVIDIA GeForce RTX 3060", "nvidia", 12288)).tier).toBe("high");
    expect(gpuTier(hw("NVIDIA GeForce GTX 1060 6GB", "nvidia", 6144)).tier).toBe("mid");
    expect(gpuTier(hw("NVIDIA GeForce GTX 960", "nvidia", 2048)).tier).toBe("low");
    expect(gpuTier(hw("AMD Radeon RX 7900 XTX", "amd", 24560)).tier).toBe("ultra");
    expect(gpuTier(hw("AMD Radeon(TM) Graphics", "amd")).tier).toBe("low");
    expect(gpuTier(hw("Intel(R) UHD Graphics 770", "intel")).tier).toBe("low");
    expect(gpuTier({ gpu: { vendor: "none" }, cpuThreads: 4, ramGb: 8 }).tier).toBe("low");
    expect(gpuTier(undefined).tier).toBe("low");
  });
});

describe("auto scale per emulator", () => {
  const t = gpuTier(RTX5060);
  it("aims each console at about 1440p on an RTX 5060", () => {
    expect(autoScale("duckstation", t)).toBe(6);
    expect(autoScale("pcsx2", t)).toBe(3);
    expect(autoScale("dolphin", t)).toBe(3);
    expect(autoScale("xemu", t)).toBe(3);
    expect(autoScale("xenia", t)).toBe(2);
    expect(autoScale("rpcs3", t)).toBe(200);
  });
  it("doesn't render far above a 1080p screen", () => {
    expect(autoScale("pcsx2", gpuTier(hw("NVIDIA GeForce RTX 4090", "nvidia", 24564)), 1080)).toBe(4);
    expect(autoScale("pcsx2", gpuTier(hw("NVIDIA GeForce RTX 4090", "nvidia", 24564)))).toBe(5);
  });
  it("keeps weak GPUs near native", () => {
    const low = gpuTier(hw("Intel(R) UHD Graphics 770", "intel"));
    expect(autoScale("dolphin", low)).toBe(1);
    expect(autoScale("xenia", low)).toBe(1);
    expect(autoScale("rpcs3", low)).toBe(100);
  });
});

describe("plans", () => {
  it("Dolphin uses the documented -C override only", () => {
    const p = planEmuUpscale("dolphin", RTX5060);
    expect(p.method).toBe("cli");
    expect(p.args).toEqual(["-C", "GFX.Settings.InternalResolution=3"]);
    expect(emulatorLaunchArgs("dolphin", "C:\\g.rvz", p)).toEqual(["-C", "GFX.Settings.InternalResolution=3", "C:\\g.rvz"]);
    expect(p.notes.join(" ")).toMatch(/No DLSS/);
  });
  it("Xenia uses resolution-scale and FSR cvars", () => {
    const p = planEmuUpscale("xenia", RTX5060);
    expect(p.args).toEqual(["--draw_resolution_scale_x=2", "--draw_resolution_scale_y=2", "--postprocess_scaling_and_sharpening=fsr"]);
    const off = planEmuUpscale("xenia", RTX5060, { mode: "custom", scale: 1, sharpen: false });
    expect(off.args).toEqual([]);
  });
  it("PCSX2 gets a -gamecfg file with CAS", () => {
    const p = planEmuUpscale("pcsx2", RTX5060);
    expect(p.method).toBe("temp-config");
    expect(p.tempConfig!.content).toContain("upscale_multiplier = 3");
    expect(p.tempConfig!.content).toContain("CASMode = 1");
    expect(emulatorLaunchArgs("pcsx2", "/g/x.chd", p, "/tmp/p.ini")).toEqual(["-gamecfg", "/tmp/p.ini", "--", "/g/x.chd"]);
    expect(() => emulatorLaunchArgs("pcsx2", "/g/x.chd", p)).toThrow();
    expect(pcsx2GameCfg(2, false)).toContain("CASMode = 0");
  });
  it("RPCS3 copies the user's config with video keys changed", () => {
    const base = "Core:\n  PPU Decoder: Recompiler (LLVM)\nVideo:\n  Renderer: Vulkan\n  Resolution Scale: 100\n  Output Scaling Mode: Bilinear\nAudio:\n  Renderer: Cubeb\n";
    const p = planEmuUpscale("rpcs3", RTX5060, { mode: "auto" }, { baseConfig: base });
    expect(p.args).toEqual(["--config", "{config}"]);
    const out = p.tempConfig!.content;
    expect(out).toContain("  Resolution Scale: 200");
    expect(out).toContain("  Output Scaling Mode: FidelityFX Super Resolution");
    expect(out).toContain("  Renderer: Vulkan");
    expect(out).toContain("Audio:\n  Renderer: Cubeb");
    expect(out.indexOf("FidelityFX CAS")).toBeGreaterThan(out.indexOf("Video:"));
    expect(out.indexOf("FidelityFX CAS")).toBeLessThan(out.indexOf("Audio:"));
  });
  it("xemu needs the user's xemu.toml, else it's manual", () => {
    expect(planEmuUpscale("xemu", RTX5060).method).toBe("manual");
    const p = planEmuUpscale("xemu", RTX5060, { mode: "auto" }, { baseConfig: "[general]\nshow_welcome = false\n\n[display.quality]\nsurface_scale = 1\n" });
    expect(p.tempConfig!.content).toContain("surface_scale = 3");
    expect(p.tempConfig!.content).toContain("show_welcome = false");
    expect(emulatorLaunchArgs("xemu", "/g/h.iso", p, "/c.toml")).toEqual(["-config_path", "/c.toml", "-dvd_path", "/g/h.iso"]);
  });
  it("DuckStation needs a serial and an opt-in, and never overwrites", () => {
    expect(planEmuUpscale("duckstation", RTX5060).method).toBe("manual");
    const ask = planEmuUpscale("duckstation", RTX5060, { mode: "auto" }, { serial: "SLUS-00594" });
    expect(ask.method).toBe("manual");
    expect(ask.perGame?.content).toContain("ResolutionScale = 6");
    expect(planEmuUpscale("duckstation", RTX5060, { mode: "auto", allowPerGame: true }, { serial: "SLUS-00594" }).method).toBe("per-game");
    expect(planEmuUpscale("duckstation", RTX5060, { mode: "auto", allowPerGame: true }, { serial: "SLUS-00594", perGameExists: true }).method).toBe("manual");
  });
  it("custom and off overrides", () => {
    expect(planEmuUpscale("dolphin", RTX5060, { mode: "custom", scale: 5 }).args).toEqual(["-C", "GFX.Settings.InternalResolution=5"]);
    expect(planEmuUpscale("dolphin", RTX5060, { mode: "custom", scale: 99 }).scale).toBe(3);
    const off = planEmuUpscale("pcsx2", RTX5060, { mode: "off" });
    expect(off.args).toEqual([]);
    expect(emulatorLaunchArgs("pcsx2", "/g.iso", off)).toEqual(["--", "/g.iso"]);
  });
});

describe("config text helpers", () => {
  it("TOML: sets, adds key, adds table", () => {
    expect(setTomlKey("[display.quality]\nsurface_scale = 1\n[x]\na = 1", "display.quality", "surface_scale", "4")).toBe("[display.quality]\nsurface_scale = 4\n[x]\na = 1");
    expect(setTomlKey("[display.quality]\n[x]\n", "display.quality", "surface_scale", "2")).toContain("[display.quality]\nsurface_scale = 2\n[x]");
    expect(setTomlKey("[general]\n", "display.quality", "surface_scale", "2")).toBe("[general]\n\n[display.quality]\nsurface_scale = 2\n");
  });
  it("YAML: creates the block when missing", () => {
    expect(setYamlBlockKeys("", "Video", { "Resolution Scale": "150" })).toContain("Video:\n  Resolution Scale: 150");
  });
  it("reads PS1 serials from SYSTEM.CNF", () => {
    expect(serialFromSystemCnf("BOOT = cdrom:\\SLUS_005.94;1\r\nTCB = 4\r\n")).toBe("SLUS-00594");
    expect(serialFromSystemCnf("BOOT=cdrom:\\SCES_009.69;1")).toBe("SCES-00969");
    expect(serialFromSystemCnf("nothing")).toBeUndefined();
  });
});

const hasMkisofs = spawnSync("genisoimage", ["--version"]).status === 0;
describe.runIf(hasMkisofs)("reading a disc image", () => {
  it("finds the serial in 2048 and raw 2352 images and writes DuckStation's per-game file once", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-ps1-"));
    const root = path.join(dir, "root");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "SYSTEM.CNF"), "BOOT = cdrom:\\SCUS_941.63;1\r\nTCB = 4\r\n");
    fs.writeFileSync(path.join(root, "SCUS_941.63"), Buffer.alloc(5000, 1));
    const iso = path.join(dir, "g.iso");
    execFileSync("genisoimage", ["-quiet", "-o", iso, root]);
    expect(readPs1Serial(iso)).toBe("SCUS-94163");
    // Wrap as Mode 2 Form 1 raw sectors.
    const data = fs.readFileSync(iso);
    const raw = Buffer.alloc((data.length / 2048) * 2352);
    for (let i = 0; i < data.length / 2048; i++) {
      const o = i * 2352;
      raw[o] = 0; raw.fill(0xff, o + 1, o + 11); raw[o + 11] = 0; raw[o + 15] = 2;
      data.copy(raw, o + 24, i * 2048, (i + 1) * 2048);
    }
    fs.writeFileSync(path.join(dir, "g.bin"), raw);
    fs.writeFileSync(path.join(dir, "g.cue"), 'FILE "g.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
    expect(readPs1Serial(path.join(dir, "g.cue"))).toBe("SCUS-94163");
    expect(readPs1Serial(path.join(dir, "missing.cue"))).toBeUndefined();

    // Portable DuckStation folder next to the exe.
    const emu = path.join(dir, "duck");
    fs.mkdirSync(emu);
    fs.writeFileSync(path.join(emu, "duckstation.exe"), "");
    fs.writeFileSync(path.join(emu, "portable.txt"), "");
    fs.writeFileSync(path.join(emu, "settings.ini"), "[GPU]\nResolutionScale = 1\n");
    const plan = buildPlan({ emulator: "duckstation", exe: path.join(emu, "duckstation.exe"), gamePath: path.join(dir, "g.cue"), hw: RTX5060, override: { mode: "auto", allowPerGame: true } });
    expect(plan.method).toBe("per-game");
    materialisePlan(plan, path.join(dir, "spindle"), "g1");
    const ini = path.join(emu, "gamesettings", "SCUS-94163.ini");
    expect(fs.readFileSync(ini, "utf8")).toContain("ResolutionScale = 6");
    expect(fs.readFileSync(path.join(emu, "settings.ini"), "utf8")).toBe("[GPU]\nResolutionScale = 1\n");
    const again = buildPlan({ emulator: "duckstation", exe: path.join(emu, "duckstation.exe"), gamePath: path.join(dir, "g.cue"), hw: RTX5060, override: { mode: "auto", allowPerGame: true } });
    expect(again.method).toBe("manual");
    expect(() => materialisePlan(plan, path.join(dir, "spindle"), "g1")).toThrow();
  });
  it("copies RPCS3's config into Spindle's folder without touching the original", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-rpcs3-"));
    fs.mkdirSync(path.join(dir, "config"));
    const orig = "Video:\n  Renderer: Vulkan\n  Resolution Scale: 100\n";
    fs.writeFileSync(path.join(dir, "config", "config.yml"), orig);
    fs.writeFileSync(path.join(dir, "rpcs3.exe"), "");
    const plan = buildPlan({ emulator: "rpcs3", exe: path.join(dir, "rpcs3.exe"), gamePath: "/g/EBOOT.BIN", hw: RTX5060 });
    const out = materialisePlan(plan, path.join(dir, "spindle"), "id/1")!;
    expect(out.startsWith(path.join(dir, "spindle"))).toBe(true);
    expect(fs.readFileSync(out, "utf8")).toContain("Resolution Scale: 200");
    expect(fs.readFileSync(path.join(dir, "config", "config.yml"), "utf8")).toBe(orig);
  });
});
