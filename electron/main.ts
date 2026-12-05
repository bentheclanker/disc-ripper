import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, screen, session, shell } from "electron";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AppInfo, BrowseKind, DiscRead, DownloadKind, GameStartArgs, SecretStatus, StartJobArgs, StartShrinkArgs, ToolReport } from "../shared/api";
import { pickMainTitle } from "../shared/mainTitle";
import { discInfoArgs, driveListArgs, parseDiscInfo, parseDrives, readSelectionRule, ruleKeepsAllTracks, withKeepAllRule } from "../shared/makemkv";
import { encoderAvailable, optionsFromSettings } from "../shared/size";
import type { DiscInfo, DriveInfo, JobState, MkvInfo, Settings, ToolStatus } from "../shared/types";
import { DEMO_GAMES, DEMO_LOG, DEMO_MKVS, DEMO_MOVIE, demoDisc, demoDrives, demoJobSteps, demoShrinkJob, demoTools, type DemoScenario } from "./demo";
import { ejectDisc } from "./eject";
import { initialState, scanMkvFile, startJob, startShrinkQueue, type JobHandle } from "./job";
import { runCollect, runStreaming } from "./run";
import { defaultSettings, SETTINGS_KEYS, SettingsStore } from "./settings";
import { bundledExe, detectTools, DOLPHIN_DOWNLOAD_URL, findEmulator, HANDBRAKE_DOWNLOAD_URL, IGDB_DEV_URL, MAKEMKV_DOWNLOAD_URL, makemkvSettingsPath, NVIDIA_DRIVER_URL, readMakemkvSettings, SCREENSCRAPER_URL, TMDB_API_URL, writeMakemkvSettings } from "./tools";
import { startGameJob, initialGameState, type GameJobState } from "./gameJob";
import { GameLibrary } from "./library";
import { asDataUrl, downloadFile, igdbSearch, tmdbLoad, tmdbSearch } from "./media";
import { SecretStore, type SecretId } from "./secrets";
import { EMULATORS, emulatorsFor, platformById, type GamePlatform } from "../shared/games";
import { parseDat } from "../shared/dat";
import { parseWindowsOptical } from "../shared/optical";
import { registerPlayer } from "./playerIpc";
import { handleMediaRequest, MEDIA_SCHEME } from "./player/mediaProtocol";
import { Background, trayIconPath } from "./background";
import { BatchRunner } from "./batch";
import { DiscWatcher, type DriveMedia } from "./discWatch";
import { scanWithFreemkv } from "./freemkvEngine";
import { minutesText, timeoutsFrom } from "../shared/driveWait";
import { detectHardware, type HardwareReport } from "./hardware";
import { WatchService } from "./watchFolders";
import { FREEMKV_URL, freemkvSource } from "../shared/freemkv";
import { startsHidden, type DiscChoice, type DiscPromptInfo } from "../shared/background";
import type { BatchOptions, BatchState } from "../shared/batch";
import { newWatchFolder, type WatchFolder } from "../shared/watch";
import { allowedBrowserUrl } from "../shared/browserUpscale";
import { withRuntimeMatch } from "../shared/movieMeta";
import { prettyDiscName } from "../shared/naming";
import { DEMO_BATCH, DEMO_WATCH, demoFolder } from "./demo";
import { FolderCompressor } from "./folderCompress";
import type { FolderOptions, FolderState } from "../shared/folderChd";
import { GamesHub, registerGamesHub, type HubDeps } from "./gamesHub";
import { parseLaunchGameArgs } from "../shared/steam";
import { buildPlan, materialisePlan } from "./emuLaunch";
import { emulatorLaunchArgs, planEmuUpscale, type EmuUpscaleOverride } from "../shared/emuUpscale";
import type { EmulatorId } from "../shared/games";

const argv = process.argv;
const argVal = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const userDataOverride = argVal("user-data");
if (userDataOverride) app.setPath("userData", userDataOverride);

const DEMO_SCENARIO = (argVal("demo-scenario") as DemoScenario | undefined) ?? (argv.includes("--demo") ? "ready" : undefined);
const DEMO = Boolean(DEMO_SCENARIO);
const AUTO = argVal("automation");

