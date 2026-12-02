import * as fs from "node:fs";
import * as path from "node:path";

export function isWindowsDriveLetter(p: string): boolean {
  return /^[A-Za-z]:\\?$/.test(p.trim());
}

/** `E:` or `E:\` → `\\.\E:` for raw/volume reads on Windows. */
export function windowsDevicePath(p: string): string {
  const m = /^([A-Za-z]):/.exec(p.trim());
  if (!m) return p;
  return `\\\\.\\${m[1].toUpperCase()}:`;
}

export async function copyWithProgress(
  src: string,
  dest: string,
  opts: { onProgress?: (bytes: number, total: number) => void; isCancelled?: () => boolean; chunk?: number } = {},
): Promise<{ bytes: number }> {
  const total = fs.statSync(src).size;
  const chunk = opts.chunk ?? 1024 * 1024;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const rs = fs.createReadStream(src, { highWaterMark: chunk });
  const ws = fs.createWriteStream(dest);
  let bytes = 0;
  try {
    for await (const chunk of rs) {
      if (opts.isCancelled?.()) {
        ws.destroy();
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        throw new Error("cancelled");
      }
      if (!ws.write(chunk)) await new Promise<void>((resolve) => ws.once("drain", resolve));
      bytes += (chunk as Buffer).length;
      opts.onProgress?.(bytes, total);
    }
    await new Promise<void>((resolve, reject) => {
      ws.end(() => resolve());
      ws.on("error", reject);
    });
  } catch (err) {
    ws.destroy();
    throw err;
  }
  return { bytes };
}

/** Recursively copy a folder, skipping obviously huge unrelated trees. Used for PS3-style game folders. */
export async function copyDir(src: string, dest: string, opts: { onProgress?: (bytes: number) => void; isCancelled?: () => boolean } = {}): Promise<{ bytes: number }> {
  let bytes = 0;
  const walk = async (from: string, to: string) => {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (opts.isCancelled?.()) throw new Error("cancelled");
      const a = path.join(from, name);
      const b = path.join(to, name);
      const st = fs.statSync(a);
      if (st.isDirectory()) await walk(a, b);
      else {
        fs.copyFileSync(a, b);
        bytes += st.size;
        opts.onProgress?.(bytes);
      }
    }
  };
  await walk(src, dest);
  return { bytes };
}
