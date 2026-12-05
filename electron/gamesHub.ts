// v0.6 game features: Redump verification, CHD compression, disc sets (.m3u), cover art, per-game profiles,
// Steam shortcuts, RetroAchievements and playtime, save syncing.
import { app, dialog, ipcMain, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GameLibrary } from "./library";
import type { SecretStore } from "./secrets";
import type { SettingsStore } from "./settings";
import type { EmulatorId, GameEntry } from "../shared/games";
import { EMULATORS, chdmanCreateArgs, chdmanKindFor, emulatorsFor, imageKind, platformById } from "../shared/games";
import { parseDat, type DatFile } from "../shared/dat";
import { REDUMP_SYSTEMS, datXmlFromDownload, redumpDatUrl, redumpSystemFor, verifyAgainstDats, verifyLabel, parseDatSafe } from "../shared/redump";
import { findDiscSets, m3uContent, m3uFileName, relativeFor, M3U_EMULATORS } from "../shared/discset";
import { dataFilesFor, hashFiles, verifyChdAgainstOriginal } from "./gameFiles";
import { findEmulator } from "./tools";
import { buildPlan, materialisePlan } from "./emuLaunch";
import { emulatorLaunchArgs, planEmuUpscale, type EmuUpscaleOverride } from "../shared/emuUpscale";
import { applyProfileToPlan, layeredUpscale, profileSettings, setIniKeys, type GameProfile } from "../shared/gameProfile";
import { exportToSteam, findSteamUsers, steamRunning, type SteamExportResult } from "./steamExport";
import { spindleLaunchOptions } from "../shared/steam";
import { SaveSync, guessSaveRoots } from "./saveSync";
import { parseRaProfile, raProfileUrl } from "../shared/retroachievements";
import { parseSsSearch, ssErrorText, ssSearchUrl } from "../shared/screenscraper";
import { igdbSearch } from "./media";
import { asDataUrl, downloadFile } from "./media";
import type { GameHit } from "../shared/gameMeta";
import type { HwDetect } from "../shared/hwtune";

export interface DatEntry { file: string; name: string; version?: string; games: number; xml: string; source?: "import" | "redump" }

export interface HubDeps {
  library: GameLibrary;
  store: SettingsStore;
  secrets: SecretStore;
  dats: DatEntry[];
  demo: boolean;
  win: () => Electron.BrowserWindow | null;
  send: (channel: string, payload: unknown) => void;
  hardware: () => Promise<{ detect: HwDetect }>;
  displayHeight: () => number | undefined;
  chdmanPath: () => Promise<string | undefined>;
  log: (m: string) => void;
  demoGames: GameEntry[];
}

interface PlaySession { gameId: string; emulator: EmulatorId; startedAt: number }
interface PlayRecord { gameId: string; emulator: EmulatorId; startedAt: number; endedAt: number; seconds: number }

export class GamesHub {
  private sessions = new Map<number, PlaySession>();
  private sync: SaveSync;
  private d: HubDeps;
  get deps(): HubDeps { return this.d; }
  constructor(d: HubDeps) {
    this.d = d;
    this.sync = new SaveSync(app.getPath("userData"));
  }

  private ud(...p: string[]) { return path.join(app.getPath("userData"), ...p); }

  entry(id: string): GameEntry | undefined {
    return this.d.library.get(String(id)) || (this.d.demo ? this.d.demoGames.find((g) => g.id === id) : undefined);
  }

  private save(e: GameEntry) {
    if (this.d.demo && !this.d.library.get(e.id)) return e;
    return this.d.library.upsert(e);
  }

  private datList() {
    return this.d.dats.map((x) => ({ name: x.name, dat: parseDat(x.xml) as DatFile }));
  }

  // ---------------- Redump ----------------
  async verifyGame(id: string) {
    const e = this.entry(id);
    if (!e) return { ok: false, error: "That game is not in the library." };
    if (this.d.demo) {
      const label = e.datMatch?.status === "ok" ? "verified" : e.id === "demo-wii" ? "bad" : "unknown";
      return { ok: true, label, summary: label === "verified" ? "Matches Steel Harbor (USA) in Sony - PlayStation (SHA-1)." : label === "bad" ? "A checksum for this file disagrees with Nintendo - Wii." : "Not in any loaded DAT." };
    }
    const files = await this.originalHashes(e);
    const prefer = redumpSystemFor(e.platform)?.label;
    const dats = this.datList().sort((a, b) => Number(!!prefer && b.name.includes(prefer)) - Number(!!prefer && a.name.includes(prefer)));
    const r = verifyAgainstDats(dats, files);
    const next: GameEntry = { ...e, verify: r.label, datMatch: { datName: r.datName, gameName: r.gameName, status: r.status, summary: r.summary } };
    this.save(next);
    return { ok: true, label: r.label, summary: r.summary, gameName: r.gameName };
  }

