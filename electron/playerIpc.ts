/** IPC for the Player, the movie Library and "Upscale to a new file". */
import { app, dialog, ipcMain, powerMonitor, type BrowserWindow } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AiToolsStatus, PlayDisc, PlayerSetup, PlayResult, VsrSource } from "../shared/api";
import { DEFAULT_AI, parseProbe, type AiOptions, type SourceInfo } from "../shared/aiUpscale";
import { assessRtx, chromiumCanPlay, nvidiaDriverFromWindows, NVIDIA_VENDOR, type GpuFacts } from "../shared/player/rtx";
import { parseWindowsOptical } from "../shared/optical";
import type { OpenTarget } from "../shared/player/protocol";
import { initialAiState, probeSource, startAiJob, type AiJobState, type AiTools } from "./aiJob";
import { scanLibrary, titleFromName } from "./movieLibrary";
import { inspectDvd, findVideoTs } from "./player/disc";
import { PlayerManager } from "./player/manager";
import { mediaUrlFor } from "./player/mediaProtocol";
import { bundledLibs, detectUserVlc, userLibs, type BundleLoc, type UserVlc } from "./player/vlcSetup";
import { runCollect } from "./run";
import type { Settings } from "../shared/types";

export interface PlayerCtx {
  win: () => BrowserWindow | null;
  settings: () => Settings;
  demo?: string;
  demoMedia?: string;
  log: (m: string) => void;
  isAllowed: (p: string) => boolean;
  allow: (p: string) => void;
  loc: BundleLoc;
  playerArgs: string[];
  /** Real-ESRGAN tile size chosen by hardware tuning (0 = auto). */
  esrganTile?: () => number;
  onAiEnd?: (s: AiJobState) => void;
}

const DEMO_SOURCE: SourceInfo = {
  durationSec: 6912, width: 720, height: 480, sarNum: 32, sarDen: 27, fpsExpr: "24000/1001", fps: 23.976, frames: 165720, interlaced: false,
  videoCodec: "mpeg2video", audio: [{ index: 1, codec: "ac3", bitRate: 448000, language: "eng" }, { index: 2, codec: "ac3", bitRate: 192000, language: "fre" }],
  subtitles: [{ index: 3, codec: "dvd_subtitle", language: "eng" }], attachments: 0, chapters: 28, sizeBytes: 5_400_000_000,
};

export function aiToolPaths(loc: BundleLoc): AiTools & { missing: string[] } {
  const win = process.platform === "win32";
  const res = (sub: string, file: string) => (loc.isPackaged ? path.join(loc.resourcesPath, sub, file) : path.join(loc.appRoot, "vendor", sub, file));
  const ffmpeg = win ? res("ffmpeg", "ffmpeg.exe") : "ffmpeg";
  const ffprobe = win ? res("ffmpeg", "ffprobe.exe") : "ffprobe";
  const realesrgan = win ? res("realesrgan", "realesrgan-ncnn-vulkan.exe") : path.join(loc.appRoot, "vendor", "realesrgan-linux", "realesrgan-ncnn-vulkan");
  const modelsDir = res("realesrgan", "models");
  const missing: string[] = [];
  if (win && !fs.existsSync(ffmpeg)) missing.push("ffmpeg");
  if (!fs.existsSync(realesrgan)) missing.push("Real-ESRGAN");
  if (!fs.existsSync(path.join(modelsDir, "realesr-animevideov3-x2.bin"))) missing.push("Real-ESRGAN models");
  return { ffmpeg, ffprobe, realesrgan, modelsDir, missing };
}

