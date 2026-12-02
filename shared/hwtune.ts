// Hardware auto-tuning: pick encoders, presets, parallel jobs and the Real-ESRGAN tile size from the GPU, CPU and RAM.
import type { EncoderId } from "./types";

export type NvencGen = "maxwell" | "pascal" | "volta" | "turing" | "ampere" | "ada" | "blackwell";

export interface GpuDetect {
  name?: string;
  vendor: "nvidia" | "amd" | "intel" | "other" | "none";
  driver?: string;
  vramMb?: number;
}

export interface HwDetect {
  gpu: GpuDetect;
  cpuModel?: string;
  cpuThreads: number;
  ramGb: number;
}

export interface NvencCaps {
  gen: NvencGen;
  label: string;
  h264: boolean;
  hevc: boolean;
  av1: boolean;
  /** NVENC generation number as NVIDIA counts it (e.g. Blackwell = 9th). */
  generation: number;
}

export type EncoderSpeed = "slow" | "medium" | "fast";

export interface HwTune {
  nvenc?: NvencCaps;
  shrinkEncoder: EncoderId;
  encoderSpeed: EncoderSpeed;
  parallelJobs: number;
  /** Real-ESRGAN -t value; 0 = let it decide. */
  esrganTile: number;
  aiEncoder: "hevc_nvenc" | "av1_nvenc" | "h264_nvenc" | "libsvtav1";
  reasons: string[];
}

const GEN: Record<NvencGen, { label: string; generation: number; hevc: boolean; av1: boolean }> = {
  maxwell: { label: "Maxwell (5th-gen NVENC)", generation: 5, hevc: false, av1: false },
  pascal: { label: "Pascal (6th-gen NVENC)", generation: 6, hevc: true, av1: false },
  volta: { label: "Volta (6th-gen NVENC)", generation: 6, hevc: true, av1: false },
  turing: { label: "Turing (7th-gen NVENC)", generation: 7, hevc: true, av1: false },
  ampere: { label: "Ampere (7th-gen NVENC)", generation: 7, hevc: true, av1: false },
  ada: { label: "Ada Lovelace (8th-gen NVENC, AV1)", generation: 8, hevc: true, av1: true },
  blackwell: { label: "Blackwell (9th-gen NVENC, AV1)", generation: 9, hevc: true, av1: true },
};

/** NVENC capabilities from an NVIDIA GPU name. Undefined for non-NVIDIA or unknown models. */
export function nvencFromName(name: string | undefined): NvencCaps | undefined {
  if (!name || !/nvidia|geforce|quadro|rtx|gtx|tesla/i.test(name)) return undefined;
  const n = name.replace(/\s+/g, " ");
  let gen: NvencGen | undefined;
  const rtx = n.match(/RTX\s*(\d{2})(\d{2})\b/i);
  if (rtx) gen = ({ "50": "blackwell", "40": "ada", "30": "ampere", "20": "turing" } as Record<string, NvencGen>)[rtx[1]];
  if (!gen && /RTX PRO \d{4} Blackwell|B\d{3,4}\b/i.test(n)) gen = "blackwell";
  if (!gen && /RTX \d{4} Ada|\bL4\b|\bL40/i.test(n)) gen = "ada";
  if (!gen && /RTX A\d{3,4}|\bA\d{2,3}\b/i.test(n)) gen = "ampere";
  if (!gen && /GTX 16\d{2}/i.test(n)) gen = /GTX 1650(?! (SUPER|Ti))/i.test(n) ? "volta" : "turing";
  if (!gen && /GTX 10\d{2}|Quadro P\d/i.test(n)) gen = "pascal";
  if (!gen && /TITAN V|Quadro GV/i.test(n)) gen = "volta";
  if (!gen && /GTX 9\d{2}|Quadro M\d/i.test(n)) gen = "maxwell";
  if (!gen && /Quadro RTX|TITAN RTX/i.test(n)) gen = "turing";
  if (!gen) return undefined;
  const g = GEN[gen];
  return { gen, label: g.label, h264: true, hevc: g.hevc, av1: g.av1, generation: g.generation };
}

/** nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits */
export function parseNvidiaSmi(text: string): GpuDetect | undefined {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^name/i.test(l) && l.includes(","));
  if (!line) return undefined;
  const [name, driver, mem] = line.split(",").map((s) => s.trim());
  const vram = Number(String(mem).replace(/[^\d.]/g, ""));
  return { name, vendor: "nvidia", driver: driver || undefined, vramMb: Number.isFinite(vram) && vram > 0 ? Math.round(vram) : undefined };
}

