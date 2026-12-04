import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { parseDat } from "../shared/dat";
import { datXmlFromDownload, redumpDatUrl, redumpSystemFor, verifyAgainstDats } from "../shared/redump";
import { verifyLabel } from "../shared/verifyLabels";
import { readZip } from "../shared/zipread";
import { parseLaunchGameArgs, spindleLaunchOptions } from "../shared/steam";
import { fixture } from "./util";

function zipWith(files: Record<string, string>): Buffer {
  const py = `
import io, json, sys, zipfile
files = json.load(sys.stdin)
b = io.BytesIO()
with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
    for n, c in files.items(): z.writestr(n, c)
sys.stdout.buffer.write(b.getvalue())
`;
  return execFileSync("python3", ["-c", py], { input: JSON.stringify(files), maxBuffer: 64 << 20 });
}

describe("Redump DAT downloads", () => {
  it("builds the public download URL and rejects odd codes", () => {
    expect(redumpDatUrl("psx")).toBe("https://redump.org/datfile/psx/");
    expect(() => redumpDatUrl("../etc")).toThrow();
    expect(redumpSystemFor("dreamcast")?.code).toBe("dc");
    expect(redumpSystemFor("saturn")?.code).toBe("ss");
  });
  it("reads a deflated ZIP download (as made by Python's zipfile)", () => {
    const xml = fixture("redump-sample.dat");
    const zip = zipWith({ "Sony - PlayStation.dat": xml, "readme.txt": "x" });
    expect(readZip(zip).map((e) => e.name).sort()).toEqual(["Sony - PlayStation.dat", "readme.txt"]);
    const r = datXmlFromDownload(zip);
    expect(r.name).toBe("Sony - PlayStation.dat");
    expect(parseDat(r.xml).games).toHaveLength(2);
  });
  it("accepts plain XML and refuses HTML error pages", () => {
    expect(datXmlFromDownload(Buffer.from(fixture("redump-sample.dat"))).xml).toContain("<datafile");
    expect(() => datXmlFromDownload(Buffer.from("<html>Internal Server Error</html>"))).toThrow();
  });
});

describe("verified / unknown / bad", () => {
  const dat = parseDat(fixture("redump-sample.dat"));
  const dats = [{ name: "Sony - PlayStation", dat }];
  it("labels a matching hash verified", () => {
    const r = verifyAgainstDats(dats, [{ sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]);
    expect(r.label).toBe("verified");
    expect(r.gameName).toBe("Steel Harbor (USA)");
  });
  it("labels an unknown hash unknown", () => {
    expect(verifyAgainstDats(dats, [{ sha1: "ffffffffffffffffffffffffffffffffffffffff" }]).label).toBe("unknown");
    expect(verifyAgainstDats([], [{ sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]).label).toBe("unknown");
  });
  it("maps DAT statuses", () => {
    expect(verifyLabel("ok")).toBe("verified");
    expect(verifyLabel("mismatch")).toBe("bad");
    expect(verifyLabel("not-in-dat")).toBe("unknown");
    expect(verifyLabel(undefined)).toBe("unknown");
  });
});

describe("Steam shortcut launch options", () => {
  it("round-trips the game id and emulator", () => {
    const o = spindleLaunchOptions("g-1", "pcsx2");
    expect(parseLaunchGameArgs(["C:\\Spindle.exe", ...o.split(" ")])).toEqual({ gameId: "g-1", emulatorId: "pcsx2" });
    expect(parseLaunchGameArgs(["C:\\Spindle.exe"])).toBeUndefined();
  });
});
