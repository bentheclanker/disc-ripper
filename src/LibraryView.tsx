import { useEffect, useState } from "react";
import type { LibraryMovie } from "../shared/api";
import { formatBytes } from "../shared/duration";

const api = () => window.spindle;

function hue(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function LibraryView({ onPlay, onUpscale, folder }: { onPlay: (p: string) => void; onUpscale: (p: string) => void; folder: string }) {
  const [items, setItems] = useState<LibraryMovie[] | null>(null);
  const load = () => void api().listLibrary().then(setItems);
  useEffect(load, []);
  return (
    <section className="card library">
      <div className="card-head">
        <h2>Library</h2>
        <div className="row">
          <span className="muted small">{folder}</span>
          <button onClick={load}>Refresh</button>
        </div>
      </div>
      {!items ? <p className="muted">Looking for movies…</p> : items.length === 0 ? (
        <p className="muted">No movies yet. Rip a disc or make a file smaller and it shows up here. You can also play any file from the Player.</p>
      ) : (
        <div className="lib-grid">
          {items.map((m) => (
            <article key={m.path} className="lib-item">
              <div className="poster" style={m.poster ? undefined : { background: `linear-gradient(160deg, hsl(${hue(m.title)} 45% 32%), hsl(${(hue(m.title) + 50) % 360} 40% 14%))` }}>
                {m.poster ? <img src={m.poster} alt="" /> : <span>{m.title}</span>}
                {m.upscaled && <em className="badge-ai">AI</em>}
                <button className="play-over" aria-label={`Play ${m.title}`} onClick={() => onPlay(m.path)}>▶</button>
              </div>
              <strong title={m.file}>{m.title}{m.year ? ` (${m.year})` : ""}</strong>
              <span className="muted small">{formatBytes(m.sizeBytes)}{m.upscaled ? " · AI upscaled" : ""}</span>
              <div className="row">
                <button className="primary" onClick={() => onPlay(m.path)}>Play</button>
                <button onClick={() => onUpscale(m.path)} disabled={m.upscaled}>Upscale…</button>
                <button className="link" onClick={() => api().reveal(m.path)}>Folder</button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
