import { describe, expect, it } from "vitest";
import {
  applyProgressLine, discInfoArgs, driveListArgs, parseDiscInfo, parseDrives, parseRobotLine, readSelectionRule,
  ripArgs, ruleKeepsAllTracks, splitRobotFields, summariseRip, withKeepAllRule, KEEP_ALL_RULE, type MkvProgress,
} from "../shared/makemkv";
import { fixture } from "./util";

describe("robot line parsing", () => {
  it("splits quoted fields with commas and escapes", () => {
    expect(splitRobotFields('1,"a, b","say \\"hi\\"",,x')).toEqual(["1", "a, b", 'say "hi"', "", "x"]);
  });
  it("ignores non-robot lines", () => {
    expect(parseRobotLine("hello world")).toBeNull();
    expect(parseRobotLine('PRGV:1,2,3')).toEqual({ key: "PRGV", fields: ["1", "2", "3"] });
  });
});

describe("drive list", () => {
  const drives = parseDrives(fixture("makemkv-drives.txt"));
  it("keeps real drives and drops empty slots", () => {
    expect(drives).toHaveLength(2);
  });
  it("reads the inserted disc and drive letter", () => {
    expect(drives[0]).toMatchObject({ index: 0, state: "inserted", discName: "THE_LAST_LIGHTHOUSE", device: "E:", isDvd: true });
  });
  it("marks an empty drive as empty", () => {
    expect(drives[1]).toMatchObject({ index: 1, state: "empty", device: "F:" });
  });
});

describe("disc info (simple movie disc)", () => {
  const disc = parseDiscInfo(fixture("makemkv-info-simple.txt"));
  it("reads the disc", () => {
    expect(disc.discType).toBe("DVD disc");
    expect(disc.volumeName).toBe("THE_LAST_LIGHTHOUSE");
    expect(disc.titles).toHaveLength(4);
  });
  it("reads title details", () => {
    const t = disc.titles[0];
    expect(t.durationSec).toBe(1 * 3600 + 52 * 60 + 36);
    expect(t.chapters).toBe(24);
    expect(t.sizeBytes).toBe(6_912_000_000);
    expect(t.segmentMap).toBe("1-24");
    expect(t.segmentCount).toBe(24);
    expect(t.sourceTitleId).toBe("1");
  });
  it("reads every stream with kind, language and codec", () => {
    const t = disc.titles[0];
    expect(t.streams.filter((s) => s.kind === "video")).toHaveLength(1);
    const audio = t.streams.filter((s) => s.kind === "audio");
    expect(audio.map((s) => s.langCode)).toEqual(["eng", "fra", "spa"]);
    expect(audio[0]).toMatchObject({ codec: "DD", channels: 6, codecId: "A_AC3" });
    expect(t.streams.filter((s) => s.kind === "subtitle").map((s) => s.langName)).toEqual(["English", "French", "Spanish"]);
    expect(t.streams[0]).toMatchObject({ resolution: "720x480", aspect: "16:9" });
  });
  it("has no problems on a clean read", () => {
    expect(disc.problems).toEqual([]);
  });
});

describe("messages", () => {
  it("flags an out-of-date MakeMKV", () => {
    expect(parseDiscInfo(fixture("makemkv-too-old.txt")).problems[0]).toMatch(/too old/);
  });
});

describe("rip progress and result", () => {
  it("tracks PRGV progress", () => {
    const st: MkvProgress = {};
    for (const l of fixture("makemkv-rip-ok.txt").split("\n")) applyProgressLine(st, l);
    expect(st.total).toBe(1);
    expect(st.label).toBe("Saving to MKV file");
  });
  it("ignores zero-max progress lines", () => {
    expect(applyProgressLine({}, "PRGV:1,2,0")).toBe(false);
  });
  it("recognises a successful rip", () => {
    expect(summariseRip(fixture("makemkv-rip-ok.txt"))).toMatchObject({ ok: true, saved: 1, failed: 0 });
  });
  it("recognises a failed rip and read errors", () => {
    const r = summariseRip(fixture("makemkv-rip-failed.txt"));
    expect(r.ok).toBe(false);
    expect(r.failed).toBe(1);
    expect(r.problems.join(" ")).toMatch(/read errors/);
  });
});

describe("command arguments", () => {
  it("lists drives", () => expect(driveListArgs()).toEqual(["-r", "--cache=1", "info", "disc:9999"]));
  it("reads a disc without rescanning other drives", () => {
    expect(discInfoArgs(0, 60)).toContain("--noscan");
    expect(discInfoArgs(0, 60)).toContain("disc:0");
  });
  it("rips exactly one title, with no decrypt flag", () => {
    const a = ripArgs(1, 3, "C:\\out", 120);
    expect(a.slice(-4)).toEqual(["mkv", "disc:1", "3", "C:\\out"]);
    expect(a).not.toContain("--decrypt");
    expect(a).toContain("--progress=-same");
  });
});

describe("track selection rule", () => {
  it("reads the rule from settings.conf", () => {
    expect(readSelectionRule(fixture("settings-default.conf"))).toBe("-sel:all,+sel:(favlang|nolang),-sel:mvcvideo,=100:all,-10:favlang");
    expect(readSelectionRule(fixture("settings-no-rule.conf"))).toBeUndefined();
  });
  it("knows which rules keep everything", () => {
    expect(ruleKeepsAllTracks(undefined)).toBe(false);
    expect(ruleKeepsAllTracks("-sel:all,+sel:(favlang|nolang),-sel:mvcvideo,=100:all,-10:favlang")).toBe(false);
    expect(ruleKeepsAllTracks("+sel:all")).toBe(true);
    expect(ruleKeepsAllTracks(KEEP_ALL_RULE)).toBe(true);
    expect(ruleKeepsAllTracks("-sel:all,+sel:all,+sel:attachment")).toBe(true);
    expect(ruleKeepsAllTracks("+sel:all,-sel:(eng*audio)")).toBe(false);
    expect(ruleKeepsAllTracks("+sel:all,-sel:subtitle")).toBe(false);
  });
  it("replaces an existing rule and keeps the other settings", () => {
    const out = withKeepAllRule(fixture("settings-default.conf"));
    expect(readSelectionRule(out)).toBe(KEEP_ALL_RULE);
    expect(out).toContain('app_Key = "T-AAAA');
    expect(out).toContain("app_DestinationDir");
    expect(out.match(/app_DefaultSelectionString/g)).toHaveLength(1);
  });
  it("adds the rule when none exists, even without a trailing newline", () => {
    const out = withKeepAllRule(fixture("settings-no-rule.conf"));
    expect(readSelectionRule(out)).toBe(KEEP_ALL_RULE);
    expect(out).toContain('app_Key = "T-BBBB"\napp_Default');
  });
});
