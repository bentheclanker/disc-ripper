import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { SpindleApi } from "../shared/api";

const api: SpindleApi = {
  info: () => ipcRenderer.invoke("app:info"),
  detectTools: () => ipcRenderer.invoke("tools:detect"),
  keepAllTracks: () => ipcRenderer.invoke("tools:keepAll"),
  browseTool: (kind) => ipcRenderer.invoke("tools:browse", kind),
  openDownload: (kind) => ipcRenderer.invoke("tools:download", kind),
  listDrives: () => ipcRenderer.invoke("drives:list"),
  readDisc: (i) => ipcRenderer.invoke("disc:read", i),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (p) => ipcRenderer.invoke("settings:set", p),
  chooseFolder: () => ipcRenderer.invoke("folder:choose"),
  pickMkvs: () => ipcRenderer.invoke("mkv:pick"),
  scanMkv: (p) => ipcRenderer.invoke("mkv:scan", p),
  startJob: (a) => ipcRenderer.invoke("job:start", a),
  startShrink: (a) => ipcRenderer.invoke("job:shrink", a),
  cancelJob: () => ipcRenderer.invoke("job:cancel"),
  reveal: (p) => ipcRenderer.invoke("job:reveal", p),
  eject: (d) => ipcRenderer.invoke("disc:eject", d),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  onJobState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("job:state", fn);
    return () => ipcRenderer.removeListener("job:state", fn);
  },
  onLog: (cb) => {
    const fn = (_e: unknown, l: string) => cb(l);
    ipcRenderer.on("job:log", fn);
    return () => ipcRenderer.removeListener("job:log", fn);
  },
  secretStatus: () => ipcRenderer.invoke("secrets:status"),
  setSecret: (id, value) => ipcRenderer.invoke("secrets:set", id, value),
  searchMovies: (query, year, durationSec) => ipcRenderer.invoke("meta:searchMovies", query, year, durationSec),
  loadMovie: (id, durationSec) => ipcRenderer.invoke("meta:loadMovie", id, durationSec),
  listGames: () => ipcRenderer.invoke("games:list"),
  removeGame: (id) => ipcRenderer.invoke("games:remove", id),
  updateGame: (id, patch) => ipcRenderer.invoke("games:update", id, patch),
  importDat: () => ipcRenderer.invoke("games:importDat"),
  listDats: () => ipcRenderer.invoke("games:listDats"),
  searchGameMeta: (query, platform) => ipcRenderer.invoke("meta:searchGames", query, platform),
  listOpticalDrives: () => ipcRenderer.invoke("games:optical"),
  pickGameFiles: () => ipcRenderer.invoke("games:pick"),
  startGameJob: (a) => ipcRenderer.invoke("games:start", a),
  cancelGameJob: () => ipcRenderer.invoke("games:cancel"),
  listEmulators: () => ipcRenderer.invoke("games:emulators"),
  launchGame: (id, emulatorId, upscale) => ipcRenderer.invoke("games:launch", id, emulatorId, upscale),
  upscalePlan: (id, emulatorId, upscale) => ipcRenderer.invoke("games:upscalePlan", id, emulatorId, upscale),
  onGameJobState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("game:state", fn);
    return () => ipcRenderer.removeListener("game:state", fn);
  },
  verifyGame: (id) => ipcRenderer.invoke("gx:verify", id),
  verifyAllGames: () => ipcRenderer.invoke("gx:verifyAll"),
  redumpSystems: () => ipcRenderer.invoke("gx:redumpSystems"),
  downloadDat: (code) => ipcRenderer.invoke("gx:downloadDat", code),
  openRedumpDownloads: () => ipcRenderer.invoke("gx:openRedumpDownloads"),
  compressGameToChd: (id, del) => ipcRenderer.invoke("gx:compress", id, del),
  discSets: () => ipcRenderer.invoke("gx:discSets"),
  createM3u: (key) => ipcRenderer.invoke("gx:createM3u", key),
  searchMetaV6: (source, query, platform) => ipcRenderer.invoke("gx:searchMeta", source, query, platform),
  applyMeta: (id, hit) => ipcRenderer.invoke("gx:applyMeta", id, hit),
  gamePosterData: (file) => ipcRenderer.invoke("gx:posterData", file),
  setGameProfile: (id, profile) => ipcRenderer.invoke("gx:profile", id, profile),
  launchPlanV6: (id, emulatorId, upscale, profile) => ipcRenderer.invoke("gx:plan", id, emulatorId, upscale, profile),
  launchGameV6: (id, emulatorId, upscale, profile) => ipcRenderer.invoke("gx:launch", id, emulatorId, upscale, profile),
  playtimeRecords: () => ipcRenderer.invoke("gx:playtime"),
  syncNow: () => ipcRenderer.invoke("gx:syncNow"),
  syncConflicts: () => ipcRenderer.invoke("gx:syncConflicts"),
  resolveConflict: (key, choice) => ipcRenderer.invoke("gx:resolveConflict", key, choice),
  detectSaveRoots: () => ipcRenderer.invoke("gx:detectSaveRoots"),
  chooseSyncDir: () => ipcRenderer.invoke("gx:chooseSyncDir"),
  chooseSaveRoot: () => ipcRenderer.invoke("gx:chooseSaveRoot"),
  raCheck: () => ipcRenderer.invoke("gx:raCheck"),
  steamInfo: () => ipcRenderer.invoke("gx:steamInfo"),
  steamExport: (userId, ids, emu) => ipcRenderer.invoke("gx:steamExport", userId, ids, emu),
  chooseSteam: () => ipcRenderer.invoke("gx:chooseSteam"),
  onHubProgress: (cb) => {
    const fn = (_e: unknown, p: { id: string; stage: string; label: string }) => cb(p);
    ipcRenderer.on("games:hubProgress", fn);
    return () => ipcRenderer.removeListener("games:hubProgress", fn);
  },
  playerSetup: () => ipcRenderer.invoke("player:setup"),
  playerConnect: () => ipcRenderer.invoke("player:connect"),
  playerOpenFile: () => ipcRenderer.invoke("player:openFile"),
  playerPlay: (p, startMs) => ipcRenderer.invoke("player:play", p, startMs),
  playerDiscs: () => ipcRenderer.invoke("player:discs"),
  playerPlayDisc: (p, useUserVlc) => ipcRenderer.invoke("player:playDisc", p, useUserVlc),
  playerPickDiscFolder: () => ipcRenderer.invoke("player:pickDiscFolder"),
  playerStop: () => ipcRenderer.invoke("player:stop"),
  playerVsrSource: (p) => ipcRenderer.invoke("player:vsrSource", p),
  onPlayerExit: (cb) => {
    const fn = (_e: unknown, why: string) => cb(why);
    ipcRenderer.on("player:exit", fn);
    return () => ipcRenderer.removeListener("player:exit", fn);
  },
  listLibrary: () => ipcRenderer.invoke("library:list"),
  aiTools: () => ipcRenderer.invoke("ai:tools"),
  aiProbe: (p) => ipcRenderer.invoke("ai:probe", p),
  aiStart: (p, o) => ipcRenderer.invoke("ai:start", p, o),
  aiCancel: () => ipcRenderer.invoke("ai:cancel"),
  onAiState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("ai:state", fn);
    return () => ipcRenderer.removeListener("ai:state", fn);
  },
  hardware: (refresh) => ipcRenderer.invoke("hw:get", refresh),
  applyHardware: () => ipcRenderer.invoke("hw:apply"),
  watchState: () => ipcRenderer.invoke("watch:get"),
  addWatchFolder: () => ipcRenderer.invoke("watch:add"),
  updateWatchFolder: (id, patch) => ipcRenderer.invoke("watch:update", id, patch),
  removeWatchFolder: (id) => ipcRenderer.invoke("watch:remove", id),
  chooseWatchOutput: (id) => ipcRenderer.invoke("watch:chooseOutput", id),
  watchScanNow: () => ipcRenderer.invoke("watch:scanNow"),
  onWatchState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("watch:state", fn);
    return () => ipcRenderer.removeListener("watch:state", fn);
  },
  folderPick: () => ipcRenderer.invoke("folder:pick"),
  folderScan: (f, o) => ipcRenderer.invoke("folder:scan", f, o),
  folderState: () => ipcRenderer.invoke("folder:get"),
  folderRun: (o) => ipcRenderer.invoke("folder:run", o),
  folderCancel: () => ipcRenderer.invoke("folder:cancel"),
  folderReset: () => ipcRenderer.invoke("folder:reset"),
  onFolderState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("folder:state", fn);
    return () => ipcRenderer.removeListener("folder:state", fn);
  },
  batchState: () => ipcRenderer.invoke("batch:get"),
  batchStart: (o) => ipcRenderer.invoke("batch:start", o),
  batchStop: () => ipcRenderer.invoke("batch:stop"),
  batchReset: () => ipcRenderer.invoke("batch:reset"),
  onBatchState: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("batch:state", fn);
    return () => ipcRenderer.removeListener("batch:state", fn);
  },
  discPrompt: () => ipcRenderer.invoke("prompt:get"),
  chooseDisc: (c) => ipcRenderer.invoke("prompt:choose", c),
  onDiscPrompt: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("background:discPrompt", fn);
    return () => ipcRenderer.removeListener("background:discPrompt", fn);
  },
  onOpenDisc: (cb) => {
    const fn = (_e: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("background:openDisc", fn);
    return () => ipcRenderer.removeListener("background:openDisc", fn);
  },
  hideToTray: () => ipcRenderer.invoke("app:hideToTray"),
};

// The player's frame/control MessagePort can't cross contextBridge, so hand it
// to the page with window.postMessage (Electron's documented pattern).
ipcRenderer.on("player:port", (e, info: { origin?: string }) => {
  window.postMessage({ type: "spindle-player-port", origin: info?.origin }, "*", e.ports);
});

contextBridge.exposeInMainWorld("spindle", api);
