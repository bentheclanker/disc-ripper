import * as fs from "node:fs";
import * as path from "node:path";
import { handbrakeArgs, isNvencEncoder, parseHandbrakeProgress, parseScanCounts, parseScanDetails } from "../shared/handbrake";
import { applyProgressLine, ripArgs, summariseRip, type MkvProgress } from "../shared/makemkv";
import { freemkvRipArgs, parseFreemkvProgress, summariseFreemkvRip } from "../shared/freemkv";
import { formatBytes } from "../shared/duration";
import { movieDestination, safeFileName, uniqueName } from "../shared/naming";
import { percentSaved } from "../shared/size";
import type { EncodeOptions, JobState, MkvInfo, QueueItemState, TitleInfo } from "../shared/types";
import { runCollect, runStreaming, type RunHandle } from "./run";

export type EngineRequest = { kind: "makemkv" } | { kind: "freemkv"; path: string; source: string };

export interface JobRequest {
  makemkvPath: string;
  /** Defaults to MakeMKV. For freemkv, title.index is 0-based and passed as `-t index+1`. */
  engine?: EngineRequest;
  handbrakePath?: string;
  driveIndex: number;
  title: TitleInfo;
  movieName: string;
  outputDir: string;
  shrink: boolean;
  keepLossless: boolean;
  encode?: EncodeOptions;
  minLengthSec: number;
  /** Save as Title (Year)/Title (Year).mkv and poster.jpg when details are applied. */
  plexLayout?: boolean;
  movieTitle?: string;
  movieYear?: number;
  posterFile?: string;
}

export interface ShrinkQueueRequest {
  handbrakePath: string;
  items: MkvInfo[];
  /** Undefined or empty = save beside each source file. */
  outputDir?: string;
  options: EncodeOptions;
  deleteOriginal: boolean;
}

export interface JobHooks {
  onState: (s: JobState) => void;
  onLog: (line: string) => void;
}

export interface JobHandle {
  done: Promise<JobState>;
  cancel: () => void;
}

export const initialState = (): JobState => ({
  stage: "idle",
  percent: 0,
  stagePercent: 0,
  stageLabel: "",
  outputs: [],
  warnings: [],
});

function findLargestMkv(dir: string): string | undefined {
  let best: { f: string; size: number } | undefined;
  for (const name of fs.readdirSync(dir)) {
    if (!name.toLowerCase().endsWith(".mkv")) continue;
    const f = path.join(dir, name);
    const size = fs.statSync(f).size;
    if (!best || size > best.size) best = { f, size };
  }
  return best?.f;
}

