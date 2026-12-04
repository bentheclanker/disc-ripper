import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { gdiTrackFiles, verifyChdAgainstOriginal, dataFilesFor, hashFiles } from "../electron/gameFiles";

describe("GDI tracks", () => {
  it("lists track files", () => {
    expect(gdiTrackFiles('3\n1 0 4 2352 track01.bin 0\n2 756 0 2352 "track 02.raw" 0\n3 45000 4 2352 track03.bin 0\n')).toEqual(["track01.bin", "track 02.raw", "track03.bin"]);
  });
});

const hasChdman = fs.existsSync("/usr/bin/chdman");
describe.runIf(hasChdman)("CHD verification against the original", () => {
  it("confirms CD and GDI CHDs and catches a changed original", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-chd-"));
    fs.writeFileSync(path.join(dir, "t.bin"), Buffer.alloc(2352 * 50, 7));
    fs.writeFileSync(path.join(dir, "t.cue"), 'FILE "t.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
    execFileSync("/usr/bin/chdman", ["createcd", "-i", path.join(dir, "t.cue"), "-o", path.join(dir, "t.chd")]);
    const orig = await hashFiles(dataFilesFor(path.join(dir, "t.cue")));
    const ok = await verifyChdAgainstOriginal("/usr/bin/chdman", path.join(dir, "t.chd"), orig, dir);
    expect(ok.ok).toBe(true);
    const bad = await verifyChdAgainstOriginal("/usr/bin/chdman", path.join(dir, "t.chd"), [{ name: "other.bin", sha1: "0".repeat(40) }], dir);
    expect(bad.ok).toBe(false);

    fs.writeFileSync(path.join(dir, "game.gdi"), "3\n1 0 4 2352 track01.bin 0\n2 10 0 2352 track02.raw 0\n3 45000 4 2352 track03.bin 0\n");
    fs.writeFileSync(path.join(dir, "track01.bin"), Buffer.alloc(2352 * 10, 1));
    fs.writeFileSync(path.join(dir, "track02.raw"), Buffer.alloc(2352 * 10, 2));
    fs.writeFileSync(path.join(dir, "track03.bin"), Buffer.alloc(2352 * 10, 3));
    execFileSync("/usr/bin/chdman", ["createcd", "-i", path.join(dir, "game.gdi"), "-o", path.join(dir, "game.chd")]);
    const g = await verifyChdAgainstOriginal("/usr/bin/chdman", path.join(dir, "game.chd"), await hashFiles(dataFilesFor(path.join(dir, "game.gdi"))), dir);
    if (false) console.log("GDI", g.kind, g.message, g.extracted.map((x) => [x.name, x.size]), (await hashFiles(dataFilesFor(path.join(dir, "game.gdi")))).map((x) => [x.name, x.size]));
    expect(g.ok).toBe(true);
    expect(g.extracted).toHaveLength(3);
  }, 60000);
});