let logFile: string | undefined;
/** Console plus a small rolling log file in the user-data folder (spindle.log), so a failed run can be examined later. */
const log = (m: string) => {
  console.log(`[spindle] ${m}`);
  try {
    if (!logFile && app.isReady()) {
      logFile = path.join(app.getPath("userData"), "spindle.log");
      try { if (fs.statSync(logFile).size > 1_000_000) fs.renameSync(logFile, `${logFile}.1`); } catch { /* none yet */ }
    }
    if (logFile) fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`);
  } catch { /* logging must never break the app */ }
};
const HIDDEN = startsHidden(argv);
const BROWSER_PARTITION = "persist:spindle-browser";
// Tests use short sample discs; real movies are at least 20 minutes.
const MIN_FEATURE_SEC = Number(process.env.SPINDLE_MIN_FEATURE_SEC) || 20 * 60;

// Second launch (e.g. from the Start menu while Spindle sits in the tray): show the existing window.
if (!AUTO && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => { if (!handleLaunchGameArgs(argv)) showWindow(); });
}
if (process.platform === "win32") app.setAppUserModelId("com.bentheclanker.spindle");

// RTX VSR mode streams local files into a <video> element through this scheme.
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
// Lets the <video> path switch audio tracks (HTMLMediaElement.audioTracks).
app.commandLine.appendSwitch("enable-blink-features", "AudioVideoTracks");
let player: ReturnType<typeof registerPlayer> | null = null;
let win: BrowserWindow | null = null;
let store: SettingsStore;
let tools: ToolStatus | null = null;
let job: JobHandle | null = null;
let jobState: JobState = initialState();
let lastDrives: DriveInfo[] = [];
let lastRead: DiscInfo | null = null;
let lastReadDrive = -1;
let background: Background;
let discWatcher: DiscWatcher;
let watchService: WatchService | null = null;
let batch: BatchRunner;
let folderCompressor: FolderCompressor;
let demoFolderState: FolderState | null = null;
let batchState: BatchState | null = null;
let hwReport: HardwareReport | null = null;
let hub: GamesHub;
/** Steam shortcuts start Spindle with --launch-game=<id>; start that game in its emulator. */
let pendingLaunch: string[] | null = null;
function handleLaunchGameArgs(argv: string[]): boolean {
  const req = parseLaunchGameArgs(argv);
  if (!req) return false;
  if (!hub) { pendingLaunch = argv; return true; }
  void hub.launch(req.gameId, req.emulatorId).then((r) => { if (!r.ok) log(`Steam shortcut launch failed: ${r.error}`); });
  return true;
}
let jobKind: "rip" | "shrink" = "rip";
let jobName = "";
const allowedReveal = new Set<string>();
let secrets: SecretStore;
let library: GameLibrary;
let gameHandle: { done: Promise<GameJobState>; cancel: () => void } | null = null;
let gameState: GameJobState = initialGameState();
const importedDats: { file: string; name: string; version?: string; games: number; xml: string }[] = [];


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
  const st = store.get();
  const dirs = [st.outputDir, st.shrinkOutputDir, st.gamesDir, app.getPath("userData")].filter(Boolean) as string[];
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
  const bundle = { isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: path.resolve(__dirname, "..") };
  tools = await detectTools({
    makemkvPath: s.makemkvPath,
    freemkvPath: s.freemkvPath,
    handbrakePath: s.useBundledHandbrake === false ? s.handbrakePath : s.handbrakePath,
    useBundledHandbrake: s.useBundledHandbrake !== false,
    bundledHandbrake: bundledExe("handbrake", bundle),
    bundledChdman: bundledExe("chdman", bundle),
    dolphinToolPath: s.emulatorPaths?.dolphinTool,
    chdmanPath: s.chdmanPath,
  });
  return { tools, trackRule: trackRule() };
}

function discTimeouts() {
  const st = store?.get();
  return timeoutsFrom({ driveListSec: st?.driveListTimeoutSec, discScanSec: st?.discScanTimeoutSec, driveReadySec: st?.driveReadyWaitSec });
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
    show: !HIDDEN,
    icon: path.join(__dirname, "tray.png"),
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
      // The Browser tab is a <webview>; will-attach-webview below locks down every one.
      webviewTag: true,
    },
  });
  win.removeMenu();
  win.webContents.on("will-attach-webview", (e, prefs, params) => {
    // Only Spindle's own browser tab, in its own session, with Spindle's upscaler preload and nothing else.
    delete (prefs as Record<string, unknown>).preloadURL;
    prefs.preload = path.join(__dirname, "browserGuest.cjs");
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
    prefs.partition = BROWSER_PARTITION;
    if (params.src && !allowedBrowserUrl(params.src)) e.preventDefault();
  });
  win.webContents.on("did-attach-webview", (_e, wc) => {
    // Pop-ups open in the same tab instead of new windows.
    wc.setWindowOpenHandler(({ url }) => {
      if (allowedBrowserUrl(url)) void wc.loadURL(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (ev, url) => { if (!allowedBrowserUrl(url)) ev.preventDefault(); });
  });
  if (background) background.attach(win);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  win.on("closed", () => {
    win = null;
  });
}

function setJobState(s: JobState) {
  const was = jobState.stage;
  jobState = s;
  send("job:state", s);
  batch?.onJob(s);
  if (was !== s.stage && (s.stage === "done" || s.stage === "failed") && !DEMO) {
    const detail = s.stage === "failed" ? s.error : s.savedPercent ? `${Math.round(s.savedPercent)}% smaller.` : undefined;
    if (!batch?.active) background?.jobEnded(jobKind, s.stage === "done", jobName || "Spindle", detail);
  }
  background?.refresh();
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win!.isMinimized()) win!.restore();
  win!.show();
  win!.focus();
}

function engine(): "makemkv" | "freemkv" {
  return store.get().ripEngine === "freemkv" ? "freemkv" : "makemkv";
}

function sourceFor(d: DriveInfo): string {
  return /^[a-z]+:\/\//i.test(d.device) ? d.device : freemkvSource(d.device, process.platform);
}

function letterOf(d: DriveInfo): string {
  return /^([A-Za-z]):/.exec(d.device)?.[1]?.toUpperCase() ?? "";
}

const NO_FREEMKV = "freemkv isn't set up. Install it yourself from its GitHub releases and choose freemkv.exe in Options → Rip engine, or switch back to MakeMKV.";

async function listDrivesAny(): Promise<{ drives: DriveInfo[]; error?: string }> {
  if (DEMO) return { drives: (lastDrives = demoDrives(rootDir(), DEMO_SCENARIO!)) };
  if (engine() === "freemkv") {
    if (!tools?.freemkv?.path) await toolReport();
    if (!tools?.freemkv?.path) return { drives: [], error: NO_FREEMKV };
    const testSource = process.env.SPINDLE_FREEMKV_SOURCE;
    let drives: DriveInfo[];
    if (testSource) {
      const label = process.env.SPINDLE_FREEMKV_LABEL || path.basename(testSource.replace(/^[a-z]+:\/\//i, "").replace(/[\\/]+$/, ""));
      drives = [{ index: 0, state: "inserted", driveName: "freemkv source", discName: label, device: testSource }];
    } else if (process.platform === "win32" || process.env.SPINDLE_FAKE_DISCS) {
      const media: DriveMedia[] = await discWatcher.read();
      // (Test harness rows may carry a freemkv source URL in place of a real drive.)
      drives = media.map((m, i) => ({ index: i, state: m.loaded ? "inserted" : "empty", driveName: m.caption || `Drive ${m.letter}:`, discName: m.label || "", device: m.source || `${m.letter}:` }));
    } else {
      drives = [{ index: 0, state: "unknown", driveName: "Default optical drive (freemkv picks it)", discName: "", device: "disc://" }];
    }
    lastDrives = drives;
    return { drives, error: drives.length ? undefined : "No optical drives found." };
  }
  if (!tools?.makemkv.path) await toolReport();
  if (!tools?.makemkv.path) return { drives: [], error: "MakeMKV isn't installed yet." };
  const tmo = discTimeouts();
  const r = await collectMakemkv(tools.makemkv.path, driveListArgs(), tmo.driveListSec * 1000);
  if (r.timedOut) log(`makemkvcon drive list timed out after ${tmo.driveListSec}s`);
  const drives = (lastDrives = parseDrives(r.text));
  const problems = parseDiscInfo(r.text).problems;
  return { drives, error: problems[0] || (r.timedOut ? `MakeMKV took longer than ${minutesText(tmo.driveListSec)} to list the drives. Allow more time in Options › Disc reading timeouts, or close other programs using the drive.` : undefined) };
}

async function readDiscAny(driveIndex: number): Promise<DiscRead & { error?: string }> {
  const empty: DiscRead = { disc: { titles: [], messages: [], problems: [] }, pick: { index: null, confidence: "low", summary: "", scores: [] } };
  lastReadDrive = driveIndex;
  if (DEMO) {
    await new Promise((r) => setTimeout(r, 300));
    const d = demoDisc(rootDir(), DEMO_SCENARIO!);
    lastRead = d.disc;
    return d;
  }
  if (engine() === "freemkv") {
    if (!tools?.freemkv?.path) await toolReport();
    if (!tools?.freemkv?.path) return { ...empty, error: NO_FREEMKV };
    const d = lastDrives.find((x) => x.index === driveIndex);
    if (!d) return { ...empty, error: "Refresh the drive list first." };
    const r = await scanWithFreemkv(tools.freemkv.path, sourceFor(d), discTimeouts().discScanSec * 1000);
    for (const l of r.log.split("\n").filter(Boolean).slice(-40)) send("job:log", l);
    const minSec = store.get().minLengthSec;
    const disc = { ...r.disc, titles: r.disc.titles.filter((t) => !t.durationSec || t.durationSec >= minSec || r.disc.titles.length === 1) };
    if (r.error || !disc.titles.length) return { ...empty, disc, error: r.error || "freemkv found no titles. Check the disc, or try MakeMKV." };
    if (!disc.volumeName && d.discName) disc.volumeName = d.discName;
    lastRead = disc;
    return { disc, pick: pickMainTitle(disc.titles, { minFeatureSec: MIN_FEATURE_SEC }), error: undefined };
  }
  if (!tools?.makemkv.path) return { ...empty, error: "MakeMKV isn't installed yet." };
  const tmo = discTimeouts();
  const t0 = Date.now();
  const r = await collectMakemkv(tools.makemkv.path, discInfoArgs(driveIndex, store.get().minLengthSec), tmo.discScanSec * 1000);
  log(`makemkvcon info disc:${driveIndex} took ${Math.round((Date.now() - t0) / 1000)}s${r.timedOut ? " and was stopped (timeout)" : ""}, exit ${r.code}`);
  if (r.timedOut) return { ...empty, error: `Reading the disc took longer than ${minutesText(tmo.discScanSec)}, so Spindle stopped it. Protected discs can be slow: allow more time in Options › Disc reading timeouts, or clean the disc and try again.` };
  const disc = parseDiscInfo(r.text);
  if (!disc.titles.length) {
    return { ...empty, disc, error: disc.problems[0] || "No titles were found. Check the disc is a readable DVD." };
  }
  lastRead = disc;
  const pick = pickMainTitle(disc.titles, { minFeatureSec: MIN_FEATURE_SEC });
  return { disc, pick, error: undefined };
}

async function ejectAny(driveIndex: number): Promise<boolean> {
  if (DEMO) return true;
  const fake = process.env.SPINDLE_FAKE_DISCS;
  const d = lastDrives.find((x) => x.index === driveIndex);
  if (fake) {
    // Test harness: "eject" marks the fake drive empty.
    try {
      const rows = JSON.parse(fs.readFileSync(fake, "utf8")) as { letter: string; loaded: boolean }[];
      const letter = d ? letterOf(d) : "";
      for (const r of rows) if (!letter || r.letter.toUpperCase() === letter) r.loaded = false;
      fs.writeFileSync(fake, JSON.stringify(rows));
      return true;
    } catch { return false; }
  }
  if (!d || /^[a-z]+:\/\//i.test(d.device)) return false;
  return ejectDisc(d.device);
}

interface RipOptions { shrink?: boolean }

async function beginRip(a: StartJobArgs, opts: RipOptions = {}): Promise<{ ok: boolean; error?: string }> {
  if (jobBusy()) return { ok: false, error: "A job is already running." };
  const s = store.get();
  const name = String(a.movieName || "Movie").slice(0, 150);
  const shrink = opts.shrink ?? s.shrinkAfterRip;
  jobKind = "rip";
  jobName = name;
  if (DEMO) {
    runDemoRip(name);
    return { ok: true };
  }
  const eng = engine();
  if (eng === "makemkv" && !tools?.makemkv.path) return { ok: false, error: "MakeMKV isn't installed yet." };
  if (eng === "freemkv" && !tools?.freemkv?.path) return { ok: false, error: NO_FREEMKV };
  const title = lastRead?.titles.find((t) => t.index === a.titleIndex);
  if (!title) return { ok: false, error: "Read the disc again, then pick a title." };
  if (shrink) {
    if (!tools!.handbrake.path) return { ok: false, error: "HandBrakeCLI isn't installed, so the movie can't be made smaller. Turn off Shrink after ripping to keep a lossless copy, or install HandBrakeCLI." };
    if (s.encoder.startsWith("nvenc") && !encoderAvailable(s.encoder, tools!.handbrake.nvencEncoders)) {
      return { ok: false, error: "This HandBrakeCLI has no NVIDIA encoders. Install the standard Windows build from handbrake.fr, or pick the CPU encoder." };
    }
  }
  const drive = lastDrives.find((d) => d.index === a.driveIndex);
  if (eng === "freemkv" && !drive) return { ok: false, error: "Refresh the drive list first." };
  const audioTracks = title.streams.filter((st) => st.kind === "audio").length;
  job = startJob(
    {
      makemkvPath: tools!.makemkv.path ?? "",
      handbrakePath: tools!.handbrake.path,
      engine: eng === "freemkv" ? { kind: "freemkv", path: tools!.freemkv!.path!, source: sourceFor(drive!) } : { kind: "makemkv" },
      driveIndex: a.driveIndex,
      title,
      movieName: name,
      outputDir: s.outputDir,
      shrink,
      keepLossless: s.keepLossless,
      encode: shrink ? optionsFromSettings(s, { durationSec: title.durationSec, audioTracks, deinterlace: true }) : undefined,
      minLengthSec: s.minLengthSec,
      plexLayout: Boolean(a.usePlexLayout ?? (s.plexFolders && (a.movieTitle || s.movieDetails))),
      movieTitle: a.movieTitle,
      movieYear: a.movieYear,
      posterFile: await resolvePoster(a.posterFile, a.posterUrl),
    },
    { onState: setJobState, onLog: (l) => send("job:log", l) },
  );
  log(`Rip started: "${name}" title ${a.titleIndex} on drive ${a.driveIndex} with ${eng}${batch?.active ? " (batch)" : ""}${shrink ? ", then shrink" : ""}`);
  void job.done.then(async (end) => {
    log(`Rip ended: "${name}" ${end.stage}${end.error ? ` — ${end.error}` : ""}`);
    for (const p of end.outputs) allowReveal(p);
    if (end.stage === "done" && s.ejectWhenDone && !batch.active) {
      const ok = await ejectAny(a.driveIndex);
      send("job:log", ok ? "Disc ejected." : "Couldn't eject the disc automatically.");
    }
  });
  return { ok: true };
}

/** Background: a disc went in. Ask (never act silently) unless a batch is collecting discs. */
function onDiscInserted(d: DriveMedia) {
  if (batch.active || !store.get().discPrompt) return;
  const label = d.label || "";
  const name = label ? prettyDiscName(label) || label : "Unlabelled disc";
  if (jobBusy()) {
    background.notify(`Disc in ${d.letter}: ${name}`, "Spindle is busy with another rip. Open Spindle when it's done to rip this disc.");
    return;
  }
  background.askDisc({ letter: d.letter, label, name, engine: engine(), shrink: store.get().shrinkAfterRip, timeoutSec: 180 });
}

async function onDiscChoice(info: DiscPromptInfo, choice: DiscChoice) {
  if (choice === "ignore") return;
  if (choice === "open") {
    showWindow();
    send("background:openDisc", info.letter);
    return;
  }
  const { drives, error } = await listDrivesAny();
  const d = drives.find((x) => letterOf(x) === info.letter.toUpperCase() && x.state === "inserted") ?? drives.find((x) => x.state === "inserted");
  if (!d) return background.jobEnded("rip", false, info.name, error || `Couldn't find drive ${info.letter}:.`);
  send("job:log", `Reading the disc in ${info.letter}: (you chose ${choice === "rip" ? "rip only" : "rip and shrink"})…`);
  const r = await readDiscAny(d.index);
  if (r.error) return background.jobEnded("rip", false, info.name, r.error);
  if (r.pick.index === null || r.pick.confidence === "low") {
    background.notify(`Which title is the movie? (${info.name})`, "Spindle isn't sure which title is the main movie. Open Spindle to choose.");
    showWindow();
    send("background:openDisc", info.letter);
    return;
  }
  const res = await beginRip({ driveIndex: d.index, titleIndex: r.pick.index, movieName: info.name }, { shrink: choice === "rip-shrink" });
  if (!res.ok) background.jobEnded("rip", false, info.name, res.error);
}

function watchingCount(): number {
  const s = store.get();
  return s.watchEnabled ? (s.watchFolders ?? []).filter((f) => f.enabled).length : 0;
}

function watchInfo() {
  const s = store.get();
  if (DEMO) return { folders: s.watchFolders?.length ? s.watchFolders : DEMO_WATCH.folders, activity: DEMO_WATCH.activity, log: DEMO_WATCH.log, enabled: true };
  return { folders: s.watchFolders ?? [], activity: watchService?.current ?? [], log: (watchService?.processed ?? []).slice(-200).reverse(), enabled: s.watchEnabled };
}

function syncWatching() {
  if (!watchService || DEMO) return;
  if (watchingCount() > 0) watchService.start(Number(process.env.SPINDLE_WATCH_INTERVAL_MS) || 10_000);
  else watchService.stop();
  background?.refresh();
}

function syncDiscWatch() {
  if (DEMO) return;
  if (store.get().discPrompt || batch?.active) discWatcher.start();
  else discWatcher.stop();
}

async function hardware(refresh = false): Promise<HardwareReport> {
  if (hwReport && !refresh) return hwReport;
  if (!tools && !DEMO) await toolReport();
  hwReport = await detectHardware(DEMO ? ["nvenc_h264", "nvenc_h265", "nvenc_av1"] : tools?.handbrake.nvencEncoders, DEMO);
  return hwReport;
}

/** With auto-tune on, write the chosen defaults into settings. Turning it off keeps whatever the user set. */
async function applyHardware(force = false): Promise<Settings> {
  const s = store.get();
  if (!s.hwAuto && !force) return s;
  const hw = await hardware();
  return store.set({ encoder: hw.tune.shrinkEncoder, encoderSpeed: hw.tune.encoderSpeed, parallelJobs: hw.tune.parallelJobs, esrganTile: hw.tune.esrganTile, ...(force ? { hwAuto: true } : {}) });
}

function jobBusy(): boolean {
  return Boolean(job && !["done", "failed", "cancelled", "idle"].includes(jobState.stage)) || gameBusy();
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
  secrets = new SecretStore(path.join(app.getPath("userData"), "secrets.json"), safeStorage);
  library = new GameLibrary(path.join(app.getPath("userData"), "games.json"));
  loadImportedDats();
  hub = new GamesHub({
    library, store, secrets, dats: importedDats, demo: DEMO, win: () => win, send,
    hardware: () => hardware(),
    displayHeight: () => { try { const dd = screen.getPrimaryDisplay(); return Math.round(dd.size.height * (dd.scaleFactor || 1)); } catch { return undefined; } },
    chdmanPath: async () => (await toolReport()).tools.chdman.path,
    log,
    demoGames: DEMO_GAMES,
  });
  registerGamesHub(hub, hub.deps);
  if (DEMO) {
    const demoPatch: Partial<import("../shared/types").Settings> = {
      acknowledgedNotice: argVal("notice") !== "show",
      outputDir: "C:\\Users\\Ben\\Videos\\Spindle",
      gamesDir: "C:\\Users\\Ben\\Videos\\Spindle\\Games",
      movieDetails: DEMO_SCENARIO === "movie-details" || argVal("notice") === "show" ? DEMO_SCENARIO === "movie-details" : false,
    };
    if (DEMO_SCENARIO === "movie-details") demoPatch.movieDetails = true;
    store.set(demoPatch);
    if (!library.list().length) for (const g of DEMO_GAMES) library.upsert(g);
    if (DEMO_SCENARIO === "folder" || DEMO_SCENARIO === "folder-done") demoFolderState = demoFolder(DEMO_SCENARIO);
    if (DEMO_SCENARIO === "saves") {
      store.set({
        saveSyncDir: "C:\\Users\\Ben\\OneDrive\\Spindle Saves",
        deviceName: "Living-room PC",
        saveRoots: [
          { emulator: "duckstation", kind: "save", dir: "C:\\Users\\Ben\\Documents\\DuckStation\\memcards" },
          { emulator: "duckstation", kind: "state", dir: "C:\\Users\\Ben\\Documents\\DuckStation\\savestates" },
          { emulator: "pcsx2", kind: "save", dir: "C:\\Users\\Ben\\Documents\\PCSX2\\memcards" },
        ],
      });
    }
  }

  background = new Background({
    win: () => win,
    showWindow,
    settings: () => store.get(),
    preload: path.join(__dirname, "preload.cjs"),
    indexHtml: path.join(__dirname, "..", "dist", "index.html"),
    icon: trayIconPath(__dirname),
    log,
    onChoice: (info, c) => void onDiscChoice(info, c),
    status: () => ({
      job: jobBusy() ? `${jobState.stageLabel || jobState.stage} ${Math.round(jobState.percent)}%` : watchService?.busy ? "shrinking watch-folder files" : undefined,
      watching: watchingCount(),
      batch: batch?.active ? `batch: disc ${batch.state.items.length}` : undefined,
    }),
    onQuit: () => { folderCompressor?.cancel(); job?.cancel(); watchService?.cancelAll(); },
  });
  discWatcher = new DiscWatcher(Number(process.env.SPINDLE_DISC_POLL_MS) || 6000);
  discWatcher.on("inserted", onDiscInserted);
  folderCompressor = new FolderCompressor({
    chdman: async () => (await toolReport()).tools.chdman.path,
    library,
    onState: (st) => send("folder:state", st),
    onLog: (l) => log(l),
    // extract for the check in the system temp folder; the compressor falls back to the images' own folder if that is full
    tempRoots: () => [app.getPath("temp")],
  });
  batch = new BatchRunner({
    watcher: discWatcher,
    listDrives: async () => (await listDrivesAny()).drives,
    readDisc: readDiscAny,
    startRip: (a) => beginRip({ driveIndex: a.driveIndex, titleIndex: a.titleIndex, movieName: a.name }, { shrink: a.shrink }),
    eject: ejectAny,
    onState: (st) => { batchState = st; send("batch:state", st); background.refresh(); },
    onLog: (l) => { log(l); send("job:log", l); },
    notify: (t, b) => background.notify(t, b),
    driveReadyMs: () => discTimeouts().driveReadySec * 1000,
  });
  if (!DEMO) {
    watchService = new WatchService({
      settings: () => store.get(),
      handbrakePath: () => tools?.handbrake.path,
      logFile: path.join(app.getPath("userData"), "watch-log.json"),
      onActivity: (a) => { send("watch:state", { ...watchInfo(), activity: a }); background.refresh(); },
      onLog: (l) => { log(l); send("job:log", l); },
      onFinished: (a) => {
        if (a.output) allowReveal(a.output);
        background.jobEnded("watch", a.status === "done", path.basename(a.path), a.status === "done" ? (a.savedPercent ? `${Math.round(a.savedPercent)}% smaller.` : "Done.") : a.error);
        send("watch:state", watchInfo());
      },
    });
  }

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
  ipcMain.handle("tools:browse", async (_e, kind: BrowseKind) => {
    const titles: Record<string, string> = {
      makemkv: "Find makemkvcon64.exe",
      freemkv: "Find your freemkv.exe",
      handbrake: "Find HandBrakeCLI.exe",
      chdman: "Find chdman.exe",
      dolphinTool: "Find DolphinTool.exe",
    };
    const r = await dialog.showOpenDialog(win!, {
      title: titles[kind] || `Find ${kind}`,
      properties: ["openFile"],
      filters: process.platform === "win32" ? [{ name: "Program", extensions: ["exe"] }] : [],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const base = path.basename(file).toLowerCase();
    if (kind === "makemkv" && !base.startsWith("makemkvcon")) throw new Error("That isn't makemkvcon. Look for makemkvcon64.exe in the MakeMKV folder.");
    if (kind === "handbrake" && !base.startsWith("handbrakecli")) throw new Error("That isn't HandBrakeCLI. The HandBrake app alone doesn't include it; download the CLI from handbrake.fr.");
    if (kind === "freemkv" && !base.startsWith("freemkv")) throw new Error("That isn't freemkv. Choose the freemkv.exe you downloaded from the freemkv project.");
    if (kind === "freemkv") { store.set({ freemkvPath: file }); tools = null; }
    else if (kind === "makemkv") store.set({ makemkvPath: file });
    else if (kind === "handbrake") store.set({ handbrakePath: file, useBundledHandbrake: false });
    else if (kind === "dolphinTool") store.set({ emulatorPaths: { ...store.get().emulatorPaths, dolphinTool: file } });
    else if (kind === "chdman") store.set({ chdmanPath: file });
    else store.set({ emulatorPaths: { ...store.get().emulatorPaths, [kind]: file } });
    return toolReport();
  });
  ipcMain.handle("tools:download", (_e, kind: DownloadKind) => {
    const emu = EMULATORS.find((e) => e.id === kind);
    const url =
      kind === "makemkv" ? MAKEMKV_DOWNLOAD_URL
      : kind === "freemkv" ? FREEMKV_URL
      : kind === "handbrake" ? HANDBRAKE_DOWNLOAD_URL
      : kind === "nvidia" ? NVIDIA_DRIVER_URL
      : kind === "dolphin" ? DOLPHIN_DOWNLOAD_URL
      : kind === "tmdb" ? TMDB_API_URL
      : kind === "igdb" ? IGDB_DEV_URL
      : kind === "screenscraper" ? SCREENSCRAPER_URL
      : kind === "retroachievements" ? "https://retroachievements.org/controlpanel.php"
      : kind === "mame" ? "https://www.mamedev.org/release.html"
      : emu?.officialUrl;
    if (url) return shell.openExternal(url);
  });

  ipcMain.handle("drives:list", () => listDrivesAny());
  ipcMain.handle("disc:read", (_e, driveIndex: number) => readDiscAny(Number(driveIndex)));

  ipcMain.handle("settings:get", () => store.get());
  ipcMain.handle("settings:set", (_e, patch: Partial<Settings>) => {
    const clean: Partial<Settings> = {};
    for (const k of SETTINGS_KEYS) if (k in patch) (clean as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
    const before = store.get();
    const next = store.set(clean);
    if ("startWithWindows" in clean && !DEMO) background.applyLoginItem(next.startWithWindows);
    if ("ripEngine" in clean || "freemkvPath" in clean) { tools = null; lastDrives = []; lastRead = null; }
    if ("watchEnabled" in clean || "watchFolders" in clean) syncWatching();
    if ("discPrompt" in clean) syncDiscWatch();
    if (clean.hwAuto && !before.hwAuto) return applyHardware();
    return next;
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

  ipcMain.handle("job:start", (_e, a: StartJobArgs) => beginRip(a));

  ipcMain.handle("job:shrink", async (_e, a: StartShrinkArgs) => {
    if (jobBusy()) return { ok: false, error: "A job is already running." };
    const s = store.get();
    const paths = (a.paths || []).filter(isMkvPath);
    if (!paths.length) return { ok: false, error: "Add at least one MKV file." };
    jobKind = "shrink";
    jobName = paths.length === 1 ? path.basename(paths[0]) : `${paths.length} files`;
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
      const meta = a.movies?.[p];
      if (meta) {
        info.movieTitle = meta.movieTitle;
        info.movieYear = meta.movieYear;
        info.usePlexLayout = meta.usePlexLayout ?? s.plexFolders;
        info.posterFile = await resolvePoster(meta.posterFile, meta.posterUrl);
      }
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

  ipcMain.handle("job:cancel", () => { job?.cancel(); gameHandle?.cancel(); });
  ipcMain.handle("job:reveal", (_e, p: string) => {
    if (typeof p !== "string" || !canReveal(p)) return;
    shell.showItemInFolder(path.resolve(p));
  });
  ipcMain.handle("disc:eject", (_e, driveIndex: number) => ejectAny(Number(driveIndex)));

  // ── v0.5: hardware, watch folders, batch, background prompts ──
  ipcMain.handle("hw:get", async (_e, refresh?: boolean) => {
    const r = await hardware(Boolean(refresh));
    return { ...r, settings: store.get() };
  });
  ipcMain.handle("hw:apply", () => applyHardware(true));
  ipcMain.handle("watch:get", () => watchInfo());
  ipcMain.handle("watch:add", async () => {
    const r = DEMO ? { canceled: false, filePaths: ["C:\\Users\\Ben\\Videos\\Recordings"] } : await dialog.showOpenDialog(win!, { title: "Choose a folder to watch", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = r.filePaths[0];
    const s = store.get();
    if ((s.watchFolders ?? []).some((f) => path.resolve(f.path).toLowerCase() === path.resolve(dir).toLowerCase())) return s;
    const f = newWatchFolder(dir, `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`);
    f.preset = s.sizePreset === "custom" ? "balanced" : s.sizePreset;
    allowReveal(dir);
    const next = store.set({ watchFolders: [...(s.watchFolders ?? []), f] });
    syncWatching();
    return next;
  });
  ipcMain.handle("watch:update", (_e, id: string, patch: Partial<WatchFolder>) => {
    const s = store.get();
    const list = (s.watchFolders ?? []).map((f) => (f.id === id ? { ...f, ...patch, id: f.id, path: f.path } : f));
    if (patch.enabled === false) watchService?.forgetFolder(id);
    const next = store.set({ watchFolders: list });
    syncWatching();
    return next;
  });
  ipcMain.handle("watch:remove", (_e, id: string) => {
    const s = store.get();
    watchService?.forgetFolder(id);
    const next = store.set({ watchFolders: (s.watchFolders ?? []).filter((f) => f.id !== id) });
    syncWatching();
    return next;
  });
  ipcMain.handle("watch:chooseOutput", async (_e, id: string) => {
    const r = await dialog.showOpenDialog(win!, { title: "Where should the smaller copies go?", properties: ["openDirectory", "createDirectory"] });
    if (r.canceled || !r.filePaths[0]) return store.get();
    const s = store.get();
    return store.set({ watchFolders: (s.watchFolders ?? []).map((f) => (f.id === id ? { ...f, outputDir: r.filePaths[0] } : f)) });
  });
  ipcMain.handle("watch:scanNow", async () => { await watchService?.tick(); return watchInfo(); });
  ipcMain.handle("folder:pick", async () => {
    const r = DEMO ? { canceled: false, filePaths: ["H:\\5. Games\\Playstation 2"] } : await dialog.showOpenDialog(win!, { title: "Choose a folder of disc images (ISO, CUE/BIN, GDI)", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    allowReveal(r.filePaths[0]);
    return r.filePaths[0];
  });
  ipcMain.handle("folder:get", () => demoFolderState ?? folderCompressor.state);
  ipcMain.handle("folder:scan", (_e, folder: string, o?: Partial<FolderOptions>) => {
    if (DEMO && demoFolderState) return demoFolderState;
    const s = store.get();
    const opts: Partial<FolderOptions> = {
      recursive: o?.recursive ?? s.folderRecursive ?? false,
      platform: o?.platform ?? "auto",
      thresholdPercent: Math.max(0, Math.min(100, Number(o?.thresholdPercent ?? s.folderThresholdPct ?? 5))),
      tryEverything: o?.tryEverything ?? s.folderTryEverything ?? false,
      scanMode: (o?.scanMode ?? (s.folderFullScan ? "full" : "quick")) === "full" ? "full" : "quick",
    };
    store.set({ folderRecursive: opts.recursive, folderThresholdPct: opts.thresholdPercent, folderTryEverything: opts.tryEverything, folderFullScan: opts.scanMode === "full" });
    return folderCompressor.scan(String(folder), opts);
  });
  ipcMain.handle("folder:run", async (_e, o?: Partial<FolderOptions>) => {
    if (DEMO) return { ok: true };
    if (folderCompressor.running) return { ok: false, error: "Already running." };
    const opts: Partial<FolderOptions> = {
      ...o,
      thresholdPercent: Math.max(0, Math.min(100, Number(o?.thresholdPercent ?? 5))),
      scanMode: o?.scanMode === "full" ? "full" : "quick",
      deleteOriginals: o?.deleteOriginals === true, // never remembered: ticked fresh for each run
    };
    if (o) store.set({ folderRecursive: Boolean(opts.recursive), folderThresholdPct: opts.thresholdPercent, folderTryEverything: Boolean(opts.tryEverything), folderFullScan: opts.scanMode === "full" });
    void folderCompressor.run(opts).then(() => { if (!DEMO) background.notify("Compress folder finished", folderCompressor.state.summary ? `${folderCompressor.state.summary.converted} converted, ${folderCompressor.state.summary.skipped} skipped, ${folderCompressor.state.summary.failed} failed.` : "Done."); });
    return { ok: true };
  });
  ipcMain.handle("folder:cancel", () => folderCompressor.cancel());
  ipcMain.handle("folder:reset", () => { folderCompressor.reset(); });
  ipcMain.handle("batch:get", () => batchState ?? batch.state);
  ipcMain.handle("batch:start", async (_e, o: BatchOptions) => {
    if (jobBusy()) return { ok: false, error: "A job is already running." };
    const s = store.get();
    const opts: BatchOptions = { pattern: String(o?.pattern || s.batchPattern || "{disc}").slice(0, 80), shrink: o?.shrink ?? s.shrinkAfterRip, unsure: o?.unsure === "skip" ? "skip" : "rip-best" };
    store.set({ batchPattern: opts.pattern, batchUnsure: opts.unsure });
    if (DEMO) { batchState = DEMO_BATCH; send("batch:state", batchState); return { ok: true }; }
    background.closePromptIfAny();
    void batch.start(opts);
    syncDiscWatch();
    return { ok: true };
  });
  ipcMain.handle("batch:stop", () => { batch.stop(); syncDiscWatch(); });
  ipcMain.handle("batch:reset", () => { batch.reset(); batchState = null; });
  ipcMain.handle("prompt:get", () => background.pending);
  ipcMain.handle("prompt:choose", (_e, choice: string) => background.choose(choice));
  ipcMain.handle("app:hideToTray", () => { background.ensureTray(); win?.hide(); });


  ipcMain.handle("secrets:status", (): SecretStatus => ({ available: DEMO ? true : secrets.available, keys: DEMO ? { tmdb: true, igdbClientId: false, igdbClientSecret: false, screenscraperUser: false, screenscraperPassword: false, screenscraperDevId: false, screenscraperDevPassword: false, raApiKey: false } : secrets.status() }));
  ipcMain.handle("secrets:set", (_e, id: SecretId, value: string) => {
    if (DEMO) return { ok: true };
    return secrets.set(id, String(value || ""));
  });
  ipcMain.handle("meta:searchMovies", async (_e, query: string, year?: number, durationSec?: number) => {
    try {
      if (DEMO) return { hits: [DEMO_MOVIE, { id: 425, title: "The Last Lighthouse", year: 1991, overview: "A 1991 short with the same name." }] };
      const key = secrets.get("tmdb");
      if (!key) return { hits: [], error: "Add a free TMDb API key in Options to look up movie details." };
      return { hits: await tmdbSearch(key, String(query || ""), year, durationSec) };
    } catch (err) {
      return { hits: [], error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("meta:loadMovie", async (_e, id: number, durationSec?: number) => {
    try {
      if (DEMO) {
        const movie = id === 425 ? { ...DEMO_MOVIE, id: 425, year: 1991, runtimeMin: 24, runtimeMatch: "no" as const, posterUrl: undefined } : withRuntimeMatch(DEMO_MOVIE, durationSec);
        return { movie, posterFile: undefined };
      }
      const key = secrets.get("tmdb");
      if (!key) return { error: "Add a free TMDb API key in Options." };
      const movie = await tmdbLoad(key, Number(id), durationSec);
      let posterFile: string | undefined;
      if (movie?.posterUrl) {
        try { posterFile = await resolvePoster(undefined, movie.posterUrl); } catch { /* optional */ }
      }
      return { movie: movie ?? undefined, posterFile };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("meta:posterData", (_e, file: string) => (typeof file === "string" && canReveal(file) ? asDataUrl(file) : null));
  ipcMain.handle("meta:searchGames", async (_e, query: string, _platform?: GamePlatform) => {
    try {
      if (DEMO) return { hits: [{ id: "99", source: "igdb" as const, title: query || "Steel Harbor", year: 1999, overview: "A rain-soaked port city on the edge of collapse.", posterUrl: undefined }] };
      const id = secrets.get("igdbClientId");
      const sec = secrets.get("igdbClientSecret");
      if (!id || !sec) return { hits: [], error: "Add a free IGDB (Twitch) client ID and secret in Options, or enter the title by hand. ScreenScraper developer credentials are not bundled." };
      return { hits: await igdbSearch(id, sec, String(query || "")) };
    } catch (err) {
      return { hits: [], error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("games:list", () => (DEMO && !library.list().length ? DEMO_GAMES : library.list()));
  ipcMain.handle("games:remove", (_e, id: string) => library.remove(String(id)));
  ipcMain.handle("games:update", (_e, id: string, patch: Record<string, unknown>) => {
    const cur = library.get(String(id));
    if (!cur) return null;
    const next = { ...cur, ...pickGamePatch(patch) };
    return library.upsert(next);
  });
  ipcMain.handle("games:listDats", () => importedDats.map(({ xml, ...rest }) => rest));
  ipcMain.handle("games:importDat", async () => {
    if (DEMO) {
      importedDats.unshift({ file: "C:\\Users\\Ben\\Documents\\Sony - PlayStation.dat", name: "Sony - PlayStation", version: "2024-01-01", games: 2, xml: "" });
      return { ok: true, name: "Sony - PlayStation", version: "2024-01-01", games: 2 };
    }
    const r = await dialog.showOpenDialog(win!, {
      title: "Import a Redump DAT file",
      properties: ["openFile"],
      filters: [{ name: "DAT / XML", extensions: ["dat", "xml"] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: "No file was chosen." };
    try {
      const xml = fs.readFileSync(r.filePaths[0], "utf8");
      const dat = parseDat(xml);
      const dir = path.join(app.getPath("userData"), "dats");
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, path.basename(r.filePaths[0]));
      fs.copyFileSync(r.filePaths[0], dest);
      importedDats.unshift({ file: dest, name: dat.name || path.basename(dest), version: dat.version, games: dat.games.length, xml });
      return { ok: true, name: dat.name, version: dat.version, games: dat.games.length };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("games:optical", async () => {
    if (DEMO) return { drives: [{ id: "E", letter: "E", path: "E:\\", name: "E: STEEL_HARBOR", media: "CD-ROM" }] };
    if (process.platform !== "win32") {
      return { drives: [], error: "Listing a PC optical drive is available in the Windows build. Here, import a dumped image instead." };
    }
    const r = await runCollect(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_CDROMDrive | Select-Object Drive,Caption,VolumeName,MediaType | ConvertTo-Json -Compress"],
      20000,
    );
    const drives = parseWindowsOptical(r.stdout || r.stderr);
    return { drives, error: drives.length ? undefined : "No optical drive was found." };
  });
  ipcMain.handle("games:pick", async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: "Choose a game dump (ISO, CUE/BIN, RVZ, folder…)",
      properties: ["openFile", "openDirectory", "multiSelections"],
      filters: [{ name: "Disc images", extensions: ["iso", "cue", "bin", "img", "chd", "rvz", "gcm", "wbfs", "xiso"] }, { name: "All files", extensions: ["*"] }],
    });
    if (r.canceled) return null;
    for (const f of r.filePaths) allowReveal(f);
    return r.filePaths;
  });
  ipcMain.handle("games:emulators", () => listEmulators());
  ipcMain.handle("games:start", async (_e, a: GameStartArgs) => {
    if (jobBusy() || gameBusy()) return { ok: false, error: "A job is already running." };
    if (DEMO) {
      gameState = { stage: "done", percent: 100, stageLabel: "Done", title: a.name, outputs: [], warnings: [], entry: { ...DEMO_GAMES[0], title: a.name || DEMO_GAMES[0].title, platform: a.platform, source: a.mode === "import" ? "import" : "rip" } };
      if (gameState.entry) library.upsert(gameState.entry);
      send("game:state", gameState);
      return { ok: true };
    }
    if (!a?.source || !a.platform) return { ok: false, error: "Pick a platform and a disc or file." };
    const plat = platformById(a.platform);
    if (a.mode !== "import" && plat.importOnly) return { ok: false, error: plat.importNote || "This platform can only be imported." };
    const s = store.get();
    if (!tools) await toolReport();
    const dat = importedDats[0];
    gameHandle = startGameJob({
      platform: a.platform,
      name: String(a.name || "Game").slice(0, 150),
      source: String(a.source),
      outputDir: s.gamesDir,
      mode: a.mode,
      inPlace: a.inPlace,
      compressToChd: a.compressToChd ?? s.compressToChd,
      chdmanPath: tools?.chdman.path,
      convertRvz: a.convertRvz,
      dolphinToolPath: tools?.dolphinTool.path || s.emulatorPaths?.dolphinTool,
      datXml: dat?.xml,
      datName: dat?.name,
      year: a.year,
      overview: a.overview,
      posterFile: await resolvePoster(a.posterFile, a.posterUrl),
    }, {
      onState: (st) => { gameState = st; send("game:state", st); },
      onLog: (l) => send("job:log", l),
    });
    void gameHandle.done.then((end) => {
      if (end.entry) library.upsert(end.entry);
      for (const o of end.outputs) allowReveal(o);
    });
    return { ok: true };
  });
  ipcMain.handle("games:cancel", () => gameHandle?.cancel());
  // v0.5/v0.6 launch: hardware auto-tune + per-game profile, m3u for disc sets, playtime from launch to exit.
  ipcMain.handle("games:upscalePlan", async (_e, id: string, emulatorId?: string, override?: EmuUpscaleOverride) => {
    const p = await hub.planFor(id, emulatorId, override);
    if (!p.ok) return { ok: false, error: p.error };
    return { ok: true, plan: p.plan };
  });
  ipcMain.handle("games:launch", (_e, id: string, emulatorId?: string, override?: EmuUpscaleOverride) => hub.launch(id, emulatorId, override));

  protocol.handle(MEDIA_SCHEME, handleMediaRequest);
  player = registerPlayer({
    win: () => win,
    settings: () => store.get(),
    demo: DEMO_SCENARIO,
    demoMedia: argVal("demo-media"),
    log,
    isAllowed: (p) => canReveal(p),
    allow: (p) => allowReveal(p),
    loc: { isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: path.resolve(__dirname, "..") },
    esrganTile: () => store.get().esrganTile ?? 0,
    onAiEnd: (st) => background.jobEnded("ai", st.stage === "done", path.basename(st.source || "video"), st.stage === "failed" ? st.error : undefined),
    playerArgs: [
      ...(argVal("player-audio") === "dummy" ? ["--aout=dummy"] : []),
      // Frames are copied to the CPU for WebGL anyway; on Linux VA-API surfaces can't be.
      ...(process.platform === "linux" ? ["--avcodec-hw=none"] : []),
    ],
  });

  // The Browser tab's session: no permissions except fullscreen, no downloads.
  const bs = session.fromPartition(BROWSER_PARTITION);
  bs.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === "fullscreen"));
  bs.setPermissionCheckHandler((_wc, perm) => perm === "fullscreen");
  bs.on("will-download", (e) => e.preventDefault());

  // Demo hardware is an RTX 5060 box: show the settings auto-tune would pick there.
  if (DEMO_SCENARIO === "ready" || DEMO_SCENARIO === "games") await applyHardware().catch(() => undefined);
  if (!AUTO) handleLaunchGameArgs(pendingLaunch || process.argv);
  createWindow();
  if (!AUTO || argv.includes("--tray")) background.ensureTray();
  if (!DEMO && !AUTO) background.applyLoginItem(store.get().startWithWindows);
  if (!DEMO) {
    void toolReport().then(() => applyHardware()).catch((err) => log(`hardware: ${err}`)).finally(() => syncWatching());
    syncDiscWatch();
  }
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

app.on("before-quit", () => {
  if (background) background.quitting = true;
});

app.on("window-all-closed", () => {
  // With close-to-tray the window only hides, so this means a real quit (or no tray).
  job?.cancel();
  watchService?.cancelAll();
  player?.shutdown();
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
    // target "prompt" = the small disc prompt window shown while Spindle is in the tray.
    let target = win!.webContents;
    if (step.target === "prompt") {
      const end = Date.now() + 20000;
      while (!background.promptWindow() && Date.now() < end) await new Promise((r) => setTimeout(r, 250));
      let pw = background.promptWindow();
      for (let i = 0; !pw && i < 100; i++) {
        await new Promise((r) => setTimeout(r, 250));
        pw = background.promptWindow();
      }
      if (!pw) throw new Error("no disc prompt window");
      if (pw.webContents.isLoading()) await new Promise<void>((r) => pw.webContents.once("did-finish-load", () => r()));
      await new Promise((r) => setTimeout(r, 400));
      target = pw.webContents;
    }
    if (typeof step.js === "string") {
      const out = await target.executeJavaScript(step.js, true);
      if (typeof out === "string" && out) log(`js: ${out}`);
    }
    if (step.main === "state") log(`main: visible=${win?.isVisible()} tray=${Boolean(background.tray)} batch=${batch.state.phase} job=${jobState.stage}`);
    if (typeof step.shot === "string") {
      const img = await target.capturePage();
      fs.writeFileSync(String(step.shot), img.toPNG());
      log(`shot ${step.shot}`);
    }
  }
  log("automation done");
  app.exit(0);
}


function gameBusy(): boolean {
  return Boolean(gameHandle && !["done", "failed", "cancelled", "idle"].includes(gameState.stage));
}

function loadImportedDats() {
  const dir = path.join(app.getPath("userData"), "dats");
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(dat|xml)$/i.test(name)) continue;
      const file = path.join(dir, name);
      const xml = fs.readFileSync(file, "utf8");
      const dat = parseDat(xml);
      importedDats.push({ file, name: dat.name || name, version: dat.version, games: dat.games.length, xml });
    }
  } catch { /* first run */ }
}

async function resolvePoster(file?: string, url?: string): Promise<string | undefined> {
  if (file && fs.existsSync(file)) { allowReveal(file); return file; }
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  const dest = path.join(app.getPath("userData"), "posters", `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
  const saved = await downloadFile(url, dest);
  allowReveal(saved);
  return saved;
}

function listEmulators() {
  const paths = store.get().emulatorPaths || {};
  return EMULATORS.map((e) => {
    const pth = findEmulator(e, paths[e.id]);
    return { id: e.id, label: e.label, officialUrl: e.officialUrl, found: Boolean(pth), path: pth };
  });
}

function pickGamePatch(patch: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of ["title", "year", "overview", "posterPath", "platform"] as const) {
    if (k in patch) out[k] = patch[k];
  }
  return out;
}

