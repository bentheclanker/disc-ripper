/**
 * Runs "Upscale to a new file": ffmpeg + Real-ESRGAN ncnn-vulkan, chunk by chunk.
 * Progress, ETA and cancel; temp files are removed when it ends either way.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  aiProgress, concatArgs, concatList, encodeArgs, extractArgs, muxArgs, outputName, parseProbe, planUpscale,
  probeArgs, realesrganArgs, segmentRanges, type AiOptions, type AiPlan, type SourceInfo,
} from "../shared/aiUpscale";
import { runCollect, runStreaming, type RunHandle } from "./run";

export interface AiTools {
  ffmpeg: string;
  ffprobe: string;
  realesrgan: string;
  modelsDir: string;
}

export type AiStage = "idle" | "probing" | "upscaling" | "muxing" | "done" | "failed" | "cancelled";

export interface AiJobState {
  stage: AiStage;
  percent: number;
  source?: string;
  output?: string;
  framesDone: number;
  framesTotal: number;
  chunk?: number;
  chunks?: number;
  etaSec?: number;
  fps?: number;
  error?: string;
  plan?: AiPlan;
  startedAt?: number;
  log: string[];
}

export function initialAiState(): AiJobState {
  return { stage: "idle", percent: 0, framesDone: 0, framesTotal: 0, log: [] };
}

export async function probeSource(ffprobe: string, file: string): Promise<SourceInfo> {
  const r = await runCollect(ffprobe, probeArgs(file), 60000);
  if (r.code !== 0) throw new Error(`ffprobe couldn't read that file: ${r.stderr.trim().split("\n").pop() || "unknown error"}`);
  return parseProbe(JSON.parse(r.stdout));
}

function countPngs(dir: string): number {
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith(".png")).length;
  } catch {
    return 0;
  }
}

export interface AiJobArgs {
  source: string;
  outDir: string;
  options: AiOptions;
  title?: string;
  workRoot: string;
}

export function startAiJob(tools: AiTools, args: AiJobArgs, onState: (s: AiJobState) => void) {
  let cancelled = false;
  let current: RunHandle | null = null;
  const state: AiJobState = { ...initialAiState(), stage: "probing", source: args.source, startedAt: Date.now() };
  const work = path.join(args.workRoot, `spindle-ai-${Date.now()}-${process.pid}`);
  const emit = () => onState({ ...state, log: state.log.slice(-40) });
  const note = (l: string) => {
    state.log.push(l);
    if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
  };

  const run = async (exe: string, a: string[], label: string) => {
    if (cancelled) throw new Error("cancelled");
    note(`${label}: ${path.basename(exe)} ${a.join(" ")}`);
    const tail: string[] = [];
    current = runStreaming(exe, a, (line) => {
      tail.push(line);
      if (tail.length > 30) tail.shift();
    });
    const r = await current.done;
    current = null;
    if (cancelled || r.cancelled) throw new Error("cancelled");
    if (r.code !== 0) {
      const why = tail.filter((l) => !/^\s*\d+(\.\d+)?%\s*$/.test(l)).slice(-4).join(" | ");
      throw new Error(`${label} failed (exit ${r.code}). ${why}`);
    }
  };

  const done = (async (): Promise<AiJobState> => {
    try {
      emit();
      const src = await probeSource(tools.ffprobe, args.source);
      const plan = planUpscale(src, args.options);
      state.plan = plan;
      state.framesTotal = src.frames;
      fs.mkdirSync(work, { recursive: true });
      fs.mkdirSync(args.outDir, { recursive: true });
      const segs = segmentRanges(src.frames, src.fps, args.options.segmentSec ?? 20);
      state.chunks = segs.length;
      state.stage = "upscaling";
      emit();
      const encoded: string[] = [];
      let framesBefore = 0;
      const t0 = Date.now();
      const framesDir = path.join(work, "frames");
      const upDir = path.join(work, "up");
      for (const seg of segs) {
        state.chunk = seg.index + 1;
        for (const d of [framesDir, upDir]) {
          fs.rmSync(d, { recursive: true, force: true });
          fs.mkdirSync(d, { recursive: true });
        }
        const last = seg.index === segs.length - 1;
        await run(tools.ffmpeg, extractArgs(args.source, framesDir, seg, plan, last), "Extract frames");
        const got = countPngs(framesDir);
        if (!got) {
          if (last) break;
          throw new Error(`No frames came out of chunk ${seg.index + 1}.`);
        }
        const tick = setInterval(() => {
          const now = framesBefore + countPngs(upDir);
          const p = aiProgress(now, Math.max(state.framesTotal, now), Date.now() - t0);
          Object.assign(state, { framesDone: now, percent: p.percent, etaSec: p.etaSec, fps: p.fps });
          emit();
        }, 1000);
        try {
          await run(tools.realesrgan, realesrganArgs(framesDir, upDir, tools.modelsDir, args.options), "Real-ESRGAN");
        } finally {
          clearInterval(tick);
        }
        const up = countPngs(upDir);
        if (up !== got) throw new Error(`Real-ESRGAN wrote ${up} of ${got} frames in chunk ${seg.index + 1}. Is the GPU out of memory? Try a smaller tile size.`);
        const out = path.join(work, `enc_${String(seg.index).padStart(5, "0")}.mkv`);
        await run(tools.ffmpeg, encodeArgs(upDir, src.fpsExpr, out, plan, args.options), "Encode");
        encoded.push(out);
        framesBefore += got;
        if (last && framesBefore > state.framesTotal) state.framesTotal = framesBefore;
        const p = aiProgress(framesBefore, Math.max(state.framesTotal, framesBefore), Date.now() - t0);
        Object.assign(state, { framesDone: framesBefore, percent: p.percent, etaSec: p.etaSec, fps: p.fps });
        emit();
      }
      fs.rmSync(framesDir, { recursive: true, force: true });
      fs.rmSync(upDir, { recursive: true, force: true });
      state.framesTotal = framesBefore;
      state.stage = "muxing";
      state.etaSec = undefined;
      emit();
      const list = path.join(work, "list.txt");
      fs.writeFileSync(list, concatList(encoded));
      const joined = path.join(work, "video.mkv");
      await run(tools.ffmpeg, concatArgs(list, joined), "Join chunks");
      state.percent = 97.5;
      emit();
      const final = uniquePath(path.join(args.outDir, outputName(path.basename(args.source), plan)));
      await run(tools.ffmpeg, muxArgs(joined, args.source, final, src, args.title), "Add audio, subtitles and chapters");
      state.output = final;
      state.stage = "done";
      state.percent = 100;
      emit();
      return { ...state };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (cancelled || msg === "cancelled") {
        state.stage = "cancelled";
        state.error = undefined;
      } else {
        state.stage = "failed";
        state.error = msg;
      }
      emit();
      return { ...state };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  })();

  return {
    done,
    workDir: work,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}

function uniquePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p);
  const stem = p.slice(0, -ext.length);
  for (let i = 2; i < 1000; i++) {
    const c = `${stem} ${i}${ext}`;
    if (!fs.existsSync(c)) return c;
  }
  return `${stem} ${Date.now()}${ext}`;
}
