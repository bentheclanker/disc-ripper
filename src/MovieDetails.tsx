import { useEffect, useState } from "react";
import type { MovieDetails, MovieHit } from "../shared/movieMeta";
import { queryFromName, runtimeMatch as runtimeFlag, withRuntimeMatch } from "../shared/movieMeta";
import type { SecretStatus } from "../shared/api";
import type { Settings } from "../shared/types";

const api = () => window.spindle;

export interface PickedMovie {
  title: string;
  year?: number;
  overview?: string;
  posterUrl?: string;
  posterFile?: string;
  runtimeMin?: number;
  runtimeMatch?: MovieDetails["runtimeMatch"];
}

export function MovieDetailsPanel({
  enabled,
  seed,
  durationSec,
  disabled,
  secrets,
  onSecrets,
  onToggle,
  onPick,
  picked,
}: {
  enabled: boolean;
  seed: string;
  durationSec?: number;
  disabled?: boolean;
  secrets: SecretStatus | null;
  onSecrets: () => Promise<void>;
  onToggle: (on: boolean) => void;
  onPick: (movie: PickedMovie | null) => void;
  picked: PickedMovie | null;
}) {
  const [query, setQuery] = useState("");
  const [year, setYear] = useState("");
  const [hits, setHits] = useState<MovieHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const hasKey = Boolean(secrets?.keys.tmdb);

  useEffect(() => {
    const q = queryFromName(seed);
    setQuery((cur) => cur || q.query);
    if (q.year) setYear(String(q.year));
  }, [seed]);

  useEffect(() => {
    if (!enabled || !hasKey || !seed || picked) return;
    const q = queryFromName(seed);
    if (!q.query) return;
    let cancelled = false;
    (async () => {
      setBusy(true);
      const r = await api().searchMovies(q.query, q.year, durationSec);
      if (cancelled) return;
      setBusy(false);
      if (r.error) { setError(r.error); return; }
      setHits(r.hits);
      if (r.hits[0]) void choose(r.hits[0]);
    })();
    return () => { cancelled = true; };
    // auto-search once a disc name or file name is known
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, hasKey, seed]);

  async function search(q = query) {
    setBusy(true);
    setError(null);
    const r = await api().searchMovies(q, year ? Number(year) : undefined, durationSec);
    setBusy(false);
    if (r.error) { setError(r.error); setHits([]); return; }
    setHits(r.hits);
    if (r.hits[0] && !picked) void choose(r.hits[0]);
  }

  async function choose(hit: MovieHit) {
    const r = await api().loadMovie(hit.id, durationSec);
    if (r.error) { setError(r.error); return; }
    const movie = r.movie ? withRuntimeMatch(r.movie, durationSec) : { ...hit, runtimeMatch: runtimeFlag(durationSec, hit.runtimeMin) };
    onPick({
      title: movie.title,
      year: movie.year,
      overview: movie.overview,
      posterUrl: movie.posterUrl,
      posterFile: r.posterFile,
      runtimeMin: movie.runtimeMin,
      runtimeMatch: movie.runtimeMatch,
    });
  }

  async function saveKey() {
    const r = await api().setSecret("tmdb", keyDraft);
    if (!r.ok) setError(r.error || "Couldn't save the key.");
    setKeyDraft("");
    await onSecrets();
  }

  return (
    <div className="meta-panel">
      <label className="check">
        <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
        Look up movie details and poster
      </label>
      {!enabled ? (
        <p className="muted small">Off by default. Uses a free TMDb API key you provide. Keys are stored with the operating system’s encryption.</p>
      ) : (
        <>
          {!hasKey && (
            <div className="key-box">
              <p className="muted small">Get a free API key from themoviedb.org (request a Developer key) and paste it here. Spindle never ships a key of its own.</p>
              <div className="row">
                <input type="password" autoComplete="off" placeholder="TMDb API key" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} disabled={disabled} />
                <button className="primary" disabled={!keyDraft.trim() || disabled} onClick={() => void saveKey()}>Save key</button>
                <button type="button" onClick={() => api().openDownload("tmdb")}>Open TMDb…</button>
              </div>
              {secrets && !secrets.available && <p className="warn-text">This computer can’t encrypt stored keys, so Spindle won’t save them.</p>}
            </div>
          )}
          <div className="row">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title" disabled={disabled} />
            <input className="year" value={year} onChange={(e) => setYear(e.target.value)} placeholder="Year" disabled={disabled} />
            <button disabled={disabled || busy || !query.trim()} onClick={() => void search()}>{busy ? "Searching…" : "Search"}</button>
          </div>
          {error && <p className="error-text">{error}</p>}
          {picked && (
            <div className="movie-card">
              <div className={`poster ${picked.posterUrl ? "" : "ph"}`} aria-hidden>
                {picked.posterUrl ? <img src={picked.posterUrl} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; e.currentTarget.parentElement?.classList.add("ph"); }} /> : <span>{picked.title.slice(0, 1)}</span>}
              </div>
              <div>
                <strong>{picked.title}{picked.year ? ` (${picked.year})` : ""}</strong>
                {picked.runtimeMatch && picked.runtimeMatch !== "unknown" && (
                  <span className={`match ${picked.runtimeMatch}`}>{picked.runtimeMatch === "yes" ? "Runtime matches the disc" : picked.runtimeMatch === "close" ? "Runtime is close" : "Runtime doesn’t match"}</span>
                )}
                {picked.overview && <p className="overview">{picked.overview}</p>}
                <p className="muted small">Saved as {picked.title}{picked.year ? ` (${picked.year})` : ""}/{picked.title}{picked.year ? ` (${picked.year})` : ""}.mkv with “poster.jpg” beside it. This HandBrakeCLI cannot embed a title tag or cover in the MKV itself.</p>
                <button className="link" onClick={() => onPick(null)}>Don’t use these details</button>
              </div>
            </div>
          )}
          {hits.length > 1 && (
            <ul className="hit-list">
              {hits.map((h) => (
                <li key={h.id}>
                  <button className="link" disabled={disabled} onClick={() => void choose(h)}>{h.title}{h.year ? ` (${h.year})` : ""}</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function moviePayload(picked: PickedMovie | null, settings: Settings) {
  if (!picked || !settings.movieDetails) return {};
  return {
    movieTitle: picked.title,
    movieYear: picked.year,
    posterFile: picked.posterFile,
    posterUrl: picked.posterUrl,
    usePlexLayout: settings.plexFolders !== false,
  };
}
