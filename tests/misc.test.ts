import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, parseDuration } from "../shared/duration";
import { prettyDiscName, safeFileName, uniqueName } from "../shared/naming";

describe("durations", () => {
  it("parses MakeMKV and HandBrake formats", () => {
    expect(parseDuration("1:52:36")).toBe(6756);
    expect(parseDuration("52:36")).toBe(3156);
    expect(parseDuration("01h02m03s")).toBe(3723);
    expect(parseDuration("90")).toBe(90);
    expect(parseDuration("garbage")).toBe(0);
    expect(parseDuration(undefined)).toBe(0);
  });
  it("formats", () => {
    expect(formatDuration(6756)).toBe("1:52:36");
    expect(formatBytes(6_912_000_000)).toBe("6.44 GB");
    expect(formatBytes(0)).toBe("");
  });
});

describe("naming", () => {
  it("tidies disc volume names", () => {
    expect(prettyDiscName("THE_LAST_LIGHTHOUSE")).toBe("The Last Lighthouse");
    expect(prettyDiscName("STEEL_HARBOR_WS_DISC1")).toBe("Steel Harbor");
    expect(prettyDiscName("")).toBe("Movie");
  });
  it("makes safe Windows file names", () => {
    expect(safeFileName('Who? "Me": a/b')).toBe("Who Me a b");
    expect(safeFileName("CON")).toBe("CON_");
    expect(safeFileName("...")).toBe("Movie");
  });
  it("avoids overwriting", () => {
    const have = new Set(["Film.mkv", "Film (2).mkv"]);
    expect(uniqueName("Film", ".mkv", (n) => have.has(n))).toBe("Film (3).mkv");
    expect(uniqueName("New", ".mkv", (n) => have.has(n))).toBe("New.mkv");
  });
});
