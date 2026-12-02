import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AppInfo, DiscRead, StartJobArgs, StartShrinkArgs, ToolReport } from "../shared/api";
import { pickMainTitle } from "../shared/mainTitle";
import { discInfoArgs, driveListArgs, parseDiscInfo, parseDrives, readSelectionRule, ruleKeepsAllTracks, withKeepAllRule } from "../shared/makemkv";
import { encoderAvailable, optionsFromSettings } from "../shared/size";
import type { DiscInfo, DriveInfo, JobState, MkvInfo, Settings, ToolStatus } from "../shared/types";
import { DEMO_LOG, DEMO_MKVS, demoDisc, demoDrives, demoJobSteps, demoShrinkJob, demoTools, type DemoScenario } from "./demo";
import { ejectDisc } from "./eject";
import { initialState, scanMkvFile, startJob, startShrinkQueue, type JobHandle } from "./job";
import { runStreaming } from "./run";
import { defaultSettings, SETTINGS_KEYS, SettingsStore } from "./settings";
import { detectTools, HANDBRAKE_DOWNLOAD_URL, MAKEMKV_DOWNLOAD_URL, makemkvSettingsPath, NVIDIA_DRIVER_URL, readMakemkvSettings, writeMakemkvSettings } from "./tools";

const argv = process.argv;
const argVal = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const userDataOverride = argVal("user-data");
if (userDataOverride) app.setPath("userData", userDataOverride);

const DEMO_SCENARIO = (argVal("demo-scenario") as DemoScenario | undefined) ?? (argv.includes("--demo") ? "ready" : undefined);
const DEMO = Boolean(DEMO_SCENARIO);
const AUTO = argVal("automation");

const log = (m: string) => console.log(`[spindle] ${m}`);
let win: BrowserWindow | null = null;
let store: SettingsStore;
let tools: ToolStatus | null = null;
let job: JobHandle | null = null;
let jobState: JobState = initialState();
let lastDrives: DriveInfo[] = [];
let lastRead: DiscInfo | null = null;
let lastReadDrive = -1;
const allowedReveal = new Set<string>();

const rootDir = () => (app.isPackaged ? path.dirname(app.getPath("exe")) : path.resolve(__dirname, ".."));

function send(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function allowReveal(p: string) {
  const t = path.resolve(p);
  allowedReveal.add(t);
  allowedReveal.add(path.dirname(t));
}

function canReveal(p: string): boolean {
  const t = path.resolve(p);
  const dirs = [store.get().outputDir, store.get().shrinkOutputDir].filter(Boolean) as string[];
  for (const d of dirs) {
    const r = path.resolve(d);
    if (t === r || t.startsWith(r + path.sep)) return true;
  }
  for (const a of allowedReveal) if (t === a || t.startsWith(a + path.sep)) return true;
  return false;
}

function trackRule(): ToolReport["trackRule"] {
  const file = makemkvSettingsPath();
  const rule = readSelectionRule(readMakemkvSettings(file) ?? "");
  return { keepsAll: ruleKeepsAllTracks(rule), rule, file };
}

async function toolReport(): Promise<ToolReport> {
  if (DEMO) {
    return { tools: demoTools(DEMO_SCENARIO!), trackRule: { keepsAll: true, file: "C:\\Users\\Ben\\.MakeMKV\\settings.conf" } };
  }
  const s = store.get();
  tools = await detectTools({ makemkvPath: s.makemkvPath, handbrakePath: s.handbrakePath });
  return { tools, trackRule: trackRule() };
}

function collectMakemkv(exe: string, args: string[], timeoutMs: number): Promise<{ text: string; code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let text = "";
    let timedOut = false;
    const h = runStreaming(exe, args, (l) => {
      text += l + "\n";
    });
    const t = setTimeout(() => {
      timedOut = true;
      h.cancel();
    }, timeoutMs);
    h.done.then((r) => {
      clearTimeout(t);
      resolve({ text, code: r.code, timedOut });
    });
  });
}

function isMkvPath(p: string): boolean {
  const n = path.resolve(p);
  return path.isAbsolute(n) && n.toLowerCase().endsWith(".mkv") && !n.includes("\0");
}

