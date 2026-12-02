// freemkv (https://github.com/freemkv/freemkv, MIT) as an optional, user-installed rip engine.
// Spindle only runs the user's own freemkv executable: it never bundles, downloads or installs it,
// never passes keys or a keydb, and contains no decryption code. Output formats here were taken from
// freemkv 1.8.11's README, source (src/pipe.rs, libfreemkv src/mux/meta_sink.rs) and real runs.
import { formatBytes, formatDuration } from "./duration";
import type { DiscInfo, StreamInfo, TitleInfo } from "./types";

export const FREEMKV_TESTED_VERSION = "1.8.11";
export const FREEMKV_URL = "https://github.com/freemkv/freemkv/releases/latest";

/** Stream URL for a drive: `disc://D:` on Windows, `disc://` (auto) otherwise, or an explicit dir:// / iso:// source. */
export function freemkvSource(drive: string | undefined, platform: string): string {
  if (!drive) return "disc://";
  if (/^[a-z]+:\/\//i.test(drive)) return drive;
  const letter = drive.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 1);
  if (platform === "win32" && letter) return `disc://${letter}:`;
  return drive.startsWith("/") ? `disc://${drive}` : "disc://";
}

/** URLs need a scheme; freemkv rejects bare paths. Windows paths keep their backslashes. */
export function fileUrl(scheme: "mkv" | "json", file: string): string {
  return `${scheme}://${file}`;
}

/** Scan every title's structure into JSON files (<base>_t<N>.json, or <base>.json for a one-title disc). No media is written. */
export function freemkvScanArgs(source: string, jsonBase: string): string[] {
  return [source, fileUrl("json", jsonBase), "-t", "all", "--language", "en"];
}

/** Rip one title (1-based) with every audio and subtitle track and chapters into one MKV. */
export function freemkvRipArgs(source: string, outFile: string, title: number): string[] {
  return [source, fileUrl("mkv", outFile), "-t", String(title), "-a", "all", "-s", "all", "--language", "en"];
}

export function parseFreemkvVersion(text: string): string | undefined {
  return text.match(/(?:freemkv\s+)?v?(\d+\.\d+\.\d+)/i)?.[1];
}

