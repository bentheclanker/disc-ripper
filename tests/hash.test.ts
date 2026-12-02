import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32Hex, hashFile } from "../shared/hash";

describe("hashing", () => {
  it("matches Node's CRC32, MD5 and SHA-1 for a small file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-hash-"));
    const file = path.join(dir, "a.bin");
    const buf = Buffer.from("Steel Harbor track 1");
    fs.writeFileSync(file, buf);
    const h = await hashFile(file);
    expect(h.size).toBe(buf.length);
    expect(h.crc).toBe(crc32Hex(buf));
    expect(h.crc).toBe((crc32(buf) >>> 0).toString(16).padStart(8, "0"));
    expect(h.md5).toBe(createHash("md5").update(buf).digest("hex"));
    expect(h.sha1).toBe(createHash("sha1").update(buf).digest("hex"));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
