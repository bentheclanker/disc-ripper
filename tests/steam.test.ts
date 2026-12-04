import { describe, expect, it } from "vitest";
import { addOrUpdateShortcut, listShortcuts, parseBinaryVdf, parseLaunchGameArgs, shortcutAppId, writeBinaryVdf } from "../shared/steam";

describe("binary VDF", () => {
  it("round-trips and keeps other shortcuts untouched", () => {
    const root = parseBinaryVdf(Buffer.alloc(0));
    const a = addOrUpdateShortcut(root, { appName: "Other", exe: "C:\\Games\\other.exe", startDir: "C:\\Games", launchOptions: "", tags: ["x"] });
    const before = writeBinaryVdf(root);
    const b = addOrUpdateShortcut(root, { appName: "Steel Harbor", exe: "C:\\Spindle\\Spindle.exe", startDir: "C:\\Spindle", launchOptions: "--launch-game=g1" });
    const buf = writeBinaryVdf(root);
    const again = parseBinaryVdf(buf);
    expect(writeBinaryVdf(again).equals(buf)).toBe(true);
    const list = listShortcuts(again);
    expect(list.map((s) => s.appName)).toEqual(["Other", "Steel Harbor"]);
    expect(list[1].exe).toBe('"C:\\Spindle\\Spindle.exe"');
    expect(list[0].appid).toBe(a.appid);
    expect(b.appid >>> 31).toBe(1);
    expect(before.length).toBeLessThan(buf.length);
  });
  it("updates an existing Spindle shortcut instead of duplicating it", () => {
    const root = parseBinaryVdf(Buffer.alloc(0));
    addOrUpdateShortcut(root, { appName: "Old name", exe: "C:\\S\\Spindle.exe", startDir: "C:\\S", launchOptions: "--launch-game=g1" });
    const r = addOrUpdateShortcut(root, { appName: "New name", exe: "C:\\S\\Spindle.exe", startDir: "C:\\S", launchOptions: "--launch-game=g1" });
    expect(r.updated).toBe(true);
    expect(listShortcuts(root).map((s) => s.appName)).toEqual(["New name"]);
  });
  it("computes the legacy shortcut id deterministically", () => {
    expect(shortcutAppId('"a"', "b")).toBe(shortcutAppId('"a"', "b"));
    expect(parseLaunchGameArgs(["x", "--launch-game=abc", "--launch-emulator=pcsx2"])).toEqual({ gameId: "abc", emulatorId: "pcsx2" });
  });
  it("rejects corrupt data", () => {
    expect(() => parseBinaryVdf(Buffer.from([0x05, 0x61, 0]))).toThrow(/Unknown entry type/);
  });
});
