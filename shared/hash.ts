import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { crc32 } from "node:zlib";
import type { FileHash } from "./dat";

/** Stream a file and return CRC32, MD5, SHA-1 and size. */
export async function hashFile(file: string, opts?: { onProgress?: (bytes: number) => void; isCancelled?: () => boolean }): Promise<FileHash> {
  const md5 = createHash("md5");
  const sha1 = createHash("sha1");
  let crc = 0;
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    const buf = chunk as Buffer;
    md5.update(buf);
    sha1.update(buf);
    crc = crc32(buf, crc) >>> 0;
    size += buf.length;
    opts?.onProgress?.(size);
    if (opts?.isCancelled?.()) throw new Error("cancelled");
  }
  return {
    name: basename(file),
    size,
    crc: crc.toString(16).padStart(8, "0"),
    md5: md5.digest("hex"),
    sha1: sha1.digest("hex"),
  };
}

/** CRC32 of a complete buffer, as an 8-character lowercase hex string. */
export function crc32Hex(buf: Buffer): string {
  return (crc32(buf) >>> 0).toString(16).padStart(8, "0");
}
