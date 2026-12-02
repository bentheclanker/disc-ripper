import { describe, expect, it } from "vitest";
import { discPromptText, HIDDEN_ARG, jobNotice, loginItemPlan, resolveChoice, startsHidden, trayTooltip } from "../shared/background";
import { allowedBrowserUrl, blockMessage, normalizeAddress, overlayBox, pickMainVideo, RTX_HINT, statusLine } from "../shared/browserUpscale";
import { parseCdromStatus } from "../electron/discWatch";
import { defaultSettings, migrateSettings } from "../electron/settings";

describe("background mode", () => {
  it("starts with Windows hidden in the tray, pointing portable builds at the real exe", () => {
    expect(loginItemPlan(true)).toEqual({ openAtLogin: true, path: undefined, args: [HIDDEN_ARG] });
    expect(loginItemPlan(true, "D:\\Apps\\Spindle-Portable.exe").path).toBe("D:\\Apps\\Spindle-Portable.exe");
    expect(loginItemPlan(false)).toEqual({ openAtLogin: false, path: undefined, args: [] });
    expect(startsHidden(["Spindle.exe", "--hidden"])).toBe(true);
    expect(startsHidden(["Spindle.exe"])).toBe(false);
  });
  it("never acts on its own: anything but a real choice is 'ignore'", () => {
    expect(resolveChoice("rip-shrink")).toBe("rip-shrink");
    expect(resolveChoice("rip")).toBe("rip");
    expect(resolveChoice("open")).toBe("open");
    expect(resolveChoice(undefined)).toBe("ignore");
    expect(resolveChoice("rm -rf")).toBe("ignore");
    const t = discPromptText({ letter: "D", name: "Steel Harbor", engine: "makemkv", shrink: true, timeoutSec: 180 });
    expect(t.title).toBe("Disc in D: Steel Harbor");
    expect(t.body).toMatch(/Nothing happens until you choose/);
  });
  it("writes notifications and the tray tooltip", () => {
    expect(jobNotice("rip", true, "Steel Harbor", "74% smaller.")).toEqual({ title: "Rip finished: Steel Harbor", body: "74% smaller." });
    expect(jobNotice("watch", false, "Match.mkv").title).toBe("Watch folder failed: Match.mkv");
    expect(trayTooltip({ watching: 2 })).toBe("Spindle · watching 2 folders");
    expect(trayTooltip({ job: "Ripping 40%", watching: 1 })).toBe("Spindle · Ripping 40% · watching 1 folder");
    expect(trayTooltip({ job: "x".repeat(300), watching: 0 }).length).toBeLessThanOrEqual(127);
  });
  it("reads Win32_CDROMDrive JSON (one drive is an object, several an array)", () => {
    expect(parseCdromStatus('{"Drive":"D:","MediaLoaded":true,"VolumeName":"STEEL_HARBOR","Caption":"HL-DT-ST BD-RE"}')).toEqual([{ letter: "D", loaded: true, label: "STEEL_HARBOR", caption: "HL-DT-ST BD-RE" }]);
    const two = parseCdromStatus('[{"Drive":"D:","MediaLoaded":false,"VolumeName":null},{"Drive":"E:","MediaLoaded":true,"VolumeName":"X"}]');
    expect(two.map((d) => [d.letter, d.loaded])).toEqual([["D", false], ["E", true]]);
    expect(parseCdromStatus("")).toEqual([]);
    expect(parseCdromStatus("garbage")).toEqual([]);
  });
});

