import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { startAiJob, type AiJobState } from "../electron/aiJob";

// Real end-to-end run: system ffmpeg + Real-ESRGAN ncnn-vulkan (Linux build) on
// a Vulkan device (llvmpipe works). Skipped when the tools aren't on this box.
const ESRGAN = process.env.SPINDLE_ESRGAN || path.resolve("vendor/realesrgan-linux/realesrgan-ncnn-vulkan");
const MODELS = process.env.SPINDLE_ESRGAN_MODELS || path.resolve("vendor/realesrgan/models");
const has = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
const ffmpegOk = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const ready = ffmpegOk && has(ESRGAN) && fs.existsSync(path.join(MODELS, "realesr-animevideov3-x2.bin"));

describe.skipIf(!ready)("AI upscale, real tools", () => {
  it("upscales a short clip and keeps audio, subtitles and chapters", { timeout: 300000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-ai-"));
    const srt = path.join(dir, "s.srt");
    fs.writeFileSync(srt, "1\n00:00:00,500 --> 00:00:01,500\nHi\n");
    const meta = path.join(dir, "ch.txt");
    fs.writeFileSync(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Two\n");
    const src = path.join(dir, "clip.mkv");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=12:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-f", "lavfi", "-i", "sine=frequency=880:duration=2", "-i", srt, "-i", meta,
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s", "-map_chapters", "4", "-c:v", "mpeg2video", "-c:a", "ac3", "-c:s", "srt", "-vf", "setsar=8/9", src]);
    const states: AiJobState[] = [];
    const job = startAiJob(
      { ffmpeg: "ffmpeg", ffprobe: "ffprobe", realesrgan: ESRGAN, modelsDir: MODELS },
      { source: src, outDir: path.join(dir, "out"), workRoot: dir, options: { model: "realesr-animevideov3", scale: 2, target: "native", encoder: "libsvtav1", quality: 23, deinterlace: "auto", segmentSec: 1 } },
      (s) => states.push(s),
    );
    const end = await job.done;
    expect(end.error).toBeUndefined();
    expect(end.stage).toBe("done");
    expect(end.framesDone).toBe(24);
    expect(end.chunks).toBe(2);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_chapters", end.output!], { encoding: "utf8" }));
    const v = probe.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    expect([v.width, v.height]).toEqual([192, 128]);
    expect(v.sample_aspect_ratio).toBe("8:9");
    expect(probe.streams.filter((s: { codec_type: string }) => s.codec_type === "audio")).toHaveLength(2);
    expect(probe.streams.filter((s: { codec_type: string }) => s.codec_type === "subtitle")).toHaveLength(1);
    expect(probe.chapters).toHaveLength(2);
    expect(states.some((s) => s.stage === "upscaling")).toBe(true);
    expect(fs.existsSync(job.workDir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("cancels and cleans up", { timeout: 120000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-ai-"));
    const src = path.join(dir, "clip.mkv");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=24:duration=20", "-c:v", "mpeg2video", src]);
    const job = startAiJob(
      { ffmpeg: "ffmpeg", ffprobe: "ffprobe", realesrgan: ESRGAN, modelsDir: MODELS },
      { source: src, outDir: path.join(dir, "out"), workRoot: dir, options: { model: "realesr-animevideov3", scale: 2, target: "native", encoder: "libsvtav1", quality: 23, deinterlace: "auto" } },
      () => undefined,
    );
    await new Promise((r) => setTimeout(r, 3000));
    job.cancel();
    const end = await job.done;
    expect(end.stage).toBe("cancelled");
    expect(fs.existsSync(job.workDir)).toBe(false);
    expect(fs.existsSync(path.join(dir, "out")) ? fs.readdirSync(path.join(dir, "out")) : []).toHaveLength(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
