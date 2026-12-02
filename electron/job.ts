import * as fs from "node:fs";
import * as path from "node:path";
import { handbrakeArgs, handbrakeFinished, parseHandbrakeProgress, parseScanCounts, presetById } from "../shared/handbrake";
import { applyProgressLine, ripArgs, summariseRip, type MkvProgress } from "../shared/makemkv";
import { safeFileName, uniqueName } from "../shared/naming";
import type { EncodePresetId, JobState, TitleInfo } from "../shared/types";
import { runCollect, runStreaming, type RunHandle } from "./run";

export interface JobRequest {
  makemkvPath: string;
  handbrakePath?: string;
  driveIndex: number;
  title: TitleInfo;
  movieName: string;
  outputDir: string;
  preset: EncodePresetId;
  keepLossless: boolean;
  minLengthSec: number;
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
function moveFile(from: string, to: string) {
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

export function startJob(req: JobRequest, hooks: JobHooks): JobHandle {
  const preset = presetById(req.preset);
  const encode = Boolean(preset.encoder);
  const state: JobState = {
    ...initialState(),
    stage: "ripping",
    title: req.title.index,
    movieName: req.movieName,
    stageLabel: "Reading the disc",
    startedAt: Date.now(),
  };
  const push = (patch: Partial<JobState> = {}) => {
    Object.assign(state, patch);
    hooks.onState({ ...state, outputs: [...state.outputs], warnings: [...state.warnings] });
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
      // Disk space: the lossless rip needs roughly the title size (plus the encode when re-encoding).
      const free = freeBytes(req.outputDir);
      const need = (req.title.sizeBytes || 0) * (encode ? 1.15 : 1.05);
      if (free !== undefined && need > 0 && free < need) {
        throw new Error(`Not enough free space in ${req.outputDir}. Need about ${(need / 1e9).toFixed(1)} GB, have ${(free / 1e9).toFixed(1)} GB.`);
      }
      workDir = path.join(req.outputDir, `.spindle-work-${Date.now()}`);
      fs.mkdirSync(workDir, { recursive: true });

      /* ---- stage 1: disc to MKV with MakeMKV ---- */
      push({ stage: "ripping", stageLabel: "Saving the movie from the disc", percent: 0, stagePercent: 0 });
      const ripShare = encode ? 50 : 92;
      const prog: MkvProgress = {};
      let ripText = "";
      current = runStreaming(
        req.makemkvPath,
        ripArgs(req.driveIndex, req.title.index, workDir, req.minLengthSec),
        (line) => {
          ripText += line + "\n";
          hooks.onLog(line);
          if (applyProgressLine(prog, line) && prog.total !== undefined) {
            const pct = Math.round(prog.total * 1000) / 10;
            push({ stagePercent: pct, percent: Math.round(pct * ripShare) / 100, stageLabel: prog.label || "Saving the movie from the disc" });
          }
        },
      );
      const rip = await current.done;
      if (cancelled || rip.cancelled) return finish("cancelled");
      const summary = summariseRip(ripText);
      const ripped = fs.existsSync(workDir) ? findLargestMkv(workDir) : undefined;
      if (rip.code !== 0 && !ripped) {
        throw new Error(summary.problems[0] || `MakeMKV stopped with an error (code ${rip.code}). See the log.`);
      }
      if (!ripped || (!summary.ok && summary.saved === 0)) {
        throw new Error(summary.problems[0] || "MakeMKV didn't save a file. See the log for details.");
      }
      if (summary.failed > 0) state.warnings.push("MakeMKV reported a problem saving part of the movie. Check the result plays through.");
      for (const p of summary.problems) if (!state.warnings.includes(p)) state.warnings.push(p);

      /* ---- stage 2 (optional): re-encode with HandBrake ---- */
      let finalSource = ripped;
      if (encode) {
        if (!req.handbrakePath) throw new Error("HandBrakeCLI isn't installed, so the movie can't be re-encoded.");
        const encoded = path.join(workDir, "encoded.mkv");
        push({ stage: "encoding", stageLabel: `Re-encoding (${preset.label})`, stagePercent: 0, percent: 50 });
        current = runStreaming(req.handbrakePath, handbrakeArgs(ripped, encoded, preset), (line) => {
          hooks.onLog(line);
          const p = parseHandbrakeProgress(line);
          if (p) {
            push({ stagePercent: p.percent, percent: 50 + p.percent * 0.46, fps: p.fps, eta: p.eta });
          }
        });
        const enc = await current.done;
        if (cancelled || enc.cancelled) return finish("cancelled");
        if (enc.code !== 0 || !fs.existsSync(encoded) || fs.statSync(encoded).size < 1_000_000) {
          throw new Error(
            req.preset.startsWith("nvenc")
              ? "HandBrake couldn't encode with your NVIDIA GPU. Update your NVIDIA driver, or pick the CPU preset. See the log."
              : "HandBrake stopped with an error. See the log.",
          );
        }
        finalSource = encoded;
      }

      /* ---- stage 3: move into place and double-check tracks ---- */
      push({ stage: "finishing", stageLabel: "Finishing up", percent: 96, stagePercent: 100, fps: undefined, eta: undefined });
      const base = safeFileName(req.movieName);
      const exists = (n: string) => fs.existsSync(path.join(req.outputDir, n));
      const finalName = uniqueName(base, ".mkv", exists);
      const finalPath = path.join(req.outputDir, finalName);
      const outputs: string[] = [];
      if (encode && req.keepLossless) {
        const origName = uniqueName(`${base} (original)`, ".mkv", exists);
        moveFile(ripped, path.join(req.outputDir, origName));
        outputs.push(path.join(req.outputDir, origName));
      }
      moveFile(finalSource, finalPath);
      outputs.unshift(finalPath);

      if (req.handbrakePath) {
        const scan = await runCollect(req.handbrakePath, ["-i", finalPath, "--scan"], 60000);
        const got = parseScanCounts(scan.stdout + "\n" + scan.stderr);
        const wantAudio = req.title.streams.filter((s) => s.kind === "audio").length;
        const wantSubs = req.title.streams.filter((s) => s.kind === "subtitle").length;
        hooks.onLog(`Check: ${got.audio}/${wantAudio} audio, ${got.subtitles}/${wantSubs} subtitle tracks, ${got.chapters} chapters in the MKV`);
        if (got.audio + got.subtitles + got.chapters > 0) {
          if (got.audio < wantAudio) state.warnings.push(`Only ${got.audio} of ${wantAudio} audio tracks ended up in the file.`);
          if (got.subtitles < wantSubs) state.warnings.push(`Only ${got.subtitles} of ${wantSubs} subtitle tracks ended up in the file.`);
          if (req.title.chapters > 1 && got.chapters < 2) state.warnings.push("Chapter marks are missing from the file.");
        }
      }
      cleanup();
      push({ outputs, percent: 100, stagePercent: 100 });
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
