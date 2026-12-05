import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chdmanKindFor } from "../shared/games";
import { summariseFolder, summaryLines, type FolderItem, type FolderState } from "../shared/folderChd";
import { BLOCK_SECTORS, QUICK_BLOCKS, blockPlan, countZeroSectors, estimatedSavingPercent, ISO_LAYOUT, layoutForMode, layoutsFromCue, layoutsFromGdi, skipForSaving } from "../shared/zeroscan";
import { kindFromChdInfo, dataFilesFor, hashFiles, verifyChdAgainstOriginal } from "../electron/gameFiles";
import { FolderCompressor, findImages } from "../electron/folderCompress";
import { scanZeroSectors } from "../electron/zeroScan";

const CHDMAN = "/usr/bin/chdman";
const hasChdman = fs.existsSync(CHDMAN);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "spindle-fc-"));

/** An image of `sectors` sectors where the first `zeroSectors` are zeros and the rest random (incompressible). */
function writeImage(file: string, sectors: number, zeroSectors: number, sectorSize = 2048, dataStart = 0) {
  const buf = Buffer.alloc(sectors * sectorSize);
  for (let i = zeroSectors; i < sectors; i++) crypto.randomFillSync(buf, i * sectorSize + dataStart, 2048);
  fs.writeFileSync(file, buf);
}

