import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decideSync } from "../shared/savesync";
import { SaveSync } from "../electron/saveSync";

describe("decideSync", () => {
  it("covers the cases", () => {
    expect(decideSync("a", "a", "a").action).toBe("none");
    expect(decideSync("a", "a", undefined).action).toBe("adopt");
    expect(decideSync("a", undefined, undefined).action).toBe("push");
    expect(decideSync(undefined, "b", undefined).action).toBe("pull");
    expect(decideSync("b", "a", "a").action).toBe("push");
    expect(decideSync("a", "b", "a").action).toBe("pull");
    expect(decideSync("b", "c", "a").action).toBe("conflict");
    expect(decideSync("b", "c", undefined).action).toBe("conflict");
  });
});

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), "spindle-sync-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("SaveSync between two PCs", () => {
  it("pushes, pulls, detects a conflict and resolves it without losing either side", async () => {
    const cloud = mk();
    const pcA = mk(), pcB = mk();
    const savesA = path.join(pcA, "memcards"), savesB = path.join(pcB, "memcards");
    fs.mkdirSync(savesA); fs.mkdirSync(savesB);
    const A = new SaveSync(pcA), B = new SaveSync(pcB);
    const rootsA = [{ emulator: "duckstation" as const, kind: "save" as const, dir: savesA }];
    const rootsB = [{ emulator: "duckstation" as const, kind: "save" as const, dir: savesB }];

    fs.writeFileSync(path.join(savesA, "card1.mcd"), "v1");
    let r = await A.scan(cloud, rootsA, { id: "a", name: "PC A" });
    expect(r.pushed).toBe(1);
    r = await B.scan(cloud, rootsB, { id: "b", name: "PC B" });
    expect(r.pulled).toBe(1);
    expect(fs.readFileSync(path.join(savesB, "card1.mcd"), "utf8")).toBe("v1");

    await sleep(1100);
    fs.writeFileSync(path.join(savesA, "card1.mcd"), "v2 from A");
    r = await A.scan(cloud, rootsA, { id: "a", name: "PC A" });
    expect(r.pushed).toBe(1);
    r = await B.scan(cloud, rootsB, { id: "b", name: "PC B" });
    expect(r.pulled).toBe(1);
    expect(fs.readFileSync(path.join(savesB, "card1.mcd"), "utf8")).toBe("v2 from A");

    // Both change before syncing.
    await sleep(1100);
    fs.writeFileSync(path.join(savesA, "card1.mcd"), "v3 from A");
    fs.writeFileSync(path.join(savesB, "card1.mcd"), "v3 from B");
    await A.scan(cloud, rootsA, { id: "a", name: "PC A" });
    r = await B.scan(cloud, rootsB, { id: "b", name: "PC B" });
    expect(r.conflicts).toHaveLength(1);
    expect(fs.readFileSync(path.join(savesB, "card1.mcd"), "utf8")).toBe("v3 from B");
    const key = r.conflicts[0].key;
    const versions = A.versions(cloud, key).map((v) => fs.readFileSync(path.join(cloud, v.file), "utf8"));
    expect(versions).toContain("v3 from A");
    expect(versions).toContain("v3 from B");

    // B chooses the other PC's version.
    await B.resolve(cloud, rootsB, { id: "b", name: "PC B" }, key, "remote");
    const man = A.manifest(cloud);
    console.log("VERSIONS", Object.values(man.files)[0].versions.map((v) => [v.device, v.addedAt, fs.readFileSync(path.join(cloud, v.file), "utf8")]));
    console.log("B local", fs.readFileSync(path.join(savesB, "card1.mcd"), "utf8"));
    expect(fs.readFileSync(path.join(savesB, "card1.mcd"), "utf8")).toBe("v3 from A");
    r = await B.scan(cloud, rootsB, { id: "b", name: "PC B" });
    expect(r.conflicts).toHaveLength(0);
    r = await A.scan(cloud, rootsA, { id: "a", name: "PC A" });
    expect(r.conflicts).toHaveLength(0);
    expect(fs.readFileSync(path.join(savesA, "card1.mcd"), "utf8")).toBe("v3 from A");
  });
});
