/** Work out how to play a DVD-Video disc or VIDEO_TS folder without any decryption code. */
import * as fs from "node:fs";
import * as path from "node:path";
import { pickTitleSet, sectorsScrambled } from "../../shared/player/dvd";

export interface DvdSource {
  root: string;
  videoTs: string;
  files: string[];
  sizes: number[];
  /** true = CSS-scrambled, false = clear, null = couldn't tell. */
  scrambled: boolean | null;
  readError?: string;
}

export function findVideoTs(root: string): string | null {
  const cands = [root, path.join(root, "VIDEO_TS"), path.join(root, "video_ts")];
  for (const c of cands) {
    try {
      const names = fs.readdirSync(c);
      if (names.some((n) => /^VTS_\d{2}_\d\.VOB$/i.test(n))) return c;
    } catch { /* not there */ }
  }
  return null;
}

/** Read up to `count` sectors at a few places in the first VOB and check the scrambling flag. */
export function probeScrambling(file: string, size: number): { scrambled: boolean | null; error?: string } {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const spots = [Math.floor(size * 0.25), Math.floor(size * 0.5), Math.floor(size * 0.75)].map((x) => x - (x % 2048));
    let seenClear = false;
    for (const at of spots) {
      const buf = Buffer.alloc(2048 * 64);
      const n = fs.readSync(fd, buf, 0, buf.length, at);
      const r = sectorsScrambled(buf.subarray(0, n));
      if (r === true) return { scrambled: true };
      if (r === false) seenClear = true;
    }
    return { scrambled: seenClear ? false : null };
  } catch (err) {
    // Unauthenticated reads of protected sectors often fail on Windows drives.
    return { scrambled: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function inspectDvd(root: string): DvdSource | { error: string } {
  const vts = findVideoTs(root);
  if (!vts) return { error: "That isn't a DVD-Video disc or folder (no VIDEO_TS with VOB files)." };
  const entries = fs.readdirSync(vts).map((name) => {
    let size = 0;
    try { size = fs.statSync(path.join(vts, name)).size; } catch { /* skip */ }
    return { name, size };
  });
  const pick = pickTitleSet(entries);
  if (!pick) return { error: "No playable title set was found on that disc." };
  const files = pick.files.map((f) => path.join(vts, f));
  const sizes = pick.files.map((f) => entries.find((e) => e.name === f)!.size);
  const s = probeScrambling(files[0], sizes[0]);
  return { root, videoTs: vts, files, sizes, scrambled: s.scrambled, readError: s.error };
}