export function vendorFromName(name?: string): GpuDetect["vendor"] {
  if (!name) return "none";
  if (/nvidia|geforce|quadro|rtx|gtx/i.test(name)) return "nvidia";
  if (/amd|radeon/i.test(name)) return "amd";
  if (/intel|arc|iris|uhd/i.test(name)) return "intel";
  return "other";
}

/** Rough VRAM for common GeForce cards when nvidia-smi isn't available. */
export function guessVramMb(name?: string): number | undefined {
  if (!name) return undefined;
  const table: [RegExp, number][] = [
    [/5090/, 32768], [/5080|4080|5070 Ti|4070 Ti SUPER/i, 16384], [/5070|4070/, 12288], [/5060 Ti/i, 16384], [/5060|4060 Ti|3070|3060 Ti|2080|2070|2060 SUPER/i, 8192],
    [/4060/, 8192], [/3060/, 12288], [/4090|3090/, 24576], [/3080/, 10240], [/2060/, 6144], [/1660|1060/, 6144], [/1650/, 4096],
  ];
  return table.find(([re]) => re.test(name))?.[1];
}

export function esrganTileFor(vramMb?: number): number {
  if (!vramMb) return 0;
  if (vramMb <= 4096) return 100;
  if (vramMb <= 6144) return 200;
  if (vramMb <= 8192) return 300;
  if (vramMb <= 12288) return 400;
  return 0;
}

/** HandBrake's NVENC list (nvenc_h265, …) can override what the name suggests. */
export function tuneHardware(hw: HwDetect, handbrakeNvenc?: string[]): HwTune {
  const reasons: string[] = [];
  const nvenc = hw.gpu.vendor === "nvidia" ? nvencFromName(hw.gpu.name) : undefined;
  const hbHas = (id: string) => !handbrakeNvenc || handbrakeNvenc.includes(id);
  let shrinkEncoder: EncoderId = "x265";
  let encoderSpeed: EncoderSpeed = "medium";
  let aiEncoder: HwTune["aiEncoder"] = "libsvtav1";
  if (nvenc) {
    if (nvenc.av1 && hbHas("nvenc_av1")) {
      shrinkEncoder = "nvenc_av1";
      reasons.push(`${nvenc.label}: AV1 NVENC gives the smallest files at the same quality. Pick H.265 NVENC if your TV can't play AV1.`);
    } else if (nvenc.hevc && hbHas("nvenc_h265")) {
      shrinkEncoder = "nvenc_h265";
      reasons.push(`${nvenc.label}: H.265 NVENC (no AV1 encoder on this generation).`);
    } else if (hbHas("nvenc_h264")) {
      shrinkEncoder = "nvenc_h264";
      reasons.push(`${nvenc.label}: H.264 NVENC only.`);
    }
    encoderSpeed = nvenc.generation >= 8 ? "slow" : nvenc.generation >= 7 ? "medium" : "fast";
    reasons.push(`NVENC preset ${encoderSpeed}: ${nvenc.generation >= 8 ? "newer NVENC runs the quality preset at full speed" : nvenc.generation >= 7 ? "balanced for this generation" : "older NVENC is slow on the quality preset"}.`);
    aiEncoder = nvenc.av1 ? "av1_nvenc" : nvenc.hevc ? "hevc_nvenc" : "h264_nvenc";
  } else {
    encoderSpeed = hw.cpuThreads >= 16 ? "medium" : "fast";
    reasons.push(`No NVIDIA encoder found: H.265 on the CPU, preset ${encoderSpeed} for ${hw.cpuThreads} threads.`);
  }
  let parallelJobs = 1;
  if (nvenc && hw.cpuThreads >= 8 && hw.ramGb >= 15) parallelJobs = 2;
  if (nvenc && hw.cpuThreads >= 16 && hw.ramGb >= 31 && nvenc.generation >= 8) parallelJobs = 3;
  reasons.push(parallelJobs > 1
    ? `${parallelJobs} files at once: ${hw.cpuThreads} CPU threads and ${Math.round(hw.ramGb)} GB RAM can feed NVENC with several watch-folder files at once.`
    : `One file at a time: ${nvenc ? `${hw.cpuThreads} threads / ${Math.round(hw.ramGb)} GB RAM` : "CPU encoding already uses every core"}.`);
  const vram = hw.gpu.vramMb ?? guessVramMb(hw.gpu.name);
  const esrganTile = esrganTileFor(vram);
  reasons.push(vram ? `Real-ESRGAN tile ${esrganTile || "auto"} for ${Math.round(vram / 1024)} GB of video memory.` : "Real-ESRGAN tile size: auto (video memory unknown).");
  return { nvenc, shrinkEncoder, encoderSpeed, parallelJobs, esrganTile, aiEncoder, reasons };
}
