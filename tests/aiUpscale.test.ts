import { describe, expect, it } from "vitest";
import { aiProgress, concatArgs, concatList, DEFAULT_AI, encodeArgs, estimateAi, extractArgs, formatEta, muxArgs, outputName, parseProbe, planUpscale, probeArgs, realesrganArgs, segmentRanges, validScale, type AiOptions } from "../shared/aiUpscale";

const dvdProbe = {
  streams: [
    { index: 0, codec_type: "video", codec_name: "mpeg2video", width: 720, height: 480, sample_aspect_ratio: "32:27", avg_frame_rate: "24000/1001", field_order: "tt" },
    { index: 1, codec_type: "audio", codec_name: "ac3", bit_rate: "448000", tags: { language: "eng" } },
    { index: 2, codec_type: "audio", codec_name: "pcm_dvd", tags: { language: "fre" } },
    { index: 3, codec_type: "subtitle", codec_name: "dvd_subtitle", tags: { language: "eng" } },
    { index: 4, codec_type: "subtitle", codec_name: "mov_text" },
    { index: 5, codec_type: "video", codec_name: "mjpeg", width: 300, height: 450, disposition: { attached_pic: 1 } },
  ],
  format: { duration: "6912.5", size: "5400000000" },
  chapters: new Array(28).fill({}),
};

