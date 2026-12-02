import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startGameJob } from "../electron/gameJob";
import { GameLibrary } from "../electron/library";
import { bundledExe, resolveTool } from "../electron/tools";
import { fixture } from "./util";
import { hashFile } from "../shared/hash";

const tmp: string[] = [];
const dir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-game-"));
  tmp.push(d);
  return d;
};
afterEach(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); tmp.length = 0; });

const fakeChd = path.resolve("tests/fake/chdman");
const datXml = () => fixture("redump-sample.dat");

describe("game import and rip (synthetic images)", () => {
  it("refuses to rip an import-only platform", async () => {
    const root = dir();
    const src = path.join(root, "game.iso");
    fs.writeFileSync(src, "iso");
    const end = await startGameJob({
      platform: "gamecube", name: "Wind", source: src, outputDir: root, mode: "rip-iso",
    }, { onState: () => {}, onLog: () => {} }).done;
    expect(end.stage).toBe("failed");
    expect(end.error).toMatch(/CleanRip|can't be read|cannot be read/i);
  });

  it("imports a file in place, hashes it, and matches a DAT", async () => {
    const root = dir();
    // Build a 2352-byte file whose hashes we put… easier: write the file, hash it, craft a one-rom DAT.
    const src = path.join(root, "Steel.bin");
    fs.writeFileSync(src, Buffer.alloc(2352, 7));
    const h = await hashFile(src);
    const xml = `<?xml version="1.0"?><datafile><header><name>Test DAT</name></header><game name="Steel Harbor (USA)"><rom name="Steel.bin" size="2352" crc="${h.crc}" md5="${h.md5}" sha1="${h.sha1}"/></game></datafile>`;
    const end = await startGameJob({
      platform: "ps1", name: "Steel Harbor", source: src, outputDir: path.join(root, "Games"), mode: "import", inPlace: true, datXml: xml, datName: "Test DAT",
    }, { onState: () => {}, onLog: () => {} }).done;
    expect(end.stage).toBe("done");
    expect(end.entry?.path).toBe(src);
    expect(end.entry?.datMatch?.status).toBe("ok");
    expect(end.entry?.datMatch?.gameName).toBe("Steel Harbor (USA)");
    expect(end.entry?.sha1).toBe(h.sha1);
  });

  it("rips a raw image, writes a CUE, and compresses with the fake chdman", async () => {
    const root = dir();
    const src = path.join(root, "source.bin");
    fs.writeFileSync(src, Buffer.alloc(2352 * 2, 3));
    const out = path.join(root, "Games");
    const logs: string[] = [];
    const end = await startGameJob({
      platform: "ps1", name: "Steel Harbor", source: src, outputDir: out, mode: "rip-raw", compressToChd: true, chdmanPath: fakeChd,
    }, { onState: () => {}, onLog: (l) => logs.push(l) }).done;
    expect(end.stage).toBe("done");
    expect(end.entry?.path).toMatch(/\.chd$/);
    expect(fs.existsSync(end.entry!.path)).toBe(true);
    expect(fs.readFileSync(end.entry!.path, "utf8")).toMatch(/createcd/);
    expect(end.entry?.extraPaths?.some((p) => p.endsWith(".cue"))).toBe(true);
    expect(logs.some((l) => /chdman/i.test(l))).toBe(true);
  });

  it("copies a PC ISO into the games folder without chdman when not requested", async () => {
    const root = dir();
    const src = path.join(root, "game.iso");
    fs.writeFileSync(src, Buffer.alloc(4096, 1));
    const end = await startGameJob({
      platform: "pc", name: "Harbor Tycoon", source: src, outputDir: path.join(root, "Games"), mode: "rip-iso",
    }, { onState: () => {}, onLog: () => {} }).done;
    expect(end.stage).toBe("done");
    expect(end.entry?.path).toMatch(/Harbor Tycoon\.iso$/);
    expect(fs.existsSync(end.entry!.path)).toBe(true);
    expect(end.entry?.source).toBe("rip");
  });
});

describe("library", () => {
  it("round-trips an entry", () => {
    const root = dir();
    const lib = new GameLibrary(path.join(root, "games.json"));
    lib.upsert({ id: "a", platform: "ps1", title: "Steel Harbor", path: "/g/a.chd", sizeBytes: 10, addedAt: 1, source: "rip" });
    expect(new GameLibrary(path.join(root, "games.json")).get("a")?.title).toBe("Steel Harbor");
    expect(lib.remove("a")).toBe(true);
    expect(lib.list()).toEqual([]);
  });
});

describe("bundled tool resolution", () => {
  it("prefers the bundled HandBrake unless the user opts out or picks a custom path", () => {
    const root = dir();
    const bundled = path.join(root, "HandBrakeCLI.exe");
    const system = path.join(root, "system.exe");
    const custom = path.join(root, "custom.exe");
    fs.writeFileSync(bundled, "b");
    fs.writeFileSync(system, "s");
    fs.writeFileSync(custom, "c");
    expect(resolveTool({ bundled, preferBundled: true, system }).source).toBe("bundled");
    expect(resolveTool({ bundled, preferBundled: false, system }).source).toBe("system");
    expect(resolveTool({ override: custom, bundled, preferBundled: true, system }).source).toBe("custom");
    expect(bundledExe("handbrake", { isPackaged: true, resourcesPath: "/res", appRoot: "/app", platform: "win32" })).toBe("/res/handbrake/HandBrakeCLI.exe");
    expect(bundledExe("chdman", { isPackaged: false, resourcesPath: "/res", appRoot: "/app", platform: "win32" })).toBe("/app/vendor/chdman/chdman.exe");
  });
});

describe("DAT fixture still loads", () => {
  it("has the sample header", () => {
    expect(datXml()).toMatch(/Sony - PlayStation/);
  });
});
