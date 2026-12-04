import { describe, expect, it } from "vitest";
import { applyProfileToPlan, layeredUpscale, profileSettings, setIniKeys } from "../shared/gameProfile";
import type { EmuUpscalePlan } from "../shared/emuUpscale";
import { ssErrorText, ssSearchUrl, parseSsSearch } from "../shared/screenscraper";
import { parseRaProfile, raProfileUrl } from "../shared/retroachievements";

describe("per-game profiles", () => {
  it("layers the profile over the per-emulator upscaling choice", () => {
    expect(layeredUpscale({ mode: "auto" }, undefined)).toEqual({ mode: "auto" });
    expect(layeredUpscale({ mode: "auto" }, { scale: 4 })).toMatchObject({ mode: "custom", scale: 4 });
    expect(layeredUpscale({ mode: "custom", scale: 2 }, {})).toMatchObject({ mode: "custom", scale: 2 });
  });
  it("maps widescreen, controller and RetroAchievements per emulator", () => {
    const d = profileSettings("duckstation", { widescreen: "16:9", controller: "DigitalController" }, { enabled: true, hardcore: true });
    expect(d.kv).toEqual(expect.arrayContaining([
      { section: "Display", key: "AspectRatio", value: "16:9" },
      { section: "Pad1", key: "Type", value: "DigitalController" },
      { section: "Cheevos", key: "Enabled", value: "true" },
      { section: "Cheevos", key: "ChallengeMode", value: "true" },
    ]));
    const p = profileSettings("pcsx2", { achievements: "softcore" }, { enabled: true, hardcore: true });
    expect(p.kv).toEqual(expect.arrayContaining([{ section: "Achievements", key: "ChallengeMode", value: "false" }]));
    const dol = profileSettings("dolphin", { widescreen: "4:3" }, { enabled: true, hardcore: false });
    expect(dol.cli).toEqual(["-C", "GFX.Settings.AspectRatio=2"]);
    expect(dol.notes.join(" ")).toMatch(/Dolphin/);
  });
  it("writes INI keys without losing other settings", () => {
    const src = "[Main]\r\nFoo = 1\r\n\r\n[Cheevos]\r\nEnabled = false\r\nUsername = me\r\n";
    const out = setIniKeys(src, [{ section: "Cheevos", key: "Enabled", value: "true" }, { section: "Cheevos", key: "ChallengeMode", value: "true" }, { section: "Display", key: "AspectRatio", value: "16:9" }]);
    expect(out).toContain("Foo = 1");
    expect(out).toContain("Username = me");
    expect(out).toMatch(/\[Cheevos\]\nEnabled = true\n/);
    expect(out).toContain("ChallengeMode = true");
    expect(out).toMatch(/\[Display\]\nAspectRatio = 16:9/);
    expect(out.match(/\[Cheevos\]/g)).toHaveLength(1);
  });
  it("adds PCSX2 profile settings to its -gamecfg file", () => {
    const plan = { emulator: "pcsx2", args: [], notes: [], method: "off" } as unknown as EmuUpscalePlan;
    const next = applyProfileToPlan(plan, profileSettings("pcsx2", { widescreen: "16:9" }));
    expect(next.args).toContain("-gamecfg");
    expect(next.tempConfig?.content).toMatch(/\[EmuCore\/GS\]\nAspectRatio = 16:9/);
  });
});

describe("ScreenScraper and RetroAchievements", () => {
  it("builds the ScreenScraper search URL with credentials and system", () => {
    const u = new URL(ssSearchUrl({ devId: "d", devPassword: "p", user: "u", password: "s" }, "Steel Harbor", "ps1"));
    expect(u.pathname).toMatch(/jeuRecherche\.php$/);
    expect(u.searchParams.get("recherche")).toBe("Steel Harbor");
    expect(u.searchParams.get("systemeid")).toBe("57");
    expect(u.searchParams.get("ssid")).toBe("u");
  });
  it("explains ScreenScraper errors", () => {
    expect(ssErrorText(403, "")).toMatch(/developer/);
    expect(ssErrorText(429, "")).toMatch(/limit/);
  });
  it("parses ScreenScraper results", () => {
    const hits = parseSsSearch({ response: { jeux: [{ id: "12", noms: [{ region: "us", text: "Steel Harbor" }], dates: [{ region: "us", text: "1999-04-01" }], medias: [{ type: "box-2D", url: "https://example.invalid/c.png" }] }] } });
    expect(hits[0]).toMatchObject({ title: "Steel Harbor" });
  });
  it("parses the RetroAchievements profile", () => {
    expect(parseRaProfile({ User: "ben", TotalPoints: 120, TotalSoftcorePoints: 30 })).toMatchObject({ user: "ben", points: 120, softcorePoints: 30 });
    expect(parseRaProfile({})).toBeUndefined();
    expect(raProfileUrl("a b", "k")).toContain("u=a%20b");
  });
});
