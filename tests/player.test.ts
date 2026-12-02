import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTrackMenu, cleanTrackName, nextTrack, trackSummary } from "../shared/player/tracks";
import { actionForKey, clampVolume, isTyping, nextCompare, seekTarget, toggleUpscaler } from "../shared/player/shortcuts";
import { estimateDurations, locate, pickTitleSet, sectorsScrambled } from "../shared/player/dvd";
import { assessRtx, chromiumCanPlay, compareVersion, nvidiaDriverFromWindows, rtxSeries } from "../shared/player/rtx";
import { parseRange } from "../electron/player/mediaProtocol";
import { scanLibrary, titleFromName } from "../electron/movieLibrary";
import { peIs64, pluginHasDvdcss } from "../electron/player/vlcSetup";

const audio = [
  { id: -1, name: "Disable" },
  { id: 1, name: "Track 1 - [English]" },
  { id: 2, name: "English Stereo - [English]" },
  { id: 5, name: "Track 3 - [French]" },
];
const subs = [
  { id: -1, name: "Disable" },
  { id: 7, name: "Track 1 - [English]" },
  { id: 8, name: "Track 2 - [English]" },
];

describe("track menus", () => {
  it("cleans libVLC track names", () => {
    expect(cleanTrackName("Track 1 - [English]", 1, "audio")).toBe("English");
    expect(cleanTrackName("English Stereo - [English]", 1, "audio")).toBe("English Stereo (English)");
    expect(cleanTrackName("Disable", 0, "subtitle")).toBe("Off");
    expect(cleanTrackName("", 2, "audio")).toBe("Audio 2");
    expect(cleanTrackName("Track 4", 4, "subtitle")).toBe("Subtitles 4");
  });
  it("builds the audio menu without Disable and marks the current track", () => {
    const m = buildTrackMenu(audio, 2, "audio");
    expect(m.map((x) => x.label)).toEqual(["English", "English Stereo (English)", "French"]);
    expect(m.find((x) => x.checked)?.id).toBe(2);
  });
  it("builds the subtitle menu with Off first and numbers duplicate names", () => {
    const m = buildTrackMenu(subs, -1, "subtitle");
    expect(m.map((x) => x.label)).toEqual(["Off", "English", "English 2"]);
    expect(m[0].checked).toBe(true);
    expect(buildTrackMenu(subs, 8, "subtitle").find((x) => x.checked)?.label).toBe("English 2");
  });
  it("cycles subtitles through Off and audio without it", () => {
    expect(nextTrack(subs, -1, "subtitle")).toBe(7);
    expect(nextTrack(subs, 7, "subtitle")).toBe(8);
    expect(nextTrack(subs, 8, "subtitle")).toBe(-1);
    expect(nextTrack(audio, 1, "audio")).toBe(2);
    expect(nextTrack(audio, 5, "audio")).toBe(1);
    expect(nextTrack([], 3, "audio")).toBe(3);
    expect(trackSummary(audio, 5, "audio")).toBe("French");
    expect(trackSummary(subs, 99, "subtitle")).toBe("Off");
  });
});

describe("shortcuts", () => {
  const k = (key: string, extra: Partial<Parameters<typeof actionForKey>[0]> = {}) => actionForKey({ key, ...extra }, { fullscreen: false });
  it("maps the documented keys", () => {
    expect(k(" ")).toEqual({ type: "togglePlay" });
    expect(k("f")).toEqual({ type: "fullscreen" });
    expect(k("F")).toEqual({ type: "fullscreen" });
    expect(k("ArrowLeft")).toEqual({ type: "seek", deltaSec: -10 });
    expect(k("ArrowRight", { shiftKey: true })).toEqual({ type: "seek", deltaSec: 60 });
    expect(k("ArrowUp")).toEqual({ type: "volume", delta: 5 });
    expect(k("ArrowDown")).toEqual({ type: "volume", delta: -5 });
    expect(k("m")).toEqual({ type: "mute" });
    expect(k("s")).toEqual({ type: "cycleSubtitle" });
    expect(k("a")).toEqual({ type: "cycleAudio" });
    expect(k("u")).toEqual({ type: "toggleUpscaler" });
    expect(k("c")).toEqual({ type: "cycleCompare" });
    expect(k("?")).toEqual({ type: "help" });
  });
  it("Escape only matters in fullscreen", () => {
    expect(k("Escape")).toBeNull();
    expect(actionForKey({ key: "Escape" }, { fullscreen: true })).toEqual({ type: "exitFullscreen" });
  });
  it("ignores typing, modifiers and auto-repeat toggles", () => {
    expect(k("s", { targetTag: "INPUT" })).toBeNull();
    expect(k("s", { targetTag: "INPUT", targetType: "range" })).toEqual({ type: "cycleSubtitle" });
    expect(k(" ", { targetTag: "TEXTAREA" })).toBeNull();
    expect(k("u", { isContentEditable: true })).toBeNull();
    expect(k("c", { ctrlKey: true })).toBeNull();
    expect(k(" ", { repeat: true })).toBeNull();
    expect(k("ArrowRight", { repeat: true })).toEqual({ type: "seek", deltaSec: 10 });
    expect(isTyping({ key: "x", targetTag: "SELECT" })).toBe(true);
  });
  it("seek, volume, compare and upscaler helpers", () => {
    expect(seekTarget(5000, -10, 60000)).toBe(0);
    expect(seekTarget(55000, 10, 60000)).toBe(59500);
    expect(seekTarget(1000, 10, 0)).toBe(11000);
    expect(clampVolume(160)).toBe(150);
    expect(clampVolume(-3)).toBe(0);
    expect(nextCompare("off")).toBe("split");
    expect(nextCompare("split")).toBe("side");
    expect(nextCompare("side")).toBe("off");
    expect(toggleUpscaler("fsr", "fsr")).toBe("off");
    expect(toggleUpscaler("off", "anime4k")).toBe("anime4k");
    expect(toggleUpscaler("off", "off")).toBe("fsr");
  });
});

