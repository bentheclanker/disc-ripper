import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, shell } from "electron";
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
import { withRuntimeMatch } from "../shared/movieMeta";
import { registerPlayer } from "./playerIpc";
import { handleMediaRequest, MEDIA_SCHEME } from "./player/mediaProtocol";

const argv = process.argv;
const argVal = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const userDataOverride = argVal("user-data");
if (userDataOverride) app.setPath("userData", userDataOverride);

const DEMO_SCENARIO = (argVal("demo-scenario") as DemoScenario | undefined) ?? (argv.includes("--demo") ? "ready" : undefined);
const DEMO = Boolean(DEMO_SCENARIO);
const AUTO = argVal("automation");

const log = (m: string) => console.log(`[spindle] ${m}`);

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
    handbrakePath: s.useBundledHandbrake === false ? s.handbrakePath : s.handbrakePath,
    useBundledHandbrake: s.useBundledHandbrake !== false,
    bundledHandbrake: bundledExe("handbrake", bundle),
    bundledChdman: bundledExe("chdman", bundle),
    dolphinToolPath: s.emulatorPaths?.dolphinTool,
  });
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
    if (kind === "makemkv") store.set({ makemkvPath: file });
    else if (kind === "handbrake") store.set({ handbrakePath: file, useBundledHandbrake: false });
    else if (kind === "dolphinTool") store.set({ emulatorPaths: { ...store.get().emulatorPaths, dolphinTool: file } });
    else store.set({ emulatorPaths: { ...store.get().emulatorPaths, [kind]: file } });
    return toolReport();
  });
  ipcMain.handle("tools:download", (_e, kind: DownloadKind) => {
    const emu = EMULATORS.find((e) => e.id === kind);
    const url =
      kind === "makemkv" ? MAKEMKV_DOWNLOAD_URL
      : kind === "handbrake" ? HANDBRAKE_DOWNLOAD_URL
      : kind === "nvidia" ? NVIDIA_DRIVER_URL
      : kind === "dolphin" ? DOLPHIN_DOWNLOAD_URL
      : kind === "tmdb" ? TMDB_API_URL
      : kind === "igdb" ? IGDB_DEV_URL
      : kind === "screenscraper" ? SCREENSCRAPER_URL
      : emu?.officialUrl;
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
        plexLayout: Boolean(a.usePlexLayout ?? (s.plexFolders && (a.movieTitle || s.movieDetails))),
        movieTitle: a.movieTitle,
        movieYear: a.movieYear,
        posterFile: await resolvePoster(a.posterFile, a.posterUrl),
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
  ipcMain.handle("disc:eject", (_e, driveIndex: number) => {
    const device = lastDrives.find((d) => d.index === driveIndex)?.device;
    return DEMO ? true : device ? ejectDisc(device) : false;
  });


  ipcMain.handle("secrets:status", (): SecretStatus => ({ available: DEMO ? true : secrets.available, keys: DEMO ? { tmdb: true, igdbClientId: false, igdbClientSecret: false, screenscraperUser: false, screenscraperPassword: false } : secrets.status() }));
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
  ipcMain.handle("games:launch", async (_e, id: string, emulatorId?: string) => {
    const entry = library.get(String(id)) || (DEMO ? DEMO_GAMES.find((g) => g.id === id) : undefined);
    if (!entry) return { ok: false, error: "That game is not in the library." };
    if (DEMO) return { ok: true };
    const emuList = emulatorsFor(entry.platform);
    const wanted = emulatorId ? emuList.find((e) => e.id === emulatorId) : emuList[0];
    if (!wanted) return { ok: false, error: "Spindle doesn't launch an emulator for this platform." };
    const exe = findEmulator(wanted, store.get().emulatorPaths?.[wanted.id]);
    if (!exe) return { ok: false, error: `${wanted.label} isn't installed. Download it from the official site and optionally set its path in Options. BIOS files are not bundled.` };
    if (!fs.existsSync(entry.path)) return { ok: false, error: "The dumped image is missing." };
    const child = spawn(exe, [entry.path], { detached: true, stdio: "ignore" });
    child.unref();
    return { ok: true };
  });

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
    playerArgs: [
      ...(argVal("player-audio") === "dummy" ? ["--aout=dummy"] : []),
      // Frames are copied to the CPU for WebGL anyway; on Linux VA-API surfaces can't be.
      ...(process.platform === "linux" ? ["--avcodec-hw=none"] : []),
    ],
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
    if (typeof step.js === "string") {
      const out = await win!.webContents.executeJavaScript(step.js, true);
      if (typeof out === "string" && out) log(`js: ${out}`);
    }
    if (typeof step.shot === "string") {
      const img = await win!.webContents.capturePage();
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

