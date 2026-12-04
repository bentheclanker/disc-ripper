// Steam non-Steam shortcuts: binary KeyValues (shortcuts.vdf) read/write and shortcut app IDs for grid artwork.
import { crc32 } from "node:zlib";

export type VdfValue = string | number | bigint | VdfMap;
export interface VdfMap {
  entries: [string, VdfValue][];
}

export const isMap = (v: VdfValue): v is VdfMap => typeof v === "object" && v !== null && Array.isArray((v as VdfMap).entries);

class Reader {
  p = 0;
  constructor(readonly b: Buffer) {}
  cstr(): string {
    const end = this.b.indexOf(0, this.p);
    if (end < 0) throw new Error("shortcuts.vdf is truncated.");
    const s = this.b.toString("utf8", this.p, end);
    this.p = end + 1;
    return s;
  }
}

function readMap(r: Reader, depth: number): VdfMap {
  if (depth > 16) throw new Error("shortcuts.vdf nests too deeply.");
  const entries: [string, VdfValue][] = [];
  for (;;) {
    if (r.p >= r.b.length) {
      if (depth === 0) return { entries };
      throw new Error("shortcuts.vdf ends inside a section.");
    }
    const t = r.b[r.p++];
    if (t === 0x08) return { entries };
    const key = r.cstr();
    if (t === 0x00) entries.push([key, readMap(r, depth + 1)]);
    else if (t === 0x01) entries.push([key, r.cstr()]);
    else if (t === 0x02) { entries.push([key, r.b.readUInt32LE(r.p)]); r.p += 4; }
    else if (t === 0x07) { entries.push([key, r.b.readBigUInt64LE(r.p)]); r.p += 8; }
    else throw new Error(`Unknown entry type 0x${t.toString(16)} in shortcuts.vdf.`);
  }
}

export function parseBinaryVdf(buf: Buffer): VdfMap {
  if (!buf.length) return { entries: [["shortcuts", { entries: [] }]] };
  return readMap(new Reader(buf), 0);
}

export function writeBinaryVdf(root: VdfMap): Buffer {
  const parts: Buffer[] = [];
  const str = (s: string) => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])]);
  const write = (m: VdfMap) => {
    for (const [k, v] of m.entries) {
      if (isMap(v)) { parts.push(Buffer.from([0]), str(k)); write(v); }
      else if (typeof v === "string") parts.push(Buffer.from([1]), str(k), str(v));
      else if (typeof v === "bigint") { const b = Buffer.alloc(9); b[0] = 7; b.writeBigUInt64LE(v, 1); parts.push(b.subarray(0, 1), str(k), b.subarray(1)); }
      else { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); parts.push(Buffer.from([2]), str(k), b); }
    }
    parts.push(Buffer.from([8]));
  };
  write(root);
  return Buffer.concat(parts);
}

export function getEntry(m: VdfMap, key: string): VdfValue | undefined {
  const k = key.toLowerCase();
  return m.entries.find(([n]) => n.toLowerCase() === k)?.[1];
}

export function setEntry(m: VdfMap, key: string, value: VdfValue) {
  const k = key.toLowerCase();
  const i = m.entries.findIndex(([n]) => n.toLowerCase() === k);
  if (i >= 0) m.entries[i] = [m.entries[i][0], value];
  else m.entries.push([key, value]);
}

export function shortcutsMap(root: VdfMap): VdfMap {
  let s = getEntry(root, "shortcuts");
  if (!s || !isMap(s)) {
    s = { entries: [] };
    setEntry(root, "shortcuts", s);
  }
  return s;
}

export interface SteamShortcut {
  /** Position in the file ("0", "1", …). */
  index: string;
  appid?: number;
  appName: string;
  exe: string;
  launchOptions: string;
  startDir: string;
}

export function listShortcuts(root: VdfMap): SteamShortcut[] {
  const out: SteamShortcut[] = [];
  for (const [index, v] of shortcutsMap(root).entries) {
    if (!isMap(v)) continue;
    const str = (k: string) => { const x = getEntry(v, k); return typeof x === "string" ? x : ""; };
    const id = getEntry(v, "appid");
    out.push({ index, appid: typeof id === "number" ? id >>> 0 : undefined, appName: str("AppName"), exe: str("Exe"), launchOptions: str("LaunchOptions"), startDir: str("StartDir") });
  }
  return out;
}