/** Move a file, falling back to copy+delete across drives. */
export function moveFile(from: string, to: string) {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

export function freeBytes(dir: string): number | undefined {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

function dirExistsOrCreate(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function uniquePath(dir: string, base: string): string {
  const exists = (n: string) => fs.existsSync(path.join(dir, n));
  return path.join(dir, uniqueName(base, ".mkv", exists));
}

export function copyIfPresent(from: string | undefined, to: string | undefined, log?: (s: string) => void): boolean {
  if (!from || !to) return false;
  try {
    if (!fs.existsSync(from)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    return true;
  } catch (err) {
    log?.(`Couldn't save the poster: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/** Layout for a rip (or a shrink that has movie details). Plex folders never overwrite an existing MKV. */
export function resolveMovieOutput(opts: {
  outputDir: string;
  movieName: string;
  plexLayout?: boolean;
  movieTitle?: string;
  movieYear?: number;
}): { dir: string; dest: string; posterDest?: string; displayName: string } {
  const title = (opts.movieTitle || opts.movieName).trim();
  if (opts.plexLayout && title) {
    const d = movieDestination(opts.outputDir, title, opts.movieYear, (p) => fs.existsSync(p), path.join);
    fs.mkdirSync(d.folder, { recursive: true });
    return { dir: d.folder, dest: d.mkvPath, posterDest: d.posterPath, displayName: d.displayName };
  }
  const dir = dirExistsOrCreate(opts.outputDir);
  const dest = uniquePath(dir, safeFileName(opts.movieName));
  return { dir, dest, displayName: path.basename(dest, ".mkv") };
}

export function shrinkDestination(info: MkvInfo, outputDir?: string): { dir: string; dest: string; posterDest?: string } {
  if (info.usePlexLayout && (info.movieTitle || info.name)) {
    const root = outputDir || path.dirname(info.path);
    return resolveMovieOutput({
      outputDir: root,
      movieName: path.basename(info.name, path.extname(info.name)),
      plexLayout: true,
      movieTitle: info.movieTitle,
      movieYear: info.movieYear,
    });
  }
  return shrinkOutputName(info.path, outputDir);
}

export function shrinkOutputName(sourcePath: string, outputDir?: string): { dir: string; dest: string } {
  const base = safeFileName(path.basename(sourcePath, path.extname(sourcePath)));
  if (outputDir) {
    const dir = dirExistsOrCreate(outputDir);
    return { dir, dest: uniquePath(dir, base) };
  }
  const dir = path.dirname(sourcePath);
  return { dir, dest: uniquePath(dir, `${base} (smaller)`) };
}

async function checkTracks(
  handbrakePath: string,
  file: string,
  want: { audio?: number; subtitles?: number; chapters?: number },
  log: (l: string) => void,
): Promise<string[]> {
  const warnings: string[] = [];
  const scan = await runCollect(handbrakePath, ["-i", file, "--scan"], 180000);
  const got = parseScanCounts(scan.stdout + "\n" + scan.stderr);
  log(`Check: ${got.audio}/${want.audio ?? "?"} audio, ${got.subtitles}/${want.subtitles ?? "?"} subtitle tracks, ${got.chapters} chapters in the MKV`);
  if (got.audio + got.subtitles + got.chapters === 0) return warnings;
  if (want.audio !== undefined && got.audio < want.audio) warnings.push(`Only ${got.audio} of ${want.audio} audio tracks ended up in the file.`);
  if (want.subtitles !== undefined && got.subtitles < want.subtitles) warnings.push(`Only ${got.subtitles} of ${want.subtitles} subtitle tracks ended up in the file.`);
  if ((want.chapters ?? 0) > 1 && got.chapters < 2) warnings.push("Chapter marks are missing from the file.");
  return warnings;
}

export function startJob(req: JobRequest, hooks: JobHooks): JobHandle {
  const shrink = req.shrink && Boolean(req.encode);
  const state: JobState = {
    ...initialState(),
    kind: "rip",
    stage: "ripping",
    title: req.title.index,
    movieName: req.movieName,
    stageLabel: "Reading the disc",
    startedAt: Date.now(),
  };
  const push = (patch: Partial<JobState> = {}) => {
    Object.assign(state, patch);
    hooks.onState({ ...state, outputs: [...state.outputs], warnings: [...state.warnings], queue: state.queue?.map((q) => ({ ...q })) });
  };

  let current: RunHandle | null = null;
  let cancelled = false;
  let workDir = "";
  const cleanup = () => {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  };

  const run = async (): Promise<JobState> => {
    try {
      fs.mkdirSync(req.outputDir, { recursive: true });
      const free = freeBytes(req.outputDir);
      const need = (req.title.sizeBytes || 0) * (shrink ? 1.15 : 1.05);
      if (free !== undefined && need > 0 && free < need) {
        throw new Error(`Not enough free space in ${req.outputDir}. Need about ${(need / 1e9).toFixed(1)} GB, have ${(free / 1e9).toFixed(1)} GB.`);
      }
      workDir = path.join(req.outputDir, `.spindle-work-${Date.now()}`);
      fs.mkdirSync(workDir, { recursive: true });

      push({ stage: "ripping", stageLabel: "Saving the movie from the disc", percent: 0, stagePercent: 0, engine: req.engine?.kind ?? "makemkv" });
      const ripShare = shrink ? 50 : 92;
      let ripped: string | undefined;
      if (req.engine?.kind === "freemkv") {
        const out = path.join(workDir, "title.mkv");
        let ripText = "";
        let sawPercent = false;
        current = runStreaming(req.engine.path, freemkvRipArgs(req.engine.source, out, req.title.index + 1), (line) => {
          const p = parseFreemkvProgress(line);
          if (p) {
            if (p.percent !== undefined) {
              sawPercent = true;
              push({ stagePercent: p.percent, percent: Math.round(p.percent * ripShare) / 100, stageLabel: "Saving the movie from the disc (freemkv)", eta: p.eta, indeterminate: false });
            } else if (!sawPercent) {
              push({ indeterminate: true, stageLabel: `Saving the movie (freemkv): ${formatBytes(p.doneBytes)} read${p.speed ? ` at ${p.speed}` : ""}. freemkv didn't report a total, so there's no percentage.` });
            }
            return;
          }
          ripText += line + "\n";
          hooks.onLog(line);
        });
        const rip = await current.done;
        if (cancelled || rip.cancelled) return finish("cancelled");
        const sum = summariseFreemkvRip(ripText, rip.code);
        ripped = fs.existsSync(out) && fs.statSync(out).size > 0 ? out : fs.existsSync(workDir) ? findLargestMkv(workDir) : undefined;
        if (!sum.ok || !ripped) throw new Error(sum.problems[0] || `freemkv stopped with an error (code ${rip.code}). See the log.`);
        if (sum.damaged) state.warnings.push("freemkv reported a damaged but usable copy. Check the result plays through.");
        for (const p of sum.problems) if (!state.warnings.includes(p)) state.warnings.push(p);
        push({ indeterminate: false });
      } else {
        const prog: MkvProgress = {};
        let ripText = "";
        // MakeMKV can go quiet for many minutes while it extracts a DVD title. Spindle never kills it for that;
        // it only says so in the log, so a long silence isn't mistaken for a hang.
        let lastOutput = Date.now();
        let warnedAt = 0;
        const quiet = setInterval(() => {
          const sec = Math.round((Date.now() - lastOutput) / 1000);
          if (sec >= 300 && Date.now() - warnedAt >= 300_000) {
            warnedAt = Date.now();
            hooks.onLog(`MakeMKV hasn't printed anything for ${Math.round(sec / 60)} minutes. DVD title extraction can go quiet; Spindle is still waiting and will not stop it.`);
          }
        }, 30_000);
        current = runStreaming(
          req.makemkvPath,
          ripArgs(req.driveIndex, req.title.index, workDir, req.minLengthSec),
          (line) => {
            lastOutput = Date.now();
            ripText += line + "\n";
            hooks.onLog(line);
            if (applyProgressLine(prog, line) && prog.total !== undefined) {
              const pct = Math.round(prog.total * 1000) / 10;
              push({ stagePercent: pct, percent: Math.round(pct * ripShare) / 100, stageLabel: prog.label || "Saving the movie from the disc" });
            }
          },
        );
        const rip = await current.done;
        clearInterval(quiet);
        if (cancelled || rip.cancelled) return finish("cancelled");
        const summary = summariseRip(ripText);
        ripped = fs.existsSync(workDir) ? findLargestMkv(workDir) : undefined;
        if (rip.code !== 0 && !ripped) {
          throw new Error(summary.problems[0] || `MakeMKV stopped with an error (code ${rip.code}). See the log.`);
        }
        if (!ripped || (!summary.ok && summary.saved === 0)) {
          throw new Error(summary.problems[0] || "MakeMKV didn't save a file. See the log for details.");
        }
        if (summary.failed > 0) state.warnings.push("MakeMKV reported a problem saving part of the movie. Check the result plays through.");
        for (const p of summary.problems) if (!state.warnings.includes(p)) state.warnings.push(p);
      }

      const sourceBytes = fs.statSync(ripped).size;
      let finalSource = ripped;
      if (shrink) {
        if (!req.handbrakePath) throw new Error("HandBrakeCLI isn't installed, so the movie can't be made smaller.");
        if (!req.encode) throw new Error("No shrink settings were given.");
        const encoded = path.join(workDir, "encoded.mkv");
        const encodeOpts: EncodeOptions = {
          ...req.encode,
          deinterlace: req.encode.deinterlace !== false,
          durationSec: req.encode.durationSec ?? req.title.durationSec,
          audioTracks: req.encode.audioTracks ?? req.title.streams.filter((s) => s.kind === "audio").length,
        };
        push({ stage: "encoding", stageLabel: "Making it smaller", stagePercent: 0, percent: 50, sourceBytes });
        current = runStreaming(req.handbrakePath, handbrakeArgs(ripped, encoded, encodeOpts), (line) => {
          hooks.onLog(line);
          const p = parseHandbrakeProgress(line);
          if (p) push({ stagePercent: p.percent, percent: 50 + p.percent * 0.46, fps: p.fps, eta: p.eta });
        });
        const enc = await current.done;
        if (cancelled || enc.cancelled) return finish("cancelled");
        if (enc.code !== 0 || !fs.existsSync(encoded) || fs.statSync(encoded).size < 1_000_000) {
          throw new Error(
            isNvencEncoder(encodeOpts.encoder)
              ? "HandBrake couldn't encode with your NVIDIA GPU. Update your NVIDIA driver, or pick the CPU encoder. See the log."
              : "HandBrake stopped with an error. See the log.",
          );
        }
        finalSource = encoded;
      }

      push({ stage: "finishing", stageLabel: "Finishing up", percent: 96, stagePercent: 100, fps: undefined, eta: undefined });
      const laid = resolveMovieOutput({
        outputDir: req.outputDir,
        movieName: req.movieName,
        plexLayout: req.plexLayout,
        movieTitle: req.movieTitle,
        movieYear: req.movieYear,
      });
      const finalPath = laid.dest;
      const outputs: string[] = [];
      if (shrink && req.keepLossless) {
        const origName = uniqueName(`${safeFileName(laid.displayName)} (original)`, ".mkv", (n) => fs.existsSync(path.join(laid.dir, n)));
        const origPath = path.join(laid.dir, origName);
        moveFile(ripped, origPath);
        outputs.push(origPath);
      }
      moveFile(finalSource, finalPath);
      outputs.unshift(finalPath);
      if (copyIfPresent(req.posterFile, laid.posterDest, hooks.onLog) && laid.posterDest) outputs.push(laid.posterDest);
      const outputBytes = fs.statSync(finalPath).size;

      if (req.handbrakePath) {
        const wantAudio = req.title.streams.filter((s) => s.kind === "audio").length;
        const wantSubs = req.title.streams.filter((s) => s.kind === "subtitle").length;
        const extra = await checkTracks(req.handbrakePath, finalPath, { audio: wantAudio, subtitles: wantSubs, chapters: req.title.chapters }, hooks.onLog);
        for (const w of extra) if (!state.warnings.includes(w)) state.warnings.push(w);
      }
      cleanup();
      const saved = shrink ? percentSaved(sourceBytes, outputBytes) : undefined;
      push({ outputs, percent: 100, stagePercent: 100, sourceBytes: shrink ? sourceBytes : undefined, outputBytes: shrink ? outputBytes : undefined, savedPercent: saved });
      return finish("done");
    } catch (err) {
      cleanup();
      push({ stage: "failed", error: err instanceof Error ? err.message : String(err), stageLabel: "Something went wrong" });
      return { ...state };
    }

    function finish(stage: "done" | "cancelled"): JobState {
      if (stage === "cancelled") {
        cleanup();
        push({ stage: "cancelled", stageLabel: "Cancelled. Temporary files were removed.", fps: undefined, eta: undefined });
      } else {
        push({ stage: "done", stageLabel: "Finished", fps: undefined, eta: undefined });
      }
      return { ...state };
    }
  };

  return {
    done: run(),
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}

export function startShrinkQueue(req: ShrinkQueueRequest, hooks: JobHooks): JobHandle {
  const items: QueueItemState[] = req.items.map((it) => ({
    path: it.path,
    name: it.name || path.basename(it.path),
    status: "waiting",
    sourceBytes: it.sizeBytes,
  }));
  const state: JobState = {
    ...initialState(),
    kind: "shrink",
    stage: "encoding",
    stageLabel: "Making it smaller",
    startedAt: Date.now(),
    queue: items,
    queueTotal: items.length,
    queueIndex: 0,
    movieName: items[0]?.name,
  };
  const push = (patch: Partial<JobState> = {}) => {
    Object.assign(state, patch);
    hooks.onState({
      ...state,
      outputs: [...state.outputs],
      warnings: [...state.warnings],
      queue: items.map((q) => ({ ...q })),
    });
  };

  let current: RunHandle | null = null;
  let cancelled = false;
  const workDirs: string[] = [];
  const cleanup = () => {
    for (const d of workDirs) fs.rmSync(d, { recursive: true, force: true });
    workDirs.length = 0;
  };

  const run = async (): Promise<JobState> => {
    if (!items.length) {
      push({ stage: "failed", error: "Add at least one MKV to make smaller.", stageLabel: "Nothing to do" });
      return { ...state };
    }
    try {
      for (let i = 0; i < items.length; i++) {
        if (cancelled) {
          for (let j = i; j < items.length; j++) items[j].status = "cancelled";
          return finish("cancelled");
        }
        const info = req.items[i];
        const item = items[i];
        item.status = "encoding";
        const slice = 100 / items.length;
        push({
          queueIndex: i,
          movieName: item.name,
          currentFile: item.path,
          stage: "encoding",
          stageLabel: `Making ${item.name} smaller`,
          stagePercent: 0,
          percent: Math.round(i * slice * 10) / 10,
          sourceBytes: item.sourceBytes,
          fps: undefined,
          eta: undefined,
        });

        if (!fs.existsSync(info.path) || !info.path.toLowerCase().endsWith(".mkv")) {
          item.status = "failed";
          item.error = "That file isn't an MKV, or it couldn't be found.";
          state.warnings.push(`${item.name}: ${item.error}`);
          continue;
        }

        const { dir, dest, posterDest } = shrinkDestination(info, req.outputDir || undefined);
        const free = freeBytes(dir);
        const need = Math.max(item.sourceBytes * 0.3, 50_000_000);
        if (free !== undefined && free < need) {
          item.status = "failed";
          item.error = `Not enough free space in ${dir}.`;
          state.warnings.push(`${item.name}: ${item.error}`);
          continue;
        }

        const workDir = path.join(dir, `.spindle-work-${Date.now()}-${i}`);
        fs.mkdirSync(workDir, { recursive: true });
        workDirs.push(workDir);
        const encoded = path.join(workDir, "encoded.mkv");
        const encodeOpts: EncodeOptions = {
          ...req.options,
          deinterlace: req.options.deinterlace === true,
          durationSec: req.options.durationSec ?? info.durationSec,
          audioTracks: req.options.audioTracks ?? info.audioTracks,
          audioBitrates: req.options.audioBitrates ?? info.audioBitrates,
        };

        current = runStreaming(req.handbrakePath, handbrakeArgs(info.path, encoded, encodeOpts), (line) => {
          hooks.onLog(line);
          const p = parseHandbrakeProgress(line);
          if (p) push({ stagePercent: p.percent, percent: Math.round((i * slice + (p.percent / 100) * slice * 0.94) * 10) / 10, fps: p.fps, eta: p.eta });
        });
        const enc = await current.done;
        if (cancelled || enc.cancelled) {
          item.status = "cancelled";
          for (let j = i + 1; j < items.length; j++) items[j].status = "cancelled";
          cleanup();
          return finish("cancelled");
        }
        if (enc.code !== 0 || !fs.existsSync(encoded) || fs.statSync(encoded).size < 100_000) {
          item.status = "failed";
          item.error = isNvencEncoder(encodeOpts.encoder)
            ? "HandBrake couldn't encode with your NVIDIA GPU. Update your NVIDIA driver, or pick the CPU encoder."
            : "HandBrake stopped with an error. See the log.";
          state.warnings.push(`${item.name}: ${item.error}`);
          fs.rmSync(workDir, { recursive: true, force: true });
          continue;
        }

        push({ stage: "finishing", stageLabel: "Finishing up", stagePercent: 100, percent: Math.round((i + 0.96) * slice * 10) / 10, fps: undefined, eta: undefined });
        moveFile(encoded, dest);
        const outputBytes = fs.statSync(dest).size;
        item.outputPath = dest;
        item.outputBytes = outputBytes;
        item.savedPercent = percentSaved(item.sourceBytes, outputBytes);
        state.outputs.push(dest);
        if (copyIfPresent(info.posterFile, posterDest, hooks.onLog) && posterDest) state.outputs.push(posterDest);

        const extra = await checkTracks(
          req.handbrakePath,
          dest,
          { audio: info.audioTracks, subtitles: info.subtitleTracks, chapters: info.chapters },
          hooks.onLog,
        );
        const trackProblem = extra.length > 0;
        for (const w of extra) {
          const line = `${item.name}: ${w}`;
          if (!state.warnings.includes(line)) state.warnings.push(line);
        }

        if (req.deleteOriginal) {
          if (trackProblem) {
            state.warnings.push(`${item.name}: the original was kept because the new file is missing tracks.`);
          } else if (path.resolve(dest) === path.resolve(info.path)) {
            state.warnings.push(`${item.name}: the original was kept because it would have been overwritten.`);
          } else {
            try {
              fs.unlinkSync(info.path);
              hooks.onLog(`Deleted original: ${info.path}`);
            } catch (err) {
              state.warnings.push(`${item.name}: couldn't delete the original (${err instanceof Error ? err.message : err}).`);
            }
          }
        }

        item.status = "done";
        fs.rmSync(workDir, { recursive: true, force: true });
      }

      const doneItems = items.filter((q) => q.status === "done");
      const failed = items.filter((q) => q.status === "failed");
      const sourceBytes = doneItems.reduce((a, q) => a + q.sourceBytes, 0);
      const outputBytes = doneItems.reduce((a, q) => a + (q.outputBytes || 0), 0);
      if (!doneItems.length) {
        push({ stage: "failed", error: failed[0]?.error || "None of the files could be made smaller.", stageLabel: "Something went wrong", percent: 100 });
        cleanup();
        return { ...state };
      }
      push({
        outputs: [...state.outputs],
        percent: 100,
        stagePercent: 100,
        sourceBytes,
        outputBytes,
        savedPercent: percentSaved(sourceBytes, outputBytes),
      });
      if (failed.length) state.warnings.unshift(`${failed.length} of ${items.length} files couldn't be made smaller.`);
      cleanup();
      return finish("done");
    } catch (err) {
      cleanup();
      push({ stage: "failed", error: err instanceof Error ? err.message : String(err), stageLabel: "Something went wrong" });
      return { ...state };
    }

    function finish(stage: "done" | "cancelled"): JobState {
      if (stage === "cancelled") {
        cleanup();
        push({ stage: "cancelled", stageLabel: "Cancelled. Temporary files were removed.", fps: undefined, eta: undefined });
      } else {
        push({ stage: "done", stageLabel: "Finished", fps: undefined, eta: undefined });
      }
      return { ...state };
    }
  };

  return {
    done: run(),
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}

/** Used by the main process when scanning an MKV with HandBrakeCLI. */
export async function scanMkvFile(handbrakePath: string, file: string, anyVideo = false): Promise<MkvInfo> {
  const name = path.basename(file);
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(file).size;
  } catch {
    return { path: file, name, sizeBytes: 0, error: "That file couldn't be found." };
  }
  if (!anyVideo && !file.toLowerCase().endsWith(".mkv")) return { path: file, name, sizeBytes, error: "Only MKV files can be made smaller here." };
  const scan = await runCollect(handbrakePath, ["-i", file, "--scan"], 180000);
  const d = parseScanDetails(scan.stdout + "\n" + scan.stderr);
  return {
    path: file,
    name,
    sizeBytes,
    durationSec: d.durationSec || undefined,
    width: d.width,
    height: d.height,
    displayWidth: d.displayWidth,
    fps: d.fps,
    audioTracks: d.audio,
    subtitleTracks: d.subtitles,
    chapters: d.chapters,
    audioBitrates: d.audioBitrates,
  };
}