describe("zero-sector estimate", () => {
  it("counts zero-filled data areas for each layout", () => {
    const buf = Buffer.alloc(2048 * 4);
    crypto.randomFillSync(buf, 2048, 2048);
    expect(countZeroSectors(buf, ISO_LAYOUT)).toEqual([3, 4]);
    // raw mode 2 sectors: sync/header/subheader bytes are non-zero but the 2048 data bytes are what counts
    const raw = Buffer.alloc(2352 * 2, 0xff);
    raw.fill(0, 24, 24 + 2048);
    expect(countZeroSectors(raw, layoutForMode("MODE2/2352"))).toEqual([1, 2]);
    const m1 = Buffer.alloc(2352);
    m1.fill(0xaa, 0, 16);
    expect(countZeroSectors(m1, layoutForMode("MODE1/2352"))).toEqual([1, 1]);
  });
  it("reads layouts from cue and gdi sheets", () => {
    const cue = 'FILE "a.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\nFILE "b.bin" BINARY\n  TRACK 02 AUDIO\n';
    const m = layoutsFromCue(cue);
    expect(m.get("a.bin")?.dataStart).toBe(24);
    expect(m.get("b.bin")?.dataLen).toBe(2352);
    const g = layoutsFromGdi('3\n1 0 4 2352 track01.bin 0\n2 756 0 2352 track02.raw 0\n3 45000 4 2352 "track 03.bin" 0\n');
    expect(g.get("track01.bin")?.dataStart).toBe(16);
    expect(g.get("track02.raw")?.dataLen).toBe(2352);
    expect(g.get("track 03.bin")?.sectorSize).toBe(2352);
  });
  it("quick mode samples evenly, small files are read whole", () => {
    const small = blockPlan(10 * 1024 * 1024, ISO_LAYOUT, "quick");
    expect(small.blocks.length).toBe(small.totalBlocks);
    const big = blockPlan(4.7e9, ISO_LAYOUT, "quick");
    expect(big.blocks.length).toBeLessThanOrEqual(QUICK_BLOCKS);
    expect(big.blocks[0]).toBe(0);
    expect(big.blocks[big.blocks.length - 1]).toBe(big.totalBlocks - 1);
    expect(blockPlan(4.7e9, ISO_LAYOUT, "full").blocks.length).toBe(big.totalBlocks);
    // a quick scan reads a tiny fraction of a DVD
    expect((big.blocks.length * big.blockBytes) / 4.7e9).toBeLessThan(0.1);
  });
  it("decides on skipping from the threshold", () => {
    expect(skipForSaving(3, 5, false).skip).toBe(true);
    expect(skipForSaving(3, 5, false).reason).toMatch(/below your 5%/);
    expect(skipForSaving(5, 5, false).skip).toBe(false);
    expect(skipForSaving(0, 5, true).skip).toBe(false);
    expect(estimatedSavingPercent({ zeroPercent: 12.345, sectorsRead: 1, zeroSectors: 1, bytesRead: 1, sampled: false })).toBe(12.3);
  });
  it("scans a file on disk", async () => {
    const dir = tmp();
    const f = path.join(dir, "g.iso");
    writeImage(f, 2000, 500);
    const full = await scanZeroSectors(f, "full");
    expect(full.zeroSectors).toBe(500);
    expect(Math.round(full.zeroPercent)).toBe(25);
    expect(full.sampled).toBe(false);
    // a large sparse file is sampled
    const big = path.join(dir, "big.iso");
    fs.closeSync(fs.openSync(big, "w"));
    fs.truncateSync(big, 3 * 1024 ** 3);
    const q = await scanZeroSectors(big, "quick");
    expect(q.sampled).toBe(true);
    expect(q.zeroPercent).toBe(100);
    expect(q.bytesRead).toBeLessThan(3 * 1024 ** 3 * 0.1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("which chdman command", () => {
  it("uses createcd for CD systems and createdvd for PS2 DVDs", () => {
    expect(chdmanKindFor("ps1", "iso", 700e6)).toBe("cd");
    expect(chdmanKindFor("saturn", "cue")).toBe("cd");
    expect(chdmanKindFor("dreamcast", "gdi")).toBe("cd");
    expect(chdmanKindFor("segacd", "iso", 1)).toBe("cd");
    expect(chdmanKindFor("ps2", "iso", 4.2e9)).toBe("dvd");
    expect(chdmanKindFor("ps2", "iso", 600e6)).toBe("cd");
    expect(chdmanKindFor("ps2", "iso")).toBe("dvd");
    expect(chdmanKindFor("ps2", "cue")).toBe("cd");
    expect(chdmanKindFor("ps2", "chd")).toBeNull();
    expect(chdmanKindFor("ps2", "iso", 1000, 500)).toBe("dvd");
  });
  it("recognises a DVD CHD's comma-formatted info", () => {
    const dvd = "Metadata:     Tag='DVD '  Index=0  Length=1 bytes\nUnit Size:    2,048 bytes\n";
    expect(kindFromChdInfo(dvd)).toBe("dvd");
    expect(kindFromChdInfo("Unit Size:    2048 bytes")).toBe("dvd");
    expect(kindFromChdInfo("Tag='CHT2' Index=0")).toBe("cd");
    expect(kindFromChdInfo("Tag='CHGD' Index=0")).toBe("gd");
    expect(kindFromChdInfo("Unit Size: 2,352 bytes")).toBeUndefined();
  });
});

describe("finding images", () => {
  it("lists cue/gdi/iso once each, skips folders, existing CHDs and loose bins", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "PS2"));
    fs.mkdirSync(path.join(dir, "sub", "Saturn"), { recursive: true });
    fs.mkdirSync(path.join(dir, "$RECYCLE.BIN"));
    fs.writeFileSync(path.join(dir, "a.cue"), 'FILE "a (Track 1).bin" BINARY\n TRACK 01 MODE2/2352\nFILE "a (Track 2).bin" BINARY\n TRACK 02 AUDIO\n');
    fs.writeFileSync(path.join(dir, "a (Track 1).bin"), Buffer.alloc(4704));
    fs.writeFileSync(path.join(dir, "a (Track 2).bin"), Buffer.alloc(2352));
    fs.writeFileSync(path.join(dir, "loose.bin"), Buffer.alloc(2352));
    fs.writeFileSync(path.join(dir, "PS2", "g.iso"), Buffer.alloc(2048));
    fs.writeFileSync(path.join(dir, "PS2", "done.iso"), Buffer.alloc(2048));
    fs.writeFileSync(path.join(dir, "PS2", "done.chd"), "x");
    fs.writeFileSync(path.join(dir, "sub", "Saturn", "s.cue"), 'FILE "s.bin" BINARY\n TRACK 01 MODE1/2352\n');
    fs.writeFileSync(path.join(dir, "sub", "Saturn", "s.bin"), Buffer.alloc(2352));
    fs.writeFileSync(path.join(dir, "$RECYCLE.BIN", "z.iso"), Buffer.alloc(2048));
    fs.writeFileSync(path.join(dir, "gc.iso"), Buffer.alloc(2048));

    const top = findImages(dir, false);
    expect(top.map((i) => i.rel).sort()).toEqual(["a.cue", "gc.iso", "loose.bin"]);
    const a = top.find((i) => i.rel === "a.cue")!;
    expect(a.sizeBytes).toBe(7056);
    expect(a.kind).toBe("cd");
    expect(top.find((i) => i.rel === "loose.bin")!.status).toBe("skipped");

    const all = findImages(dir, true, { cdMaxBytes: 1024 });
    const byRel = Object.fromEntries(all.map((i) => [i.rel.replace(/\\/g, "/"), i]));
    expect(Object.keys(byRel).sort()).toEqual(["PS2/done.iso", "PS2/g.iso", "a.cue", "gc.iso", "loose.bin", "sub/Saturn/s.cue"]);
    expect(byRel["PS2/g.iso"].platform).toBe("ps2");
    expect(byRel["PS2/g.iso"].kind).toBe("dvd");
    expect(byRel["PS2/done.iso"].status).toBe("skipped");
    expect(byRel["PS2/done.iso"].message).toMatch(/already/);
    expect(byRel["sub/Saturn/s.cue"].platform).toBe("saturn");
    expect(findImages(dir, true, { platform: "ps2" }).find((i) => i.rel === "a.cue")!.platform).toBe("ps2");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("summary", () => {
  it("counts converted, skipped, failed and the space saved", () => {
    const mk = (status: FolderItem["status"], size = 100, chd?: number, deleted = false): FolderItem => ({ id: 0, path: "x", rel: "x", platform: "ps2", kind: "dvd", sizeBytes: size, status, percent: 100, chdBytes: chd, deleted: deleted ? ["x"] : undefined });
    const s = summariseFolder([mk("done", 1000, 600), mk("done", 500, 400, true), mk("skipped"), mk("failed"), mk("cancelled")]);
    expect(s).toMatchObject({ converted: 2, skipped: 1, failed: 1, cancelled: 1, originalBytes: 1500, chdBytes: 1000, savedBytes: 500, freedBytes: 100 });
    expect(summaryLines(s, (n) => `${n}B`).join(" ")).toMatch(/2 converted, 1 skipped, 1 failed/);
  });
});

describe.runIf(hasChdman)("DVD and CD CHD checks with real chdman", () => {
  it("verifies a createdvd CHD of a PS2-style ISO (info prints '2,048')", async () => {
    const dir = tmp();
    const iso = path.join(dir, "ps2.iso");
    writeImage(iso, 1200, 600);
    execFileSync(CHDMAN, ["createdvd", "-i", iso, "-o", path.join(dir, "ps2.chd")]);
    const orig = await hashFiles(dataFilesFor(iso));
    const r = await verifyChdAgainstOriginal(CHDMAN, path.join(dir, "ps2.chd"), orig, dir);
    expect(r.message).toMatch(/same data/);
    expect(r.ok).toBe(true);
    expect(r.kind).toBe("dvd");
    const bad = await verifyChdAgainstOriginal(CHDMAN, path.join(dir, "ps2.chd"), [{ name: "x.iso", sha1: "0".repeat(40) }], dir);
    expect(bad.ok).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function folderRun(dir: string, deps: Partial<ConstructorParameters<typeof FolderCompressor>[0]> = {}) {
  const states: FolderState[] = [];
  const logs: string[] = [];
  const fc = new FolderCompressor({ chdman: async () => CHDMAN, onState: (s) => states.push(s), onLog: (l) => logs.push(l), tempRoots: () => [dir], cdMaxBytes: 300 * 2048, ...deps });
  return { fc, states, logs };
}

describe.runIf(hasChdman)("Compress folder queue (real chdman, tiny images)", () => {
  function library(dir: string) {
    fs.mkdirSync(path.join(dir, "PS2"));
    fs.mkdirSync(path.join(dir, "PS1"));
    writeImage(path.join(dir, "PS2", "Half Empty.iso"), 800, 500); // > cdMax → createdvd, ~62% empty
    writeImage(path.join(dir, "PS2", "Full.iso"), 800, 0); // no empty sectors → skipped by the 5% rule
    writeImage(path.join(dir, "PS1", "Disc.bin"), 200, 120, 2352, 24); // raw mode 2 → createcd
    fs.writeFileSync(path.join(dir, "PS1", "Disc.cue"), 'FILE "Disc.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
  }

  it("converts what saves enough, skips the rest, keeps originals and reports a summary", async () => {
    const dir = tmp();
    library(dir);
    const { fc, logs } = folderRun(dir);
    const sc = fc.scan(dir, { recursive: true });
    expect(sc.items.map((i) => i.kind).sort()).toEqual(["cd", "dvd", "dvd"]);
    const end = await fc.run({ thresholdPercent: 5 });
    const by = Object.fromEntries(end.items.map((i) => [i.rel.replace(/\\/g, "/"), i]));
    expect(by["PS2/Half Empty.iso"].status).toBe("done");
    expect(by["PS2/Half Empty.iso"].message).toMatch(/original was kept/);
    expect(by["PS2/Full.iso"].status).toBe("skipped");
    expect(by["PS2/Full.iso"].message).toMatch(/below your 5%/);
    expect(by["PS1/Disc.cue"].status).toBe("done");
    expect(fs.existsSync(path.join(dir, "PS2", "Half Empty.chd"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "PS2", "Half Empty.iso"))).toBe(true); // originals kept by default
    expect(fs.existsSync(path.join(dir, "PS1", "Disc.bin"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "PS2", "Full.chd"))).toBe(false);
    expect(fs.readdirSync(path.join(dir, "PS2")).some((n) => n.endsWith(".spindle-part"))).toBe(false);
    // the DVD one really is a DVD CHD, the CD one a CD CHD
    expect(execFileSync(CHDMAN, ["info", "-i", path.join(dir, "PS2", "Half Empty.chd")]).toString()).toMatch(/Tag='DVD /);
    expect(execFileSync(CHDMAN, ["info", "-i", path.join(dir, "PS1", "Disc.chd")]).toString()).toMatch(/Tag='CHT2'/);
    expect(end.summary).toMatchObject({ converted: 2, skipped: 1, failed: 0 });
    expect(end.summary!.savedBytes).toBeGreaterThan(0);
    expect(end.phase).toBe("finished");
    expect(logs.some((l) => /createdvd/.test(l))).toBe(true);
    expect(logs.some((l) => /createcd/.test(l))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("converts everything with 'try everything', and deletes originals only when asked", async () => {
    const dir = tmp();
    library(dir);
    const { fc } = folderRun(dir);
    fc.scan(dir, { recursive: true });
    const end = await fc.run({ tryEverything: true, deleteOriginals: true });
    const done = end.items.filter((i) => i.status === "done");
    // Full.iso is random data, so the CHD isn't smaller: it is dropped and the original kept
    const full = end.items.find((i) => i.rel.endsWith("Full.iso"))!;
    expect(full.status).toBe("skipped");
    expect(full.message).toMatch(/wasn't smaller/);
    expect(fs.existsSync(path.join(dir, "PS2", "Full.iso"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "PS2", "Full.chd"))).toBe(false);
    expect(done.length).toBe(2);
    expect(fs.existsSync(path.join(dir, "PS2", "Half Empty.iso"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "PS2", "Half Empty.chd"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "PS1", "Disc.bin"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "PS1", "Disc.cue"))).toBe(false);
    expect(end.summary!.freedBytes).toBeGreaterThan(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the original and removes the CHD when the check fails", async () => {
    const dir = tmp();
    library(dir);
    // a "chdman" that writes a good CHD but then makes extraction produce different data
    const fake = path.join(dir, "fakechdman.sh");
    fs.writeFileSync(fake, `#!/bin/sh\ncase "$1" in\n extractdvd|extractcd) shift; while [ "$1" != "-o" ]; do shift; done; head -c 4096 /dev/urandom > "$2"; exit 0;;\n *) exec ${CHDMAN} "$@";;\nesac\n`, { mode: 0o755 });
    const { fc } = folderRun(dir, { chdman: async () => fake });
    fc.scan(dir, { recursive: true });
    const end = await fc.run({ deleteOriginals: true });
    const half = end.items.find((i) => i.rel.endsWith("Half Empty.iso"))!;
    expect(half.status).toBe("failed");
    expect(half.message).toMatch(/didn't match the original/);
    expect(fs.existsSync(path.join(dir, "PS2", "Half Empty.iso"))).toBe(true);
    expect(fs.readdirSync(path.join(dir, "PS2")).filter((n) => n.includes("Half Empty") && n !== "Half Empty.iso")).toEqual([]);
    expect(end.summary!.failed).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("continues after a failure and fails cleanly when there's no room", async () => {
    const dir = tmp();
    library(dir);
    const { fc } = folderRun(dir, { freeBytes: () => 1000 });
    fc.scan(dir, { recursive: true });
    const end = await fc.run({});
    expect(end.items.filter((i) => i.status === "failed").every((i) => /Not enough free space/.test(i.message!))).toBe(true);
    expect(end.summary!.converted).toBe(0);
    expect(end.summary!.skipped).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("cancels: stops chdman, removes the partial file, leaves originals and marks the rest cancelled", async () => {
    const dir = tmp();
    library(dir);
    // a slow fake chdman for create so cancel lands in the middle of it
    const slow = path.join(dir, "slow.sh");
    fs.writeFileSync(slow, `#!/bin/sh\ncase "$1" in\n createdvd|createcd) shift; while [ "$1" != "-o" ]; do shift; done; echo partial > "$2"; echo "Compressing, 10.0% complete... (ratio=50.0%)"; sleep 30; exit 0;;\n *) exec ${CHDMAN} "$@";;\nesac\n`, { mode: 0o755 });
    let fcRef: FolderCompressor | undefined;
    const { fc } = folderRun(dir, {
      chdman: async () => slow,
      onState: (s) => { if (!s.cancelRequested && s.items.some((i) => i.status === "compressing" && i.percent >= 10)) fcRef?.cancel(); },
    });
    fcRef = fc;
    fc.scan(dir, { recursive: true });
    const t0 = Date.now();
    const end = await fc.run({ tryEverything: true });
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(end.message).toBe("Cancelled.");
    expect(end.items.filter((i) => i.status === "done").length).toBe(0);
    expect(end.items.filter((i) => i.status === "cancelled").length).toBe(end.items.length);
    expect(fs.readdirSync(path.join(dir, "PS2")).sort()).toEqual(["Full.iso", "Half Empty.iso"]);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 30000);
});
