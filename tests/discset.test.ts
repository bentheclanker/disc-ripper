import { describe, expect, it } from "vitest";
import { findDiscSets, m3uContent, parseDiscName, relativeFor } from "../shared/discset";
describe("disc names", () => {
  it("parses markers", () => {
    expect(parseDiscName("Final Fantasy VII (USA) (Disc 2)")).toMatchObject({ base: "final fantasy vii", disc: 2 });
    expect(parseDiscName("Shenmue (Disc 3 of 4).chd")).toMatchObject({ disc: 3, total: 4, display: "Shenmue" });
    expect(parseDiscName("Game Disk 1")).toMatchObject({ disc: 1 });
    expect(parseDiscName("Alone")).toMatchObject({ disc: undefined });
  });
  it("groups and makes m3u", () => {
    const sets = findDiscSets([
      { id: "b", platform: "ps1", title: "Saga (Disc 2)", path: "D:\\Games\\Saga\\Saga (Disc 2).chd" },
      { id: "a", platform: "ps1", title: "Saga (Disc 1)", path: "D:\\Games\\Saga\\Saga (Disc 1).chd" },
      { id: "c", platform: "ps2", title: "Saga (Disc 1)", path: "x" },
      { id: "d", platform: "ps1", title: "Solo", path: "y" },
    ]);
    expect(sets).toHaveLength(1);
    expect(sets[0].discs.map((d) => d.id)).toEqual(["a", "b"]);
    expect(m3uContent(sets[0], "D:\\Games")).toBe("Saga\\Saga (Disc 1).chd\nSaga\\Saga (Disc 2).chd\n");
    expect(relativeFor("/games/sets", "/games/ps1/a.chd")).toBe("../ps1/a.chd");
  });
});
