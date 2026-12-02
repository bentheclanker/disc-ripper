import { describe, expect, it } from "vitest";
import { parseDiscInfo } from "../shared/makemkv";
import { parseSegmentMap, pickMainTitle, segmentOrderScore } from "../shared/mainTitle";
import type { TitleInfo } from "../shared/types";
import { fixture } from "./util";

const mk = (index: number, durationSec: number, o: Partial<TitleInfo> = {}): TitleInfo => ({
  index, durationSec, durationText: "", chapters: 12, streams: [], ...o,
});

describe("segment maps", () => {
  it("expands ranges and lists", () => {
    expect(parseSegmentMap("1-4")).toEqual([1, 2, 3, 4]);
    expect(parseSegmentMap("3,1,2")).toEqual([3, 1, 2]);
    expect(parseSegmentMap("1-3,7")).toEqual([1, 2, 3, 7]);
    expect(parseSegmentMap(undefined)).toEqual([]);
  });
  it("scores order", () => {
    expect(segmentOrderScore("1-24")).toBe(1);
    expect(segmentOrderScore("1")).toBe(1);
    expect(segmentOrderScore("3,1,2,4")).toBeLessThan(0.5);
  });
});

describe("main title: ordinary disc", () => {
  const disc = parseDiscInfo(fixture("makemkv-info-simple.txt"));
  const pick = pickMainTitle(disc.titles);
  it("picks the longest title with high confidence", () => {
    expect(pick.index).toBe(0);
    expect(pick.confidence).toBe("high");
  });
  it("explains why other titles were skipped", () => {
    expect(pick.scores.find((s) => s.index === 3)!.reasons.join()).toMatch(/short/i);
  });
});

describe("main title: decoy disc (same-length duplicates)", () => {
  const disc = parseDiscInfo(fixture("makemkv-info-decoys.txt"));
  const pick = pickMainTitle(disc.titles);
  it("sees six near-identical candidates", () => {
    expect(pick.scores.filter((s) => s.candidate)).toHaveLength(6);
  });
  it("picks the one title whose cells play in order, not the first or longest-by-a-second", () => {
    expect(pick.index).toBe(2);
    expect(pick.confidence).toBe("high");
    expect(pick.summary).toMatch(/decoys/);
  });
  it("marks decoys as out of order", () => {
    const decoy = pick.scores.find((s) => s.index === 0)!;
    expect(decoy.reasons.join()).toMatch(/out of order/);
    expect(decoy.score).toBeLessThan(pick.scores.find((s) => s.index === 2)!.score);
  });
  it("still picks it if the real title is not the longest by a second", () => {
    const titles = disc.titles.map((t) => (t.index === 2 ? { ...t, durationSec: t.durationSec - 1 } : t));
    expect(pickMainTitle(titles).index).toBe(2);
  });
});

describe("main title: heuristics", () => {
  it("prefers a different chapter count outlier's rivals: odd one out loses a point", () => {
    const titles = [mk(0, 6000, { segmentMap: "1-10", chapters: 12 }), mk(1, 6000, { segmentMap: "1-10", chapters: 12 }), mk(2, 6000, { segmentMap: "1-10", chapters: 9 })];
    const pick = pickMainTitle(titles);
    expect(pick.index).toBe(0);
    expect(pick.scores.find((s) => s.index === 2)!.reasons.join()).toMatch(/Chapter count/);
  });
  it("reports low confidence when titles are indistinguishable", () => {
    const titles = [mk(0, 6000, { segmentMap: "1-10" }), mk(1, 6000, { segmentMap: "1-10" })];
    const pick = pickMainTitle(titles);
    expect(pick.confidence).toBe("low");
    expect(pick.index).toBe(0); // stable: lowest index wins ties
  });
  it("warns when an extended cut is close in length", () => {
    const pick = pickMainTitle([mk(0, 7200, { segmentMap: "1-5" }), mk(1, 6500, { segmentMap: "1-5" })]);
    expect(pick.index).toBe(0);
    expect(pick.confidence).toBe("medium");
  });
  it("is low confidence for a disc of only short items", () => {
    expect(pickMainTitle([mk(0, 900), mk(1, 600)]).confidence).toBe("low");
  });
  it("handles no titles", () => {
    expect(pickMainTitle([]).index).toBeNull();
  });
  it("breaks ties with more audio tracks", () => {
    const a = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i + 1, kind: "audio" as const }));
    const pick = pickMainTitle([mk(0, 6000, { segmentMap: "1-10", streams: a(1) }), mk(1, 6000, { segmentMap: "1-10", streams: a(3) })]);
    expect(pick.index).toBe(1);
  });
});
