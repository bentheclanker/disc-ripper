/** Parse a disc label or file name into a TMDb-friendly title and optional year. */
const NOISE = /\b(disc\s*\d+|disk\s*\d+|d\d+|cd\s*\d+|dvd|bluray|blu-ray|bdrip|dvdrip|webrip|web-dl|hdtv|1080p|720p|2160p|4k|hdr10|hdr|x264|x265|h264|h265|hevc|avc|remux|proper|repack|extended|unrated|directors?\.?\s*cut|pal|ntsc|r[1-8]|ws|fs|multi|subs?)\b/gi;
const YEAR = /(?:\(|\[|\b)((?:19|20)\d{2})(?:\)|\]|\b)/;

export interface TitleQuery {
  query: string;
  year?: number;
}

export function queryFromName(raw: string | undefined): TitleQuery {
  if (!raw) return { query: "" };
  let s = raw.replace(/\\/g, "/");
  s = s.split("/").pop() || s;
  s = s.replace(/\.(mkv|mp4|avi|iso|img|m2ts|ts)$/i, "");
  const yearMatch = YEAR.exec(s);
  const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
  s = s.replace(YEAR, " ");
  s = s.replace(/[._]+/g, " ").replace(NOISE, " ").replace(/[()[\]{}]/g, " ").replace(/\s+/g, " ").trim();
  return { query: s, year };
}

export interface MovieHit {
  id: number;
  title: string;
  year?: number;
  overview?: string;
  posterPath?: string;
  /** Full URL when the image base is known. */
  posterUrl?: string;
  runtimeMin?: number;
  popularity?: number;
}

export interface MovieDetails extends MovieHit {
  runtimeMatch?: "yes" | "close" | "no" | "unknown";
  imdbId?: string;
}

const IMG_BASE = "https://image.tmdb.org/t/p/w500";

export function posterUrl(posterPath: string | undefined, base = IMG_BASE): string | undefined {
  if (!posterPath) return undefined;
  if (/^https?:\/\//i.test(posterPath)) return posterPath;
  return `${base}${posterPath.startsWith("/") ? "" : "/"}${posterPath}`;
}

/** Parse TMDb `/search/movie` JSON into hits. */
export function parseTmdbSearch(json: unknown): MovieHit[] {
  const root = json as { results?: unknown };
  if (!root || !Array.isArray(root.results)) return [];
  const hits: MovieHit[] = [];
  for (const r of root.results) {
    const row = r as Record<string, unknown>;
    const id = Number(row.id);
    const title = String(row.title || row.original_title || "").trim();
    if (!id || !title) continue;
    const date = String(row.release_date || "");
    const year = /^(\d{4})/.exec(date) ? parseInt(date.slice(0, 4), 10) : undefined;
    hits.push({
      id,
      title,
      year,
      overview: typeof row.overview === "string" ? row.overview : undefined,
      posterPath: typeof row.poster_path === "string" ? row.poster_path : undefined,
      posterUrl: posterUrl(typeof row.poster_path === "string" ? row.poster_path : undefined),
      popularity: typeof row.popularity === "number" ? row.popularity : undefined,
    });
  }
  return hits;
}

/** Parse TMDb `/movie/{id}` JSON. */
export function parseTmdbMovie(json: unknown): MovieDetails | null {
  const row = json as Record<string, unknown> | null;
  if (!row || typeof row !== "object") return null;
  const id = Number(row.id);
  const title = String(row.title || row.original_title || "").trim();
  if (!id || !title) return null;
  const date = String(row.release_date || "");
  const year = /^(\d{4})/.exec(date) ? parseInt(date.slice(0, 4), 10) : undefined;
  const runtimeMin = typeof row.runtime === "number" && row.runtime > 0 ? row.runtime : undefined;
  const posterPath = typeof row.poster_path === "string" ? row.poster_path : undefined;
  return {
    id,
    title,
    year,
    overview: typeof row.overview === "string" ? row.overview : undefined,
    posterPath,
    posterUrl: posterUrl(posterPath),
    runtimeMin,
    imdbId: typeof row.imdb_id === "string" && row.imdb_id ? row.imdb_id : undefined,
  };
}

export function runtimeMatch(sourceSec: number | undefined, runtimeMin: number | undefined): MovieDetails["runtimeMatch"] {
  if (!sourceSec || sourceSec < 60 || !runtimeMin) return "unknown";
  const srcMin = sourceSec / 60;
  const diff = Math.abs(srcMin - runtimeMin);
  if (diff <= 2) return "yes";
  if (diff <= 8) return "close";
  return "no";
}

export function withRuntimeMatch(hit: MovieHit, sourceSec?: number): MovieDetails {
  return { ...hit, runtimeMatch: runtimeMatch(sourceSec, hit.runtimeMin) };
}

/**
 * Pick the best TMDb hit for a query. Prefer a matching year, then a runtime
 * close to the source, then popularity / first result.
 */
export function pickBestHit(hits: MovieHit[], opts: { year?: number; durationSec?: number } = {}): MovieHit | null {
  if (!hits.length) return null;
  const scored = hits.map((h, i) => {
    let score = (h.popularity || 0) / 100 - i * 0.1;
    if (opts.year && h.year) {
      if (h.year === opts.year) score += 20;
      else if (Math.abs(h.year - opts.year) === 1) score += 4;
      else score -= 6;
    }
    const rt = runtimeMatch(opts.durationSec, h.runtimeMin);
    if (rt === "yes") score += 8;
    else if (rt === "close") score += 2;
    else if (rt === "no") score -= 4;
    return { h, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].h;
}