describe("v0.5 settings", () => {
  const defaults = defaultSettings("/Videos");
  it("defaults: MakeMKV engine, auto-tune on, tray + start with Windows on, ask about discs", () => {
    expect(defaults.ripEngine).toBe("makemkv");
    expect(defaults.hwAuto).toBe(true);
    expect(defaults.closeToTray).toBe(true);
    expect(defaults.startWithWindows).toBe(true);
    expect(defaults.discPrompt).toBe(true);
    expect(defaults.notifications).toBe(true);
    expect(defaults.watchFolders).toEqual([]);
  });
  it("cleans bad values from a hand-edited settings file", () => {
    const s = migrateSettings({ ripEngine: "other", parallelJobs: 99, esrganTile: -4, encoderSpeed: "turbo", watchStableSec: 1, batchUnsure: "x", batchPattern: "  ",
      watchFolders: [{ id: "a", path: "D:\\Rec", deleteOriginal: "yes" }, { nope: true }] }, defaults);
    expect(s.ripEngine).toBe("makemkv");
    expect(s.parallelJobs).toBe(4);
    expect(s.esrganTile).toBe(0);
    expect(s.encoderSpeed).toBe("auto");
    expect(s.watchStableSec).toBe(5);
    expect(s.batchUnsure).toBe("rip-best");
    expect(s.batchPattern).toBe("{disc}");
    expect(s.watchFolders).toHaveLength(1);
    expect(s.watchFolders[0].deleteOriginal).toBe(false);
  });
  it("keeps a chosen freemkv engine", () => {
    expect(migrateSettings({ ripEngine: "freemkv", freemkvPath: "C:\\fm\\freemkv.exe" }, defaults).ripEngine).toBe("freemkv");
  });
});

describe("browser tab upscaler", () => {
  it("picks the biggest playing video", () => {
    expect(pickMainVideo([
      { id: 1, area: 300 * 170, videoWidth: 640, videoHeight: 360, paused: false, readyState: 4, muted: true },
      { id: 2, area: 960 * 540, videoWidth: 854, videoHeight: 480, paused: false, readyState: 4, muted: false },
      { id: 3, area: 1200 * 675, videoWidth: 0, videoHeight: 0, paused: true, readyState: 0, muted: false },
    ])).toBe(2);
    expect(pickMainVideo([{ id: 1, area: 50 * 50, videoWidth: 100, videoHeight: 100, paused: false, readyState: 4, muted: false }])).toBeNull();
  });
  it("explains DRM and cross-origin blocks and points to Chrome/Edge for RTX VSR", () => {
    expect(blockMessage("drm")).toMatch(/DRM.*Widevine.*Chrome or Edge/);
    expect(blockMessage("tainted")).toMatch(/CORS/);
    expect(RTX_HINT).toMatch(/Chrome and Edge/);
    expect(statusLine({ url: "", state: "blocked", reason: "drm", videos: 1 })).toBe(blockMessage("drm"));
    expect(statusLine({ url: "", state: "upscaling", reason: null, srcW: 480, srcH: 270, outW: 1920, outH: 1080, mode: "fsr", videos: 1 })).toBe("Upscaling 480×270 → 1920×1080 · FSR 1");
  });
  it("turns address bar input into URLs or a search, and only allows web URLs", () => {
    expect(normalizeAddress("archive.org")).toBe("https://archive.org");
    expect(normalizeAddress("http://192.168.1.5:8096/web")).toBe("http://192.168.1.5:8096/web");
    expect(normalizeAddress("192.168.1.5:8096")).toBe("http://192.168.1.5:8096");
    expect(normalizeAddress("big buck bunny")).toBe("https://duckduckgo.com/?q=big%20buck%20bunny");
    expect(allowedBrowserUrl("https://example.org")).toBe(true);
    expect(allowedBrowserUrl("file:///C:/Windows")).toBe(false);
    expect(allowedBrowserUrl("javascript:alert(1)")).toBe(false);
  });
  it("caps the overlay at 4K device pixels", () => {
    expect(overlayBox({ left: 0, top: 0, width: 960, height: 540 }, 2)).toMatchObject({ pxW: 1920, pxH: 1080 });
    const big = overlayBox({ left: 0, top: 0, width: 3840, height: 2160 }, 2);
    expect(big.pxW).toBe(3840);
    expect(big.pxH).toBe(2160);
  });
});
