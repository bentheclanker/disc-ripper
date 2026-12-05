// Quick scan of an image for empty (zero-filled) sectors, to estimate what a CHD would save.
import fs from "node:fs";
import path from "node:path";
import { BLOCK_SECTORS, ISO_LAYOUT, blockPlan, countZeroSectors, layoutsFromCue, layoutsFromGdi, type ScanMode, type SectorLayout, type ZeroEstimate } from "../shared/zeroscan";
import { dataFilesFor } from "./gameFiles";

/** The data files of an image with the sector layout of each. */
export function imageFilesWithLayout(image: string): { file: string; layout: SectorLayout }[] {
  const lower = image.toLowerCase();
  const files = dataFilesFor(image);
  if (lower.endsWith(".cue")) {
    const map = layoutsFromCue(fs.readFileSync(image, "utf8"));
    return files.map((f) => ({ file: f, layout: map.get(path.basename(f)) ?? [...map.entries()].find(([k]) => path.basename(k).toLowerCase() === path.basename(f).toLowerCase())?.[1] ?? { sectorSize: 2352, dataStart: 16, dataLen: 2048 } }));
  }
  if (lower.endsWith(".gdi")) {
    const map = layoutsFromGdi(fs.readFileSync(image, "utf8"));
    return files.map((f) => ({ file: f, layout: map.get(path.basename(f)) ?? { sectorSize: 2352, dataStart: 16, dataLen: 2048 } }));
  }
  return files.map((f) => ({ file: f, layout: ISO_LAYOUT }));
}

export interface ZeroScanHooks {
  /** 0–100 of the scan. */
  onProgress?: (pct: number) => void;
  isCancelled?: () => boolean;
}

/** Read the image (all of it, or an evenly spread sample) and count the zero-filled sectors. */
export async function scanZeroSectors(image: string, mode: ScanMode, hooks: ZeroScanHooks = {}): Promise<ZeroEstimate> {
  const parts = imageFilesWithLayout(image);
  let plannedBytes = 0;
  const plans = parts.map((p) => {
    const size = fs.statSync(p.file).size;
    const plan = blockPlan(size, p.layout, mode);
    plannedBytes += plan.blocks.length * plan.blockBytes;
    return { ...p, size, plan };
  });
  let zeroBytes = 0;
  let readBytes = 0;
  let zeroSectors = 0;
  let sectors = 0;
  let sampled = false;
  let done = 0;
  for (const p of plans) {
    if (p.plan.blocks.length < p.plan.totalBlocks) sampled = true;
    const fd = await fs.promises.open(p.file, "r");
    try {
      const buf = Buffer.alloc(p.plan.blockBytes);
      for (const b of p.plan.blocks) {
        if (hooks.isCancelled?.()) throw new Error("cancelled");
        const want = Math.min(p.plan.blockBytes, p.size - b * p.plan.blockBytes);
        if (want <= 0) continue;
        const { bytesRead } = await fd.read(buf, 0, want, b * p.plan.blockBytes);
        const [z, n] = countZeroSectors(buf.subarray(0, bytesRead), p.layout);
        zeroSectors += z;
        sectors += n;
        zeroBytes += z * p.layout.sectorSize;
        readBytes += n * p.layout.sectorSize;
        done += p.plan.blockBytes;
        hooks.onProgress?.(Math.min(100, (done / Math.max(1, plannedBytes)) * 100));
      }
    } finally {
      await fd.close();
    }
  }
  return { zeroPercent: readBytes ? (zeroBytes / readBytes) * 100 : 0, sectorsRead: sectors, zeroSectors, bytesRead: readBytes, sampled };
}

export { BLOCK_SECTORS };