  /** Hashes of the dump's data tracks; for a CHD, of the data extracted from it. */
  async originalHashes(e: GameEntry) {
    const src = e.path;
    if (/\.chd$/i.test(src) && fs.existsSync(src)) {
      const chdman = await this.d.chdmanPath();
      if (!chdman) return [];
      const dir = fs.mkdtempSync(path.join(app.getPath("temp"), "spindle-verify-"));
      try {
        const { chdmanInfoKind } = await import("./gameFiles");
        const kind = await chdmanInfoKind(chdman, src);
        const out = path.join(dir, kind === "dvd" ? "out.iso" : kind === "gd" ? "out.gdi" : "out.cue");
        const { runCollect } = await import("./run");
        const r = await runCollect(chdman, [kind === "dvd" ? "extractdvd" : "extractcd", "-i", src, "-o", out], 1800000);
        if (r.code !== 0) return [];
        const files = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).isFile() && !/\.(cue|gdi)$/i.test(f));
        return await hashFiles(files);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    return hashFiles(dataFilesFor(src));
  }

  async downloadDat(code: string) {
    const sys = REDUMP_SYSTEMS.find((s) => s.code === code);
    if (!sys) return { ok: false, error: "Unknown Redump system." };
    if (this.d.demo) return { ok: true, name: sys.label, games: 2 };
    try {
      const res = await fetch(redumpDatUrl(code), { headers: { "User-Agent": "Spindle (disc-ripper) DAT download" } });
      if (!res.ok) throw new Error(`Redump answered ${res.status}.`);
      const { xml, name } = datXmlFromDownload(Buffer.from(await res.arrayBuffer()));
      const dat = parseDatSafe(xml);
      const dir = this.ud("dats");
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, path.basename(name).replace(/[^\w .()-]/g, "_"));
      fs.writeFileSync(dest, xml);
      const entry: DatEntry = { file: dest, name: dat.name || sys.label, version: dat.version, games: dat.games.length, xml, source: "redump" };
      const i = this.d.dats.findIndex((x) => x.file === dest || x.name === entry.name);
      if (i >= 0) this.d.dats[i] = entry; else this.d.dats.unshift(entry);
      return { ok: true, name: entry.name, version: entry.version, games: entry.games };
    } catch (err) {
      return { ok: false, error: `Couldn't download the ${sys.label} DAT from Redump (${(err as Error).message}). You can download it in a browser from redump.org/downloads and import it.` };
    }
  }

  // ---------------- CHD ----------------
  async compressToChd(id: string, deleteOriginal: boolean) {
    const e = this.entry(id);
    if (!e) return { ok: false, error: "That game is not in the library." };
    if (this.d.demo) return { ok: true, chdPath: e.path.replace(/\.[^.]+$/, ".chd"), verified: true, deleted: [], message: "Demo: CHD created and verified against the original." };
    if (/\.chd$/i.test(e.path)) return { ok: false, error: "This game is already a CHD." };
    const chdman = await this.d.chdmanPath();
    if (!chdman) return { ok: false, error: "chdman wasn't found. It is bundled with Spindle; or install MAME and set its chdman in Options." };
    const kind = chdmanKindFor(e.platform, imageKind(e.path), fs.existsSync(e.path) ? fs.statSync(e.path).size : undefined);
    if (!kind) return { ok: false, error: `CHD compression isn't available for ${platformById(e.platform).label} ${path.extname(e.path)} images.` };
    if (!fs.existsSync(e.path)) return { ok: false, error: "The image file is missing." };
    const originals = await hashFiles(dataFilesFor(e.path));
    const base = e.path.replace(/\.(cue|iso|gdi|bin|img)$/i, "");
    let out = `${base}.chd`;
    for (let n = 2; fs.existsSync(out); n++) out = `${base} (${n}).chd`;
    this.d.send("games:hubProgress", { id, stage: "compressing", label: "Compressing to CHD with chdman" });
    const { runCollect } = await import("./run");
    const r = await runCollect(chdman, chdmanCreateArgs(e.path, out, kind), 6 * 3600 * 1000);
    if (r.code !== 0 || !fs.existsSync(out)) {
      fs.rmSync(out, { force: true });
      return { ok: false, error: `chdman couldn't create the CHD: ${(r.stderr || r.stdout).trim().split(/\r?\n/).pop() || "no message"}` };
    }
    this.d.send("games:hubProgress", { id, stage: "verifying", label: "Checking the CHD against the original" });
    const check = await verifyChdAgainstOriginal(chdman, out, originals, app.getPath("temp"));
    if (!check.ok) {
      fs.rmSync(out, { force: true });
      return { ok: false, error: `The CHD didn't match the original, so it was removed and the original kept. ${check.message}` };
    }
    const deleted: string[] = [];
    const kept: string[] = [];
    if (deleteOriginal) {
      for (const f of [e.path, ...originals.map((o) => path.join(path.dirname(e.path), o.name || ""))]) {
        if (deleted.includes(f) || !fs.existsSync(f)) continue;
        try { fs.rmSync(f); deleted.push(f); } catch { kept.push(f); }
      }
    }
    this.save({ ...e, chdPath: out, path: out });
    return { ok: true, chdPath: out, verified: true, deleted, message: `${check.message}${deleteOriginal ? (kept.length ? ` Couldn't delete: ${kept.join(", ")}.` : ` Deleted ${deleted.length} original file${deleted.length === 1 ? "" : "s"}.`) : " The original was kept."}` };
  }

  // ---------------- Disc sets ----------------
  discSets() {
    const games = this.d.library.list().length || !this.d.demo ? this.d.library.list() : this.d.demoGames;
    return findDiscSets(games.map((g) => ({ id: g.id, platform: g.platform, title: g.title, path: g.path, datGameName: g.datMatch?.gameName })));
  }

  async createM3u(key: string, dir?: string) {
    const set = this.discSets().find((s) => s.key === key);
    if (!set) return { ok: false, error: "That disc set wasn't found." };
    let target = dir;
    if (!target) {
      if (this.d.demo) target = set.discs[0].path.replace(/[\\/][^\\/]*$/, "");
      else {
        const r = await dialog.showOpenDialog(this.d.win()!, { title: "Where should the .m3u playlist go?", properties: ["openDirectory"], defaultPath: path.dirname(set.discs[0].path) });
        if (r.canceled || !r.filePaths[0]) return { ok: false, error: "No folder was chosen." };
        target = r.filePaths[0];
      }
    }
    const file = path.join(target, m3uFileName(set));
    const content = m3uContent(set, target);
    if (this.d.demo) return { ok: true, file, content };
    if (fs.existsSync(file)) return { ok: false, error: `${file} already exists. Spindle won't overwrite it.` };
    fs.writeFileSync(file, content);
    for (const d of set.discs) {
      const g = this.d.library.get(d.id);
      if (g) this.d.library.upsert({ ...g, m3uPath: file });
    }
    return { ok: true, file, content };
  }

  // ---------------- Cover art / metadata ----------------
  async searchMeta(source: "igdb" | "screenscraper", query: string, platform?: GameEntry["platform"]): Promise<{ ok: boolean; hits?: GameHit[]; error?: string }> {
    if (this.d.demo) {
      return { ok: true, hits: [
        { id: "1", source, title: query || "Steel Harbor", year: 1999, overview: "A rain-soaked port city on the edge of collapse.", posterUrl: "demo:cover-1" },
        { id: "2", source, title: `${query || "Steel Harbor"} (Director's Cut)`, year: 2000 },
      ] };
    }
    try {
      if (source === "igdb") {
        const id = this.d.secrets.get("igdbClientId"), secret = this.d.secrets.get("igdbClientSecret");
        if (!id || !secret) return { ok: false, error: "Add your IGDB / Twitch client ID and secret in Options › Game details." };
        return { ok: true, hits: await igdbSearch(id, secret, query) };
      }
      const creds = { devId: this.d.secrets.get("screenscraperDevId"), devPassword: this.d.secrets.get("screenscraperDevPassword"), user: this.d.secrets.get("screenscraperUser"), password: this.d.secrets.get("screenscraperPassword") };
      if (!creds.user) return { ok: false, error: "Add your ScreenScraper user name and password in Options › Game details." };
      const res = await fetch(ssSearchUrl(creds, query, platform), { headers: { "User-Agent": "Spindle" } });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: ssErrorText(res.status, text) };
      try { return { ok: true, hits: parseSsSearch(JSON.parse(text)) }; } catch { return { ok: false, error: ssErrorText(res.status, text) }; }
    } catch (err) {
      return { ok: false, error: `Lookup failed: ${(err as Error).message}` };
    }
  }

  async applyMeta(id: string, hit: GameHit) {
    const e = this.entry(id);
    if (!e) return { ok: false, error: "That game is not in the library." };
    let poster = e.posterPath;
    if (hit.posterUrl && !this.d.demo) {
      const ext = (path.extname(new URL(hit.posterUrl).pathname) || ".jpg").slice(0, 5);
      const dest = this.ud("posters", `${e.id}-${Date.now()}${ext}`);
      try { poster = await downloadFile(hit.posterUrl, dest); } catch { /* keep old */ }
    } else if (this.d.demo) poster = "demo://cover";
    const next = { ...e, title: hit.title || e.title, year: hit.year ?? e.year, overview: hit.overview ?? e.overview, posterPath: poster };
    this.save(next);
    return { ok: true, entry: next };
  }

  posterData(file: string) {
    const posters = this.ud("posters");
    if (!file || !path.resolve(file).startsWith(path.resolve(posters))) return null;
    return asDataUrl(file);
  }

  // ---------------- Launch (profiles, m3u, playtime) ----------------
  private launchPath(e: GameEntry): string {
    if (e.profile?.useM3u !== false && e.m3uPath && fs.existsSync(e.m3uPath)) return e.m3uPath;
    return e.path;
  }

  async planFor(id: string, emulatorId?: string, upscale?: EmuUpscaleOverride, profileOverride?: GameProfile) {
    const e = this.entry(id);
    if (!e) return { ok: false as const, error: "That game is not in the library." };
    const emuList = emulatorsFor(e.platform);
    const wanted = emulatorId ? emuList.find((x) => x.id === emulatorId) || (this.d.demo ? EMULATORS.find((x) => x.id === emulatorId) : undefined) : emuList[0];
    if (!wanted) return { ok: false as const, error: "Spindle doesn't launch an emulator for this platform." };
    const s = this.d.store.get();
    const profile = profileOverride ?? e.profile;
    const layered = layeredUpscale(upscale || s.emuUpscale?.[wanted.id], profile);
    const hw = (await this.d.hardware()).detect;
    const exe = this.d.demo ? undefined : findEmulator(wanted, s.emulatorPaths?.[wanted.id]);
    // A DuckStation profile counts as the opt-in to write that game's per-game file from the launch dialog's tick only.
    let plan = this.d.demo
      ? planEmuUpscale(wanted.id, hw, layered, { displayHeight: 1440, serial: wanted.id === "duckstation" ? "SCUS-94163" : undefined, perGamePath: "C:\\Users\\you\\Documents\\DuckStation\\gamesettings\\SCUS-94163.ini" })
      : buildPlan({ emulator: wanted.id, exe, gamePath: e.path, hw, override: layered, displayHeight: this.d.displayHeight() });
    const extra = profileSettings(wanted.id, profile, { enabled: !!s.raEnabled, hardcore: !!s.raHardcore });
    plan = applyProfileToPlan(plan, extra);
    const launchPath = this.d.demo ? (e.m3uPath || e.path) : this.launchPath(e);
    return { ok: true as const, plan, extra, entry: e, wanted, exe, launchPath, profile, layered };
  }

  async launch(id: string, emulatorId?: string, upscale?: EmuUpscaleOverride, profileOverride?: GameProfile) {
    const p = await this.planFor(id, emulatorId, upscale, profileOverride);
    if (!p.ok) return { ok: false, error: p.error };
    const { entry, wanted, plan } = p;
    if (upscale) this.d.store.set({ emuUpscale: { ...(this.d.store.get().emuUpscale || {}), [wanted.id]: { ...upscale, allowPerGame: false } } });
    if (this.d.demo) return { ok: true };
    const exe = p.exe;
    if (!exe) return { ok: false, error: `${wanted.label} isn't installed. Download it from the official site and optionally set its path in Options. BIOS files are not bundled.` };
    if (!fs.existsSync(entry.path)) return { ok: false, error: "The dumped image is missing." };
    let args: string[];
    try {
      let cfg = materialisePlan(plan, this.ud("emulator-overrides"), entry.id);
      if (!cfg && wanted.id === "pcsx2" && plan.tempConfig) {
        fs.mkdirSync(this.ud("emulator-overrides"), { recursive: true });
        cfg = this.ud("emulator-overrides", `pcsx2-${entry.id.replace(/[^\w-]/g, "_")}.ini`);
        fs.writeFileSync(cfg, plan.tempConfig.content);
      }
      this.writeDuckstationProfile(plan, p.extra.kv);
      args = emulatorLaunchArgs(wanted.id, p.launchPath, plan, cfg);
      this.d.log(`Launching ${wanted.label}: ${plan.summary} (${plan.method}); game ${p.launchPath}`);
    } catch (err) {
      return { ok: false, error: `Couldn't prepare the launch settings: ${(err as Error).message}` };
    }
    const child = spawn(exe, args, { detached: false, stdio: "ignore", cwd: path.dirname(exe) });
    const startedAt = Date.now();
    if (child.pid) this.sessions.set(child.pid, { gameId: entry.id, emulator: wanted.id, startedAt });
    child.on("error", () => { if (child.pid) this.sessions.delete(child.pid); });
    child.on("exit", () => {
      if (!child.pid) return;
      const s = this.sessions.get(child.pid);
      this.sessions.delete(child.pid);
      if (!s) return;
      this.recordPlay(s, Date.now());
    });
    return { ok: true, pid: child.pid };
  }

  /** DuckStation: merge profile settings into its per-game file only if the user opted in; keep a backup of an existing file. */
  /**
   * DuckStation profile settings go in its per-game file, which DuckStation keeps. This only happens when the
   * upscaling plan already allows writing it (the "Save DuckStation per-game settings" tick); an existing file is
   * backed up once to <serial>.ini.spindle-backup before Spindle merges its keys.
   */
  private writeDuckstationProfile(plan: { emulator: EmulatorId; method: string; perGame?: { path?: string } }, kv: { section: string; key: string; value: string }[]) {
    if (plan.emulator !== "duckstation" || !kv.length || !plan.perGame?.path || plan.method !== "per-game") return;
    const file = plan.perGame.path;
    const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (cur && !fs.existsSync(`${file}.spindle-backup`)) fs.writeFileSync(`${file}.spindle-backup`, cur);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, setIniKeys(cur, kv));
  }

  private recordsFile() { return this.ud("playtime.json"); }
  records(): PlayRecord[] {
    try { return JSON.parse(fs.readFileSync(this.recordsFile(), "utf8")); } catch { return []; }
  }

  private recordPlay(s: PlaySession, endedAt: number) {
    const seconds = Math.max(0, Math.round((endedAt - s.startedAt) / 1000));
    if (seconds < 5) return; // a failed start
    const recs = this.records();
    recs.push({ ...s, endedAt, seconds });
    fs.writeFileSync(this.recordsFile(), JSON.stringify(recs.slice(-5000), null, 2));
    const e = this.d.library.get(s.gameId);
    if (e) this.d.library.upsert({ ...e, playSeconds: (e.playSeconds || 0) + seconds, lastPlayedAt: endedAt, playSessions: (e.playSessions || 0) + 1 });
    this.d.send("games:playtime", { gameId: s.gameId, seconds });
    this.syncAfterPlay();
  }

  private syncAfterPlay() {
    const s = this.d.store.get();
    if (!s.saveSyncDir || !s.saveRoots?.length) return;
    this.sync.scan(s.saveSyncDir, s.saveRoots, this.device()).then((r) => this.d.send("games:syncReport", r)).catch(() => undefined);
  }

  device() {
    const s = this.d.store.get();
    const file = this.ud("device-id.txt");
    let id = "";
    try { id = fs.readFileSync(file, "utf8").trim(); } catch { /* new */ }
    if (!id) { id = `${os.hostname().replace(/[^\w-]/g, "").slice(0, 20) || "pc"}-${Math.random().toString(36).slice(2, 7)}`; fs.writeFileSync(file, id); }
    return { id, name: s.deviceName || os.hostname() };
  }

  // ---------------- Save sync ----------------
  async syncNow() {
    const s = this.d.store.get();
    if (this.d.demo) return { ok: true, report: demoSyncReport() };
    if (!s.saveSyncDir) return { ok: false, error: "Choose a sync folder first (OneDrive, Dropbox, NAS…)." };
    if (!s.saveRoots?.length) return { ok: false, error: "Add at least one save folder to sync." };
    try {
      fs.mkdirSync(s.saveSyncDir, { recursive: true });
      return { ok: true, report: await this.sync.scan(s.saveSyncDir, s.saveRoots, this.device()) };
    } catch (err) {
      return { ok: false, error: `Sync failed: ${(err as Error).message}` };
    }
  }

  syncConflicts() {
    const s = this.d.store.get();
    if (this.d.demo) return demoSyncReport().conflicts;
    if (!s.saveSyncDir) return [];
    try { return JSON.parse(fs.readFileSync(this.sync.conflictsFile(s.saveSyncDir), "utf8")); } catch { return []; }
  }

  async resolveConflict(key: string, choice: "local" | "remote") {
    const s = this.d.store.get();
    if (this.d.demo) return { ok: true };
    if (!s.saveSyncDir) return { ok: false, error: "No sync folder." };
    try {
      await this.sync.resolve(s.saveSyncDir, s.saveRoots || [], this.device(), key, choice);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  detectSaveRoots() {
    const s = this.d.store.get();
    return guessSaveRoots(process.platform, process.env, os.homedir(), s.emulatorPaths || {});
  }

  // ---------------- RetroAchievements ----------------
  async raCheck() {
    const user = this.d.store.get().raUser;
    const key = this.d.secrets.get("raApiKey");
    if (this.d.demo) return { ok: true, profile: { user: user || "demo-player", points: 4210, softcorePoints: 980 } };
    if (!user || !key) return { ok: false, error: "Enter your RetroAchievements user name and Web API key." };
    try {
      const res = await fetch(raProfileUrl(user, key), { headers: { "User-Agent": "Spindle" } });
      if (!res.ok) return { ok: false, error: `RetroAchievements answered ${res.status}. Check the user name and Web API key.` };
      const profile = parseRaProfile(await res.json());
      if (!profile) return { ok: false, error: "RetroAchievements didn't recognise that user name and key." };
      return { ok: true, profile };
    } catch (err) {
      return { ok: false, error: `Couldn't reach RetroAchievements: ${(err as Error).message}` };
    }
  }

  // ---------------- Steam ----------------
  async steamInfo() {
    if (this.d.demo) return { steamDir: "C:\\Program Files (x86)\\Steam", users: [{ id: "12345678", configDir: "C:\\Program Files (x86)\\Steam\\userdata\\12345678\\config", shortcutsFile: "C:\\Program Files (x86)\\Steam\\userdata\\12345678\\config\\shortcuts.vdf", gridDir: "", shortcuts: 3 }], running: false };
    const f = findSteamUsers(this.d.store.get().steamPath);
    return { ...f, running: await steamRunning() };
  }

  async steamExport(userId: string, gameIds: string[], emulatorId?: EmulatorId) {
    const items = gameIds.map((gid) => {
      const g = this.entry(gid)!;
      const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      return {
        gameId: gid,
        appName: g.title,
        exe,
        startDir: path.dirname(exe),
        launchOptions: spindleLaunchOptions(gid, emulatorId),
        coverPath: g.posterPath && !g.posterPath.startsWith("demo:") ? g.posterPath : undefined,
      };
    }).filter((x) => x.appName);
    if (this.d.demo) {
      return { ok: true, backup: "C:\\Program Files (x86)\\Steam\\userdata\\12345678\\config\\shortcuts.vdf.spindle-backup-2026-12-04T17-30-00", results: items.map((i, n) => ({ gameId: i.gameId, appName: i.appName, appid: 3012345678 + n, updated: false, art: i.coverPath ? ["grid"] : [] })) as SteamExportResult[] };
    }
    if (await steamRunning()) return { ok: false, error: "Steam is running. Close Steam completely (Steam › Exit) and try again: Steam keeps shortcuts.vdf in memory and would overwrite the change." };
    const info = findSteamUsers(this.d.store.get().steamPath);
    const user = info.users.find((u) => u.id === userId) || info.users[0];
    if (!user) return { ok: false, error: "No Steam user folder found. Set the Steam folder in Options › Steam." };
    try {
      const r = exportToSteam(user, items);
      return { ok: true, ...r };
    } catch (err) {
      return { ok: false, error: `Couldn't write shortcuts.vdf: ${(err as Error).message}` };
    }
  }
}

export function demoSyncReport() {
  return {
    at: Date.now(), pushed: 3, pulled: 1, unchanged: 12, syncDir: "C:\\Users\\Ben\\OneDrive\\Spindle Saves",
    conflicts: [{ key: "duckstation/save/Steel Harbor_1.mcd", action: "conflict", reason: "Changed on this PC and on another PC since the last sync", remoteVersion: "versions/duckstation/save/20261203-211405-desk-pc-Steel Harbor_1.mcd" }],
    notes: [],
  };
}

export function registerGamesHub(hub: GamesHub, d: HubDeps) {
  ipcMain.handle("gx:verify", (_e, id: string) => hub.verifyGame(id));
  ipcMain.handle("gx:verifyAll", async () => {
    const out: Record<string, { label: string; summary: string }> = {};
    for (const g of d.library.list()) {
      const r = await hub.verifyGame(g.id);
      if (r.ok) out[g.id] = { label: r.label!, summary: r.summary! };
    }
    return out;
  });
  ipcMain.handle("gx:redumpSystems", () => REDUMP_SYSTEMS);
  ipcMain.handle("gx:downloadDat", (_e, code: string) => hub.downloadDat(code));
  ipcMain.handle("gx:openRedumpDownloads", () => shell.openExternal("https://redump.org/downloads/"));
  ipcMain.handle("gx:compress", (_e, id: string, del: boolean) => hub.compressToChd(id, !!del));
  ipcMain.handle("gx:discSets", () => hub.discSets());
  ipcMain.handle("gx:createM3u", (_e, key: string) => hub.createM3u(key));
  ipcMain.handle("gx:searchMeta", (_e, source: "igdb" | "screenscraper", query: string, platform?: GameEntry["platform"]) => hub.searchMeta(source, query, platform));
  ipcMain.handle("gx:applyMeta", (_e, id: string, hit: GameHit) => hub.applyMeta(id, hit));
  ipcMain.handle("gx:posterData", (_e, file: string) => hub.posterData(file));
  ipcMain.handle("gx:profile", (_e, id: string, profile: GameProfile | null) => {
    const e = hub.entry(id);
    if (!e) return null;
    const next = { ...e, profile: profile || undefined };
    if (!d.demo) d.library.upsert(next);
    return next;
  });
  ipcMain.handle("gx:plan", async (_e, id: string, emu?: string, up?: EmuUpscaleOverride, profile?: GameProfile) => {
    const p = await hub.planFor(id, emu, up, profile);
    if (!p.ok) return { ok: false, error: p.error };
    return { ok: true, plan: p.plan, extra: p.extra, launchPath: p.launchPath, m3u: p.launchPath.toLowerCase().endsWith(".m3u") };
  });
  ipcMain.handle("gx:launch", (_e, id: string, emu?: string, up?: EmuUpscaleOverride, profile?: GameProfile) => hub.launch(id, emu, up, profile));
  ipcMain.handle("gx:playtime", () => hub.records());
  ipcMain.handle("gx:syncNow", () => hub.syncNow());
  ipcMain.handle("gx:syncConflicts", () => hub.syncConflicts());
  ipcMain.handle("gx:resolveConflict", (_e, key: string, choice: "local" | "remote") => hub.resolveConflict(key, choice));
  ipcMain.handle("gx:detectSaveRoots", () => hub.detectSaveRoots());
  ipcMain.handle("gx:chooseSyncDir", async () => {
    const r = await dialog.showOpenDialog(d.win()!, { title: "Choose a folder for save backups (OneDrive, Dropbox, NAS…)", properties: ["openDirectory", "createDirectory"] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle("gx:chooseSaveRoot", async () => {
    const r = await dialog.showOpenDialog(d.win()!, { title: "Choose an emulator's save or save-state folder", properties: ["openDirectory"] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle("gx:raCheck", () => hub.raCheck());
  ipcMain.handle("gx:steamInfo", () => hub.steamInfo());
  ipcMain.handle("gx:steamExport", (_e, userId: string, ids: string[], emu?: EmulatorId) => hub.steamExport(userId, ids, emu));
  ipcMain.handle("gx:chooseSteam", async () => {
    const r = await dialog.showOpenDialog(d.win()!, { title: "Choose the Steam folder", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    d.store.set({ steamPath: r.filePaths[0] });
    return r.filePaths[0];
  });
}
