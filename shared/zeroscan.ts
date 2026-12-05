// Estimating how much a CHD will save by counting empty (zero-filled) sectors. Pure helpers; the file reading is
// in electron/zeroScan.ts.
//
// A zero-filled sector costs almost nothing in a CHD, so the share of empty sectors is a safe lower bound for the
// saving. (The data itself compresses a little too, but game data is mostly already compressed, so the estimate
// is close for DVD games: the share of zero sectors is about the share saved.)

export interface SectorLayout {
  /** Bytes per sector in the file: 2048 (ISO), 2336 or 2352 (raw CD). */
  sectorSize: number;
  /** Where the 2048 user-data bytes start inside a sector, and how many bytes must be zero for the sector to count as empty. */
  dataStart: number;
  dataLen: number;
}

export const ISO_LAYOUT: SectorLayout = { sectorSize: 2048, dataStart: 0, dataLen: 2048 };
const RAW_AUDIO: SectorLayout = { sectorSize: 2352, dataStart: 0, dataLen: 2352 };

/** Layout from a CUE/GDI track mode, e.g. "MODE2/2352", "MODE1/2048", "AUDIO". */
export function layoutForMode(mode: string): SectorLayout {
  const m = /MODE(\d)\/(\d+)/i.exec(mode);
  if (!m) return RAW_AUDIO;
  const size = Number(m[2]);
  if (size === 2048) return ISO_LAYOUT;
  if (size === 2336) return { sectorSize: 2336, dataStart: 8, dataLen: 2048 };
  // 2352 raw: 16 bytes of sync + header (mode 1) or 24 (mode 2 form 1) before the user data.
  return { sectorSize: 2352, dataStart: m[1] === "1" ? 16 : 24, dataLen: m[1] === "1" ? 2048 : 2048 };
}

/** FILE → layout of its first track, from a CUE sheet. Keys are the file names as written in the sheet. */
export function layoutsFromCue(cueText: string): Map<string, SectorLayout> {
  const out = new Map<string, SectorLayout>();
  let file: string | undefined;
  for (const line of cueText.split(/\r?\n/)) {
    const f = /^\s*FILE\s+"([^"]+)"/i.exec(line) || /^\s*FILE\s+(\S+)\s+/i.exec(line);
    if (f) { file = f[1]; continue; }
    const t = /^\s*TRACK\s+\d+\s+(\S+)/i.exec(line);
    if (t && file && !out.has(file)) out.set(file, layoutForMode(t[1]));
  }
  return out;
}

/** File → layout from a Dreamcast .gdi ("<n> <lba> <type 4=data 0=audio> <sector size> <file> <offset>"). */
export function layoutsFromGdi(gdiText: string): Map<string, SectorLayout> {
  const out = new Map<string, SectorLayout>();
  for (const line of gdiText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(1)) {
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(?:"([^"]+)"|(\S+))\s+(\d+)/.exec(line);
    if (!m) continue;
    const type = Number(m[3]);
    const size = Number(m[4]);
    const name = m[5] || m[6];
    out.set(name, type === 4 ? (size === 2048 ? ISO_LAYOUT : { sectorSize: size, dataStart: 16, dataLen: 2048 }) : { sectorSize: size, dataStart: 0, dataLen: size });
  }
  return out;
}

const ZERO = Buffer.alloc(4096);

function isZero(buf: Buffer, start: number, len: number): boolean {
  for (let o = 0; o < len; o += ZERO.length) {
    const n = Math.min(ZERO.length, len - o);
    if (Buffer.compare(buf.subarray(start + o, start + o + n), ZERO.subarray(0, n)) !== 0) return false;
  }
  return true;
}

/** Number of whole sectors in buf whose data area is all zero. Returns [zeroSectors, sectors]. */
export function countZeroSectors(buf: Buffer, layout: SectorLayout): [number, number] {
  const n = Math.floor(buf.length / layout.sectorSize);
  let zero = 0;
  for (let i = 0; i < n; i++) if (isZero(buf, i * layout.sectorSize + layout.dataStart, layout.dataLen)) zero++;
  return [zero, n];
}

export type ScanMode = "quick" | "full";

export const BLOCK_SECTORS = 512;
/** Quick mode reads about this many blocks, spread evenly over the file (always including the first and last). */
export const QUICK_BLOCKS = 256;

/** Which blocks (index into blocks of BLOCK_SECTORS sectors) to read. Quick mode spreads them evenly; small files are read whole. */
export function blockPlan(fileSize: number, layout: SectorLayout, mode: ScanMode): { blocks: number[]; totalBlocks: number; blockBytes: number } {
  const blockBytes = BLOCK_SECTORS * layout.sectorSize;
  const totalBlocks = Math.max(1, Math.ceil(fileSize / blockBytes));
  if (mode === "full" || totalBlocks <= QUICK_BLOCKS * 2) return { blocks: Array.from({ length: totalBlocks }, (_, i) => i), totalBlocks, blockBytes };
  const blocks: number[] = [];
  for (let i = 0; i < QUICK_BLOCKS; i++) blocks.push(Math.round((i * (totalBlocks - 1)) / (QUICK_BLOCKS - 1)));
  return { blocks: [...new Set(blocks)], totalBlocks, blockBytes };
}

export interface ZeroEstimate {
  /** Share of empty sectors, 0–100, by bytes. */
  zeroPercent: number;
  sectorsRead: number;
  zeroSectors: number;
  bytesRead: number;
  /** True when only a sample of the image was read. */
  sampled: boolean;
}

/** Estimated saving (percent of the original size) when only empty sectors are counted. */
export function estimatedSavingPercent(z: ZeroEstimate): number {
  return Math.round(z.zeroPercent * 10) / 10;
}

export function skipForSaving(savingPercent: number, thresholdPercent: number, tryEverything: boolean): { skip: boolean; reason?: string } {
  if (tryEverything) return { skip: false };
  if (savingPercent < thresholdPercent) return { skip: true, reason: `Estimated saving ${savingPercent.toFixed(1)}% is below your ${thresholdPercent}% threshold.` };
  return { skip: false };
}
