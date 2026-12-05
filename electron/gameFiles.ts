// Finding the data files of a dump (CUE tracks, GDI tracks) and hashing them; CHD verification with chdman.
import fs from "node:fs";
import path from "node:path";
import { hashFile } from "../shared/hash";
import type { FileHash } from "../shared/dat";
import { cueBinFiles } from "../shared/games";
import { runStreaming } from "./run";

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

/** Lets a caller stop whatever chdman run is in progress. */
export interface CancelToken {
  cancelled: boolean;
  kill?: () => void;
}

export function cancelToken(): CancelToken & { cancel: () => void } {
  const t: CancelToken & { cancel: () => void } = { cancelled: false, cancel: () => { t.cancelled = true; t.kill?.(); } };
  return t;
}

export interface ToolRun {
  code: number | null;
  output: string;
  timedOut: boolean;
  cancelled: boolean;
}

/** Run a tool to the end, reporting "NN.N% complete" lines, with a timeout and a cancel token. Keeps only the output's tail. */
export function runTool(exe: string, args: string[], opts: { timeoutMs: number; token?: CancelToken; onPercent?: (pct: number) => void }): Promise<ToolRun> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const h = runStreaming(exe, args, (line) => {
      const m = /([\d.]+)%\s+complete/i.exec(line);
      if (m) opts.onPercent?.(Math.min(100, Number(m[1])));
      output = (output + line + "\n").slice(-8192);
    });
    if (opts.token) {
      opts.token.kill = () => h.cancel();
      if (opts.token.cancelled) h.cancel();
    }
    const t = setTimeout(() => { timedOut = true; h.cancel(); }, opts.timeoutMs);
    void h.done.then((r) => {
      clearTimeout(t);
      if (opts.token) opts.token.kill = undefined;
      resolve({ code: r.code, output, timedOut, cancelled: Boolean(opts.token?.cancelled) });
    });
  });
}

/** chdman verify: checks the CHD's own SHA-1s. */
export async function chdmanVerify(chdman: string, chd: string, opts: { timeoutMs?: number; token?: CancelToken; onPercent?: (p: number) => void } = {}): Promise<{ ok: boolean; output: string; cancelled?: boolean }> {
  const r = await runTool(chdman, ["verify", "-i", chd], { timeoutMs: opts.timeoutMs ?? 600000, token: opts.token, onPercent: opts.onPercent });
  return { ok: r.code === 0 && /verification successful/i.test(r.output) && !/failed/i.test(r.output), output: r.output, cancelled: r.cancelled };
}

/**
 * What a CHD holds, from `chdman info`. chdman prints numbers with thousands separators ("Unit Size:  2,048 bytes"),
 * so the DVD test goes by the "DVD " metadata tag (or the 2,048-byte unit) and never by "2048".
 */
export function kindFromChdInfo(out: string): "cd" | "gd" | "dvd" | undefined {
  if (/Tag='CHG[DT]'/.test(out)) return "gd";
  if (/Tag='CH(T2|TR|CD)'/.test(out)) return "cd";
  if (/Tag='DVD\s*'/.test(out)) return "dvd";
  if (/Unit Size:\s+2,?048 bytes/.test(out)) return "dvd";
  return undefined;
}

export async function chdmanInfoKind(chdman: string, chd: string): Promise<"cd" | "gd" | "dvd" | undefined> {
  const r = await runTool(chdman, ["info", "-i", chd], { timeoutMs: 30000 });
  return kindFromChdInfo(r.output);
}

export interface VerifyOptions {
  token?: CancelToken;
  /** Called as the check moves through verify → extract; percent is 0–100 within the stage when chdman reports it. */
  onStage?: (stage: "verifying" | "extracting" | "hashing", percent?: number) => void;
  verifyTimeoutMs?: number;
  extractTimeoutMs?: number;
}

/**
 * Check that a CHD holds exactly the original data: run chdman verify, extract it to a temp folder and compare
 * the extracted tracks' checksums with the originals'. Extracted file names can differ (GDI), so match by hash.
 */
export async function verifyChdAgainstOriginal(chdman: string, chd: string, originals: FileHash[], tmpRoot: string, opts: VerifyOptions = {}): Promise<ChdCheck & { extracted: FileHash[]; cancelled?: boolean }> {
  opts.onStage?.("verifying");
  const v = await chdmanVerify(chdman, chd, { timeoutMs: opts.verifyTimeoutMs, token: opts.token, onPercent: (p) => opts.onStage?.("verifying", p) });
  if (v.cancelled) return { ok: false, cancelled: true, message: "Cancelled.", extracted: [] };
  if (!v.ok) return { ok: false, message: "chdman verify reported a problem with the CHD.", extracted: [] };
  const kind = await chdmanInfoKind(chdman, chd);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "chd-check-"));
  try {
    // Dreamcast GD-ROM CHDs must be extracted as .gdi: a .cue output tries to fill the gap before the high-density area.
    const out = path.join(dir, kind === "dvd" ? "out.iso" : kind === "gd" ? "out.gdi" : "out.cue");
    opts.onStage?.("extracting");
    const r = await runTool(chdman, [kind === "dvd" ? "extractdvd" : "extractcd", "-i", chd, "-o", out], { timeoutMs: opts.extractTimeoutMs ?? 1800000, token: opts.token, onPercent: (p) => opts.onStage?.("extracting", p) });
    if (r.cancelled) return { ok: false, kind, cancelled: true, message: "Cancelled.", extracted: [] };
    if (r.timedOut) return { ok: false, kind, message: "chdman took too long to extract the CHD for the check.", extracted: [] };
    if (r.code !== 0) return { ok: false, kind, message: `chdman couldn't extract the CHD to compare it (${r.output.trim().split(/\r?\n/).pop() || "no message"}).`, extracted: [] };
    const files = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((f) => isFile(f) && !/\.(cue|gdi)$/i.test(f));
    opts.onStage?.("hashing");
    let extracted: FileHash[];
    try {
      extracted = [];
      for (const f of files) extracted.push(await hashFile(f, { isCancelled: () => Boolean(opts.token?.cancelled) }));
    } catch (e) {
      if (opts.token?.cancelled) return { ok: false, kind, cancelled: true, message: "Cancelled.", extracted: [] };
      throw e;
    }
    const missing = originals.filter((o) => !extracted.some((e) => e.sha1 === o.sha1));
    if (missing.length) return { ok: false, kind, message: `${missing.map((m) => m.name).join(", ")} doesn't match the data inside the CHD.`, extracted };
    return { ok: true, kind, message: `The CHD holds the same data as ${originals.length === 1 ? originals[0].name || "the original" : `all ${originals.length} tracks`}.`, extracted };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