export function registerPlayer(ctx: PlayerCtx) {
  const hostScript = path.join(__dirname, "playerHost.cjs");
  const manager = new PlayerManager(hostScript, ctx.playerArgs, ctx.log);
  manager.setOnExit((why) => ctx.win()?.webContents.send("player:exit", why));
  let userVlc: UserVlc | null = null;
  let ai: { cancel: () => void } | null = null;
  let aiState: AiJobState = initialAiState();
  const sendAi = (s: AiJobState) => { aiState = s; ctx.win()?.webContents.send("ai:state", s); };

  const gpuFacts = async (): Promise<GpuFacts> => {
    if (ctx.demo) return { platform: "win32", vendorId: NVIDIA_VENDOR, name: "NVIDIA GeForce RTX 5060", driver: "581.57" };
    const facts: GpuFacts = { platform: process.platform, onBattery: powerMonitor.isOnBatteryPower() };
    try {
      const info = (await app.getGPUInfo("complete")) as { gpuDevice?: { vendorId: number; active?: boolean; driverVersion?: string; deviceString?: string }[] };
      const devs = info.gpuDevice ?? [];
      const nv = devs.find((d) => d.vendorId === NVIDIA_VENDOR) ?? devs.find((d) => d.active) ?? devs[0];
      if (nv) {
        facts.vendorId = nv.vendorId;
        facts.name = nv.deviceString || undefined;
        if (nv.driverVersion && nv.vendorId === NVIDIA_VENDOR) facts.driver = nvidiaDriverFromWindows(nv.driverVersion);
      }
    } catch { /* GPU info unavailable */ }
    if (process.platform === "win32" && (facts.vendorId === NVIDIA_VENDOR || facts.vendorId === undefined)) {
      const r = await runCollect("nvidia-smi", ["--query-gpu=name,driver_version", "--format=csv,noheader"], 8000);
      const line = r.code === 0 ? r.stdout.trim().split(/\r?\n/)[0] : "";
      if (line) {
        const [name, driver] = line.split(",").map((x) => x.trim());
        facts.vendorId = NVIDIA_VENDOR;
        facts.name = name;
        facts.driver = driver;
      }
    }
    return facts;
  };

  const connect = async (useUser = false) => {
    const w = ctx.win();
    if (!w) throw new Error("No window.");
    let libs = bundledLibs(ctx.loc);
    if (useUser) {
      userVlc ??= await detectUserVlc();
      libs = userLibs(userVlc, ctx.loc);
      if (!libs) throw new Error(userVlc.note);
    }
    if (!libs) throw new Error(process.platform === "win32" ? "The bundled VLC engine is missing from this install. Reinstall Spindle." : "libVLC 3 (libvlc.so.5) isn't installed on this system.");
    return manager.ensure(libs, w.webContents);
  };

  const open = async (target: OpenTarget, startMs?: number, useUser = false): Promise<void> => {
    const wantOrigin = useUser ? "user" : process.platform === "win32" ? "bundled" : "system";
    if (manager.origin !== wantOrigin || !manager.running) await connect(useUser);
    manager.open(target, startMs);
  };

  ipcMain.handle("player:setup", async (): Promise<PlayerSetup> => {
    userVlc ??= await detectUserVlc();
    const libs = bundledLibs(ctx.loc);
    const rtx = assessRtx(await gpuFacts());
    return {
      available: Boolean(libs),
      origin: libs?.origin,
      error: libs ? undefined : process.platform === "win32" ? "The bundled VLC engine is missing from this install." : "libVLC 3 isn't installed on this system.",
      userVlc: ctx.demo ? { found: true, dir: "C:\\Program Files\\VideoLAN\\VLC", hasDvdcss: true, is64bit: true, note: "Your own VLC install includes libdvdcss. Spindle can hand protected DVDs to it; Spindle itself contains no decryption code." } : userVlc,
      rtx,
      demo: Boolean(ctx.demo),
    };
  });

  ipcMain.handle("player:connect", async () => {
    try {
      const version = await connect(manager.origin === "user");
      return { ok: true, version, origin: manager.origin };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("player:openFile", async (): Promise<PlayResult | null> => {
    const r = await dialog.showOpenDialog(ctx.win()!, {
      title: "Open a video",
      properties: ["openFile"],
      filters: [{ name: "Video", extensions: ["mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "m2ts", "mts", "vob", "mpg", "mpeg", "wmv", "flv", "ogv", "3gp"] }, { name: "All files", extensions: ["*"] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    ctx.allow(file);
    return play(file);
  });

  const play = async (file: string, startMs?: number): Promise<PlayResult> => {
    let real = file;
    if (ctx.demo && ctx.demoMedia && !fs.existsSync(file)) real = ctx.demoMedia;
    else if (!ctx.isAllowed(file)) return { ok: false, error: "Spindle can only play files you opened or that are in its folders." };
    if (!fs.existsSync(real)) return { ok: false, error: "That file isn't there any more." };
    const t = titleFromName(file.split(/[\\/]/).pop() ?? file);
    const title = t.year ? `${t.title} (${t.year})` : t.title;
    try {
      await open({ kind: "file", path: real, title }, startMs);
      return { ok: true, title, path: file, mode: "file" };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  ipcMain.handle("player:play", (_e, file: string, startMs?: number) => play(String(file), startMs));

  ipcMain.handle("player:discs", async (): Promise<{ discs: PlayDisc[]; error?: string }> => {
    if (ctx.demo) return { discs: [{ letter: "D", path: "D:\\", name: "D: HIGH_PLAINS_DRIFTER", hasVideo: true }] };
    if (process.platform !== "win32") return { discs: [], error: "Drive listing is in the Windows build. Use “Open a VIDEO_TS folder…” here." };
    const r = await runCollect("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_CDROMDrive | Select-Object Drive,Caption,VolumeName,MediaType | ConvertTo-Json -Compress"], 20000);
    const drives = parseWindowsOptical(r.stdout || r.stderr);
    const discs = drives.map((d) => ({ letter: d.letter, path: d.path, name: d.name, hasVideo: Boolean(findVideoTs(d.path)) }));
    return { discs, error: discs.length ? undefined : "No optical drive was found." };
  });

  ipcMain.handle("player:pickDiscFolder", async () => {
    const r = await dialog.showOpenDialog(ctx.win()!, { title: "Choose a DVD drive or VIDEO_TS folder", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    ctx.allow(r.filePaths[0]);
    return r.filePaths[0];
  });

  ipcMain.handle("player:playDisc", async (_e, root: string, useUserVlc?: boolean): Promise<PlayResult> => {
    root = String(root);
    if (ctx.demo) {
      if (ctx.demoMedia) await open({ kind: "file", path: ctx.demoMedia, title: "HIGH_PLAINS_DRIFTER (DVD)" });
      return { ok: true, mode: "vobs", title: "HIGH_PLAINS_DRIFTER (DVD)", note: "Unprotected disc: playing the main title set with Spindle's bundled VLC engine." };
    }
    const isDrive = /^[A-Za-z]:\\?$/.test(root);
    if (!isDrive && !ctx.isAllowed(root)) return { ok: false, error: "Choose the disc or folder from Spindle first." };
    const d = inspectDvd(root);
    if ("error" in d) return { ok: false, error: d.error };
    const label = isDrive ? `${root.replace(/\\$/, "")} DVD` : path.basename(d.root);
    const protectedDisc = d.scrambled === true || Boolean(d.readError);
    if (!protectedDisc) {
      try {
        await open({ kind: "vobs", files: d.files, sizes: d.sizes, title: label });
        return { ok: true, mode: "vobs", title: label, note: "Playing the main title set directly (no menus). Times are approximate until each part has been read." };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    userVlc = await detectUserVlc();
    if (!userVlc.hasDvdcss) {
      return { ok: false, needsUserVlc: true, error: `This DVD is copy-protected (CSS). Spindle's bundled VLC engine doesn't include libdvdcss and Spindle has no decryption code of its own, so it can't play it. ${userVlc.note} Installing the 64-bit VLC from videolan.org lets Spindle hand the disc to it.` };
    }
    if (!useUserVlc) {
      return { ok: false, needsUserVlc: true, note: userVlc.note, error: "This DVD is copy-protected (CSS). Spindle can play it through your own VLC install, which includes libdvdcss." };
    }
    try {
      const mrl = `dvd:///${d.root.replace(/\\/g, "/").replace(/\/?$/, "/")}`;
      await open({ kind: "mrl", mrl, title: label }, undefined, true);
      return { ok: true, mode: "dvd", title: label, note: `Using your VLC at ${userVlc.dir ?? "the system"} for this protected disc (its libdvdcss does the decryption, not Spindle).` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("player:stop", () => manager.stop());

  ipcMain.handle("player:vsrSource", async (_e, file: string): Promise<VsrSource> => {
    file = String(file);
    if (ctx.demo) return { ok: false, reason: "Demo mode: RTX VSR needs a real Windows PC with an RTX GPU." };
    if (!ctx.isAllowed(file)) return { ok: false, reason: "Not an opened file." };
    const tools = aiToolPaths(ctx.loc);
    let note: string | undefined;
    try {
      const src = await probeSource(tools.ffprobe, file);
      const c = chromiumCanPlay(src.videoCodec, src.audio.map((a) => a.codec));
      if (!c.ok) return { ok: false, reason: c.reason };
      note = c.reason;
    } catch {
      note = "Couldn't check the codecs first; trying Chromium's player.";
    }
    return { ok: true, url: mediaUrlFor(file), note };
  });

  ipcMain.handle("library:list", () => {
    const s = ctx.settings();
    if (ctx.demo) return demoLibrary();
    const items = scanLibrary([s.outputDir, s.shrinkOutputDir ?? ""].filter(Boolean));
    for (const i of items) ctx.allow(i.path);
    return items;
  });

  ipcMain.handle("ai:tools", (): AiToolsStatus => {
    if (ctx.demo) return { ok: true, ffmpeg: "ffmpeg (bundled)", realesrgan: "realesrgan-ncnn-vulkan (bundled)" };
    const t = aiToolPaths(ctx.loc);
    return t.missing.length ? { ok: false, error: `Missing: ${t.missing.join(", ")}.` } : { ok: true, ffmpeg: t.ffmpeg, realesrgan: t.realesrgan };
  });

  ipcMain.handle("ai:probe", async (_e, file: string) => {
    if (ctx.demo) return { ok: true, source: DEMO_SOURCE };
    if (!ctx.isAllowed(String(file))) return { ok: false, error: "Not an opened file." };
    try {
      return { ok: true, source: await probeSource(aiToolPaths(ctx.loc).ffprobe, String(file)) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("ai:start", async (_e, file: string, options: AiOptions) => {
    if (ai && ["probing", "upscaling", "muxing"].includes(aiState.stage)) return { ok: false, error: "An upscale is already running." };
    if (ctx.demo) {
      sendAi(demoAiState());
      return { ok: true };
    }
    file = String(file);
    if (!ctx.isAllowed(file)) return { ok: false, error: "Not an opened file." };
    const tools = aiToolPaths(ctx.loc);
    if (tools.missing.length) return { ok: false, error: `Missing: ${tools.missing.join(", ")}.` };
    let outDir = path.dirname(file);
    try { fs.accessSync(outDir, fs.constants.W_OK); } catch { outDir = ctx.settings().outputDir; }
    const opts: AiOptions = { ...DEFAULT_AI, ...options };
    // Hardware auto-tune picks a Real-ESRGAN tile size from VRAM (0 = let Real-ESRGAN decide).
    if (!opts.tileSize && ctx.esrganTile?.()) opts.tileSize = ctx.esrganTile!();
    const t = titleFromName(file.split(/[\\/]/).pop() ?? file);
    const job = startAiJob(tools, { source: file, outDir, options: opts, workRoot: outDir, title: t.year ? `${t.title} (${t.year})` : t.title }, (s) => {
      if (s.output) ctx.allow(s.output);
      const was = aiState.stage;
      sendAi(s);
      if (was !== s.stage && (s.stage === "done" || s.stage === "failed")) ctx.onAiEnd?.(s);
    });
    ai = job;
    return { ok: true };
  });

  ipcMain.handle("ai:cancel", () => ai?.cancel());

  return {
    manager,
    shutdown: () => { ai?.cancel(); manager.shutdown(); },
    demoAi: () => sendAi(demoAiState()),
  };
}

function demoAiState(): AiJobState {
  return {
    stage: "upscaling", percent: 37.4, source: "C:\\Users\\Ben\\Videos\\Spindle\\High Plains Drifter (1973)\\High Plains Drifter (1973).mkv",
    framesDone: 61980, framesTotal: 165720, chunk: 130, chunks: 346, etaSec: 3 * 3600 + 22 * 60, fps: 8.6, startedAt: Date.now() - 2 * 3600 * 1000, log: [],
  };
}

function demoLibrary() {
  const base = "C:\\Users\\Ben\\Videos\\Spindle";
  const mk = (title: string, year: number, gb: number, days: number, upscaled = false) => ({
    path: `${base}\\${title} (${year})\\${title} (${year})${upscaled ? " (AI 1080p)" : ""}.mkv`,
    file: `${title} (${year})${upscaled ? " (AI 1080p)" : ""}.mkv`, title, year, sizeBytes: gb * 1e9, modified: Date.now() - days * 86400000, upscaled,
  });
  return [
    mk("High Plains Drifter", 1973, 2.1, 1),
    mk("High Plains Drifter", 1973, 4.6, 0, true),
    mk("The Iron Giant", 1999, 1.6, 3),
    mk("Spirited Away", 2001, 2.4, 6),
    mk("Paper Moon", 1973, 1.4, 9),
    mk("Local Hero", 1983, 1.8, 12),
  ];
}
