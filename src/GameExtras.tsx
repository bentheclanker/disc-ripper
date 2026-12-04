// v0.6 game panels: Redump check, CHD, disc sets, cover art, per-game profile, Steam shortcuts, RetroAchievements, save sync.
import { useEffect, useState } from "react";
import { EMULATORS, PLATFORMS, platformById, type EmulatorId, type GameEntry } from "../shared/games";
import type { DiscSet } from "../shared/discset";
import type { RedumpSystem, VerifyLabel } from "../shared/redump";
import { VERIFY_TEXT } from "../shared/verifyLabels";
import { CONTROLLER_LABEL, PROFILE_CAPS, type GameProfile, type WidescreenChoice } from "../shared/gameProfile";
import { EMU_SPECS, scaleLabel } from "../shared/emuUpscale";
import { formatPlaytime, type SaveRoot, type SyncItem, type SyncReport } from "../shared/savesync";
import type { GameHit } from "../shared/gameMeta";
import type { Settings } from "../shared/types";
import type { SecretStatus } from "../shared/api";

const api = () => window.spindle;

export function verifyOf(g: GameEntry): VerifyLabel {
  if (g.verify) return g.verify;
  const s = g.datMatch?.status;
  return s === "ok" ? "verified" : s === "mismatch" ? "bad" : "unknown";
}

export function VerifyBadge({ g }: { g: GameEntry }) {
  const v = verifyOf(g);
  return <span className={`vbadge v-${v}`}>{v === "verified" ? "✓ Verified" : v === "bad" ? "✗ Bad dump" : "? Unknown"}</span>;
}

function Poster({ g }: { g: GameEntry }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (g.posterPath && !g.posterPath.startsWith("demo:")) void api().gamePosterData(g.posterPath).then((d) => { if (live) setSrc(d); });
    return () => { live = false; };
  }, [g.posterPath]);
  if (g.posterPath?.startsWith("demo:")) return <div className={`boxart demo-cover cover-${g.id}`}><span>{g.title}</span></div>;
  return <div className={`boxart ${src ? "" : "ph"} plat-${g.platform}`}>{src ? <img src={src} alt="" /> : <span>{g.title.slice(0, 1)}</span>}</div>;
}
export { Poster as GamePoster };

// ---------------- Library grid v0.6 ----------------
export function LibraryGridV6({ games, selected, onSelect }: { games: GameEntry[]; selected?: string; onSelect: (id: string) => void }) {
  const [platform, setPlatform] = useState<string>("all");
  const [q, setQ] = useState("");
  const shown = games.filter((g) => (platform === "all" || g.platform === platform) && g.title.toLowerCase().includes(q.toLowerCase()));
  const plats = [...new Set(games.map((g) => g.platform))];
  return (
    <>
      <div className="row lib-filters">
        <input placeholder="Search games" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="all">All platforms</option>
          {plats.map((p) => <option key={p} value={p}>{platformById(p).label}</option>)}
        </select>
        <span className="muted small">{shown.length} game{shown.length === 1 ? "" : "s"}</span>
      </div>
      <div className="game-grid covers">
        {shown.map((g) => (
          <button key={g.id} type="button" className={`game-tile ${selected === g.id ? "on" : ""}`} onClick={() => onSelect(g.id)}>
            <Poster g={g} />
            <div className="game-title">{g.title}</div>
            <div className="muted small">{platformById(g.platform).label}{g.year ? ` · ${g.year}` : ""}</div>
            <VerifyBadge g={g} />
            {g.playSeconds ? <div className="muted small">Played {formatPlaytime(g.playSeconds)}</div> : null}
          </button>
        ))}
      </div>
    </>
  );
}

