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
};

contextBridge.exposeInMainWorld("spindle", api);
