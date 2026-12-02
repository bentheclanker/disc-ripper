/**
 * spindle-media:// — streams a local file to a <video> element with HTTP Range
 * support, for RTX VSR mode. Only files the user opened are served, by token.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";

export const MEDIA_SCHEME = "spindle-media";
const tokens = new Map<string, string>();

export function mediaUrlFor(file: string): string {
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  tokens.set(token, path.resolve(file));
  return `${MEDIA_SCHEME}://media/${token}`;
}

const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mkv": "video/x-matroska", ".webm": "video/webm", ".mov": "video/quicktime" };

export function parseRange(h: string | null, size: number): { start: number; end: number } | null {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m) return null;
  let start: number;
  let end: number;
  if (m[1] === "" && m[2] !== "") {
    const n = parseInt(m[2], 10);
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = parseInt(m[1] || "0", 10);
    end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

export async function handleMediaRequest(req: Request): Promise<Response> {
  const u = new URL(req.url);
  const token = u.pathname.replace(/^\//, "");
  const file = tokens.get(token);
  if (!file) return new Response("Not found", { status: 404 });
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = parseRange(req.headers.get("range"), size);
  if (req.headers.get("range") && !range) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as unknown as ReadableStream;
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}
