// Disc reading timeouts and the "drive is spinning up" wait. Pure helpers (no Electron) so they can be tested.
import type { DriveInfo } from "./types";

export interface DiscTimeouts {
  /** Listing drives (makemkvcon info disc:9999). */
  driveListSec: number;
  /** Reading a disc's title list (makemkvcon info / freemkv scan). Protected DVDs can take many minutes. */
  discScanSec: number;
  /** How long to wait for a just-inserted disc to spin up and be reported as ready. */
  driveReadySec: number;
}

/** Defaults raised in v0.6.1: they were 120 s, 600 s and no wait at all. */
export const DEFAULT_TIMEOUTS: DiscTimeouts = { driveListSec: 300, discScanSec: 1800, driveReadySec: 120 };

const LIMITS: Record<keyof DiscTimeouts, [number, number]> = {
  driveListSec: [30, 3600],
  discScanSec: [60, 6 * 3600],
  driveReadySec: [10, 1800],
};

/** Settings values (any may be missing or silly) → usable timeouts. */
export function timeoutsFrom(s: Partial<Record<keyof DiscTimeouts, unknown>> | undefined): DiscTimeouts {
  const out = { ...DEFAULT_TIMEOUTS };
  for (const k of Object.keys(LIMITS) as (keyof DiscTimeouts)[]) {
    const v = Number(s?.[k]);
    if (Number.isFinite(v) && v > 0) out[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(v)));
  }
  return out;
}

export function minutesText(sec: number): string {
  return sec >= 120 ? `${Math.round(sec / 60)} minutes` : `${Math.round(sec)} seconds`;
}

/** MakeMKV/freemkv errors that usually just mean the drive isn't ready yet, so a retry is worth it. */
export function isTransientDiscProblem(text: string | undefined): boolean {
  if (!text) return false;
  return /couldn't open the disc|failed to open disc|can't open|not ready|becoming ready|medium not present|no disc|loading|spinning/i.test(text);
}

export function stateText(state: DriveInfo["state"] | undefined): string {
  switch (state) {
    case "loading": return "loading the disc";
    case "open": return "tray open";
    case "empty": return "no disc reported";
    case "unknown": return "state unknown";
    case "inserted": return "ready";
    default: return "not listed";
  }
}

export interface WaitOptions {
  timeoutMs: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called before each wait with the drive's last state and the seconds waited so far. */
  onWait?: (state: DriveInfo["state"] | undefined, waitedSec: number) => void;
  /** Which drive counts as ready. Default: any with a disc reported as inserted. */
  pick?: (drives: DriveInfo[]) => DriveInfo | undefined;
}

export interface WaitResult {
  drive?: DriveInfo;
  waitedMs: number;
  /** State of the best candidate drive the last time we looked. */
  lastState?: DriveInfo["state"];
  attempts: number;
}

/** Poll the drive list until a disc is reported as inserted, or the time runs out. Never throws on a failed listing. */
export async function waitForDrive(list: () => Promise<DriveInfo[]>, opts: WaitOptions): Promise<WaitResult> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const interval = opts.intervalMs ?? 5000;
  const pick = opts.pick ?? ((d: DriveInfo[]) => d.find((x) => x.state === "inserted"));
  const start = now();
  let attempts = 0;
  let lastState: DriveInfo["state"] | undefined;
  for (;;) {
    attempts++;
    let drives: DriveInfo[] = [];
    try { drives = await list(); } catch { /* try again */ }
    const hit = pick(drives);
    if (hit) return { drive: hit, waitedMs: now() - start, lastState: hit.state, attempts };
    lastState = (drives.find((d) => d.state === "loading") ?? drives[0])?.state;
    const waited = now() - start;
    if (waited >= opts.timeoutMs) return { waitedMs: waited, lastState, attempts };
    opts.onWait?.(lastState, Math.round(waited / 1000));
    await sleep(Math.min(interval, Math.max(0, opts.timeoutMs - waited)));
  }
}

export function notReadyMessage(r: WaitResult, timeoutSec: number): string {
  return `A disc went in, but the drive still wasn't ready after ${minutesText(Math.round(r.waitedMs / 1000) || timeoutSec)} (it reported: ${stateText(r.lastState)}). Let the disc finish spinning up, or clean it, then insert it again. You can allow more time in Options › Disc reading timeouts.`;
}
