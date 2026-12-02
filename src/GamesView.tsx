import { useEffect, useState } from "react";
import type { EmulatorStatus, GameJobState, OpticalDrive } from "../shared/api";
import { PLATFORMS, emulatorsFor, platformById, type GameEntry, type GamePlatform } from "../shared/games";
import { formatBytes } from "../shared/duration";
import { EMULATORS, type EmulatorId } from "../shared/games";
import { EmuLaunchDialog } from "./EmuLaunchDialog";

const api = () => window.spindle;
const idle: GameJobState = { stage: "idle", percent: 0, stageLabel: "", outputs: [], warnings: [] };

export function GamesView({
  initialTab,
  gamesDir,
  compressToChd,
  busyMovie,
  onPatchDir,
  onPatchChd,
}: {
  initialTab?: "library" | "rip" | "import";
  gamesDir: string;
  compressToChd: boolean;
  busyMovie: boolean;
  onPatchDir: () => void;
  onPatchChd: (on: boolean) => void;
}) {
  const [tab, setTab] = useState<"library" | "rip" | "import">(initialTab || "library");
  const [games, setGames] = useState<GameEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dats, setDats] = useState<{ name: string; version?: string; games: number }[]>([]);
  const [emus, setEmus] = useState<EmulatorStatus[]>([]);
  const [drives, setDrives] = useState<OpticalDrive[]>([]);
  const [drive, setDrive] = useState<string>("");
  const [platform, setPlatform] = useState<GamePlatform>("ps1");
  const [importPlatform, setImportPlatform] = useState<GamePlatform>("gamecube");
  const [name, setName] = useState("Steel Harbor");
  const [source, setSource] = useState("");
  const [inPlace, setInPlace] = useState(true);
  const [toChd, setToChd] = useState(compressToChd);
  const [toRvz, setToRvz] = useState(true);
  const [job, setJob] = useState<GameJobState>(idle);
  const [notice, setNotice] = useState<string | null>(null);
  const [toolsNote, setToolsNote] = useState("");
  const [launching, setLaunching] = useState<{ gameId: string; emu: EmulatorId } | null>(null);

  const refresh = async () => {
    setGames(await api().listGames());
    setDats(await api().listDats());
    setEmus(await api().listEmulators());
    const r = await api().listOpticalDrives();
    setDrives(r.drives);
    if (r.drives[0] && !drive) setDrive(r.drives[0].path);
    if (r.error) setToolsNote(r.error);
  };

  useEffect(() => {
    void refresh();
    const off = api().onGameJobState((s) => {
      setJob(s);
      if (s.stage === "done") void refresh();
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { setToChd(compressToChd); }, [compressToChd]);
  useEffect(() => {
    // Demo/screenshot hook: open the launch dialog for a game and emulator.
    window.__emuLaunch = (gameId: string, emu: EmulatorId) => { setSelected(gameId); setLaunching({ gameId, emu }); };
    return () => { delete window.__emuLaunch; };
  }, []);

  const current = games.find((g) => g.id === selected) || games.find((g) => g.datMatch?.status === "ok") || games[0];
  const plat = platformById(platform);
  const importPlat = platformById(importPlatform);
  const running = !["idle", "done", "failed", "cancelled"].includes(job.stage);
  const disabled = running || busyMovie;

  async function startRip() {
    const r = await api().startGameJob({
      platform,
      name: name || "Game",
      source: drive,
      mode: platform === "ps1" ? "rip-raw" : "rip-iso",
      compressToChd: toChd,
    });
    setNotice(r.ok ? null : r.error || "Couldn't start.");
  }

  async function startImport() {
    if (!source) { setNotice("Choose a dump first."); return; }
    const r = await api().startGameJob({
      platform: importPlatform,
      name: name || "Game",
      source,
      mode: "import",
      inPlace,
      compressToChd: toChd && importPlat.canChd,
      convertRvz: toRvz && importPlat.canRvz,
    });
    setNotice(r.ok ? null : r.error || "Couldn't start.");
  }

  return (
    <div className="games">
      <nav className="tabs sub" aria-label="Games">
        <button className={`tabbtn ${tab === "library" ? "on" : ""}`} onClick={() => setTab("library")}>Library</button>
        <button className={`tabbtn ${tab === "rip" ? "on" : ""}`} onClick={() => setTab("rip")} disabled={running}>Rip from a drive</button>
        <button className={`tabbtn ${tab === "import" ? "on" : ""}`} onClick={() => setTab("import")} disabled={running}>Import a dump</button>
      </nav>

      {notice && <p className="error-text">{notice}</p>}

      {tab === "library" && (
        <div className="games-layout">
          <section className="card">
            <div className="card-head">
              <h2>Your games</h2>
              <div className="row">
                <button onClick={async () => { const r = await api().importDat(); if (r.ok) { await refresh(); setNotice(null); } else if (r.error) setNotice(r.error); }}>Import a Redump DAT…</button>
                <button onClick={() => setTab("import")}>Import a dump…</button>
              </div>
            </div>
            {dats.length ? <p className="muted small">Verifying against {dats[0].name}{dats[0].version ? ` (${dats[0].version})` : ""}, {dats[0].games} games. DATs are never bundled; you imported this file.</p> : <p className="muted small">Optional: import a Redump DAT you downloaded yourself to verify dumps by CRC32, MD5 or SHA-1. Spindle does not ship DAT files.</p>}
            {games.length === 0 ? (
              <p className="muted">No games yet. Rip a PC, PlayStation or PlayStation 2 disc, or import a dump you made on the original console.</p>
            ) : (
              <div className="game-grid">
                {games.map((g) => (
                  <button key={g.id} type="button" className={`game-tile ${current?.id === g.id ? "on" : ""}`} onClick={() => setSelected(g.id)}>
                    <div className={`boxart ${g.posterPath ? "" : "ph"} plat-${g.platform}`}>{g.posterPath && !g.posterPath.startsWith("demo:") ? <img src={g.posterPath} alt="" /> : <span>{g.title.slice(0, 1)}</span>}</div>
                    <div className="game-title">{g.title}</div>
                    <div className="muted small">{platformById(g.platform).label}{g.year ? ` · ${g.year}` : ""}</div>
                    {g.datMatch && <div className={`dat-badge ${g.datMatch.status}`}>{g.datMatch.status === "ok" ? "DAT match" : g.datMatch.status === "not-in-dat" ? "Not in DAT" : g.datMatch.status}</div>}
                  </button>
                ))}
              </div>
            )}
          </section>
          {current && (
            <section className="card game-detail">
              <h2>{current.title}</h2>
              <p className="muted">{platformById(current.platform).label}{current.year ? ` · ${current.year}` : ""} · {formatBytes(current.sizeBytes)} · {current.source === "rip" ? "Ripped here" : "Imported"}</p>
              {current.overview && <p>{current.overview}</p>}
              {current.datMatch && <p className={`dat-line ${current.datMatch.status}`}>{current.datMatch.summary}</p>}
              <p className="muted small path">{current.path}</p>
              <div className="row">
                {emulatorsFor(current.platform).map((e) => {
                  const st = emus.find((x) => x.id === e.id);
                  return (
                    <button key={e.id} className="primary" disabled={!st?.found} onClick={() => setLaunching({ gameId: current.id, emu: e.id })}>{st?.found ? `Open in ${e.label}` : `${e.label} not found`}</button>
                  );
                })}
                {emulatorsFor(current.platform).map((e) => (
                  <button key={`${e.id}-dl`} onClick={() => api().openDownload(e.id)}>Get {e.label}…</button>
                ))}
                <button onClick={() => api().reveal(current.path)}>Show in folder</button>
                <button onClick={async () => { await api().removeGame(current.id); setSelected(null); await refresh(); }}>Remove from library</button>
              </div>
              {emulatorsFor(current.platform).length === 0 && <p className="muted small">Spindle doesn’t launch an emulator for this platform. BIOS files and emulators are never bundled.</p>}
              {emulatorsFor(current.platform).length > 0 && <p className="muted small">Emulators and BIOS files are not bundled. Install them yourself from the official site.</p>}
            </section>
          )}
        </div>
      )}

      {tab === "rip" && (
        <div className="games-layout">
          <section className="card">
            <h2>Rip from a PC drive</h2>
            <p>Only PC game discs (ISO), PlayStation (raw BIN/CUE) and PlayStation 2 (ISO from a DVD or CD) can be read on a regular PC drive. Spindle will not circumvent copy protection or encryption. If the disc is protected, the rip will fail cleanly.</p>
            <label>Platform
              <select value={platform} disabled={disabled} onChange={(e) => setPlatform(e.target.value as GamePlatform)}>
                {PLATFORMS.filter((p) => p.ripFromDrive).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
            <label>Drive
              <select value={drive} disabled={disabled} onChange={(e) => setDrive(e.target.value)}>
                {drives.length === 0 && <option value="">No drive found</option>}
                {drives.map((d) => <option key={d.id} value={d.path}>{d.name}</option>)}
              </select>
            </label>
            {toolsNote && <p className="muted small">{toolsNote}</p>}
            <label>Game name
              <input value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>Save to
              <div className="row">
                <input readOnly value={gamesDir} />
                <button disabled={disabled} onClick={onPatchDir}>Choose…</button>
              </div>
            </label>
            {plat.canChd && (
              <label className="check">
                <input type="checkbox" checked={toChd} disabled={disabled} onChange={(e) => { setToChd(e.target.checked); onPatchChd(e.target.checked); }} />
                Compress to CHD with the bundled chdman (from MAME)
              </label>
            )}
            <p className="muted small">{platform === "ps1" ? "PlayStation discs are read as raw 2352-byte sectors when the drive allows it, including subchannel data if that is available. A cooked 2048-byte copy will not match Redump." : "The disc is read as a standard ISO (2048-byte sectors). Protected or encrypted media is not decrypted."}</p>
            {running ? <button className="stop" onClick={() => api().cancelGameJob()}>Cancel</button> : <button className="go" disabled={!drive || disabled} onClick={() => void startRip()}>Rip disc{toChd && plat.canChd ? " and compress" : ""}</button>}
          </section>
          <GameProgress job={job} />
        </div>
      )}

      {tab === "import" && (
        <div className="games-layout">
          <section className="card">
            <h2>Import a dump</h2>
            <p>GameCube, Wii, Xbox, Xbox 360, PlayStation 3, PlayStation 4 and newer must be dumped on the original console (for example with CleanRip on a Wii or GameCube). Spindle will not decrypt those discs, will not handle keys, and will not download tools that break console encryption.</p>
            <label>Platform
              <select value={importPlatform} disabled={disabled} onChange={(e) => setImportPlatform(e.target.value as GamePlatform)}>
                {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}{p.importOnly ? " — import only" : ""}</option>)}
              </select>
            </label>
            {importPlat.importNote && <div className="banner warn tight"><p>{importPlat.importNote}</p></div>}
            <label>Dump
              <div className="row">
                <input readOnly value={source} placeholder="ISO, CUE, RVZ, XISO or a PS3 game folder" />
                <button disabled={disabled} onClick={async () => { const files = await api().pickGameFiles(); if (files?.[0]) setSource(files[0]); }}>Choose…</button>
              </div>
            </label>
            <label>Name
              <input value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="check">
              <input type="checkbox" checked={inPlace} disabled={disabled} onChange={(e) => setInPlace(e.target.checked)} />
              Leave the dump where it is (don’t copy it into the games folder)
            </label>
            {importPlat.canChd && (
              <label className="check">
                <input type="checkbox" checked={toChd} disabled={disabled} onChange={(e) => { setToChd(e.target.checked); onPatchChd(e.target.checked); }} />
                Compress to CHD with the bundled chdman
              </label>
            )}
            {importPlat.canRvz && (
              <label className="check">
                <input type="checkbox" checked={toRvz} disabled={disabled} onChange={(e) => setToRvz(e.target.checked)} />
                Convert to RVZ if DolphinTool is installed
              </label>
            )}
            {importPlat.canRvz && <p className="muted small">RVZ conversion uses DolphinTool from a Dolphin install you already have. <button className="link" onClick={() => api().openDownload("dolphin")}>Official Dolphin download</button>. Spindle never bundles it.</p>}
            {running ? <button className="stop" onClick={() => api().cancelGameJob()}>Cancel</button> : <button className="go" disabled={!source || disabled} onClick={() => void startImport()}>Import</button>}
          </section>
          <GameProgress job={job} />
        </div>
      )}
      {launching && (() => {
        const g = games.find((x) => x.id === launching.gameId);
        const e = EMULATORS.find((x) => x.id === launching.emu);
        return g && e ? <EmuLaunchDialog game={g} emu={e} onClose={() => setLaunching(null)} onError={(m) => { setNotice(m); setLaunching(null); }} /> : null;
      })()}
    </div>
  );
}

function GameProgress({ job }: { job: GameJobState }) {
  if (job.stage === "idle") {
    return (
      <section className="card">
        <h2>About this section</h2>
        <p className="muted small">Spindle includes no decryption or circumvention code. Later consoles are import-only because a regular PC drive can’t legally read their protection. Emulators and BIOS files are not included.</p>
      </section>
    );
  }
  return (
    <section className={`card progress ${job.stage}`}>
      <h2>{job.stage === "done" ? "Done" : job.stage === "failed" ? "Failed" : job.stage === "cancelled" ? "Cancelled" : "Working"}{job.title ? `: ${job.title}` : ""}</h2>
      <p>{job.stageLabel}{job.stage === "done" && job.entry?.datMatch ? ` · ${job.entry.datMatch.summary}` : ""}</p>
      {job.error && <p className="error-text">{job.error}</p>}
      {job.warnings.map((w) => <p key={w} className="warn-text">{w}</p>)}
      {!["done", "failed", "cancelled"].includes(job.stage) && (
        <div className="bar"><span style={{ width: `${Math.max(2, job.percent)}%` }} /></div>
      )}
    </section>
  );
}
