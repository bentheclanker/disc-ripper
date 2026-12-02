import type { DiscInfo, DriveInfo, RobotMessage, StreamInfo, StreamKind, TitleInfo } from "./types";
import { parseDuration } from "./duration";

/**
 * Parsers for `makemkvcon -r` ("robot mode") output.
 * Lines look like  KEY:field,field,"quoted, string",...
 */

export function splitRobotFields(body: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inQ) {
      if (ch === "\\" && i + 1 < body.length) {
        cur += body[++i];
      } else if (ch === '"') {
        if (body[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQ = true;
      quoted = true;
    } else if (ch === ",") {
      out.push(quoted ? cur : cur.trim());
      cur = "";
      quoted = false;
    } else cur += ch;
  }
  out.push(quoted ? cur : cur.trim());
  return out;
}

export interface RobotLine {
  key: string;
  fields: string[];
}

export function parseRobotLine(line: string): RobotLine | null {
  const m = /^([A-Z]{3,6}):(.*)$/.exec(line.replace(/\r$/, ""));
  if (!m) return null;
  return { key: m[1], fields: splitRobotFields(m[2]) };
}

const DRIVE_STATE: Record<number, DriveInfo["state"]> = { 0: "empty", 1: "open", 2: "inserted", 3: "loading" };

/** Parse `makemkvcon -r --cache=1 info disc:9999` output into the list of real drives. */
export function parseDrives(text: string): DriveInfo[] {
  const drives: DriveInfo[] = [];
  for (const raw of text.split(/\n/)) {
    const l = parseRobotLine(raw);
    if (!l || l.key !== "DRV") continue;
    const [idx, state, , flags, driveName = "", discName = "", device = ""] = l.fields;
    const st = parseInt(state, 10);
    if (st === 256 || (!driveName && !device)) continue; // empty slot
    const fl = parseInt(flags, 10) || 0;
    drives.push({
      index: parseInt(idx, 10),
      state: DRIVE_STATE[st] ?? "unknown",
      driveName,
      discName,
      device,
      isDvd: (fl & 1) !== 0,
      isBluray: (fl & 12) !== 0,
    });
  }
  return drives;
}

function streamKind(v: string): StreamKind {
  const s = v.toLowerCase();
  if (s.startsWith("video")) return "video";
  if (s.startsWith("audio")) return "audio";
  if (s.startsWith("subtitle")) return "subtitle";
  return "other";
}

/** Parse `makemkvcon -r info disc:N` output. */
export function parseDiscInfo(text: string): DiscInfo {
  const info: DiscInfo = { titles: [], messages: [], problems: [] };
  const titles = new Map<number, TitleInfo>();
  const getTitle = (i: number) => {
    let t = titles.get(i);
    if (!t) {
      t = { index: i, durationText: "0:00:00", durationSec: 0, chapters: 0, streams: [] };
      titles.set(i, t);
    }
    return t;
  };
  const getStream = (t: TitleInfo, i: number) => {
    let s = t.streams.find((x) => x.index === i);
    if (!s) {
      s = { index: i, kind: "other" };
      t.streams.push(s);
    }
    return s;
  };

  for (const raw of text.split(/\n/)) {
    const l = parseRobotLine(raw);
    if (!l) continue;
    const f = l.fields;
    switch (l.key) {
      case "MSG": {
        const msg: RobotMessage = { code: parseInt(f[0], 10), text: f[3] ?? "", params: f.slice(5) };
        info.messages.push(msg);
        const p = describeProblem(msg);
        if (p && !info.problems.includes(p)) info.problems.push(p);
        break;
      }
      case "CINFO": {
        const id = parseInt(f[0], 10);
        const v = f[2] ?? "";
        if (id === 1) info.discType = v;
        else if (id === 2) info.name = v;
        else if (id === 29) info.langName = v;
        else if (id === 32) info.volumeName = v;
        break;
      }
      case "TINFO": {
        const t = getTitle(parseInt(f[0], 10));
        const id = parseInt(f[1], 10);
        const v = f[3] ?? "";
        if (id === 2) t.name = v;
        else if (id === 8) t.chapters = parseInt(v, 10) || 0;
        else if (id === 9) {
          t.durationText = v;
          t.durationSec = parseDuration(v);
        } else if (id === 10) t.sizeText = v;
        else if (id === 11) t.sizeBytes = parseInt(v, 10) || undefined;
        else if (id === 15) t.angle = v;
        else if (id === 24) t.sourceTitleId = v;
        else if (id === 25) t.segmentCount = parseInt(v, 10) || undefined;
        else if (id === 26) t.segmentMap = v;
        else if (id === 27) t.outputFile = v;
        break;
      }
      case "SINFO": {
        const t = getTitle(parseInt(f[0], 10));
        const s = getStream(t, parseInt(f[1], 10));
        const id = parseInt(f[2], 10);
        const v = f[4] ?? "";
        if (id === 1) s.kind = streamKind(v);
        else if (id === 2) s.description = v;
        else if (id === 3) s.langCode = v;
        else if (id === 4) s.langName = v;
        else if (id === 5) s.codecId = v;
        else if (id === 6) s.codec = v;
        else if (id === 14) s.channels = parseInt(v, 10) || undefined;
        else if (id === 19) s.resolution = v;
        else if (id === 20) s.aspect = v;
        else if (id === 21) s.frameRate = v;
        break;
      }
    }
  }
  info.titles = [...titles.values()].sort((a, b) => a.index - b.index);
  for (const t of info.titles) t.streams.sort((a, b) => a.index - b.index);
  return info;
}

/** Turn known MakeMKV messages into plain-English problems. */
export function describeProblem(msg: RobotMessage): string | null {
  const t = msg.text.toLowerCase();
  if (/too old|version is out of date/.test(t)) return "Your MakeMKV version is too old to run. Update it from makemkv.com.";
  if (/evaluation period has expired|registration key|beta key/.test(t) && /expired|invalid|required/.test(t))
    return "MakeMKV says its evaluation or beta key has expired. Open MakeMKV, then Help > Register to enter a current key.";
  if (/failed to open disc|no disc|can't open/.test(t)) return "MakeMKV couldn't open the disc. Check it's inserted and readable.";
  if (/scsi error|read error|hardware error|medium error/.test(t)) return "The drive reported read errors. Clean the disc and try again.";
  return null;
}

export interface MkvProgress {
  /** 0..1 overall progress, if a PRGV line was seen */
  total?: number;
  current?: number;
  label?: string;
}

/** Fold one robot line into a running progress state. Returns true if the state changed. */
export function applyProgressLine(state: MkvProgress, line: string): boolean {
  const l = parseRobotLine(line);
  if (!l) return false;
  if (l.key === "PRGV") {
    const [cur, tot, max] = l.fields.map((x) => parseInt(x, 10));
    if (!max) return false;
    state.current = cur / max;
    state.total = tot / max;
    return true;
  }
  if (l.key === "PRGT" || l.key === "PRGC") {
    state.label = l.fields[2] ?? state.label;
    return true;
  }
  return false;
}

export interface RipResult {
  ok: boolean;
  saved: number;
  failed: number;
  problems: string[];
}

/** Summarise a finished `makemkvcon mkv` run from its robot output. */
export function summariseRip(text: string): RipResult {
  const res: RipResult = { ok: false, saved: 0, failed: 0, problems: [] };
  for (const raw of text.split(/\n/)) {
    const l = parseRobotLine(raw);
    if (!l || l.key !== "MSG") continue;
    const msg: RobotMessage = { code: parseInt(l.fields[0], 10), text: l.fields[3] ?? "", params: l.fields.slice(5) };
    const m = /copy complete\.\s*(\d+) titles? saved(?:,\s*(\d+) failed)?/i.exec(msg.text);
    if (m) {
      res.saved = parseInt(m[1], 10);
      res.failed = m[2] ? parseInt(m[2], 10) : 0;
    }
    const p = describeProblem(msg);
    if (p && !res.problems.includes(p)) res.problems.push(p);
  }
  res.ok = res.saved > 0 && res.failed === 0;
  return res;
}

/** Arguments for listing drives. */
export function driveListArgs(): string[] {
  return ["-r", "--cache=1", "info", "disc:9999"];
}

/** Arguments for reading a disc's titles. minLength in seconds. */
export function discInfoArgs(driveIndex: number, minLengthSec: number): string[] {
  return ["-r", "--cache=1", "--noscan", `--minlength=${Math.max(0, Math.round(minLengthSec))}`, "info", `disc:${driveIndex}`];
}

/** Arguments for saving one title to MKV. Which tracks are kept is set by MakeMKV's own "default selection rule" (see settings helpers). */
export function ripArgs(driveIndex: number, titleIndex: number, outDir: string, minLengthSec: number): string[] {
  return [
    "-r",
    "--progress=-same",
    "--noscan",
    `--minlength=${Math.max(0, Math.round(minLengthSec))}`,
    "mkv",
    `disc:${driveIndex}`,
    String(titleIndex),
    outDir,
  ];
}

/* ---------- MakeMKV settings.conf: track selection rule ---------- */

export const KEEP_ALL_RULE = "-sel:all,+sel:all";

/** Read app_DefaultSelectionString out of a settings.conf. undefined = not set (MakeMKV's own default applies). */
export function readSelectionRule(conf: string): string | undefined {
  const m = /^\s*app_DefaultSelectionString\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/m.exec(conf);
  return m ? m[1].replace(/\\(.)/g, "$1") : undefined;
}

/**
 * Does this selection rule keep every audio and subtitle track?
 * MakeMKV's built-in default drops tracks that are not in your favourite language,
 * so "not set" counts as NOT keeping everything.
 */
export function ruleKeepsAllTracks(rule: string | undefined): boolean {
  if (!rule) return false;
  const parts = rule.split(",").map((p) => p.trim()).filter(Boolean);
  let allSelected = false;
  let blocked = false;
  for (const p of parts) {
    if (/^\+sel:all$/.test(p)) {
      allSelected = true;
      blocked = false; // a later +sel:all re-selects everything
    } else if (/^-sel:all$/.test(p)) allSelected = false;
    else if (/^-sel:/.test(p) && /audio|subtitle|favlang|\(|\*/.test(p) && !/mvcvideo|attachment/.test(p)) blocked = true;
  }
  return allSelected && !blocked;
}

/** Return settings.conf text with app_DefaultSelectionString set to keep everything. */
export function withKeepAllRule(conf: string): string {
  const line = `app_DefaultSelectionString = "${KEEP_ALL_RULE}"`;
  if (/^\s*app_DefaultSelectionString\s*=.*$/m.test(conf)) return conf.replace(/^\s*app_DefaultSelectionString\s*=.*$/m, line);
  const nl = conf.length && !conf.endsWith("\n") ? "\n" : "";
  return `${conf}${nl}${line}\n`;
}
