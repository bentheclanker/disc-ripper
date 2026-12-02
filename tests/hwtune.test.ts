import { describe, expect, it } from "vitest";
import { esrganTileFor, guessVramMb, nvencFromName, parseNvidiaSmi, tuneHardware, vendorFromName } from "../shared/hwtune";

describe("NVENC generation from the GPU name", () => {
  it("knows the RTX 5060 is Blackwell with AV1", () => {
    const c = nvencFromName("NVIDIA GeForce RTX 5060")!;
    expect(c.gen).toBe("blackwell");
    expect(c.generation).toBe(9);
    expect(c.av1 && c.hevc && c.h264).toBe(true);
  });
  it("covers older generations", () => {
    expect(nvencFromName("NVIDIA GeForce RTX 4070 Ti")?.gen).toBe("ada");
    expect(nvencFromName("NVIDIA GeForce RTX 3060")?.av1).toBe(false);
    expect(nvencFromName("NVIDIA GeForce RTX 2060 SUPER")?.gen).toBe("turing");
    expect(nvencFromName("NVIDIA GeForce GTX 1650")?.gen).toBe("volta");
    expect(nvencFromName("NVIDIA GeForce GTX 1660 Ti")?.gen).toBe("turing");
    expect(nvencFromName("NVIDIA GeForce GTX 1080")?.gen).toBe("pascal");
    expect(nvencFromName("NVIDIA GeForce GTX 970")?.hevc).toBe(false);
    expect(nvencFromName("AMD Radeon RX 7800 XT")).toBeUndefined();
  });
  it("parses nvidia-smi CSV", () => {
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 5060, 581.57, 8151\n")).toEqual({ name: "NVIDIA GeForce RTX 5060", vendor: "nvidia", driver: "581.57", vramMb: 8151 });
    expect(parseNvidiaSmi("")).toBeUndefined();
  });
  it("guesses vendor and VRAM", () => {
    expect(vendorFromName("Intel(R) UHD Graphics 770")).toBe("intel");
    expect(vendorFromName("AMD Radeon RX 6600")).toBe("amd");
    expect(guessVramMb("NVIDIA GeForce RTX 5060")).toBe(8192);
    expect(guessVramMb("NVIDIA GeForce RTX 5060 Ti")).toBe(16384);
  });
});

describe("tuning", () => {
  const rtx5060 = { gpu: { name: "NVIDIA GeForce RTX 5060", vendor: "nvidia" as const, driver: "581.57", vramMb: 8151 }, cpuModel: "AMD Ryzen 7 7700", cpuThreads: 16, ramGb: 32 };
  it("picks AV1 NVENC, slow preset, 3 parallel files and tile 300 for an RTX 5060 / 16 threads / 32 GB", () => {
    const t = tuneHardware(rtx5060, ["nvenc_h264", "nvenc_h265", "nvenc_av1"]);
    expect(t.shrinkEncoder).toBe("nvenc_av1");
    expect(t.encoderSpeed).toBe("slow");
    expect(t.parallelJobs).toBe(3);
    expect(t.esrganTile).toBe(300);
    expect(t.aiEncoder).toBe("av1_nvenc");
    expect(t.reasons.join(" ")).toMatch(/AV1/);
  });
  it("falls back to H.265 when this HandBrakeCLI has no AV1 NVENC", () => {
    expect(tuneHardware(rtx5060, ["nvenc_h264", "nvenc_h265"]).shrinkEncoder).toBe("nvenc_h265");
  });
  it("uses H.265 NVENC on an RTX 3060 and the CPU without NVIDIA", () => {
    expect(tuneHardware({ ...rtx5060, gpu: { name: "NVIDIA GeForce RTX 3060", vendor: "nvidia", vramMb: 12288 } }).shrinkEncoder).toBe("nvenc_h265");
    const cpu = tuneHardware({ gpu: { name: "Intel(R) UHD Graphics", vendor: "intel" }, cpuThreads: 8, ramGb: 16 });
    expect(cpu.shrinkEncoder).toBe("x265");
    expect(cpu.encoderSpeed).toBe("fast");
    expect(cpu.parallelJobs).toBe(1);
    expect(cpu.aiEncoder).toBe("libsvtav1");
  });
  it("sizes Real-ESRGAN tiles by VRAM", () => {
    expect(esrganTileFor(4096)).toBe(100);
    expect(esrganTileFor(6144)).toBe(200);
    expect(esrganTileFor(12288)).toBe(400);
    expect(esrganTileFor(24576)).toBe(0);
    expect(esrganTileFor(undefined)).toBe(0);
  });
});