export function quotePath(p: string): string {
  const t = p.trim();
  return t.startsWith('"') && t.endsWith('"') ? t : `"${t}"`;
}

/** Legacy non-Steam shortcut ID: CRC-32 of the quoted exe followed by the name, with the top bit set (unsigned). */
export function shortcutAppId(exeQuoted: string, appName: string): number {
  return (crc32(Buffer.from(`${exeQuoted}${appName}`, "utf8")) | 0x80000000) >>> 0;
}

export interface NewShortcut {
  appName: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  tags?: string[];
}

/** Add a shortcut, or update Spindle's earlier one with the same exe and launch options. Keeps every other entry byte-for-byte. */
export function addOrUpdateShortcut(root: VdfMap, s: NewShortcut): { appid: number; updated: boolean } {
  const map = shortcutsMap(root);
  const exe = quotePath(s.exe);
  const startDir = quotePath(s.startDir);
  const existing = map.entries.find(([, v]) => {
    if (!isMap(v)) return false;
    const e = getEntry(v, "Exe");
    const lo = getEntry(v, "LaunchOptions");
    return typeof e === "string" && e.toLowerCase() === exe.toLowerCase() && (typeof lo === "string" ? lo : "") === s.launchOptions;
  });
  if (existing && isMap(existing[1])) {
    setEntry(existing[1], "AppName", s.appName);
    const id = getEntry(existing[1], "appid");
    // Keep Steam's own appid if it assigned one; otherwise use the legacy computed one.
    const appid = typeof id === "number" && id !== 0 ? id >>> 0 : shortcutAppId(exe, s.appName);
    setEntry(existing[1], "appid", appid);
    return { appid, updated: true };
  }
  const nums = map.entries.map(([k]) => Number(k)).filter((n) => Number.isInteger(n));
  const next = nums.length ? Math.max(...nums) + 1 : 0;
  const appid = shortcutAppId(exe, s.appName);
  const tags: VdfMap = { entries: (s.tags || []).map((t, i) => [String(i), t]) };
  const entry: VdfMap = {
    entries: [
      ["appid", appid],
      ["AppName", s.appName],
      ["Exe", exe],
      ["StartDir", startDir],
      ["icon", ""],
      ["ShortcutPath", ""],
      ["LaunchOptions", s.launchOptions],
      ["IsHidden", 0],
      ["AllowDesktopConfig", 1],
      ["AllowOverlay", 1],
      ["OpenVR", 0],
      ["Devkit", 0],
      ["DevkitGameID", ""],
      ["DevkitOverrideAppID", 0],
      ["LastPlayTime", 0],
      ["FlatpakAppID", ""],
      ["tags", tags],
    ],
  };
  map.entries.push([String(next), entry]);
  return { appid, updated: false };
}

/** Grid artwork file names Steam looks for, under userdata/<id>/config/grid. */
export function gridArtNames(appid: number): { portrait: string[]; wide: string[]; hero: string[] } {
  return {
    portrait: [`${appid}p.png`, `${appid}p.jpg`],
    wide: [`${appid}.png`, `${appid}.jpg`],
    hero: [`${appid}_hero.png`, `${appid}_hero.jpg`],
  };
}

/** Launch options that open a game through Spindle, so its upscaling, profiles and playtime apply. */
export function spindleLaunchOptions(gameId: string, emulatorId?: string): string {
  return `--launch-game=${gameId}${emulatorId ? ` --launch-emulator=${emulatorId}` : ""}`;
}

export function parseLaunchGameArgs(argv: string[]): { gameId: string; emulatorId?: string } | undefined {
  const g = argv.find((a) => a.startsWith("--launch-game="));
  if (!g) return undefined;
  const e = argv.find((a) => a.startsWith("--launch-emulator="));
  return { gameId: g.slice("--launch-game=".length), emulatorId: e ? e.slice("--launch-emulator=".length) : undefined };
}
