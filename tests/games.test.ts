import { describe, expect, it } from "vitest";
import {
  chdmanCreateArgs, chdmanKindFor, cueBinFiles, detectPlatform, dolphinConvertArgs, emulatorCandidates,
  emulatorsFor, imageKind, platformById, singleTrackCue,
} from "../shared/games";
import { parseWindowsOptical } from "../shared/optical";

describe("platforms", () => {
  it("lets PC, PS1 and PS2 be ripped from a PC drive, and not the others", () => {
    expect(platformById("ps1").ripFromDrive).toBe(true);
    expect(platformById("ps2").ripFromDrive).toBe(true);
    expect(platformById("pc").ripFromDrive).toBe(true);
    for (const id of ["gamecube", "wii", "xbox", "xbox360", "ps3", "ps4", "ps5"]) {
      expect(platformById(id).ripFromDrive).toBe(false);
      expect(platformById(id).importOnly).toBe(true);
      expect(platformById(id).importNote).toMatch(/not decrypt|can't be read|cannot be read|Dump /i);
    }
  });
  it("only offers CHD for CD/DVD images and RVZ for GameCube/Wii", () => {
    expect(platformById("ps1").canChd).toBe(true);
    expect(platformById("gamecube").canRvz).toBe(true);
    expect(platformById("wii").canRvz).toBe(true);
    expect(platformById("ps1").canRvz).toBe(false);
    expect(platformById("gamecube").canChd).toBe(false);
  });
});

describe("detection", () => {
  it("spots a platform from a name or folder listing", () => {
    expect(detectPlatform("Steel Harbor (USA).cue")).toBe("ps1");
    expect(detectPlatform("Something.rvz")).toBe("wii");
    expect(detectPlatform("game.gcm")).toBe("gamecube");
    expect(detectPlatform("D:\\\\dumps\\\\My Game", ["PS3_GAME", "PARAM.SFO"])).toBe("ps3");
    expect(detectPlatform("halo_xbox360.iso")).toBe("xbox360");
    expect(detectPlatform("ambiguous.iso")).toBeUndefined();
  });
  it("classifies image kinds", () => {
    expect(imageKind("a.cue")).toBe("cue");
    expect(imageKind("a.iso")).toBe("iso");
    expect(imageKind("a.chd")).toBe("chd");
    expect(imageKind("folder", true)).toBe("folder");
  });
});

describe("compression commands", () => {
  it("builds chdman createcd / createdvd with explicit input and output", () => {
    expect(chdmanCreateArgs("g.cue", "g.chd", "cd")).toEqual(["createcd", "-i", "g.cue", "-o", "g.chd"]);
    expect(chdmanCreateArgs("g.iso", "g.chd", "dvd")).toEqual(["createdvd", "-i", "g.iso", "-o", "g.chd"]);
  });
  it("picks CD vs DVD from the platform and file kind", () => {
    expect(chdmanKindFor("ps1", "cue")).toBe("cd");
    expect(chdmanKindFor("ps2", "iso")).toBe("dvd");
    expect(chdmanKindFor("ps2", "cue")).toBe("cd");
    expect(chdmanKindFor("gamecube", "iso")).toBeNull();
    expect(chdmanKindFor("ps1", "chd")).toBeNull();
  });
  it("builds a DolphinTool RVZ convert command", () => {
    expect(dolphinConvertArgs("in.iso", "out.rvz")).toEqual(["convert", "-i", "in.iso", "-o", "out.rvz", "-f", "rvz"]);
  });
});

describe("CUE helpers", () => {
  it("writes a single-track MODE2/2352 CUE", () => {
    expect(singleTrackCue("Steel Harbor.bin")).toBe('FILE "Steel Harbor.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
  });
  it("lists BIN files from a CUE sheet", () => {
    const cue = 'FILE "Steel Harbor (USA) (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\nFILE "Steel Harbor (USA) (Track 2).bin" BINARY\n';
    expect(cueBinFiles(cue, "/dumps")).toEqual([
      "/dumps/Steel Harbor (USA) (Track 1).bin",
      "/dumps/Steel Harbor (USA) (Track 2).bin",
    ]);
  });
});

describe("emulators", () => {
  it("maps platforms to the expected user-installed emulators", () => {
    expect(emulatorsFor("ps1").map((e) => e.id)).toEqual(["duckstation"]);
    expect(emulatorsFor("ps2").map((e) => e.id)).toEqual(["pcsx2"]);
    expect(emulatorsFor("gamecube").map((e) => e.id)).toContain("dolphin");
    expect(emulatorsFor("xbox360").map((e) => e.id)).toEqual(["xenia"]);
    expect(emulatorsFor("ps3").map((e) => e.id)).toEqual(["rpcs3"]);
    expect(emulatorsFor("ps4")).toEqual([]);
  });
  it("looks in Program Files and does not invent BIOS paths", () => {
    const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\Ben\\AppData\\Local" };
    const pcsx2 = emulatorCandidates(emulatorsFor("ps2")[0], "win32", env, "C:\\Users\\Ben");
    expect(pcsx2).toContain("C:\\Program Files\\PCSX2\\pcsx2-qt.exe");
    expect(pcsx2.join(" ").toLowerCase()).not.toMatch(/bios/);
  });
  it("prefers a user-chosen path first", () => {
    const d = emulatorsFor("ps1")[0];
    expect(emulatorCandidates(d, "win32", {}, "C:\\Users\\Ben", "D:\\emu\\duckstation.exe")[0]).toBe("D:\\emu\\duckstation.exe");
  });
});

describe("Windows optical drive listing", () => {
  it("parses a CIM JSON row", () => {
    const drives = parseWindowsOptical('{"Drive":"E:","Caption":"HL-DT-ST DVDRAM","VolumeName":"STEEL_HARBOR","MediaType":"DVD-ROM"}');
    expect(drives).toEqual([{ id: "E", letter: "E", path: "E:\\", name: "E: STEEL_HARBOR", media: "DVD-ROM" }]);
  });
});