/** -1, 0, 1 like a comparator. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

const CHANNELS: Record<string, number> = { mono: 1, "1.0": 1, stereo: 2, "2.0": 2, "2.1": 3, "3.0": 3, "4.0": 4, "5.0": 5, "5.1": 6, "6.1": 7, "7.1": 8 };

const LANG_NAMES: Record<string, string> = {
  eng: "English", fra: "French", fre: "French", deu: "German", ger: "German", spa: "Spanish", ita: "Italian", jpn: "Japanese",
  nld: "Dutch", dut: "Dutch", por: "Portuguese", rus: "Russian", zho: "Chinese", chi: "Chinese", kor: "Korean", swe: "Swedish",
  dan: "Danish", nor: "Norwegian", fin: "Finnish", pol: "Polish", ces: "Czech", cze: "Czech", hun: "Hungarian", tur: "Turkish",
  ell: "Greek", gre: "Greek", heb: "Hebrew", ara: "Arabic", hin: "Hindi", tha: "Thai", und: "Undetermined",
};

const CODECS: Record<string, string> = { mpeg2: "MPEG-2", h264: "H.264", hevc: "HEVC", vc1: "VC-1", ac3: "Dolby Digital", eac3: "Dolby Digital Plus", dts: "DTS", dtshd_ma: "DTS-HD MA", truehd: "TrueHD", lpcm: "LPCM", pcm: "LPCM", mp2: "MPEG Audio", dvdsub: "DVD subtitles", pgs: "PGS" };

type J = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const arr = (v: unknown) => (Array.isArray(v) ? (v as J[]) : []);

/** One `json://` title document → Spindle's TitleInfo. Returns null if it doesn't look like freemkv's title JSON. */
export function titleFromFreemkvJson(doc: unknown, titleNumber: number): TitleInfo | null {
  if (!doc || typeof doc !== "object") return null;
  const d = doc as J;
  const duration = num(d.duration_secs);
  if (duration === undefined || !Array.isArray(d.video)) return null;
  const streams: StreamInfo[] = [];
  let i = 0;
  for (const v of arr(d.video)) {
    if (v.secondary === true) continue;
    const w = num(v.width);
    const h = num(v.height);
    const da = Array.isArray(v.display_aspect) ? (v.display_aspect as number[]) : undefined;
    streams.push({
      index: i++, kind: "video", codec: CODECS[str(v.codec) ?? ""] ?? str(v.codec),
      resolution: w && h ? `${w}x${h}` : str(v.resolution), aspect: da ? `${da[0]}:${da[1]}` : undefined,
      frameRate: str(v.frame_rate), description: [str(v.resolution), str(v.hdr) && v.hdr !== "sdr" ? String(v.hdr).toUpperCase() : ""].filter(Boolean).join(" "),
    });
  }
  for (const a of arr(d.audio)) {
    const lang = str(a.language) || "und";
    const ch = CHANNELS[str(a.channels) ?? ""];
    const purpose = a.commentary === true ? "Commentary" : a.descriptive === true ? "Audio description" : "";
    streams.push({
      index: i++, kind: "audio", codec: CODECS[str(a.codec) ?? ""] ?? str(a.codec), langCode: lang, langName: LANG_NAMES[lang] ?? lang,
      channels: ch, description: [str(a.name), purpose].filter(Boolean).join(" · ") || undefined,
    });
  }
  for (const s of arr(d.subtitles)) {
    const lang = str(s.language) || "und";
    streams.push({
      index: i++, kind: "subtitle", codec: CODECS[str(s.codec) ?? ""] ?? str(s.codec), langCode: lang, langName: LANG_NAMES[lang] ?? lang,
      description: [s.forced === true ? "Forced" : "", s.sdh === true ? "SDH" : ""].filter(Boolean).join(" · ") || undefined,
    });
  }
  const size = num(d.size_bytes);
  const clips = arr(d.clips);
  const marks = arr(d.chapter_marks);
  return {
    // Spindle numbers titles from 0 (as MakeMKV does); freemkv's `-t` is 1-based, so rips use index + 1.
    index: titleNumber - 1,
    name: str(d.playlist),
    sourceTitleId: str(d.playlist),
    durationSec: Math.round(duration),
    durationText: formatDuration(Math.round(duration)),
    chapters: num(d.chapters) ?? marks.length,
    sizeBytes: size,
    sizeText: size !== undefined ? formatBytes(size) : undefined,
    segmentCount: clips.length || 1,
    segmentMap: clips.length ? clips.map((c) => String(c.clip_id ?? "")).join(",") : undefined,
    streams,
  };
}

/** Pick the per-title files written by a scan: `<base>_t<N>.json` (or `<base>.json` when only one title). */
export function scanFilesFor(baseName: string, files: string[]): { title: number; file: string }[] {
  const stem = baseName.replace(/\.json$/i, "");
  const out: { title: number; file: string }[] = [];
  for (const f of files) {
    if (f === `${stem}.json`) out.push({ title: 1, file: f });
    const m = f.match(/_t(\d+)\.json$/i);
    if (m && f.startsWith(`${stem}_t`)) out.push({ title: Number(m[1]), file: f });
  }
  return out.sort((a, b) => a.title - b.title);
}

/** Parse what `freemkv <src> json://...` printed: disc name and the format line, when present. */
export function parseScanHeader(text: string): { discName?: string; format?: string; encrypted?: string; titleCount?: number } {
  const clean = stripAnsi(text);
  return {
    discName: clean.match(/^Disc:\s*(.+)$/m)?.[1]?.trim(),
    format: clean.match(/^Format:\s*(.+)$/m)?.[1]?.trim(),
    encrypted: clean.match(/^(CSS|AACS):\s*(.+)$/m)?.[0]?.trim(),
    titleCount: Number(clean.match(/Titles \((\d+) total/)?.[1]) || undefined,
  };
}

/** Fallback when the JSON isn't readable: the title list from `freemkv info` text. Streams are not parsed (degraded). */
export function parseInfoTitles(text: string): TitleInfo[] {
  const out: TitleInfo[] = [];
  const re = /^\s*(\d+)\.\s+(\S+)\s+(\d+)h\s*(\d+)m\s+([\d.]+)\s*GB/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripAnsi(text)))) {
    const sec = Number(m[3]) * 3600 + Number(m[4]) * 60;
    const bytes = Math.round(Number(m[5]) * 1e9);
    out.push({ index: Number(m[1]) - 1, name: m[2], sourceTitleId: m[2], durationSec: sec, durationText: formatDuration(sec), chapters: 0, sizeBytes: bytes, sizeText: formatBytes(bytes), streams: [] });
  }
  return out;
}

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

