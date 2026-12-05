import * as fs from "node:fs";
import * as path from "node:path";
import { matchHashes, matchSet, parseDat, type DatFile, type DatMatch } from "../shared/dat";
import {
  chdmanCreateArgs,
  chdmanKindFor,
  cueBinFiles,
  dolphinConvertArgs,
  imageKind,
  platformById,
  singleTrackCue,
  type GameEntry,
  type GameJobStage,
  type GamePlatform,
} from "../shared/games";
import { hashFile } from "../shared/hash";
import { safeFileName, uniqueName } from "../shared/naming";
import { copyDir, copyWithProgress, isWindowsDriveLetter, windowsDevicePath } from "./imageCopy";
import { newId } from "./library";
import { runStreaming, type RunHandle } from "./run";

export interface GameJobState {
  stage: GameJobStage;
  percent: number;
  stageLabel: string;
  title?: string;
  outputs: string[];
  error?: string;
  warnings: string[];
  startedAt?: number;
  entry?: GameEntry;
}

export interface GameJobRequest {
  platform: GamePlatform;
  name: string;
  source: string;
  outputDir: string;
  mode: "rip-iso" | "rip-raw" | "import";
  /** When importing, leave the file where it is instead of copying it into the games folder. */
  inPlace?: boolean;
  compressToChd?: boolean;
  chdmanPath?: string;
  convertRvz?: boolean;
  dolphinToolPath?: string;
  datXml?: string;
  datName?: string;
  posterFile?: string;
  year?: number;
  overview?: string;
}

export interface GameJobHooks {
  onState: (s: GameJobState) => void;
  onLog: (line: string) => void;
}

export function initialGameState(): GameJobState {
  return { stage: "idle", percent: 0, stageLabel: "", outputs: [], warnings: [] };
}

