// Multi-disc sets: find discs that belong together (Disc 1/2 naming, Redump titles) and write .m3u playlists.
import type { GamePlatform } from "./games";

export interface DiscName {
  /** Title without the disc marker and region tags, lower-cased for grouping. */
  base: string;
  /** Display title without the disc marker. */
  display: string;
  disc?: number;
  total?: number;
}

const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

/** Pull "(Disc 2)", "(Disc 2 of 3)", "(Disk 2)", "[Disc 2]" or "(Disc II)" out of a title or file name. */
export function parseDiscName(name: string): DiscName {
  let s = name.replace(/\.(chd|cue|iso|gdi|bin|img|m3u|rvz)$/i, "");
  let disc: number | undefined;
  let total: number | undefined;
  const re = /[\(\[]\s*(?:disc|disk|cd)\s*(\d+|[ivx]+)(?:\s*(?:of|\/)\s*(\d+))?\s*[\)\]]/i;
  const m = re.exec(s);
  if (m) {
    disc = /^\d+$/.test(m[1]) ? Number(m[1]) : ROMAN[m[1].toLowerCase()];
    total = m[2] ? Number(m[2]) : undefined;
    s = s.replace(re, " ");
  } else {
    const re2 = /(?:^|[\s_-])(?:disc|disk|cd)\s*(\d+)$/i;
    const m2 = re2.exec(s);
    if (m2) { disc = Number(m2[1]); s = s.replace(re2, " "); }
  }
  const display = s.replace(/\s+/g, " ").trim();
  const base = display.replace(/[\(\[][^\)\]]*[\)\]]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return { base, display, disc, total };
}

export interface DiscItem {
  id: string;
  platform: GamePlatform;
  title: string;
  /** Image path the emulator should load. */
  path: string;
  /** Redump DAT game name, if verified (often carries "(Disc 1)"). */
  datGameName?: string;
}

export interface DiscSet {
  key: string;
  title: string;
  platform: GamePlatform;
  discs: { id: string; disc: number; path: string; title: string }[];
}

/** Group library entries into multi-disc sets (two or more discs, numbered, no duplicates). */
export function findDiscSets(items: DiscItem[]): DiscSet[] {
  const groups = new Map<string, DiscSet>();
  for (const it of items) {
    const fromDat = it.datGameName ? parseDiscName(it.datGameName) : undefined;
    const fromTitle = parseDiscName(it.title);
    const d = fromDat?.disc ? fromDat : fromTitle;
    if (!d.disc) continue;
    const key = `${it.platform}|${d.base}`;
    const g = groups.get(key) || { key, title: d.display, platform: it.platform, discs: [] };
    g.discs.push({ id: it.id, disc: d.disc, path: it.path, title: it.title });
    groups.set(key, g);
  }
  const out: DiscSet[] = [];
  for (const g of groups.values()) {
    const nums = g.discs.map((d) => d.disc);
    if (g.discs.length < 2 || new Set(nums).size !== nums.length) continue;
    g.discs.sort((a, b) => a.disc - b.disc);
    out.push(g);
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** Relative path from one folder to a file, using the separator of the folder (Windows paths keep backslashes). */
export function relativeFor(fromDir: string, file: string): string {
  const win = /\\/.test(fromDir) || /^[a-z]:/i.test(fromDir);
  const sep = win ? "\\" : "/";
  const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const a = norm(fromDir).split("/");
  const b = norm(file).split("/");
  let i = 0;
  while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  if (i === 0) return file;
  const up = a.slice(i).map(() => "..");
  return [...up, ...b.slice(i)].join(sep);
}

/** .m3u contents: one disc per line, in disc order, paths relative to the playlist's folder. */
export function m3uContent(set: DiscSet, playlistDir: string): string {
  return set.discs.map((d) => relativeFor(playlistDir, d.path)).join("\n") + "\n";
}

export function m3uFileName(set: DiscSet): string {
  return `${set.title.replace(/[<>:"/\\|?*]/g, "").trim() || "Disc set"}.m3u`;
}

/** Emulators that can open an .m3u and switch discs from it. */
export const M3U_EMULATORS = new Set(["duckstation", "pcsx2", "dolphin"]);