function createWindow() {
  const width = Number(argVal("width")) || 1180;
  const height = Number(argVal("height")) || 880;
  win = new BrowserWindow({
    width,
    height,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: "#12141a",
    title: "Spindle",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  win.on("closed", () => {
    win = null;
  });
}

function setJobState(s: JobState) {
  jobState = s;
  send("job:state", s);
}

function jobBusy(): boolean {
  return Boolean(job && !["done", "failed", "cancelled", "idle"].includes(jobState.stage));
}

function runDemoRip(name: string) {
  const requested = argVal("demo-job") as "rip" | "encode" | "done" | undefined;
  const kind = requested ?? (store.get().shrinkAfterRip ? "encode" : "rip");
  setJobState(demoJobSteps(kind, name)[0]);
  for (const l of DEMO_LOG) send("job:log", l);
}

function runDemoShrink() {
  const kind = argVal("demo-job") === "done" || DEMO_SCENARIO === "shrink-done" ? "done" : "encoding";
  setJobState(demoShrinkJob(kind));
  for (const l of DEMO_LOG.slice(-2)) send("job:log", l);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  store = new SettingsStore(path.join(app.getPath("userData"), "settings.json"), defaultSettings(app.getPath("videos")));
  if (DEMO) store.set({ acknowledgedNotice: argVal("notice") !== "show", outputDir: "C:\\Users\\Ben\\Videos\\Spindle" });

  ipcMain.handle("app:info", (): AppInfo => ({ version: app.getVersion(), demo: DEMO, demoScenario: DEMO_SCENARIO, platform: process.platform, settingsFile: makemkvSettingsPath() }));
  ipcMain.handle("tools:detect", toolReport);
  ipcMain.handle("tools:keepAll", () => {
    try {
      const file = makemkvSettingsPath();
      const backup = writeMakemkvSettings(withKeepAllRule(readMakemkvSettings(file) ?? ""), file);
      return { ok: true, backup };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("tools:browse", async (_e, kind: "makemkv" | "handbrake") => {
    const r = await dialog.showOpenDialog(win!, {
      title: kind === "makemkv" ? "Find makemkvcon64.exe" : "Find HandBrakeCLI.exe",
      properties: ["openFile"],
      filters: process.platform === "win32" ? [{ name: "Program", extensions: ["exe"] }] : [],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const base = path.basename(file).toLowerCase();
    if (kind === "makemkv" && !base.startsWith("makemkvcon")) throw new Error("That isn't makemkvcon. Look for makemkvcon64.exe in the MakeMKV folder.");
    if (kind === "handbrake" && !base.startsWith("handbrakecli")) throw new Error("That isn't HandBrakeCLI. The HandBrake app alone doesn't include it; download the CLI from handbrake.fr.");
    store.set(kind === "makemkv" ? { makemkvPath: file } : { handbrakePath: file });
    return toolReport();
  });
  ipcMain.handle("tools:download", (_e, kind: string) => {
    const url = kind === "makemkv" ? MAKEMKV_DOWNLOAD_URL : kind === "handbrake" ? HANDBRAKE_DOWNLOAD_URL : kind === "nvidia" ? NVIDIA_DRIVER_URL : null;
    if (url) return shell.openExternal(url);
  });

  ipcMain.handle("drives:list", async () => {
    if (DEMO) return { drives: (lastDrives = demoDrives(rootDir(), DEMO_SCENARIO!)) };
    if (!tools?.makemkv.path) await toolReport();
    if (!tools?.makemkv.path) return { drives: [], error: "MakeMKV isn't installed yet." };
    const r = await collectMakemkv(tools.makemkv.path, driveListArgs(), 120000);
    const drives = (lastDrives = parseDrives(r.text));
    const problems = parseDiscInfo(r.text).problems;
    return { drives, error: problems[0] };
  });

  ipcMain.handle("disc:read", async (_e, driveIndex: number): Promise<DiscRead & { error?: string }> => {
    const empty: DiscRead = { disc: { titles: [], messages: [], problems: [] }, pick: { index: null, confidence: "low", summary: "", scores: [] } };
    lastReadDrive = driveIndex;
    if (DEMO) {
      await new Promise((r) => setTimeout(r, 300));
      const d = demoDisc(rootDir(), DEMO_SCENARIO!);
      lastRead = d.disc;
      return d;
    }
    if (!tools?.makemkv.path) return { ...empty, error: "MakeMKV isn't installed yet." };
    const r = await collectMakemkv(tools.makemkv.path, discInfoArgs(driveIndex, store.get().minLengthSec), 600000);
    if (r.timedOut) return { ...empty, error: "Reading the disc took too long. Clean the disc and try again." };
    const disc = parseDiscInfo(r.text);
    if (!disc.titles.length) {
      return { ...empty, disc, error: disc.problems[0] || "No titles were found. Check the disc is a readable DVD." };
    }
    lastRead = disc;
    const pick = pickMainTitle(disc.titles, { minFeatureSec: 20 * 60 });
    return { disc, pick, error: undefined };
  });

  ipcMain.handle("settings:get", () => store.get());
  ipcMain.handle("settings:set", (_e, patch: Partial<Settings>) => {
    const clean: Partial<Settings> = {};
    for (const k of SETTINGS_KEYS) if (k in patch) (clean as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
    return store.set(clean);
  });
  ipcMain.handle("folder:choose", async () => {
    const r = await dialog.showOpenDialog(win!, { title: "Choose a folder", properties: ["openDirectory", "createDirectory"] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  ipcMain.handle("mkv:pick", async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: "Choose MKV files to make smaller",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Matroska video", extensions: ["mkv"] }],
    });
    if (r.canceled) return null;
    return r.filePaths.filter(isMkvPath);
  });
  ipcMain.handle("mkv:scan", async (_e, file: string): Promise<MkvInfo> => {
    if (typeof file !== "string" || !isMkvPath(file)) return { path: String(file || ""), name: "", sizeBytes: 0, error: "Only MKV files can be made smaller here." };
    if (DEMO) {
      const found = DEMO_MKVS.find((m) => m.path === file);
      if (found) return found;
      return { path: file, name: path.basename(file), sizeBytes: 6_912_000_000, durationSec: 6756, width: 720, height: 480, displayWidth: 854, audioTracks: 3, subtitleTracks: 3, chapters: 24 };
    }
    if (!tools?.handbrake.path) await toolReport();
    if (!tools?.handbrake.path) return { path: file, name: path.basename(file), sizeBytes: 0, error: "HandBrakeCLI isn't installed yet." };
    allowReveal(file);
    return scanMkvFile(tools.handbrake.path, file);
  });

  ipcMain.handle("job:start", async (_e, a: StartJobArgs) => {
    if (jobBusy()) return { ok: false, error: "A job is already running." };
    const s = store.get();
    const name = String(a.movieName || "Movie").slice(0, 150);
    if (DEMO) {
      runDemoRip(name);
      return { ok: true };
    }
    if (!tools?.makemkv.path) return { ok: false, error: "MakeMKV isn't installed yet." };
    const title = lastRead?.titles.find((t) => t.index === a.titleIndex);
    if (!title) return { ok: false, error: "Read the disc again, then pick a title." };
    if (s.shrinkAfterRip) {
      if (!tools.handbrake.path) return { ok: false, error: "HandBrakeCLI isn't installed, so the movie can't be made smaller. Turn off Shrink after ripping to keep a lossless copy, or install HandBrakeCLI." };
      if (s.encoder.startsWith("nvenc") && !encoderAvailable(s.encoder, tools.handbrake.nvencEncoders)) {
        return { ok: false, error: "This HandBrakeCLI has no NVIDIA encoders. Install the standard Windows build from handbrake.fr, or pick the CPU encoder." };
      }
    }
    const audioTracks = title.streams.filter((st) => st.kind === "audio").length;
    const video = title.streams.find((st) => st.kind === "video");
    const [width, height] = (video?.resolution || "").split("x").map((n) => parseInt(n, 10));
    job = startJob(
      {
        makemkvPath: tools.makemkv.path,
        handbrakePath: tools.handbrake.path,
        driveIndex: a.driveIndex,
        title,
        movieName: name,
        outputDir: s.outputDir,
        shrink: s.shrinkAfterRip,
        keepLossless: s.keepLossless,
        encode: s.shrinkAfterRip
          ? optionsFromSettings(s, { durationSec: title.durationSec, audioTracks, deinterlace: true })
          : undefined,
        minLengthSec: s.minLengthSec,
      },
      { onState: setJobState, onLog: (l) => send("job:log", l) },
    );
    void width;
    void height;
    void job.done.then(async (end) => {
      for (const p of end.outputs) allowReveal(p);
      const device = lastDrives.find((d) => d.index === lastReadDrive)?.device;
      if (end.stage === "done" && s.ejectWhenDone && device) {
        const ok = await ejectDisc(device);
        send("job:log", ok ? "Disc ejected." : "Couldn't eject the disc automatically.");
      }
    });
    return { ok: true };
  });

  ipcMain.handle("job:shrink", async (_e, a: StartShrinkArgs) => {
    if (jobBusy()) return { ok: false, error: "A job is already running." };
    const s = store.get();
    const paths = (a.paths || []).filter(isMkvPath);
    if (!paths.length) return { ok: false, error: "Add at least one MKV file." };
    if (DEMO) {
      runDemoShrink();
      return { ok: true };
    }
    if (!tools?.handbrake.path) await toolReport();
    if (!tools?.handbrake.path) return { ok: false, error: "HandBrakeCLI isn't installed, so files can't be made smaller." };
    if (s.encoder.startsWith("nvenc") && !encoderAvailable(s.encoder, tools.handbrake.nvencEncoders)) {
      return { ok: false, error: "This HandBrakeCLI has no NVIDIA encoders. Install the standard Windows build from handbrake.fr, or pick the CPU encoder." };
    }
    const items: MkvInfo[] = [];
    for (const p of paths) {
      const info = await scanMkvFile(tools.handbrake.path, p);
      if (info.error && !info.sizeBytes) return { ok: false, error: `${path.basename(p)}: ${info.error}` };
      allowReveal(p);
      items.push(info);
    }
    job = startShrinkQueue(
      {
        handbrakePath: tools.handbrake.path,
        items,
        outputDir: s.shrinkOutputDir || undefined,
        options: optionsFromSettings(s),
        deleteOriginal: s.deleteOriginal,
      },
      { onState: setJobState, onLog: (l) => send("job:log", l) },
    );
    void job.done.then((end) => {
      for (const p of end.outputs) allowReveal(p);
    });
    return { ok: true };
  });

  ipcMain.handle("job:cancel", () => job?.cancel());
  ipcMain.handle("job:reveal", (_e, p: string) => {
    if (typeof p !== "string" || !canReveal(p)) return;
    shell.showItemInFolder(path.resolve(p));
  });
  ipcMain.handle("disc:eject", (_e, driveIndex: number) => {
    const device = lastDrives.find((d) => d.index === driveIndex)?.device;
    return DEMO ? true : device ? ejectDisc(device) : false;
  });

  createWindow();
  win?.webContents.on("did-finish-load", () => {
    if (DEMO_SCENARIO === "shrink-done") setJobState(demoShrinkJob("done"));
    else send("job:state", jobState);
  });

  if (AUTO) {
    try {
      await runAutomation(AUTO);
    } catch (err) {
      log(`automation failed: ${err instanceof Error ? err.message : err}`);
      app.exit(1);
    }
  }
});

app.on("window-all-closed", () => {
  job?.cancel();
  app.quit();
});

async function runAutomation(file: string) {
  const steps = JSON.parse(fs.readFileSync(file, "utf8")) as Array<Record<string, unknown>>;
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("window load timeout")), 30000);
    win?.webContents.once("did-finish-load", () => {
      clearTimeout(t);
      resolve();
    });
  });
  for (const step of steps) {
    if (step.wait) await new Promise((r) => setTimeout(r, Number(step.wait)));
    if (typeof step.js === "string") await win!.webContents.executeJavaScript(step.js, true);
    if (typeof step.shot === "string") {
      const img = await win!.webContents.capturePage();
      fs.writeFileSync(String(step.shot), img.toPNG());
      log(`shot ${step.shot}`);
    }
  }
  log("automation done");
  app.exit(0);
}
