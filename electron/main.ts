import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AppInfo, DiscRead, StartJobArgs, ToolReport } from "../shared/api";
import { pickMainTitle } from "../shared/mainTitle";
import { discInfoArgs, driveListArgs, parseDiscInfo, parseDrives, readSelectionRule, ruleKeepsAllTracks, withKeepAllRule } from "../shared/makemkv";
import type { DiscInfo, DriveInfo, JobState, Settings, ToolStatus } from "../shared/types";
import { DEMO_LOG, demoDisc, demoDrives, demoJobSteps, demoTools, type DemoScenario } from "./demo";
import { ejectDisc } from "./eject";
import { initialState, startJob, type JobHandle } from "./job";
import { runStreaming } from "./run";
import { defaultSettings, SettingsStore } from "./settings";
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
// Kept in main so the renderer can only ask to rip a title that was really read from the disc.
let lastDrives: DriveInfo[] = [];
let lastRead: DiscInfo | null = null;
let lastReadDrive = -1;

const rootDir = () => (app.isPackaged ? path.dirname(app.getPath("exe")) : path.resolve(__dirname, ".."));

function send(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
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

/** Run MakeMKV to completion, returning its robot output. Gives up after `timeoutMs`. */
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

function createWindow() {
  const width = Number(argVal("width")) || 1180;
  const height = Number(argVal("height")) || 800;
  win = new BrowserWindow({
    width,
    height,
    minWidth: 960,
    minHeight: 640,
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
  // Only the app's own page may load; links go to the system browser only from our fixed list.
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

function runDemoJob(name: string) {
  const kind = (argVal("demo-job") as "rip" | "encode" | "done" | undefined) ?? (store.get().preset === "none" ? "rip" : "encode");
  setJobState(demoJobSteps(kind, name)[0]);
  for (const l of DEMO_LOG) send("job:log", l);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  store = new SettingsStore(path.join(app.getPath("userData"), "settings.json"), defaultSettings(app.getPath("videos")));
  if (DEMO) store.set({ acknowledgedNotice: argVal("notice") !== "show", outputDir: "C:\\Users\\Ben\\Videos\\Spindle" });

  ipcMain.handle("app:info", (): AppInfo => ({ version: app.getVersion(), demo: DEMO, platform: process.platform, settingsFile: makemkvSettingsPath() }));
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
    const allowed: (keyof Settings)[] = ["outputDir", "preset", "keepLossless", "ejectWhenDone", "minLengthSec", "acknowledgedNotice"];
    const clean: Partial<Settings> = {};
    for (const k of allowed) if (k in patch) (clean as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
    return store.set(clean);
  });
  ipcMain.handle("folder:choose", async () => {
    const r = await dialog.showOpenDialog(win!, { title: "Choose where movies are saved", properties: ["openDirectory", "createDirectory"] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });

  ipcMain.handle("job:start", async (_e, a: StartJobArgs) => {
    if (job && !["done", "failed", "cancelled", "idle"].includes(jobState.stage)) return { ok: false, error: "A rip is already running." };
    const s = store.get();
    const name = String(a.movieName || "Movie").slice(0, 150);
    if (DEMO) {
      runDemoJob(name);
      return { ok: true };
    }
    if (!tools?.makemkv.path) return { ok: false, error: "MakeMKV isn't installed yet." };
    const title = lastRead?.titles.find((t) => t.index === a.titleIndex);
    if (!title) return { ok: false, error: "Read the disc again, then pick a title." };
    const wantsEncode = s.preset !== "none";
    if (wantsEncode && !tools.handbrake.path) return { ok: false, error: "HandBrakeCLI isn't installed, so the movie can't be re-encoded." };
    if (wantsEncode && s.preset.startsWith("nvenc") && tools.handbrake.nvencEncoders.length === 0) {
      return { ok: false, error: "This HandBrakeCLI has no NVIDIA encoders. Install the standard Windows build from handbrake.fr, or pick the CPU preset." };
    }
    job = startJob(
      {
        makemkvPath: tools.makemkv.path,
        handbrakePath: tools.handbrake.path,
        driveIndex: a.driveIndex,
        title,
        movieName: name,
        outputDir: s.outputDir,
        preset: s.preset,
        keepLossless: s.keepLossless,
        minLengthSec: s.minLengthSec,
      },
      { onState: setJobState, onLog: (l) => send("job:log", l) },
    );
    void job.done.then(async (end) => {
      const device = lastDrives.find((d) => d.index === lastReadDrive)?.device;
      if (end.stage === "done" && s.ejectWhenDone && device) {
        const ok = await ejectDisc(device);
        send("job:log", ok ? "Disc ejected." : "Couldn't eject the disc automatically.");
      }
    });
    return { ok: true };
  });
  ipcMain.handle("job:cancel", () => job?.cancel());
  ipcMain.handle("job:reveal", (_e, p: string) => {
    const out = path.resolve(store.get().outputDir);
    const target = path.resolve(p);
    if (target.startsWith(out + path.sep) || target === out) shell.showItemInFolder(target);
  });
  ipcMain.handle("disc:eject", (_e, driveIndex: number) => {
    const device = lastDrives.find((d) => d.index === driveIndex)?.device;
    return DEMO ? true : device ? ejectDisc(device) : false;
  });

  createWindow();
  win?.webContents.on("did-finish-load", () => send("job:state", jobState));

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
