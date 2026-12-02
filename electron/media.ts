import * as fs from "node:fs";
import * as path from "node:path";
import { parseIgdbGames, type GameHit } from "../shared/gameMeta";
import { withRuntimeMatch, type MovieDetails, type MovieHit } from "../shared/movieMeta";
import { loadMovie, searchMovies } from "../shared/tmdb";

export async function downloadFile(url: string, dest: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Couldn't download that image (${res.status}).`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

export function asDataUrl(file: string): string | null {
  try {
    const buf = fs.readFileSync(file);
    const ext = path.extname(file).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function tmdbSearch(apiKey: string, query: string, year?: number, durationSec?: number, fetchImpl?: typeof fetch): Promise<MovieHit[]> {
  return searchMovies(apiKey, query, { year, durationSec, fetchImpl });
}

export async function tmdbLoad(apiKey: string, id: number, durationSec?: number, fetchImpl?: typeof fetch): Promise<MovieDetails | null> {
  const m = await loadMovie(apiKey, id, { fetchImpl });
  return m ? withRuntimeMatch(m, durationSec) : null;
}

export async function igdbSearch(clientId: string, clientSecret: string, query: string, fetchImpl: typeof fetch = fetch): Promise<GameHit[]> {
  const tokenUrl = `https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&grant_type=client_credentials`;
  const tokRes = await fetchImpl(tokenUrl, { method: "POST" });
  if (!tokRes.ok) throw new Error(`IGDB/Twitch login failed (${tokRes.status}). Check the client ID and secret.`);
  const tok = (await tokRes.json()) as { access_token?: string };
  if (!tok.access_token) throw new Error("IGDB/Twitch login did not return a token.");
  const body = `search "${query.replace(/"/g, "")}"; fields name,summary,first_release_date,cover.url; limit 20;`;
  const res = await fetchImpl("https://api.igdb.com/v4/games", {
    method: "POST",
    headers: { "Client-ID": clientId, Authorization: `Bearer ${tok.access_token}`, Accept: "application/json" },
    body,
  });
  if (!res.ok) throw new Error(`IGDB search failed (${res.status}).`);
  return parseIgdbGames(await res.json());
}
