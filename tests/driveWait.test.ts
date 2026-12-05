import { describe, expect, it } from "vitest";
import { DEFAULT_TIMEOUTS, isTransientDiscProblem, notReadyMessage, timeoutsFrom, waitForDrive } from "../shared/driveWait";
import type { DriveInfo } from "../shared/types";
import { preferConsoleBuild } from "../electron/tools";

const drive = (state: DriveInfo["state"]): DriveInfo => ({ index: 0, state, driveName: "DVD", discName: "X", device: "D:" });

describe("disc reading timeouts", () => {
  it("raises the defaults (were 120 s drive list, 600 s scan, no spin-up wait)", () => {
    expect(DEFAULT_TIMEOUTS).toEqual({ driveListSec: 300, discScanSec: 1800, driveReadySec: 120 });
    expect(timeoutsFrom(undefined)).toEqual(DEFAULT_TIMEOUTS);
  });
  it("uses and clamps what the user set", () => {
    expect(timeoutsFrom({ discScanSec: 3600 }).discScanSec).toBe(3600);
    expect(timeoutsFrom({ discScanSec: 1 }).discScanSec).toBe(60);
    expect(timeoutsFrom({ driveReadySec: 999999 }).driveReadySec).toBe(1800);
    expect(timeoutsFrom({ driveListSec: "abc" }).driveListSec).toBe(300);
  });
  it("treats 'couldn't open the disc' style errors as worth retrying", () => {
    expect(isTransientDiscProblem("MakeMKV couldn't open the disc. Check it's inserted and readable.")).toBe(true);
    expect(isTransientDiscProblem("Your MakeMKV version is too old to run.")).toBe(false);
    expect(isTransientDiscProblem(undefined)).toBe(false);
  });
});

describe("waitForDrive (drive spinning up)", () => {
  it("keeps asking until the drive reports the disc as inserted", async () => {
    let t = 0;
    const states: DriveInfo["state"][] = ["empty", "loading", "loading", "inserted"];
    let i = 0;
    const waits: number[] = [];
    const r = await waitForDrive(async () => [drive(states[Math.min(i++, states.length - 1)])], {
      timeoutMs: 120_000, intervalMs: 5000, now: () => t, sleep: async (ms) => { t += ms; waits.push(ms); },
    });
    expect(r.drive?.state).toBe("inserted");
    expect(r.attempts).toBe(4);
    expect(r.waitedMs).toBe(15_000);
  });
  it("gives up after the timeout with the last state, and a clear message", async () => {
    let t = 0;
    const r = await waitForDrive(async () => [drive("loading")], { timeoutMs: 20_000, intervalMs: 5000, now: () => t, sleep: async (ms) => { t += ms; } });
    expect(r.drive).toBeUndefined();
    expect(r.lastState).toBe("loading");
    expect(r.waitedMs).toBe(20_000);
    const m = notReadyMessage(r, 20);
    expect(m).toMatch(/still wasn't ready after 20 seconds/);
    expect(m).toMatch(/loading the disc/);
    expect(m).toMatch(/Options › Disc reading timeouts/);
  });
  it("survives a failed drive listing", async () => {
    let t = 0, n = 0;
    const r = await waitForDrive(async () => { if (n++ < 2) throw new Error("boom"); return [drive("inserted")]; }, { timeoutMs: 60_000, now: () => t, sleep: async (ms) => { t += ms; } });
    expect(r.drive).toBeDefined();
  });
});

describe("freemkv on Windows", () => {
  it("runs freemkv.com (console) instead of freemkv.exe (opens a window and never exits when piped)", () => {
    const here = "C:\\Users\\Ben\\AppData\\Local\\Programs\\freemkv\\freemkv.exe";
    expect(preferConsoleBuild(here, () => true)).toBe("C:\\Users\\Ben\\AppData\\Local\\Programs\\freemkv\\freemkv.com");
    expect(preferConsoleBuild(here, () => false)).toBe(here);
    expect(preferConsoleBuild("/usr/bin/freemkv", () => true)).toBe("/usr/bin/freemkv");
    expect(preferConsoleBuild("C:\\x\\freemkv-cli.exe", () => true)).toBe("C:\\x\\freemkv-cli.exe");
  });
});
