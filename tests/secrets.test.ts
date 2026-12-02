import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { SecretStore, testSafeStorage } from "../electron/secrets";

describe("secret store", () => {
  it("round-trips a key and never writes the plain value to disk", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-sec-"));
    const file = path.join(dir, "secrets.json");
    const store = new SecretStore(file, testSafeStorage());
    expect(store.available).toBe(true);
    expect(store.set("tmdb", "  abc123  ").ok).toBe(true);
    expect(store.get("tmdb")).toBe("abc123");
    expect(store.has("tmdb")).toBe(true);
    const disk = fs.readFileSync(file, "utf8");
    expect(disk).not.toMatch(/abc123/);
    const again = new SecretStore(file, testSafeStorage());
    expect(again.get("tmdb")).toBe("abc123");
    store.set("tmdb", "");
    expect(store.has("tmdb")).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses to persist when encryption is unavailable", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-sec-"));
    const store = new SecretStore(path.join(dir, "secrets.json"), {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from("x"),
      decryptString: () => "x",
    });
    const r = store.set("tmdb", "abc");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/encrypt/i);
    expect(fs.existsSync(path.join(dir, "secrets.json"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
