import { describe, expect, it } from "vitest";
import {
  compareVersions, discFromFreemkv, freemkvRipArgs, freemkvScanArgs, freemkvSource, parseFreemkvProgress, parseFreemkvVersion,
  parseInfoTitles, parseScanHeader, scanFilesFor, stripAnsi, summariseFreemkvRip, titleFromFreemkvJson,
} from "../shared/freemkv";
import { pickMainTitle } from "../shared/mainTitle";
import { freemkvCandidates, pathCandidates } from "../electron/tools";
import { fixture } from "./util";

describe("freemkv command lines", () => {
  it("addresses Windows drives as disc://D: and passes explicit sources through", () => {
    expect(freemkvSource("D:", "win32")).toBe("disc://D:");
    expect(freemkvSource("e", "win32")).toBe("disc://E:");
    expect(freemkvSource("/dev/sr0", "linux")).toBe("disc:///dev/sr0");
    expect(freemkvSource(undefined, "win32")).toBe("disc://");
    expect(freemkvSource("dir:///tmp/DISC", "win32")).toBe("dir:///tmp/DISC");
  });
  it("scans to json:// and rips one 1-based title with every track, never a keydb", () => {
    expect(freemkvScanArgs("disc://D:", "C:\\tmp\\scan.json")).toEqual(["disc://D:", "json://C:\\tmp\\scan.json", "-t", "all", "--language", "en"]);
    const rip = freemkvRipArgs("disc://D:", "C:\\out\\title.mkv", 3);
    expect(rip).toEqual(["disc://D:", "mkv://C:\\out\\title.mkv", "-t", "3", "-a", "all", "-s", "all", "--language", "en"]);
    expect([...freemkvScanArgs("disc://", "x"), ...rip].join(" ")).not.toMatch(/keydb|--key|-k\b/);
  });
  it("reads the version and compares it with the tested one", () => {
    expect(parseFreemkvVersion(fixture("freemkv-version.txt"))).toBe("1.8.11");
    expect(parseFreemkvVersion("freemkv v2.0.1")).toBe("2.0.1");
    expect(compareVersions("1.8.11", "1.8.11")).toBe(0);
    expect(compareVersions("1.9.0", "1.8.11")).toBe(1);
    expect(compareVersions("1.8.2", "1.8.11")).toBe(-1);
  });
  it("only looks for a user-installed freemkv (PATH, Program Files, LocalAppData); an override comes first", () => {
    const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\Ben\\AppData\\Local", PATH: "C:\\tools" };
    const c = freemkvCandidates("win32", env, "C:\\Users\\Ben");
    expect(c).toContain("C:\\Program Files\\freemkv\\freemkv.exe");
    expect(pathCandidates("win32", env.PATH, ["freemkv.exe"])).toEqual(["C:\\tools\\freemkv.exe"]);
    expect(c.some((p) => /resources|spindle/i.test(p))).toBe(false);
    expect(freemkvCandidates("win32", env, "C:\\Users\\Ben", "D:\\x\\freemkv.exe")[0]).toBe("D:\\x\\freemkv.exe");
  });
});

describe("freemkv title scan (json:// output from freemkv 1.8.11)", () => {
  const t1 = titleFromFreemkvJson(JSON.parse(fixture("freemkv-title-t1.json")), 1)!;
  const t2 = titleFromFreemkvJson(JSON.parse(fixture("freemkv-title-t2.json")), 2)!;
  it("maps duration, size, chapters and streams", () => {
    expect(t1.index).toBe(0);
    expect(t2.index).toBe(1);
    expect(t1.durationSec).toBeGreaterThan(25);
    expect(t1.chapters).toBe(3);
    expect(t1.streams.filter((s) => s.kind === "video")).toHaveLength(1);
    const audio = t1.streams.filter((s) => s.kind === "audio");
    expect(audio.map((a) => a.langName)).toEqual(["English", "French"]);
    expect(audio[0].codec).toBe("Dolby Digital");
    expect(audio[0].channels).toBe(1);
    expect(t1.streams.find((s) => s.kind === "video")?.resolution).toBe("720x480");
  });
  it("feeds Spindle's own main-title pick", () => {
    const pick = pickMainTitle([t1, t2], { minFeatureSec: 20 });
    expect(pick.index).toBe(0);
  });
  it("rejects something that isn't title JSON", () => {
    expect(titleFromFreemkvJson({ hello: 1 }, 1)).toBeNull();
    expect(titleFromFreemkvJson(null, 1)).toBeNull();
  });
  it("finds the per-title files the json sink writes", () => {
    expect(scanFilesFor("scan.json", ["scan_t2.json", "scan_t1.json", "other.json", "scan_t10.json"]).map((x) => x.title)).toEqual([1, 2, 10]);
    expect(scanFilesFor("scan.json", ["scan.json"])).toEqual([{ title: 1, file: "scan.json" }]);
  });
  it("reads the title count from the scan text", () => {
    expect(parseScanHeader(fixture("freemkv-json-scan.txt")).titleCount).toBe(2);
  });
});

describe("freemkv degraded fallback", () => {
  it("lists titles from `freemkv info` text without streams", () => {
    const titles = parseInfoTitles(fixture("freemkv-info.txt"));
    expect(titles.map((t) => t.index)).toEqual([0, 1]);
    expect(titles[0].name).toBe("VTS_01_1.VOB");
    expect(titles[0].streams).toEqual([]);
  });
  it("marks the disc as degraded with a plain explanation instead of guessing", () => {
    const d = discFromFreemkv(parseInfoTitles(fixture("freemkv-info.txt")), "", true);
    expect(d.degraded).toBe(true);
    expect(d.problems[0]).toMatch(/couldn't be read/);
    expect(discFromFreemkv([], "", false).problems).toEqual([]);
  });
  it("returns no titles for output it doesn't understand", () => {
    expect(parseInfoTitles("something completely different\n1. nope")).toEqual([]);
  });
});

describe("freemkv progress and results", () => {
  it("parses the repainted stderr progress line", () => {
    const parts = stripAnsi(fixture("freemkv-rip-stderr.txt")).split("\r").map(parseFreemkvProgress).filter(Boolean);
    expect(parts[0]).toMatchObject({ percent: 77, speed: "279.3 MB/s", eta: "0s" });
    expect(parts[0]!.totalBytes).toBeCloseTo(186 * 1024 ** 2);
  });
  it("parses the disc sweep format and the no-total format", () => {
    expect(parseFreemkvProgress("  1.2/5.8 GB (20.1%)  21.3 MB/s  ETA 3:40   ")).toMatchObject({ percent: 20.1, eta: "3m 40s" });
    const unknown = parseFreemkvProgress("  12.0 MB  21.3 MB/s");
    expect(unknown?.percent).toBeUndefined();
    expect(unknown?.doneBytes).toBe(12 * 1024 ** 2);
    expect(parseFreemkvProgress("Opening disc://D:...OK")).toBeNull();
  });
  it("summarises a clean rip, a damaged one and a failure", () => {
    expect(summariseFreemkvRip(fixture("freemkv-rip-stdout.txt"), 0)).toMatchObject({ ok: true, damaged: false, completeText: "182.4 MB in 1s (280 MB/s)" });
    expect(summariseFreemkvRip("Complete: 1 GB", 3)).toMatchObject({ ok: true, damaged: true });
    const bad = summariseFreemkvRip("Error: AACS key not found in keydb", 1);
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]).toMatch(/AACS key/);
    expect(bad.problems.join(" ")).toMatch(/Spindle doesn't handle keys/);
  });
});
