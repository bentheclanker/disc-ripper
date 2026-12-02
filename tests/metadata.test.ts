import { describe, expect, it } from "vitest";
import { fixture } from "./util";
import { parseTmdbMovie, parseTmdbSearch, pickBestHit, queryFromName, runtimeMatch, withRuntimeMatch } from "../shared/movieMeta";
import { movieDestination, plexFolderName, safeFileName } from "../shared/naming";
import * as path from "node:path";

describe("query from a disc label or file name", () => {
  it("cleans a volume label", () => {
    expect(queryFromName("THE_LAST_LIGHTHOUSE")).toEqual({ query: "THE LAST LIGHTHOUSE" });
  });
  it("strips a year and release tags from a file name", () => {
    expect(queryFromName("The.Last.Lighthouse.2004.1080p.BluRay.x264.mkv")).toEqual({ query: "The Last Lighthouse", year: 2004 });
    expect(queryFromName("The Last Lighthouse (2004).mkv")).toEqual({ query: "The Last Lighthouse", year: 2004 });
  });
  it("uses only the base name of a path", () => {
    expect(queryFromName("C:\\\\Users\\\\Ben\\\\Videos\\\\Steel Harbor (2001).mkv").query).toBe("Steel Harbor");
  });
  it("handles empty input", () => {
    expect(queryFromName(undefined)).toEqual({ query: "" });
  });
});

describe("TMDb parsing", () => {
  const hits = parseTmdbSearch(JSON.parse(fixture("tmdb-search.json")));
  it("reads search hits with year and poster URL", () => {
    expect(hits).toHaveLength(3);
    expect(hits[0]).toMatchObject({ id: 424, title: "The Last Lighthouse", year: 2004, posterPath: "/lighthouse.jpg" });
    expect(hits[0].posterUrl).toBe("https://image.tmdb.org/t/p/w500/lighthouse.jpg");
    expect(hits[2].posterUrl).toBeUndefined();
  });
  it("returns nothing for a malformed payload", () => {
    expect(parseTmdbSearch(null)).toEqual([]);
    expect(parseTmdbSearch({})).toEqual([]);
  });
  it("reads a movie's runtime and overview", () => {
    const m = parseTmdbMovie(JSON.parse(fixture("tmdb-movie.json")))!;
    expect(m).toMatchObject({ id: 424, title: "The Last Lighthouse", year: 2004, runtimeMin: 113 });
    expect(m.overview).toMatch(/keeper/);
  });
  it("picks the hit with the matching year over a same-named older film", () => {
    const best = pickBestHit(hits, { year: 2004, durationSec: 113 * 60 });
    expect(best?.id).toBe(424);
  });
  it("can be steered by year to the 1991 film", () => {
    expect(pickBestHit(hits, { year: 1991 })?.id).toBe(425);
  });
});

describe("runtime match", () => {
  it("is yes within two minutes, close within eight, otherwise no", () => {
    expect(runtimeMatch(113 * 60, 113)).toBe("yes");
    expect(runtimeMatch(113 * 60 + 90, 113)).toBe("yes");
    expect(runtimeMatch(113 * 60 + 5 * 60, 113)).toBe("close");
    expect(runtimeMatch(90 * 60, 113)).toBe("no");
    expect(runtimeMatch(undefined, 113)).toBe("unknown");
  });
  it("attaches the flag to a hit", () => {
    expect(withRuntimeMatch({ id: 1, title: "X", runtimeMin: 100 }, 100 * 60).runtimeMatch).toBe("yes");
  });
});

describe("Plex/Jellyfin naming", () => {
  it("builds Title (Year)", () => {
    expect(plexFolderName("The Last Lighthouse", 2004)).toBe("The Last Lighthouse (2004)");
    expect(plexFolderName("Steel Harbor")).toBe("Steel Harbor");
    expect(plexFolderName('Who? "Me": a/b', 1999)).toBe("Who Me a b (1999)");
  });
  it("lays out a folder and never overwrites an existing MKV", () => {
    const have = new Set<string>();
    const first = movieDestination("/Videos", "The Last Lighthouse", 2004, (p) => have.has(p), path.posix.join);
    expect(first).toEqual({
      folder: "/Videos/The Last Lighthouse (2004)",
      mkvPath: "/Videos/The Last Lighthouse (2004)/The Last Lighthouse (2004).mkv",
      posterPath: "/Videos/The Last Lighthouse (2004)/poster.jpg",
      displayName: "The Last Lighthouse (2004)",
    });
    have.add(first.mkvPath);
    const second = movieDestination("/Videos", "The Last Lighthouse", 2004, (p) => have.has(p), path.posix.join);
    expect(second.folder).toBe("/Videos/The Last Lighthouse (2004) (2)");
    expect(second.mkvPath).toBe("/Videos/The Last Lighthouse (2004) (2)/The Last Lighthouse (2004).mkv");
  });
  it("keeps unsafe characters out of the folder name", () => {
    expect(safeFileName("Con")).toBe("Con_"); // Windows reserved names are case-insensitive
    expect(plexFolderName("CON", 1999)).toBe("CON_ (1999)");
  });
});