// ---------------- Per-game actions ----------------
export function GameActionsV6({ game, settings, onChanged, onError }: { game: GameEntry; settings: Settings; onChanged: () => Promise<void>; onError: (m: string | null) => void }) {
  const [panel, setPanel] = useState<"none" | "art" | "profile">("none");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [delOrig, setDelOrig] = useState(settings.chdDeleteOriginal);
  const canChd = platformById(game.platform).canChd && !/\.chd$/i.test(game.path);

  const verify = async () => {
    setBusy("verify"); setMsg(null);
    const r = await api().verifyGame(game.id);
    setBusy(null);
    if (!r.ok) onError(r.error || "Couldn't check.");
    else { setMsg(`${VERIFY_TEXT[r.label!]}: ${r.summary}`); await onChanged(); }
  };
  const chd = async () => {
    if (delOrig && !window.confirm("Delete the original image after the CHD is verified? This can't be undone.")) return;
    setBusy("chd"); setMsg(null);
    const r = await api().compressGameToChd(game.id, delOrig);
    setBusy(null);
    if (!r.ok) onError(r.error || "CHD compression failed.");
    else { setMsg(r.message || "Done."); await onChanged(); }
  };
  return (
    <div className="gx-actions">
      <div className="row">
        <VerifyBadge g={game} />
        <button disabled={!!busy} onClick={() => void verify()}>{busy === "verify" ? "Checking…" : "Check against Redump"}</button>
        {canChd && <button disabled={!!busy} onClick={() => void chd()}>{busy === "chd" ? "Compressing…" : "Compress to CHD"}</button>}
        {canChd && <label className="check small"><input type="checkbox" checked={delOrig} onChange={(e) => setDelOrig(e.target.checked)} /> Delete original after the CHD is verified</label>}
        <button onClick={() => setPanel(panel === "art" ? "none" : "art")}>Cover art & details…</button>
        <button onClick={() => setPanel(panel === "profile" ? "none" : "profile")}>Per-game profile…</button>
      </div>
      {game.chdPath && <p className="muted small">CHD: {game.chdPath}</p>}
      {game.m3uPath && <p className="muted small">Disc set playlist: {game.m3uPath}{game.profile?.useM3u === false ? " (not used at launch)" : " (used at launch)"}</p>}
      <p className="muted small">Playtime: {formatPlaytime(game.playSeconds || 0)}{game.playSessions ? ` over ${game.playSessions} session${game.playSessions === 1 ? "" : "s"}` : ""}{game.lastPlayedAt ? ` · last played ${new Date(game.lastPlayedAt).toLocaleString()}` : ""}</p>
      {msg && <p className="small ok-text">{msg}</p>}
      {panel === "art" && <CoverArtPanel game={game} onChanged={onChanged} />}
      {panel === "profile" && <ProfilePanel game={game} onChanged={onChanged} />}
    </div>
  );
}