describe("DVD helpers (no decryption)", () => {
  it("picks the biggest title set and skips menu VOBs", () => {
    const pick = pickTitleSet([
      { name: "VIDEO_TS.VOB", size: 1e6 },
      { name: "VTS_01_0.VOB", size: 5e8 },
      { name: "VTS_01_1.VOB", size: 1e8 },
      { name: "VTS_02_0.VOB", size: 1e6 },
      { name: "VTS_02_2.VOB", size: 1073709056 },
      { name: "VTS_02_1.VOB", size: 1073709056 },
      { name: "VTS_02_3.VOB", size: 4e8 },
      { name: "VTS_02_1.IFO", size: 1e4 },
    ]);
    expect(pick?.vts).toBe(2);
    expect(pick?.files).toEqual(["VTS_02_1.VOB", "VTS_02_2.VOB", "VTS_02_3.VOB"]);
    expect(pickTitleSet([{ name: "a.txt", size: 1 }])).toBeNull();
  });
  const sector = (scrambled: boolean, sid = 0xe0) => {
    const b = new Uint8Array(2048);
    b.set([0, 0, 1, 0xba, 0x44, 0, 4, 0, 4, 1, 1, 0x89, 0xc3, 0xf8], 0);
    b.set([0, 0, 1, sid, 0x07, 0xec, scrambled ? 0x81 | 0x10 : 0x81, 0x80, 5], 14);
    return b;
  };
  it("reads the PES scrambling flag", () => {
    const clear = new Uint8Array([...sector(false), ...sector(false, 0xbd)]);
    expect(sectorsScrambled(clear)).toBe(false);
    expect(sectorsScrambled(new Uint8Array([...sector(false), ...sector(true)]))).toBe(true);
    expect(sectorsScrambled(new Uint8Array(4096))).toBeNull();
    expect(sectorsScrambled(sector(true, 0xbe))).toBeNull(); // padding stream doesn't count
  });
  it("maps whole-title time onto VOB parts", () => {
    expect(estimateDurations([1000, 1000, 500], [60000, undefined, undefined])).toEqual([60000, 60000, 30000]);
    expect(estimateDurations([1000, 500], [undefined, undefined])).toEqual([0, 0]);
    expect(locate([60000, 60000, 30000], 70000)).toEqual({ index: 1, offsetMs: 10000 });
    expect(locate([60000, 60000, 30000], 0)).toEqual({ index: 0, offsetMs: 0 });
    expect(locate([60000, 60000, 30000], 999999)).toEqual({ index: 2, offsetMs: 29999 });
  });
});

