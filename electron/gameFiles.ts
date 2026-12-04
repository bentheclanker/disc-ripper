// Finding the data files of a dump (CUE tracks, GDI tracks) and hashing them; CHD verification with chdman.
import fs from "node:fs";
import path from "node:path";
import { hashFile } from "../shared/hash";
import type { FileHash } from "../shared/dat";
import { cueBinFiles } from "../shared/games";
import { runCollect } from "./run";

/** Tracks listed in a Dreamcast .gdi: "<n> <lba> <type> <sector> <file> <offset>". */
export function gdiTrackFiles(gdiText: string, dir = ""): string[] {
  const out: string[] = [];
  const lines = gdiText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines.slice(1)) {
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(?:"([^"]+)"|(\S+))\s+(\d+)/.exec(line);
    if (!m) continue;
    const f = m[5] || m[6];
    out.push(dir ? path.join(dir, f) : f);
  }
  return out;
}

const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** The files whose checksums Redump lists for this dump: CUE/GDI tracks, or the image itself. */
export function dataFilesFor(image: string): string[] {
  const lower = image.toLowerCase();
  if (lower.endsWith(".cue") && isFile(image)) {
    return cueBinFiles(fs.readFileSync(image, "utf8"), path.dirname(image)).filter(isFile);
  }
  if (lower.endsWith(".gdi") && isFile(image)) {
    return gdiTrackFiles(fs.readFileSync(image, "utf8"), path.dirname(image)).filter(isFile);
  }
  if (isFile(image)) return [image];
  if (isDir(image)) return [];
  return [];
}

export async function hashFiles(files: string[]): Promise<FileHash[]> {
  const out: FileHash[] = [];
  for (const f of files) out.push(await hashFile(f));
  return out;
}

export interface ChdCheck {
  ok: boolean;
  /** "cd" when the CHD holds CD tracks, "dvd" for DVD images. */
  kind?: "cd" | "gd" | "dvd";
  message: string;
}

/** chdman verify: checks the CHD's own SHA-1s. */
export async function chdmanVerify(chdman: string, chd: string): Promise<{ ok: boolean; output: string }> {
  const r = await runCollect(chdman, ["verify", "-i", chd], 600000);
  const output = `${r.stdout}\n${r.stderr}`;
  return { ok: r.code === 0 && /verification successful/i.test(output) && !/failed/i.test(output), output };
}

export async function chdmanInfoKind(chdman: string, chd: string): Promise<"cd" | "gd" | "dvd" | undefined> {
  const r = await runCollect(chdman, ["info", "-i", chd], 30000);
  const out = `${r.stdout}\n${r.stderr}`;
  if (/Tag='CHGD'/.test(out)) return "gd";
  if (/Tag='CH(T2|TR|CD)'/.test(out)) return "cd";
  if (/Unit Size:\s+2048 bytes/.test(out)) return "dvd";
  return undefined;
}

/**
 * Check that a CHD holds exactly the original data: run chdman verify, extract it to a temp folder and compare
 * the extracted tracks' checksums with the originals'. Extracted file names can differ (GDI), so match by hash.
 */
export async function verifyChdAgainstOriginal(chdman: string, chd: string, originals: FileHash[], tmpRoot: string): Promise<ChdCheck & { extracted: FileHash[] }> {
  const v = await chdmanVerify(chdman, chd);
  if (!v.ok) return { ok: false, message: "chdman verify reported a problem with the CHD.", extracted: [] };
  const kind = await chdmanInfoKind(chdman, chd);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "chd-check-"));
  try {
    // Dreamcast GD-ROM CHDs must be extracted as .gdi: a .cue output tries to fill the gap before the high-density area.
    const out = path.join(dir, kind === "dvd" ? "out.iso" : kind === "gd" ? "out.gdi" : "out.cue");
    const r = await runCollect(chdman, [kind === "dvd" ? "extractdvd" : "extractcd", "-i", chd, "-o", out], 1800000);
    if (r.code !== 0) return { ok: false, kind, message: `chdman couldn't extract the CHD to compare it (${(r.stderr || r.stdout).trim().split(/\r?\n/).pop() || "no message"}).`, extracted: [] };
    const files = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((f) => isFile(f) && !/\.(cue|gdi)$/i.test(f));
    const extracted = await hashFiles(files);
    const missing = originals.filter((o) => !extracted.some((e) => e.sha1 === o.sha1));
    if (missing.length) return { ok: false, kind, message: `${missing.map((m) => m.name).join(", ")} doesn't match the data inside the CHD.`, extracted };
    return { ok: true, kind, message: `The CHD holds the same data as ${originals.length === 1 ? originals[0].name || "the original" : `all ${originals.length} tracks`}.`, extracted };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