function CoverArtPanel({ game, onChanged }: { game: GameEntry; onChanged: () => Promise<void> }) {
  const [source, setSource] = useState<"screenscraper" | "igdb">("screenscraper");
  const [q, setQ] = useState(game.title);
  const [hits, setHits] = useState<GameHit[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true); setErr(null);
    const r = await api().searchMetaV6(source, q, game.platform);
    setBusy(false);
    if (!r.ok) setErr(r.error || "Search failed.");
    setHits(r.hits || []);
  };
  return (
    <div className="gx-sub">
      <div className="row">
        <select value={source} onChange={(e) => setSource(e.target.value as "screenscraper" | "igdb")}>
          <option value="screenscraper">ScreenScraper</option>
          <option value="igdb">IGDB</option>
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Game title" />
        <button className="primary" disabled={busy || !q.trim()} onClick={() => void search()}>{busy ? "Searching…" : "Search"}</button>
      </div>
      <p className="muted small">Uses the account details you entered in Options › Game details. Cover art is cached in Spindle's own folder.</p>
      {err && <p className="error-text small">{err}</p>}
      <div className="hit-list">
        {hits.map((h) => (
          <div key={`${h.source}-${h.id}`} className="hit">
            <div className={`boxart small-art ${h.posterUrl?.startsWith("demo:") ? "demo-cover" : "ph"}`}><span>{h.title.slice(0, 1)}</span></div>
            <div className="hit-text"><strong>{h.title}</strong> <span className="muted small">{h.year || ""}</span>{h.overview && <div className="muted small">{h.overview}</div>}</div>
            <button onClick={async () => { await api().applyMeta(game.id, h); await onChanged(); }}>Use this</button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ProfilePanel({ game, onChanged }: { game: GameEntry; onChanged: () => Promise<void> }) {
  const emu = EMULATORS.find((e) => e.platforms.includes(game.platform));
  const [p, setP] = useState<GameProfile>(game.profile || {});
  const [saved, setSaved] = useState(false);
  useEffect(() => { setP(game.profile || {}); }, [game.id]);
  if (!emu) return <p className="muted small">Spindle doesn't launch an emulator for this platform, so there's no per-game profile.</p>;
  const caps = PROFILE_CAPS[emu.id];
  const spec = EMU_SPECS[emu.id];
  const set = (x: Partial<GameProfile>) => { setP((c) => ({ ...c, ...x })); setSaved(false); };
  return (
    <div className="gx-sub profile-panel">
      <h4>Per-game profile for {emu.label}</h4>
      <p className="muted small">Layered on top of the hardware auto-tune and your {emu.label} upscaling choice. Passed through the same per-launch overrides; your global emulator settings are never edited.</p>
      <div className="profile-grid">
        <label>Internal resolution
          <select value={p.scale ?? ""} onChange={(e) => set({ scale: e.target.value ? Number(e.target.value) : undefined })}>
            <option value="">Follow auto-tune</option>
            {spec.scales.map((n) => <option key={n} value={n}>{scaleLabel(emu.id, n)}</option>)}
          </select>
        </label>
        {spec.sharpen && (
          <label>{spec.sharpen}
            <select value={p.sharpen === undefined ? "" : p.sharpen ? "on" : "off"} onChange={(e) => set({ sharpen: e.target.value === "" ? undefined : e.target.value === "on" })}>
              <option value="">Follow auto-tune</option><option value="on">On</option><option value="off">Off</option>
            </select>
          </label>
        )}
        <label>Widescreen
          <select value={p.widescreen || "auto"} disabled={!caps.widescreen} onChange={(e) => set({ widescreen: e.target.value as WidescreenChoice })}>
            <option value="auto">Emulator default</option><option value="4:3">4:3</option><option value="16:9">16:9 widescreen</option><option value="stretch">Stretch to window</option>
          </select>
        </label>
        <label>Controller (port 1)
          <select value={p.controller || ""} disabled={!caps.controllers.length} onChange={(e) => set({ controller: e.target.value || undefined })}>
            <option value="">Emulator default</option>
            {caps.controllers.map((c) => <option key={c} value={c}>{CONTROLLER_LABEL[c] || c}</option>)}
          </select>
        </label>
        <label>RetroAchievements
          <select value={p.achievements || "default"} disabled={!caps.achievements} onChange={(e) => set({ achievements: e.target.value as GameProfile["achievements"] })}>
            <option value="default">Follow Options</option><option value="off">Off</option><option value="softcore">Softcore</option><option value="hardcore">Hardcore</option>
          </select>
        </label>
        {game.m3uPath && (
          <label className="check"><input type="checkbox" checked={p.useM3u !== false} onChange={(e) => set({ useM3u: e.target.checked })} /> Launch the disc set playlist (.m3u)</label>
        )}
      </div>
      {caps.note && <p className="muted small">{caps.note}</p>}
      {(!caps.controllers.length || !caps.widescreen) && <p className="muted small">{emu.label}: {!caps.widescreen ? "no documented per-launch widescreen setting" : ""}{!caps.widescreen && !caps.controllers.length ? "; " : ""}{!caps.controllers.length ? "controller type can't be set per launch" : ""}.</p>}
      <div className="row">
        <button className="primary" onClick={async () => { await api().setGameProfile(game.id, p); setSaved(true); await onChanged(); }}>Save profile</button>
        <button onClick={async () => { setP({}); await api().setGameProfile(game.id, null); await onChanged(); }}>Clear</button>
        {saved && <span className="ok-text small">Saved.</span>}
      </div>
    </div>
  );
}

// ---------------- Disc sets ----------------
export function DiscSetsPanel() {
  const [sets, setSets] = useState<DiscSet[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => setSets(await api().discSets());
  useEffect(() => { void load(); }, []);
  return (
    <section className="card">
      <div className="card-head"><h2>Multi-disc sets</h2><button onClick={() => void load()}>Refresh</button></div>
      <p className="muted small">Spindle groups discs by the "(Disc 1)", "(Disc 2)" markers in their titles or Redump names. Make an .m3u playlist and emulators that support it (DuckStation, PCSX2, Dolphin) get the playlist at launch, so you can swap discs from the emulator's menu.</p>
      {sets.length === 0 && <p className="muted">No multi-disc sets found in the library.</p>}
      {sets.map((s) => (
        <div key={s.key} className="disc-set">
          <div><strong>{s.title}</strong> <span className="muted small">· {platformById(s.platform).label} · {s.discs.length} discs</span></div>
          <ol className="small">{s.discs.map((d) => <li key={d.id}>Disc {d.disc}: {d.path}</li>)}</ol>
          <button className="primary" onClick={async () => { const r = await api().createM3u(s.key); setMsg(r.ok ? `Playlist: ${r.file}\n${r.content}` : r.error || "Couldn't create the playlist."); }}>Create .m3u playlist…</button>
        </div>
      ))}
      {msg && <pre className="emu-cmd">{msg}</pre>}
    </section>
  );
}

// ---------------- Saves ----------------
export function SavesPanel({ settings, onSettings }: { settings: Settings; onSettings: (s: Settings) => void }) {
  const [report, setReport] = useState<SyncReport | null>(null);
  const [conflicts, setConflicts] = useState<SyncItem[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api().syncConflicts().then(setConflicts); }, []);
  const patch = async (p: Partial<Settings>) => onSettings(await api().setSettings(p));
  const run = async () => {
    setBusy(true); setErr(null);
    const r = await api().syncNow();
    setBusy(false);
    if (!r.ok) setErr(r.error || "Sync failed.");
    setReport(r.report || null);
    setConflicts(r.report?.conflicts || (await api().syncConflicts()));
  };
  const roots = settings.saveRoots || [];
  return (
    <section className="card">
      <h2>Save and save-state sync</h2>
      <p className="muted small">Backs up emulator saves and save states, with versions, to a folder you choose (OneDrive, Dropbox, a NAS share…). Each PC keeps track of the last version it shared; if a save changed on two PCs since then, Spindle reports a conflict and keeps both.</p>
      <div className="row">
        <input readOnly value={settings.saveSyncDir || ""} placeholder="No sync folder chosen" />
        <button onClick={async () => { const d = await api().chooseSyncDir(); if (d) await patch({ saveSyncDir: d }); }}>Choose sync folder…</button>
      </div>
      <h4>Save folders</h4>
      {roots.length === 0 && <p className="muted small">None yet.</p>}
      {roots.map((r, i) => (
        <div key={i} className="row small">
          <span className="chip">{EMULATORS.find((e) => e.id === r.emulator)?.label} · {r.kind === "save" ? "saves" : "save states"}</span>
          <span className="path">{r.dir}</span>
          <button onClick={() => void patch({ saveRoots: roots.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button onClick={async () => { const found = await api().detectSaveRoots(); const add = found.filter((f) => !roots.some((r) => r.dir === f.dir)); await patch({ saveRoots: [...roots, ...add] }); }}>Find emulator save folders</button>
        <AddSaveRoot onAdd={(r) => void patch({ saveRoots: [...roots, r] })} />
      </div>
      <div className="row">
        <label className="inline">Versions kept per file
          <select value={settings.saveSyncKeep || 10} onChange={(e) => void patch({ saveSyncKeep: Number(e.target.value) })}>{[3, 5, 10, 20, 50].map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
        <label className="inline">Name for this PC <input value={settings.deviceName || ""} placeholder="e.g. Living-room PC" onChange={(e) => void patch({ deviceName: e.target.value })} /></label>
      </div>
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => void run()}>{busy ? "Syncing…" : "Sync now"}</button>
        <span className="muted small">Also runs after a game closes, if a sync folder is set.</span>
      </div>
      {err && <p className="error-text">{err}</p>}
      {report && <p className="small">Backed up {report.pushed} · restored {report.pulled} · unchanged {report.unchanged} · conflicts {report.conflicts.length}</p>}
      {report?.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
      {conflicts.length > 0 && (
        <div className="conflicts">
          <h4>Conflicts</h4>
          {conflicts.map((c) => (
            <div key={c.key} className="conflict">
              <div><strong>{c.key}</strong><div className="muted small">{c.reason}</div></div>
              <div className="row">
                <button onClick={async () => { await api().resolveConflict(c.key, "local"); setConflicts(await api().syncConflicts()); }}>Keep this PC's save</button>
                <button onClick={async () => { await api().resolveConflict(c.key, "remote"); setConflicts(await api().syncConflicts()); }}>Use the other PC's save</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function AddSaveRoot({ onAdd }: { onAdd: (r: SaveRoot) => void }) {
  const [emu, setEmu] = useState<EmulatorId>("duckstation");
  const [kind, setKind] = useState<"save" | "state">("save");
  return (
    <>
      <select value={emu} onChange={(e) => setEmu(e.target.value as EmulatorId)}>{EMULATORS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select>
      <select value={kind} onChange={(e) => setKind(e.target.value as "save" | "state")}><option value="save">Saves</option><option value="state">Save states</option></select>
      <button onClick={async () => { const d = await api().chooseSaveRoot(); if (d) onAdd({ emulator: emu, kind, dir: d }); }}>Add folder…</button>
    </>
  );
}

// ---------------- Steam ----------------
export function SteamPanel({ games }: { games: GameEntry[] }) {
  const [info, setInfo] = useState<{ steamDir?: string; users: { id: string; shortcutsFile: string; shortcuts: number }[]; running: boolean } | null>(null);
  const [user, setUser] = useState("");
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<{ ok: boolean; error?: string; backup?: string; results?: { appName: string; appid: number; updated: boolean; art: string[] }[] } | null>(null);
  const load = async () => { const i = await api().steamInfo(); setInfo(i); if (!user && i.users[0]) setUser(i.users[0].id); };
  useEffect(() => { void load(); }, []);
  const ids = Object.keys(picked).filter((k) => picked[k]);
  return (
    <section className="card">
      <h2>Steam shortcuts</h2>
      <p className="muted small">Adds games as non-Steam shortcuts in Steam's shortcuts.vdf, with cover art in Steam's grid folder. The shortcut starts the game through Spindle, so upscaling, per-game profiles and playtime still apply.</p>
      <p className="banner warn small"><strong>Close Steam completely before exporting.</strong><span>Steam keeps shortcuts.vdf in memory and writes it back when it closes, which would undo the change. Spindle backs up the file first and refuses to write while Steam is running.</span></p>
      <div className="row">
        <span className="muted small">{info?.steamDir ? `Steam: ${info.steamDir}` : "Steam not found."}</span>
        <button onClick={async () => { await api().chooseSteam(); await load(); }}>Choose Steam folder…</button>
        <button onClick={() => void load()}>Check again</button>
        {info?.running && <span className="chip warn">Steam is running</span>}
      </div>
      {info && info.users.length > 0 && (
        <label className="inline">Steam user
          <select value={user} onChange={(e) => setUser(e.target.value)}>{info.users.map((u) => <option key={u.id} value={u.id}>{u.id} ({u.shortcuts} shortcuts)</option>)}</select>
        </label>
      )}
      <div className="steam-games">
        {games.map((g) => (
          <label key={g.id} className="check"><input type="checkbox" checked={!!picked[g.id]} onChange={(e) => setPicked({ ...picked, [g.id]: e.target.checked })} /> {g.title} <span className="muted small">· {platformById(g.platform).label}</span></label>
        ))}
      </div>
      <button className="primary" disabled={!ids.length || !info?.users.length} onClick={async () => setResult(await api().steamExport(user, ids))}>Export {ids.length || ""} to Steam</button>
      {result && (result.ok ? (
        <div className="small">
          <p>Done. {result.backup ? `Backup of the original: ${result.backup}` : "There was no shortcuts.vdf before, so none was backed up."}</p>
          <ul>{result.results?.map((r) => <li key={r.appName}>{r.appName}: shortcut id {r.appid}{r.updated ? " (updated)" : ""}{r.art.length ? " · cover art added" : ""}</li>)}</ul>
          <p className="muted">Restart Steam to see the shortcuts. Newer Steam versions may give a shortcut its own id; if the cover doesn't show, set it in Steam with "Manage › Set custom artwork".</p>
        </div>
      ) : <p className="error-text">{result.error}</p>)}
    </section>
  );
}

// ---------------- Redump DATs ----------------
export function RedumpPanel({ dats, onChanged }: { dats: { name: string; version?: string; games: number }[]; onChanged: () => Promise<void> }) {
  const [systems, setSystems] = useState<RedumpSystem[]>([]);
  const [code, setCode] = useState("psx");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api().redumpSystems().then(setSystems); }, []);
  return (
    <div className="gx-sub">
      <div className="row">
        <select value={code} onChange={(e) => setCode(e.target.value)}>{systems.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}</select>
        <button disabled={busy} onClick={async () => {
          setBusy(true); setMsg(null);
          const r = await api().downloadDat(code);
          setBusy(false);
          setMsg(r.ok ? `Downloaded ${r.name}${r.version ? ` (${r.version})` : ""}: ${r.games} games.` : r.error || "Download failed.");
          if (r.ok) await onChanged();
        }}>{busy ? "Downloading…" : "Download DAT from Redump"}</button>
        <button onClick={async () => { const r = await api().importDat(); if (r.ok) await onChanged(); }}>Import a DAT file…</button>
        <button onClick={() => api().openRedumpDownloads()}>redump.org downloads…</button>
        <button onClick={async () => { setBusy(true); await api().verifyAllGames(); setBusy(false); await onChanged(); setMsg("Checked every game in the library."); }}>Check all games</button>
      </div>
      <p className="muted small">Loaded DATs: {dats.length ? dats.map((d) => `${d.name}${d.version ? ` (${d.version})` : ""}`).join(", ") : "none"}. DATs are never bundled. Downloading only happens when you press the button.</p>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

export const ALL_PLATFORMS = PLATFORMS;
export type { SecretStatus };

export function RaCheck() {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="row">
      <button disabled={busy} onClick={async () => { setBusy(true); const r = await api().raCheck(); setBusy(false); setMsg(r.ok ? `Signed in as ${r.profile?.user ?? "your account"}${r.profile?.points != null ? ` · ${r.profile.points} points` : ""}` : (r.error || "Couldn't check the login.")); }}>Check RetroAchievements login</button>
      {msg && <span className="small">{msg}</span>}
    </div>
  );
}
