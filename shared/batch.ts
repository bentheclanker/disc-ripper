// Batch mode: rip several discs in a row (eject → wait for the next → rip), with per-disc naming and a summary.
import { prettyDiscName, safeFileName } from "./naming";
import type { MainTitlePick } from "./types";

export type BatchItemStatus = "reading" | "ripping" | "encoding" | "done" | "failed" | "skipped" | "cancelled";

export interface BatchItem {
  n: number;
  discLabel?: string;
  name: string;
  status: BatchItemStatus;
  titleIndex?: number;
  confidence?: string;
  percent?: number;
  output?: string;
  sourceBytes?: number;
  outputBytes?: number;
  savedPercent?: number;
  error?: string;
  warnings?: string[];
  startedAt?: number;
  endedAt?: number;
}

export type BatchPhase = "off" | "waiting" | "working" | "stopping" | "finished";

export interface BatchOptions {
  /** Name pattern. Tokens: {disc} (tidied disc label), {n} (1, 2, …), {nn} (01, 02, …), {date} (YYYY-MM-DD). */
  pattern: string;
  shrink: boolean;
  /** What to do when Spindle isn't sure which title is the movie. */
  unsure: "rip-best" | "skip";
}

export interface BatchState {
  phase: BatchPhase;
  options: BatchOptions;
  items: BatchItem[];
  message: string;
  startedAt?: number;
}

export const DEFAULT_BATCH: BatchOptions = { pattern: "{disc}", shrink: true, unsure: "rip-best" };

export function batchName(pattern: string, n: number, discLabel: string | undefined, date = new Date()): string {
  const disc = prettyDiscName(discLabel);
  const ymd = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const raw = (pattern || "{disc}")
    .replace(/\{disc\}/gi, disc)
    .replace(/\{nn\}/gi, String(n).padStart(2, "0"))
    .replace(/\{n\}/gi, String(n))
    .replace(/\{date\}/gi, ymd);
  return safeFileName(raw.trim() || `Disc ${n}`);
}

/** Avoid two discs in one batch getting the same name (e.g. two discs labelled DVD_VIDEO). */
export function uniqueBatchName(name: string, taken: string[]): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  let i = 2;
  while (lower.has(`${name} (${i})`.toLowerCase())) i++;
  return `${name} (${i})`;
}

/** Decide whether a batch can go ahead with Spindle's main-title pick. */
export function batchPick(pick: MainTitlePick, unsure: BatchOptions["unsure"]): { index: number | null; skipReason?: string; note?: string } {
  if (pick.index === null) return { index: null, skipReason: "No title looked like a movie." };
  if (pick.confidence === "low") {
    if (unsure === "skip") return { index: null, skipReason: `Not sure which title is the movie (${pick.summary}). Skipped; rip it by hand.` };
    return { index: pick.index, note: `Not sure which title is the movie; ripped the best guess (title ${pick.index + 1}).` };
  }
  return { index: pick.index };
}

export interface BatchSummary {
  done: number;
  failed: number;
  skipped: number;
  sourceBytes: number;
  outputBytes: number;
  lines: string[];
}

export function summariseBatch(items: BatchItem[]): BatchSummary {
  const done = items.filter((i) => i.status === "done");
  const s: BatchSummary = {
    done: done.length,
    failed: items.filter((i) => i.status === "failed").length,
    skipped: items.filter((i) => i.status === "skipped" || i.status === "cancelled").length,
    sourceBytes: done.reduce((a, i) => a + (i.sourceBytes || 0), 0),
    outputBytes: done.reduce((a, i) => a + (i.outputBytes || 0), 0),
    lines: [],
  };
  for (const i of items) {
    const tail = i.status === "done" ? (i.savedPercent !== undefined ? `done, ${i.savedPercent}% smaller` : "done") : i.error ? `${i.status}: ${i.error}` : i.status;
    s.lines.push(`${i.n}. ${i.name} — ${tail}`);
  }
  return s;
}

/** A disc counts as "new" for the batch once the drive was empty in between, or its label changed. */
export function isNewDisc(prev: { loaded: boolean; label?: string } | undefined, now: { loaded: boolean; label?: string }): boolean {
  if (!now.loaded) return false;
  if (!prev || !prev.loaded) return true;
  return (prev.label || "") !== (now.label || "");
}
