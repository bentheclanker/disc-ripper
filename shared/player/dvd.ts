/**
 * DVD-Video helpers for the bundled player (pure, unit-tested).
 * Spindle never decrypts anything. For an unprotected disc it plays the main
 * title set's VOB files in order. It can tell when sectors are CSS-scrambled
 * (a flag in the MPEG header) so it can explain why the bundled player can't
 * play them.
 */

export interface DirEntry { name: string; size: number }

export interface TitleSetPick {
  vts: number;
  files: string[];
  totalBytes: number;
}

/** Pick the title set with the most video (VTS_nn_1.VOB … VTS_nn_9.VOB; _0 is the menu). */
export function pickTitleSet(entries: DirEntry[]): TitleSetPick | null {
  const sets = new Map<number, { files: { n: number; name: string; size: number }[] }>();
  for (const e of entries) {
    const m = /^VTS_(\d{2})_(\d)\.VOB$/i.exec(e.name);
    if (!m) continue;
    const vts = parseInt(m[1], 10);
    const n = parseInt(m[2], 10);
    if (n === 0) continue;
    if (!sets.has(vts)) sets.set(vts, { files: [] });
    sets.get(vts)!.files.push({ n, name: e.name, size: e.size });
  }
  let best: TitleSetPick | null = null;
  for (const [vts, s] of sets) {
    s.files.sort((a, b) => a.n - b.n);
    const total = s.files.reduce((t, f) => t + f.size, 0);
    if (!best || total > best.totalBytes) best = { vts, files: s.files.map((f) => f.name), totalBytes: total };
  }
  return best;
}

/**
 * Look through 2048-byte sectors of a VOB for MPEG-2 PES packets and report
 * whether their PES_scrambling_control bits are set. Returns null when no
 * video/audio packets were found (can't tell).
 */
export function sectorsScrambled(buf: Uint8Array): boolean | null {
  let seen = 0;
  let scrambled = 0;
  for (let off = 0; off + 2048 <= buf.length; off += 2048) {
    // pack header 00 00 01 BA, MPEG-2 pack header is 14 bytes + stuffing
    if (buf[off] !== 0 || buf[off + 1] !== 0 || buf[off + 2] !== 1 || buf[off + 3] !== 0xba) continue;
    if ((buf[off + 4] & 0xc0) !== 0x40) continue; // not MPEG-2
    const stuff = buf[off + 13] & 0x07;
    let p = off + 14 + stuff;
    // skip a system header if present
    if (buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1 && buf[p + 3] === 0xbb) p += 6 + ((buf[p + 4] << 8) | buf[p + 5]);
    if (p + 7 > off + 2048) continue;
    if (buf[p] !== 0 || buf[p + 1] !== 0 || buf[p + 2] !== 1) continue;
    const sid = buf[p + 3];
    const isAv = (sid >= 0xe0 && sid <= 0xef) || sid === 0xbd || (sid >= 0xc0 && sid <= 0xdf);
    if (!isAv) continue;
    seen++;
    if ((buf[p + 6] & 0x30) !== 0) scrambled++;
  }
  if (!seen) return null;
  return scrambled > 0;
}

/** Map a whole-title time to (file, offset) using per-file durations (ms). */
export function locate(durationsMs: number[], timeMs: number): { index: number; offsetMs: number } {
  let t = Math.max(0, timeMs);
  for (let i = 0; i < durationsMs.length; i++) {
    if (t < durationsMs[i] || i === durationsMs.length - 1) return { index: i, offsetMs: Math.min(t, Math.max(0, durationsMs[i] - 1)) };
    t -= durationsMs[i];
  }
  return { index: 0, offsetMs: 0 };
}

/**
 * Estimate per-file durations from sizes once one file's real length is known
 * (DVD video is close to constant bitrate within a title). Known lengths win.
 */
export function estimateDurations(sizes: number[], known: (number | undefined)[]): number[] {
  let bytes = 0;
  let ms = 0;
  sizes.forEach((s, i) => {
    if (known[i] && known[i]! > 0) {
      bytes += s;
      ms += known[i]!;
    }
  });
  const rate = bytes > 0 ? ms / bytes : 0;
  return sizes.map((s, i) => (known[i] && known[i]! > 0 ? known[i]! : Math.round(s * rate)));
}
