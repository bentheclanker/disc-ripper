import type { MainTitlePick, TitleInfo, TitleScore } from "./types";

/**
 * Pick the main movie on a DVD.
 *
 * Starts with the longest title. Copy-protection schemes on some DVDs
 * ("playlist obfuscation") add dozens of decoy titles with the same running
 * time whose cells play in a scrambled order. When several titles are within
 * a few percent of the longest one, we score them:
 *  - cells/segments in ascending order (real feature) vs scrambled (decoy)
 *  - chapter count matching the most common count among near-duplicates is NOT trusted
 *    on its own, but a title whose chapter count differs from a lone outlier gets a nudge
 *  - more audio / subtitle tracks
 *  - fewer segments for the same length (decoys are often chopped into many tiny cells)
 *  - a lower DVD title number as a final tie-break
 */

export interface PickOptions {
  /** titles within this fraction of the longest are treated as "same length" (default 0.03) */
  nearFraction?: number;
  /** ignore titles shorter than this (default 20 min) unless nothing else */
  minFeatureSec?: number;
}

export function parseSegmentMap(map: string | undefined): number[] {
  if (!map) return [];
  const out: number[] = [];
  for (const part of map.split(",")) {
    const p = part.trim();
    if (!p) continue;
    const r = /^(\d+)\s*-\s*(\d+)$/.exec(p);
    if (r) {
      const a = +r[1];
      const b = +r[2];
      if (b >= a && b - a < 5000) for (let i = a; i <= b; i++) out.push(i);
      else if (a > b && a - b < 5000) for (let i = a; i >= b; i--) out.push(i);
    } else if (/^\d+$/.test(p)) out.push(+p);
  }
  return out;
}

/** Fraction of adjacent segment pairs that go forward by exactly +1 (1.0 = perfectly in order). */
export function segmentOrderScore(map: string | undefined): number {
  const segs = parseSegmentMap(map);
  if (segs.length < 2) return 1;
  let good = 0;
  for (let i = 1; i < segs.length; i++) if (segs[i] === segs[i - 1] + 1) good++;
  return good / (segs.length - 1);
}

function count(t: TitleInfo, kind: "audio" | "subtitle") {
  return t.streams.filter((s) => s.kind === kind).length;
}

function mode(nums: number[]): { value: number; freq: number } {
  const m = new Map<number, number>();
  for (const n of nums) m.set(n, (m.get(n) || 0) + 1);
  let best = { value: nums[0] ?? 0, freq: 0 };
  for (const [value, freq] of m) if (freq > best.freq || (freq === best.freq && value > best.value)) best = { value, freq };
  return best;
}

export function pickMainTitle(titles: TitleInfo[], opts: PickOptions = {}): MainTitlePick {
  const nearFraction = opts.nearFraction ?? 0.03;
  const minFeatureSec = opts.minFeatureSec ?? 20 * 60;
  if (!titles.length) return { index: null, confidence: "low", summary: "No titles were found on this disc.", scores: [] };

  const longest = Math.max(...titles.map((t) => t.durationSec));
  const near = titles.filter((t) => t.durationSec >= longest * (1 - nearFraction) && t.durationSec > 0);
  const scores: TitleScore[] = titles.map((t) => ({ index: t.index, score: 0, reasons: [], candidate: near.includes(t) }));
  const byIndex = new Map(scores.map((s) => [s.index, s]));

  for (const t of titles) {
    const s = byIndex.get(t.index)!;
    if (!s.candidate) {
      s.reasons.push(t.durationSec < minFeatureSec ? "Too short to be the movie" : "Shorter than the longest title");
      s.score = Math.round((t.durationSec / Math.max(1, longest)) * 40);
    }
  }

  if (near.length === 1) {
    const s = byIndex.get(near[0].index)!;
    s.score = 100;
    s.reasons.push("Longest title on the disc");
    const second = titles.filter((t) => t !== near[0]).sort((a, b) => b.durationSec - a.durationSec)[0];
    const lonely = !second || second.durationSec < longest * 0.85;
    const tooShort = longest < minFeatureSec;
    return {
      index: near[0].index,
      confidence: tooShort ? "low" : lonely ? "high" : "medium",
      summary: tooShort
        ? "The longest title is under 20 minutes, so this may be a TV or extras disc. Check the pick."
        : lonely
          ? "Picked the longest title. Nothing else comes close."
          : "Picked the longest title. Another title is close in length (maybe an extended cut), so check the pick.",
      scores,
    };
  }

  // Several titles share (almost) the same length: likely decoys or alternate cuts.
  const chapModeInfo = mode(near.map((t) => t.chapters));
  const maxAudio = Math.max(...near.map((t) => count(t, "audio")));
  const maxSubs = Math.max(...near.map((t) => count(t, "subtitle")));
  const minSegs = Math.min(...near.map((t) => t.segmentCount || parseSegmentMap(t.segmentMap).length || 1));

  for (const t of near) {
    const s = byIndex.get(t.index)!;
    let score = 50;
    const order = segmentOrderScore(t.segmentMap);
    if (order >= 0.999) {
      score += 30;
      s.reasons.push("Cells play in order");
    } else if (order >= 0.95) {
      score += 10;
      s.reasons.push("Cells mostly in order");
    } else {
      score -= 25;
      s.reasons.push(`Cells play out of order (${Math.round(order * 100)}%), typical of a decoy`);
    }
    const segs = t.segmentCount || parseSegmentMap(t.segmentMap).length || 1;
    if (segs === minSegs) {
      score += 5;
    } else if (segs > minSegs * 1.5) {
      score -= 5;
      s.reasons.push(`Split into more cells than others (${segs})`);
    }
    if (count(t, "audio") === maxAudio) score += 4;
    else s.reasons.push("Fewer audio tracks than others");
    if (count(t, "subtitle") === maxSubs) score += 3;
    if (chapModeInfo.freq < near.length && t.chapters !== chapModeInfo.value) {
      score -= 3;
      s.reasons.push(`Chapter count (${t.chapters}) differs from the others (${chapModeInfo.value})`);
    }
    if (t.chapters <= 1 && t.durationSec > 30 * 60) {
      score -= 6;
      s.reasons.push("No chapter marks");
    }
    s.score = Math.max(0, Math.min(99, score));
  }

  const ranked = near
    .map((t) => ({ t, s: byIndex.get(t.index)! }))
    .sort((a, b) => b.s.score - a.s.score || b.t.durationSec - a.t.durationSec || a.t.index - b.t.index);
  const best = ranked[0];
  const runnerUp = ranked[1];
  best.s.reasons.unshift(`Best of ${near.length} titles that are about the same length`);
  const gap = best.s.score - runnerUp.s.score;
  const inOrderCount = near.filter((t) => segmentOrderScore(t.segmentMap) >= 0.999).length;

  let confidence: MainTitlePick["confidence"];
  let summary: string;
  if (gap >= 15 && inOrderCount === 1) {
    confidence = "high";
    summary = `Found ${near.length} titles of the same length. Only one plays its cells in order, so the rest look like decoys.`;
  } else if (gap >= 5) {
    confidence = "medium";
    summary = `Found ${near.length} titles of about the same length. Picked the most likely one, but check it before you rip.`;
  } else {
    confidence = "low";
    summary = `Found ${near.length} titles that look almost identical. They may be alternate cuts or decoys. Pick one manually if you know which is right.`;
  }
  return { index: best.t.index, confidence, summary, scores };
}