describe("AI upscale planning", () => {
  const src = parseProbe(dvdProbe);
  it("parses ffprobe output", () => {
    expect(src).toMatchObject({ width: 720, height: 480, sarNum: 32, sarDen: 27, fpsExpr: "24000/1001", interlaced: true, videoCodec: "mpeg2video", chapters: 28 });
    expect(src.frames).toBe(Math.round(6912.5 * 24000 / 1001));
    expect(src.audio.map((a) => a.codec)).toEqual(["ac3", "pcm_dvd"]);
    expect(src.subtitles).toHaveLength(2);
    expect(() => parseProbe({ streams: [] })).toThrow(/No video/);
    expect(probeArgs("in.mkv")).toEqual(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", "in.mkv"]);
  });
  it("plans sizes, square pixels and deinterlacing", () => {
    const p = planUpscale(src, { ...DEFAULT_AI, model: "realesr-animevideov3", scale: 2, target: "1080p" });
    expect([p.upW, p.upH]).toEqual([1440, 960]);
    expect([p.outW, p.outH]).toEqual([1920, 1080]);
    expect(p.squarePixels).toBe(true);
    expect(p.deinterlace).toBe(true);
    expect(p.videoFilter).toBe("scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p");
    const x4 = planUpscale(src, { ...DEFAULT_AI, model: "realesrgan-x4plus", scale: 2, target: "1080p", deinterlace: "off" });
    expect(x4.scale).toBe(4);
    expect([x4.outW, x4.outH]).toEqual([1920, 1080]);
    expect(x4.deinterlace).toBe(false);
    const native = planUpscale(src, { ...DEFAULT_AI, target: "native" });
    expect(native.videoFilter).toBe("setsar=32/27,format=yuv420p");
    expect(validScale("realesr-animevideov3", 3)).toBe(3);
    expect(validScale("realesrgan-x4plus-anime", 2)).toBe(4);
  });
  it("splits into whole-frame chunks with accurate seeks", () => {
    const segs = segmentRanges(100, 10, 3);
    expect(segs.map((s) => s.frames)).toEqual([30, 30, 30, 10]);
    expect(segs[0].ss).toBe(0);
    expect(segs[1].ss).toBeCloseTo(2.95);
    expect(segs[3].startFrame).toBe(90);
  });
  it("builds the ffmpeg and Real-ESRGAN argument lists", () => {
    const plan = planUpscale(src, DEFAULT_AI);
    const seg = segmentRanges(src.frames, src.fps, 20)[1];
    expect(extractArgs("in.mkv", "/w/frames", seg, plan)).toEqual(["-hide_banner", "-v", "error", "-y", "-ss", seg.ss.toFixed(6), "-i", "in.mkv", "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "bwdif=mode=send_frame", "-frames:v", "480", "-fps_mode", "passthrough", "-start_number", "1", "/w/frames/%08d.png"]);
    expect(extractArgs("in.mkv", "/w/f", segmentRanges(10, 10, 20)[0], { deinterlace: false }, true)).not.toContain("-frames:v");
    const o: AiOptions = { ...DEFAULT_AI, gpuId: 1, tileSize: 256 };
    expect(realesrganArgs("/w/frames", "/w/up", "/r/models", o)).toEqual(["-i", "/w/frames", "-o", "/w/up", "-n", "realesr-animevideov3", "-s", "2", "-f", "png", "-m", "/r/models", "-g", "1", "-t", "256", "-j", "1:2:2"]);
    expect(encodeArgs("/w/up", "24000/1001", "/w/enc.mkv", plan, { ...DEFAULT_AI, encoder: "hevc_nvenc", quality: 22 })).toEqual(["-hide_banner", "-v", "error", "-y", "-framerate", "24000/1001", "-start_number", "1", "-i", "/w/up/%08d.png", "-vf", plan.videoFilter, "-c:v", "hevc_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "22", "-b:v", "0", "-pix_fmt", "yuv420p", "-an", "-sn", "/w/enc.mkv"]);
    expect(encodeArgs("/u", "25/1", "/o.mkv", plan, { ...DEFAULT_AI, encoder: "libsvtav1", quality: 20 })).toEqual(expect.arrayContaining(["libsvtav1", "-crf", "30", "-pix_fmt", "yuv420p"]));
  });
  it("keeps every audio, subtitle, attachment and chapter when muxing", () => {
    const a = muxArgs("/w/video.mkv", "in.mkv", "out.mkv", src, "Film (1999)");
    expect(a.slice(0, 22)).toEqual(["-hide_banner", "-v", "error", "-y", "-i", "/w/video.mkv", "-i", "in.mkv", "-map", "0:v:0", "-map", "1:a?", "-map", "1:s?", "-map", "1:t?", "-map_metadata", "1", "-map_chapters", "1", "-c", "copy"]);
    expect(a).toContain("-c:a:1");
    expect(a[a.indexOf("-c:a:1") + 1]).toBe("flac"); // pcm_dvd can't be stream-copied into MKV
    expect(a[a.indexOf("-c:s:1") + 1]).toBe("srt"); // mov_text → SRT
    expect(a).not.toContain("-c:a:0");
    expect(a).toContain("title=Film (1999)");
    expect(a[a.length - 1]).toBe("out.mkv");
  });
  it("writes a concat list the demuxer accepts", () => {
    expect(concatList(["C:\\w\\enc_00000.mkv", "/w/it's.mkv"])).toBe("file 'C:/w/enc_00000.mkv'\nfile '/w/it'\\''s.mkv'\n");
    expect(concatArgs("/w/list.txt", "/w/v.mkv")).toEqual(["-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "/w/list.txt", "-c", "copy", "/w/v.mkv"]);
    expect(outputName("Film (1999).mkv", planUpscale(src, DEFAULT_AI))).toBe("Film (1999) (AI 1080p).mkv");
    expect(outputName("a.mp4", planUpscale(src, { ...DEFAULT_AI, target: "native" }))).toBe("a (AI 2x).mkv");
  });
  it("estimates size, time and temp space", () => {
    const fast = estimateAi(src, { ...DEFAULT_AI, model: "realesr-animevideov3", scale: 2 });
    const slow = estimateAi(src, { ...DEFAULT_AI, model: "realesrgan-x4plus", scale: 4 });
    expect(fast.frames).toBe(src.frames);
    expect(slow.seconds).toBeGreaterThan(fast.seconds * 3);
    expect(fast.bytes).toBeGreaterThan(1e9);
    expect(fast.bytes).toBeLessThan(10e9);
    expect(fast.tempBytes).toBeGreaterThan(fast.bytes);
    const better = estimateAi(src, { ...DEFAULT_AI, quality: 16 });
    expect(better.bytes).toBeGreaterThan(fast.bytes);
  });
  it("reports progress and ETA", () => {
    expect(aiProgress(0, 1000, 500)).toEqual({ percent: 0 });
    const p = aiProgress(500, 1000, 50000);
    expect(p.percent).toBe(47.5);
    expect(p.fps).toBe(10);
    expect(p.etaSec).toBe(55);
    expect(aiProgress(1000, 1000, 1e5, 1).percent).toBe(100);
    expect(formatEta(undefined)).toBe("working out…");
    expect(formatEta(42)).toBe("42 s");
    expect(formatEta(3 * 3600 + 20 * 60)).toBe("3 h 20 min");
  });
});