export interface FreemkvProgress {
  /** 0–100 when freemkv knows the total; undefined when it only prints bytes read. */
  percent?: number;
  doneBytes?: number;
  totalBytes?: number;
  speed?: string;
  eta?: string;
}

const UNIT: Record<string, number> = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

/**
 * One repainted progress line (stderr, `\r`-separated). Formats from freemkv's pipe.rs:
 *   "  143 MB / 186 MB  (77.0%)  279.3 MB/s  ETA 0:00"      (file/dir/iso sources)
 *   "  1.2/5.8 GB (20.1%)  21.3 MB/s  ETA 3:40   …"         (disc sweep)
 *   "  12.0 MB  21.3 MB/s"                                    (size unknown → no percent)
 */
export function parseFreemkvProgress(line: string): FreemkvProgress | null {
  const l = stripAnsi(line).trim();
  let m = l.match(/^([\d.]+)\s*(KB|MB|GB)\s*\/\s*([\d.]+)\s*(KB|MB|GB)\s+\(([\d.]+)%\)\s+(\S+\s*\S*?\/s|stalled)?\s*(?:ETA\s+([\d:?]+))?/);
  if (m) return { doneBytes: Number(m[1]) * UNIT[m[2]], totalBytes: Number(m[3]) * UNIT[m[4]], percent: Math.min(100, Number(m[5])), speed: m[6]?.trim(), eta: etaText(m[7]) };
  m = l.match(/^([\d.]+)\/([\d.]+)\s*GB\s+\(([\d.]+)%\)\s+(\S+\s*\S*?\/s|stalled)?\s*(?:ETA\s+([\d:?]+))?/);
  if (m) return { doneBytes: Number(m[1]) * UNIT.GB, totalBytes: Number(m[2]) * UNIT.GB, percent: Math.min(100, Number(m[3])), speed: m[4]?.trim(), eta: etaText(m[5]) };
  m = l.match(/^([\d.]+)\s*(KB|MB|GB)\s+([\d.]+\s*(?:B|KB|MB)\/s)\s*$/);
  if (m) return { doneBytes: Number(m[1]) * UNIT[m[2]], speed: m[3] };
  return null;
}

function etaText(raw?: string): string | undefined {
  if (!raw || raw.includes("?")) return undefined;
  const p = raw.split(":").map(Number);
  const s = p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + (p[1] || 0);
  if (!Number.isFinite(s)) return undefined;
  const h = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return h > 0 ? `${h}h ${mm}m` : mm > 0 ? `${mm}m ${ss}s` : `${ss}s`;
}

export interface FreemkvRipSummary {
  ok: boolean;
  problems: string[];
  completeText?: string;
  /** Exit code 3: a damaged but usable copy. */
  damaged: boolean;
}

export function summariseFreemkvRip(text: string, code: number | null): FreemkvRipSummary {
  const clean = stripAnsi(text);
  const problems = [...clean.matchAll(/^\s*(?:Error|error):\s*(.+)$/gm)].map((m) => m[1].trim());
  const complete = clean.match(/^\s*Complete:\s*(.+)$/m)?.[1]?.trim();
  if (/key|keydb|aacs/i.test(problems.join(" "))) problems.push("freemkv couldn't decrypt this disc with its own setup. Spindle doesn't handle keys; see freemkv's documentation.");
  return { ok: code === 0 || code === 3, problems, completeText: complete, damaged: code === 3 };
}

/** Build Spindle's DiscInfo from parsed titles plus the scan header. */
export function discFromFreemkv(titles: TitleInfo[], scanText: string, degraded: boolean): DiscInfo & { degraded: boolean } {
  const h = parseScanHeader(scanText);
  const problems = degraded ? ["freemkv's title details couldn't be read, so only titles, lengths and sizes are shown. Track lists come from the ripped file."] : [];
  return { name: h.discName, volumeName: h.discName, discType: h.format, titles, messages: [], problems, degraded };
}
