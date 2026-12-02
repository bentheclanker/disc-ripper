/** Lists finished movies (MKV / MP4) in Spindle's output folders for the Library tab. */
import * as fs from "node:fs";
import * as path from "node:path";
import { asDataUrl } from "./media";

export interface LibraryMovie {
  path: string;
  file: string;
  title: string;
  year?: number;
  sizeBytes: number;
  modified: number;
  poster?: string;
  upscaled?: boolean;
}

const VIDEO = /\.(mkv|mp4|m4v)$/i;

export function titleFromName(name: string): { title: string; year?: number } {
  const stem = name.replace(/\.[^.]+$/, "").replace(/\s*\(AI [^)]+\)\s*$/i, "");
  const m = /^(.*?)\s*\((\d{4})\)\s*$/.exec(stem);
  if (m) return { title: m[1].trim(), year: parseInt(m[2], 10) };
  return { title: stem.replace(/[._]+/g, " ").trim() };
}

export function scanLibrary(dirs: string[], maxDepth = 2, withPosters = true): LibraryMovie[] {
  const out: LibraryMovie[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = path.join(dir, n);
      let st: fs.Stats;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (depth < maxDepth && !n.startsWith(".") && !/^(Games|spindle-ai-)/i.test(n)) walk(p, depth + 1);
        continue;
      }
      if (!VIDEO.test(n) || seen.has(p) || st.size < 1024) continue;
      seen.add(p);
      const t = titleFromName(n);
      let poster: string | undefined;
      if (withPosters) {
        const stem = p.replace(/\.[^.]+$/, "");
        for (const c of [path.join(dir, "poster.jpg"), `${stem}.jpg`, `${stem}-poster.jpg`, path.join(dir, "folder.jpg")]) {
          if (fs.existsSync(c)) { poster = asDataUrl(c) ?? undefined; break; }
        }
      }
      out.push({ path: p, file: n, ...t, sizeBytes: st.size, modified: st.mtimeMs, poster, upscaled: /\(AI [^)]+\)/i.test(n) });
    }
  };
  for (const d of dirs) if (d) walk(d, 0);
  return out.sort((a, b) => b.modified - a.modified);
}
