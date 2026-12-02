import * as os from "node:os";
import { app } from "electron";
import { guessVramMb, parseNvidiaSmi, tuneHardware, vendorFromName, type HwDetect, type HwTune } from "../shared/hwtune";
import { runCollect } from "./run";

export interface HardwareReport { detect: HwDetect; tune: HwTune; source: string }

export const DEMO_HW: HwDetect = { gpu: { name: "NVIDIA GeForce RTX 5060", vendor: "nvidia", driver: "581.57", vramMb: 8151 }, cpuModel: "AMD Ryzen 7 7700 8-Core Processor", cpuThreads: 16, ramGb: 32 };

export async function detectHardware(handbrakeNvenc?: string[], demo = false): Promise<HardwareReport> {
  if (demo) return { detect: DEMO_HW, tune: tuneHardware(DEMO_HW, handbrakeNvenc?.length ? handbrakeNvenc : undefined), source: "demo" };
  const cpus = os.cpus();
  const detect: HwDetect = { gpu: { vendor: "none" }, cpuModel: cpus[0]?.model?.trim(), cpuThreads: cpus.length || 1, ramGb: os.totalmem() / 1024 ** 3 };
  let source = "nvidia-smi";
  const smi = await runCollect("nvidia-smi", ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"], 8000);
  const parsed = smi.code === 0 ? parseNvidiaSmi(smi.stdout) : undefined;
  if (parsed) detect.gpu = parsed;
  else {
    source = "Chromium GPU info";
    try {
      const info = (await app.getGPUInfo("basic")) as { gpuDevice?: { active?: boolean; deviceString?: string; vendorId?: number }[] };
      const dev = info.gpuDevice?.find((d) => d.active) ?? info.gpuDevice?.[0];
      const name = dev?.deviceString;
      const vendor = dev?.vendorId === 0x10de ? "nvidia" : dev?.vendorId === 0x1002 ? "amd" : dev?.vendorId === 0x8086 ? "intel" : vendorFromName(name);
      detect.gpu = { name, vendor, vramMb: guessVramMb(name) };
    } catch {
      /* no GPU info */
    }
  }
  return { detect, tune: tuneHardware(detect, handbrakeNvenc?.length ? handbrakeNvenc : undefined), source };
}
