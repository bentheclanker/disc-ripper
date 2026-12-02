import { parseTmdbMovie, parseTmdbSearch, pickBestHit, posterUrl, type MovieDetails, type MovieHit } from "./movieMeta";

export const TMDB_API = "https://api.themoviedb.org/3";
export const TMDB_IMAGE = "https://image.tmdb.org/t/p/w500";

export function tmdbSearchUrl(apiKey: string, query: string, year?: number): string {
  const u = new URL(`${TMDB_API}/search/movie`);
  u.searchParams.set("api_key", apiKey);
  u.searchParams.set("query", query);
  u.searchParams.set("include_adult", "false");
  if (year) u.searchParams.set("year", String(year));
  return u.toString();
}

export function tmdbMovieUrl(apiKey: string, id: number): string {
  const u = new URL(`${TMDB_API}/movie/${id}`);
  u.searchParams.set("api_key", apiKey);
  return u.toString();
}

export async function searchMovies(
  apiKey: string,
  query: string,
  opts: { year?: number; durationSec?: number; fetchImpl?: typeof fetch } = {},
): Promise<MovieHit[]> {
  if (!apiKey.trim() || !query.trim()) return [];
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(tmdbSearchUrl(apiKey, query, opts.year));
  if (!res.ok) throw new Error(`TMDb search failed (${res.status}). Check your API key.`);
  const hits = parseTmdbSearch(await res.json());
  const best = pickBestHit(hits, { year: opts.year, durationSec: opts.durationSec });
  return best ? [best, ...hits.filter((h) => h.id !== best.id)] : hits;
}

export async function loadMovie(
  apiKey: string,
  id: number,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<MovieDetails | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(tmdbMovieUrl(apiKey, id));
  if (!res.ok) throw new Error(`TMDb could not load that title (${res.status}).`);
  return parseTmdbMovie(await res.json());
}

export { posterUrl };
