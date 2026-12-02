import { describe, expect, it } from "vitest";
import { matchHashes, matchSet, parseDat } from "../shared/dat";
import { fixture } from "./util";

describe("Redump DAT parsing", () => {
  const dat = parseDat(fixture("redump-sample.dat"));
  it("reads the header and both games", () => {
    expect(dat.name).toBe("Sony - PlayStation");
    expect(dat.version).toBe("2024-01-01");
    expect(dat.games).toHaveLength(2);
    expect(dat.games[0].name).toBe("Steel Harbor (USA)");
    expect(dat.games[0].roms).toHaveLength(2);
    expect(dat.games[0].roms[0]).toMatchObject({ crc: "aabbccdd", size: 2352, sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
  });
});

describe("hash matching", () => {
  const dat = parseDat(fixture("redump-sample.dat"));
  it("matches by SHA-1 first", () => {
    const m = matchHashes(dat, { sha1: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", crc: "00000000" });
    expect(m.status).toBe("ok");
    expect(m.matchedBy).toBe("sha1");
    expect(m.game?.name).toBe("Steel Harbor (USA)");
  });
  it("falls back to MD5 and CRC32", () => {
    expect(matchHashes(dat, { md5: "cccccccccccccccccccccccccccccccc" }).matchedBy).toBe("md5");
    expect(matchHashes(dat, { crc: "11223344" }).matchedBy).toBe("crc");
  });
  it("reports not-in-dat and incomplete", () => {
    expect(matchHashes(dat, { sha1: "ffffffffffffffffffffffffffffffffffffffff" }).status).toBe("not-in-dat");
    expect(matchHashes(dat, {}).status).toBe("incomplete");
  });
  it("matches a complete two-track set", () => {
    const m = matchSet(dat, [
      { sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
      { sha1: "dddddddddddddddddddddddddddddddddddddddd" },
    ]);
    expect(m.status).toBe("ok");
    expect(m.summary).toMatch(/2 tracks match Steel Harbor/);
  });
  it("flags a partial set", () => {
    const m = matchSet(dat, [
      { sha1: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
      { sha1: "ffffffffffffffffffffffffffffffffffffffff" },
    ]);
    expect(m.status).toBe("mismatch");
  });
});