describe("RTX VSR assessment", () => {
  it("converts Windows driver versions", () => {
    expect(nvidiaDriverFromWindows("31.0.15.6636")).toBe("566.36");
    expect(nvidiaDriverFromWindows("31.0.15.3118")).toBe("531.18");
    expect(nvidiaDriverFromWindows("32.0.15.7283")).toBe("572.83");
    expect(nvidiaDriverFromWindows("566.36")).toBe("566.36");
    expect(nvidiaDriverFromWindows("1.2")).toBeUndefined();
    expect(compareVersion("531.18", "545.84")).toBeLessThan(0);
    expect(rtxSeries("NVIDIA GeForce RTX 4070 SUPER")).toBe(40);
    expect(rtxSeries("NVIDIA GeForce GTX 1080")).toBeUndefined();
  });
  it("is honest about each case", () => {
    expect(assessRtx({ platform: "linux" }).status).toBe("not-windows");
    expect(assessRtx({ platform: "win32", vendorId: 0x1002, name: "AMD Radeon" }).status).toBe("not-nvidia");
    expect(assessRtx({ platform: "win32", vendorId: 0x10de, name: "NVIDIA GeForce GTX 1660" }).status).toBe("not-rtx");
    expect(assessRtx({ platform: "win32", vendorId: 0x10de, name: "NVIDIA GeForce RTX 2070", driver: "537.58" }).status).toBe("driver-old");
    expect(assessRtx({ platform: "win32", vendorId: 0x10de, name: "NVIDIA GeForce RTX 3080", driver: "537.58" }).status).toBe("ready");
    const r = assessRtx({ platform: "win32", vendorId: 0x10de, name: "NVIDIA GeForce RTX 4070", driver: "566.36", onBattery: true });
    expect(r.detail).toMatch(/can't read back/);
    expect(r.detail).toMatch(/battery/);
  });
  it("knows what Chromium can decode", () => {
    expect(chromiumCanPlay("mpeg2video", ["ac3"]).ok).toBe(false);
    expect(chromiumCanPlay("h264", ["ac3"]).ok).toBe(false);
    expect(chromiumCanPlay("hevc", ["aac", "ac3"])).toEqual({ ok: true, reason: expect.stringMatching(/AC3/) });
    expect(chromiumCanPlay("h264", ["aac"])).toEqual({ ok: true, reason: undefined });
  });
});

describe("media protocol ranges", () => {
  it("parses Range headers", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=0-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=2000-", 1000)).toBeNull();
    expect(parseRange(null, 1000)).toBeNull();
  });
});

describe("library and VLC detection", () => {
  it("reads titles from Plex-style names", () => {
    expect(titleFromName("Spirited Away (2001).mkv")).toEqual({ title: "Spirited Away", year: 2001 });
    expect(titleFromName("High Plains Drifter (1973) (AI 1080p).mkv")).toEqual({ title: "High Plains Drifter", year: 1973 });
    expect(titleFromName("the.iron_giant.mp4")).toEqual({ title: "the iron giant" });
  });
  it("scans output folders for movies with posters", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "lib-"));
    fs.mkdirSync(path.join(d, "Local Hero (1983)"));
    fs.writeFileSync(path.join(d, "Local Hero (1983)", "Local Hero (1983).mkv"), Buffer.alloc(4096));
    fs.writeFileSync(path.join(d, "Local Hero (1983)", "poster.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
    fs.writeFileSync(path.join(d, "clip.mp4"), Buffer.alloc(2048));
    fs.writeFileSync(path.join(d, "notes.txt"), "x");
    fs.mkdirSync(path.join(d, "Games"));
    fs.writeFileSync(path.join(d, "Games", "game.mkv"), Buffer.alloc(4096));
    const items = scanLibrary([d]);
    expect(items.map((i) => i.title).sort()).toEqual(["Local Hero", "clip"]);
    expect(items.find((i) => i.title === "Local Hero")?.poster).toMatch(/^data:image\/jpeg;base64,/);
    fs.rmSync(d, { recursive: true, force: true });
  });
  it("finds libdvdcss inside a user's VLC plugins and reads PE machine type", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vlc-"));
    fs.mkdirSync(path.join(d, "plugins", "access"), { recursive: true });
    fs.writeFileSync(path.join(d, "plugins", "access", "libdvdnav_plugin.dll"), Buffer.from("MZ....no css here"));
    expect(pluginHasDvdcss(path.join(d, "plugins"))).toBe(false);
    fs.writeFileSync(path.join(d, "plugins", "access", "libdvdnav_plugin.dll"), Buffer.from("MZ....dvdcss_open...."));
    expect(pluginHasDvdcss(path.join(d, "plugins"))).toBe(true);
    const pe = Buffer.alloc(512);
    pe.write("MZ", 0);
    pe.writeUInt32LE(0x80, 0x3c);
    pe.write("PE\0\0", 0x80, "latin1");
    pe.writeUInt16LE(0x8664, 0x84);
    fs.writeFileSync(path.join(d, "libvlc.dll"), pe);
    expect(peIs64(path.join(d, "libvlc.dll"))).toBe(true);
    pe.writeUInt16LE(0x14c, 0x84);
    fs.writeFileSync(path.join(d, "libvlc.dll"), pe);
    expect(peIs64(path.join(d, "libvlc.dll"))).toBe(false);
    fs.rmSync(d, { recursive: true, force: true });
  });
});