export function startGameJob(req: GameJobRequest, hooks: GameJobHooks): { done: Promise<GameJobState>; cancel: () => void } {
  const state: GameJobState = {
    ...initialGameState(),
    stage: req.mode === "import" ? "finishing" : "ripping",
    title: req.name,
    stageLabel: req.mode === "import" ? "Importing" : "Reading the disc",
    startedAt: Date.now(),
  };
  let cancelled = false;
  let current: RunHandle | undefined;
  const push = (patch: Partial<GameJobState> = {}) => {
    Object.assign(state, patch);
    hooks.onState({ ...state, warnings: [...state.warnings], outputs: [...state.outputs] });
  };
  const isCancelled = () => cancelled;

  const done = (async (): Promise<GameJobState> => {
    const platform = platformById(req.platform);
    try {
      if (req.mode !== "import" && platform.importOnly) {
        throw new Error(platform.importNote || `Spindle doesn't rip ${platform.label} discs from a PC drive.`);
      }
      if (req.mode !== "import" && !platform.ripFromDrive) {
        throw new Error(platform.importNote || `Spindle doesn't rip ${platform.label} discs from a PC drive.`);
      }
      let source = req.source;
      if (isWindowsDriveLetter(source)) {
        source = windowsDevicePath(source);
        hooks.onLog(`Reading the drive as a device (${source}). Protected or encrypted discs are not decrypted; if the read fails, try running Spindle as an administrator or import a dump.`);
      }
      if (!fs.existsSync(source) && !isWindowsDriveLetter(req.source)) throw new Error("That disc or file couldn't be found.");

      const outDir = path.join(req.outputDir, safeFileName(req.name) || "Game");
      fs.mkdirSync(outDir, { recursive: true });
      let srcStat: { isDirectory: () => boolean; size: number };
      try {
        const st = fs.statSync(source);
        srcStat = { isDirectory: () => st.isDirectory(), size: st.size };
      } catch (err) {
        if (!isWindowsDriveLetter(req.source)) throw new Error("That disc or file couldn't be found.");
        srcStat = { isDirectory: () => false, size: 0 };
      }
      const kind = imageKind(source, srcStat.isDirectory());
      let workPath = source;
      const extras: string[] = [];

      if (req.mode === "import" && req.inPlace) {
        workPath = source;
        hooks.onLog(`Using existing file: ${source}`);
        push({ percent: 30, stageLabel: "Using the existing dump" });
      } else if (srcStat.isDirectory()) {
        const dest = path.join(outDir, safeFileName(req.name));
        push({ stage: "ripping", stageLabel: "Copying the game folder", percent: 5 });
        hooks.onLog(`Copying folder ${source} → ${dest}`);
        await copyDir(source, dest, {
          isCancelled,
          onProgress: (b) => push({ percent: Math.min(55, 5 + (b / Math.max(srcStat.size, 1)) * 50) }),
        });
        workPath = dest;
      } else if (req.mode === "rip-raw") {
        const binName = uniqueName(safeFileName(req.name), ".bin", (n) => fs.existsSync(path.join(outDir, n)));
        const dest = path.join(outDir, binName);
        push({ stage: "ripping", stageLabel: "Reading raw sectors", percent: 5 });
        hooks.onLog(`Raw 2352-byte copy ${source} → ${dest}`);
        hooks.onLog("If this came from a data-track file already in raw form, hashes can be checked against a Redump DAT. A cooked 2048-byte read will not match Redump.");
        await copyWithProgress(source, dest, {
          isCancelled,
          onProgress: (b, t) => push({ percent: t ? Math.min(55, 5 + (b / t) * 50) : 20 }),
        });
        const cuePath = dest.replace(/\.bin$/i, ".cue");
        fs.writeFileSync(cuePath, singleTrackCue(path.basename(dest)));
        extras.push(dest);
        workPath = cuePath;
        if (fs.statSync(dest).size % 2352 !== 0) {
          state.warnings.push("The copy is not a multiple of 2352 bytes, so this may be a cooked (2048-byte) image. A Redump match is unlikely unless you retry with a raw read.");
        }
      } else {
        const ext = path.extname(source) || (req.mode === "rip-iso" ? ".iso" : "");
        const destName = uniqueName(safeFileName(req.name), ext || ".iso", (n) => fs.existsSync(path.join(outDir, n)));
        const dest = path.join(outDir, destName);
        push({ stage: "ripping", stageLabel: req.mode === "import" ? "Copying the dump" : "Reading the disc as ISO", percent: 5 });
        hooks.onLog(`Copy ${source} → ${dest}`);
        await copyWithProgress(source, dest, {
          isCancelled,
          onProgress: (b, t) => push({ percent: t ? Math.min(55, 5 + (b / t) * 50) : 20 }),
        });
        workPath = dest;
      }
      if (cancelled) return failOrCancel("cancelled");

      let dat: DatFile | undefined;
      if (req.datXml) {
        try { dat = parseDat(req.datXml); } catch (err) {
          state.warnings.push(`The DAT file could not be read (${err instanceof Error ? err.message : err}).`);
        }
      }

      push({ stage: "hashing", stageLabel: "Checking hashes", percent: 58 });
      let match: DatMatch | undefined;
      const hashes = await hashWork(workPath, hooks.onLog);
      if (dat && hashes.length) {
        match = hashes.length > 1 ? matchSet(dat, hashes) : matchHashes(dat, hashes[0]);
        hooks.onLog(match.summary);
      } else if (!dat) {
        hooks.onLog("No DAT imported, so the image was not verified against Redump.");
      }

      if (cancelled) return failOrCancel("cancelled");

      if (req.compressToChd && req.chdmanPath) {
        const isDirWork = fs.existsSync(workPath) && fs.statSync(workPath).isDirectory();
        const kindFor = chdmanKindFor(req.platform, imageKind(workPath, isDirWork), isDirWork || !fs.existsSync(workPath) ? undefined : fs.statSync(workPath).size);
        if (!kindFor) {
          state.warnings.push("CHD compression is only used for CD or DVD images (for example PS1 or PS2).");
        } else {
          const chdPath = path.join(path.dirname(workPath), `${path.basename(workPath, path.extname(workPath))}.chd`);
          push({ stage: "compressing", stageLabel: "Compressing to CHD", percent: 70 });
          hooks.onLog(`chdman ${kindFor} ${workPath} → ${chdPath}`);
          current = runStreaming(req.chdmanPath, chdmanCreateArgs(workPath, chdPath, kindFor), hooks.onLog);
          const r = await current.done;
          if (cancelled) return failOrCancel("cancelled");
          if (r.code !== 0 || !fs.existsSync(chdPath)) {
            state.warnings.push("chdman could not create a CHD. The uncompressed image was kept.");
          } else {
            extras.unshift(workPath);
            workPath = chdPath;
          }
        }
      }

      if (req.convertRvz && req.dolphinToolPath && platform.canRvz) {
        const rvzPath = path.join(path.dirname(workPath), `${path.basename(workPath, path.extname(workPath))}.rvz`);
        push({ stage: "compressing", stageLabel: "Compressing to RVZ", percent: 70 });
        hooks.onLog(`DolphinTool convert ${workPath} → ${rvzPath}`);
        current = runStreaming(req.dolphinToolPath, dolphinConvertArgs(workPath, rvzPath), hooks.onLog);
        const r = await current.done;
        if (cancelled) return failOrCancel("cancelled");
        if (r.code !== 0 || !fs.existsSync(rvzPath)) {
          state.warnings.push("DolphinTool could not create an RVZ. The original dump was kept.");
        } else {
          extras.unshift(workPath);
          workPath = rvzPath;
        }
      } else if (req.convertRvz && !req.dolphinToolPath && platform.canRvz) {
        state.warnings.push("DolphinTool was not found, so the dump was not converted to RVZ. Install Dolphin and point Spindle at DolphinTool.");
      }

      if (cancelled) return failOrCancel("cancelled");

      let posterPath: string | undefined;
      if (req.posterFile && fs.existsSync(req.posterFile)) {
        posterPath = path.join(path.dirname(workPath), "poster.jpg");
        try { fs.copyFileSync(req.posterFile, posterPath); } catch { posterPath = undefined; }
      }

      const sizeBytes = sizeOf(workPath);
      const primary = hashes[0];
      const entry: GameEntry = {
        id: newId(),
        platform: req.platform,
        title: req.name,
        year: req.year,
        overview: req.overview,
        path: workPath,
        extraPaths: extras.length ? extras : undefined,
        posterPath,
        sizeBytes,
        crc32: primary?.crc,
        md5: primary?.md5,
        sha1: primary?.sha1,
        datMatch: match ? { datName: req.datName || dat?.name, gameName: match.game?.name, status: match.status, summary: match.summary } : undefined,
        addedAt: Date.now(),
        source: req.mode === "import" ? "import" : "rip",
      };
      const outputs = [workPath, ...(extras || []), posterPath].filter(Boolean) as string[];
      push({ stage: "done", percent: 100, stageLabel: "Done", entry, outputs });
      return { ...state };
    } catch (err) {
      if (cancelled || (err instanceof Error && err.message === "cancelled")) return failOrCancel("cancelled");
      push({ stage: "failed", error: err instanceof Error ? err.message : String(err), stageLabel: "Something went wrong" });
      return { ...state };
    }
  })();

  function failOrCancel(stage: "cancelled"): GameJobState {
    push({ stage, stageLabel: "Cancelled" });
    return { ...state };
  }

  return {
    done,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}

async function hashWork(workPath: string, log: (s: string) => void) {
  const files: string[] = [];
  if (workPath.toLowerCase().endsWith(".cue") && fs.existsSync(workPath)) {
    const bins = cueBinFiles(fs.readFileSync(workPath, "utf8"), path.dirname(workPath));
    files.push(...bins.filter((f) => fs.existsSync(f)));
  } else if (fs.existsSync(workPath) && fs.statSync(workPath).isFile()) {
    files.push(workPath);
  }
  const out = [];
  for (const f of files) {
    log(`Hashing ${path.basename(f)}…`);
    out.push(await hashFile(f));
  }
  return out;
}

function sizeOf(p: string): number {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return st.size;
    if (st.isDirectory()) {
      let n = 0;
      const walk = (d: string) => {
        for (const name of fs.readdirSync(d)) {
          const f = path.join(d, name);
          const s = fs.statSync(f);
          if (s.isDirectory()) walk(f);
          else n += s.size;
        }
      };
      walk(p);
      return n;
    }
  } catch { /* ignore */ }
  return 0;
}
