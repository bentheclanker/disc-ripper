import { describe, expect, it } from "vitest";
import { fixture } from "./util";
import { loadMovie, searchMovies, tmdbMovieUrl, tmdbSearchUrl } from "../shared/tmdb";
import { parseIgdbGames, parseScreenScraper } from "../shared/gameMeta";

describe("TMDb client", () => {
  it("does not put the key in a way that drops the query", () => {
    const u = tmdbSearchUrl("SECRET", "The Last Lighthouse", 2004);
    expect(u).toContain("query=The+Last+Lighthouse");
    expect(u).toContain("year=2004");
    expect(u).toContain("api_key=SECRET");
    expect(tmdbMovieUrl("SECRET", 424)).toMatch(/\/movie\/424\?/);
  });
  it("searches with a mocked fetch and ranks the year match first", async () => {
    const body = fixture("tmdb-search.json");
    const hits = await searchMovies("k", "The Last Lighthouse", {
      year: 2004,
      fetchImpl: async (url) => {
        expect(String(url)).toContain("api_key=k");
        return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    expect(hits[0].id).toBe(424);
    expect(hits).toHaveLength(3);
  });
  it("loads a title and surfaces HTTP errors", async () => {
    const m = await loadMovie("k", 424, {
      fetchImpl: async () => new Response(fixture("tmdb-movie.json"), { status: 200 }),
    });
    expect(m?.title).toBe("The Last Lighthouse");
    await expect(loadMovie("k", 1, { fetchImpl: async () => new Response("no", { status: 401 }) })).rejects.toThrow(/API key|401|TMDb/i);
  });
});

describe("IGDB and ScreenScraper parsing", () => {
  it("reads an IGDB game with a cover URL", () => {
    const hits = parseIgdbGames([
      { id: 99, name: "Steel Harbor", summary: "A city on the edge.", first_release_date: 1009843200, cover: { url: "//images.igdb.com/igdb/image/upload/t_thumb/abc.jpg" } },
    ]);
    expect(hits[0]).toMatchObject({ id: "99", title: "Steel Harbor", year: 2002, source: "igdb" });
    expect(hits[0].posterUrl).toBe("https://images.igdb.com/igdb/image/upload/t_cover_big/abc.jpg");
  });
  it("reads a ScreenScraper jeu list", () => {
    const hits = parseScreenScraper({
      response: {
        jeux: [
          { id: "1", noms: [{ text: "Steel Harbor", region: "us" }], dates: [{ text: "2001-09-01" }], medias: [{ type: "box-2D", url: "https://example.com/box.jpg" }] },
        ],
      },
    });
    expect(hits[0]).toMatchObject({ title: "Steel Harbor", year: 2001, posterUrl: "https://example.com/box.jpg", source: "screenscraper" });
  });
});
