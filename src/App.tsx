import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiscRead, SecretStatus, ToolReport } from "../shared/api";
import { formatBytes, formatDuration } from "../shared/duration";
import { RaCheck } from "./GameExtras";
import { prettyDiscName } from "../shared/naming";
import { AUDIO_MODES, ENCODERS, QUALITY_MAX, QUALITY_MIN, SIZE_PRESETS, estimateOutputBytes, formatSaved, sizePresetById, type EstimateInput } from "../shared/size";
import type { AudioMode, DriveInfo, EncoderId, JobState, MkvInfo, Settings, SizePresetId, TitleInfo } from "../shared/types";
import { MovieDetailsPanel, moviePayload, type PickedMovie } from "./MovieDetails";
import { GamesView } from "./GamesView";
import { LibraryView } from "./LibraryView";
import { PlayerView } from "./PlayerView";
import { BackgroundSettings } from "./BackgroundSettings";
import { BatchPanel, useBatch } from "./BatchPanel";
import { BrowserView } from "./BrowserView";
import { DiscPromptBody } from "./DiscPrompt";
import { EngineCard, engineLabel, engineReady } from "./EngineCard";
import { HardwarePanel } from "./HardwarePanel";
import { WatchView } from "./WatchView";
import type { DiscPromptInfo } from "../shared/background";

const idleJob: JobState = { stage: "idle", percent: 0, stagePercent: 0, stageLabel: "", outputs: [], warnings: [] };
const api = () => window.spindle;
const running = (s: JobState) => s.stage === "ripping" || s.stage === "encoding" || s.stage === "finishing";

function titleEstimate(title: TitleInfo, s: Settings): EstimateInput {
  const video = title.streams.find((x) => x.kind === "video");
  const [width, height] = (video?.resolution || "720x480").split("x").map((n) => parseInt(n, 10));
  const aspect = video?.aspect === "16:9" ? 16 / 9 : video?.aspect === "4:3" ? 4 / 3 : undefined;
  return {
    durationSec: title.durationSec,
    width: width || 720,
    height: height || 480,
    displayWidth: aspect && height ? Math.round(height * aspect) : width,
    encoder: s.encoder,
    quality: s.quality,
    targetSizeBytes: s.sizePreset === "custom" && s.targetSizeGb ? Math.round(s.targetSizeGb * 1e9) : undefined,
    audioMode: s.audioMode,
    audioTracks: title.streams.filter((x) => x.kind === "audio").length,
    sourceBytes: title.sizeBytes,
  };
}

function mkvEstimate(m: MkvInfo, s: Settings): EstimateInput {
  return {
    durationSec: m.durationSec || 0,
    width: m.width,
    height: m.height,
    displayWidth: m.displayWidth,
    encoder: s.encoder,
    quality: s.quality,
    targetSizeBytes: s.sizePreset === "custom" && s.targetSizeGb ? Math.round(s.targetSizeGb * 1e9) : undefined,
    audioMode: s.audioMode,
    audioTracks: m.audioTracks,
    audioBitrates: m.audioBitrates,
    sourceBytes: m.sizeBytes,
  };
}

export function App() {
  const [version, setVersion] = useState("");
  const [demo, setDemo] = useState(false);
  const [tab, setTab] = useState<"disc" | "shrink" | "library" | "watch">("disc");
  const [section, setSection] = useState<"movies" | "games" | "player" | "browser">("movies");
  const [browserSeen, setBrowserSeen] = useState(false);
  const [browseRequest, setBrowseRequest] = useState<{ url: string; n: number } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batch] = useBatch();
  const [prompt, setPrompt] = useState<DiscPromptInfo | null>(null);
  const [platform, setPlatform] = useState("win32");
  const [optionsFocus, setOptionsFocus] = useState<string | null>(null);
  const [playRequest, setPlayRequest] = useState<{ path: string; n: number } | null>(null);
  const [aiRequest, setAiRequest] = useState<{ path: string; n: number } | null>(null);
  const playFile = (p: string) => { setSection("player"); setPlayRequest({ path: p, n: Date.now() }); };
  const upscaleFile = (p: string) => { setSection("player"); setAiRequest({ path: p, n: Date.now() }); };
  const [gameTab, setGameTab] = useState<"library" | "rip" | "import" | "folder" | "sets" | "saves" | "steam">("library");
  const [picked, setPicked] = useState<PickedMovie | null>(null);
  const [secrets, setSecrets] = useState<SecretStatus | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [report, setReport] = useState<ToolReport | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [driveIndex, setDriveIndex] = useState<number | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<(DiscRead & { error?: string }) | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [job, setJob] = useState<JobState>(idleJob);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mkvs, setMkvs] = useState<MkvInfo[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  const refreshTools = useCallback(async () => {
    const r = await api().detectTools();
    setReport(r);
    return r;
  }, []);

  const refreshDrives = useCallback(async () => {
    const r = await api().listDrives();
    setDrives(r.drives);
    setDriveError(r.error ?? null);
    const withDisc = r.drives.find((d) => d.state === "inserted");
    setDriveIndex((cur) => (cur !== null && r.drives.some((d) => d.index === cur) ? cur : withDisc?.index ?? r.drives[0]?.index ?? null));
    return r.drives;
  }, []);

  useEffect(() => {
    const a = api();
    a.info().then(async (i) => {
      setVersion(i.version);
      setDemo(i.demo);
      setPlatform(i.platform);
      if (i.demoScenario === "games" || i.demoScenario === "games-rip" || i.demoScenario === "games-import" || ["sets", "saves", "steam", "folder", "folder-done"].includes(i.demoScenario || "")) {
        setSection("games");
        if (i.demoScenario === "games-rip") setGameTab("rip");
        if (i.demoScenario === "games-import") setGameTab("import");
        if (i.demoScenario === "folder" || i.demoScenario === "folder-done") setGameTab("folder");
        if (i.demoScenario === "sets" || i.demoScenario === "saves" || i.demoScenario === "steam") setGameTab(i.demoScenario);
      }
      if (i.demoScenario === "shrink" || i.demoScenario === "shrink-done") {
        setTab("shrink");
        const paths = [
          "C:\\Users\\Ben\\Videos\\Spindle\\The Last Lighthouse.mkv",
          "C:\\Users\\Ben\\Videos\\Spindle\\Steel Harbor.mkv",
        ];
        const infos = await Promise.all(paths.map((p) => a.scanMkv(p)));
        setMkvs(infos.filter((m) => !m.error || m.sizeBytes));
      }
    });
    a.getSettings().then(setSettings);
    a.secretStatus().then(setSecrets);
    refreshTools().then((r) => {
      void a.getSettings().then((st) => { if (engineReady(st, r.tools)) void refreshDrives(); });
    });
    const offS = a.onJobState(setJob);
    const offP = a.onDiscPrompt(setPrompt);
    void a.discPrompt().then((p) => p && setPrompt(p));
    const offO = a.onOpenDisc(async (letter) => {
      setSection("movies");
      setTab("disc");
      setBatchMode(false);
      const list = await refreshDrives();
      const d = list.find((x) => x.device.toUpperCase().startsWith(letter.toUpperCase())) ?? list.find((x) => x.state === "inserted");
      if (d) { setDriveIndex(d.index); window.setTimeout(() => document.getElementById("read-disc")?.click(), 50); }
    });
    const offL = a.onLog((l) => setLogLines((prev) => [...prev.slice(-400), l]));
    return () => {
      offS();
      offL();
      offP();
      offO();
    };
  }, [refreshTools, refreshDrives]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logLines, showLog]);

  const drive = drives.find((d) => d.index === driveIndex) || null;
  const titles = read?.disc.titles ?? [];
  const pick = read?.pick;
  const chosen = titles.find((t) => t.index === selected) || null;
  const tools = report?.tools;
  const busy = running(job);

  async function readDisc() {
    if (driveIndex === null) return;
    setReading(true);
    setRead(null);
    setSelected(null);
    setExpanded(null);
    const r = await api().readDisc(driveIndex);
    setReading(false);
    setRead(r);
    if (r.pick.index !== null) setSelected(r.pick.index);
    setName(prettyDiscName(r.disc.volumeName || r.disc.name || drive?.discName));
  }

  async function patch(p: Partial<Settings>) {
    setSettings(await api().setSettings(p));
  }

  async function startRip() {
    if (driveIndex === null || selected === null) return;
    setLogLines([]);
    const r = await api().startJob({ driveIndex, titleIndex: selected, movieName: picked?.title || name, ...moviePayload(picked, settings!) });
    if (!r.ok) setNotice(r.error || "Couldn't start.");
    else setNotice(null);
  }

  async function addPaths(paths: string[]) {
    const next: MkvInfo[] = [];
    for (const p of paths) {
      if (!p || !p.toLowerCase().endsWith(".mkv")) continue;
      if (mkvs.some((m) => m.path === p) || next.some((m) => m.path === p)) continue;
      const info = await api().scanMkv(p);
      next.push(info);
    }
    if (next.length) setMkvs((cur) => [...cur, ...next]);
  }

  async function startShrink() {
    if (!mkvs.length) return;
    setLogLines([]);
    const paths = mkvs.filter((m) => !m.error).map((m) => m.path);
    const movies = picked && settings ? Object.fromEntries(paths.map((p) => [p, moviePayload(picked, settings)])) : undefined;
    const r = await api().startShrink({ paths, movies });
    if (!r.ok) setNotice(r.error || "Couldn't start.");
    else setNotice(null);
  }

  useEffect(() => {
    if (section === "browser") setBrowserSeen(true);
  }, [section]);

  useEffect(() => {
    if (!demo) return;
    window.__demo = {
      browse: (url) => { setSection("browser"); setBrowserSeen(true); setBrowseRequest({ url, n: Date.now() }); },
      setBatchMode: (on) => { setSection("movies"); setTab("disc"); setBatchMode(on); },
      showDiscPrompt: (on) => setPrompt(on ? { letter: "D", label: "THE_LAST_LIGHTHOUSE_WS", name: "The Last Lighthouse", engine: settings?.ripEngine ?? "makemkv", shrink: true, timeoutSec: 180 } : null),
      scrollOptions: (id) => { setShowOptions(true); setOptionsFocus(id); },
      pickTitle: (i) => setSelected(i),
      setName,
      setPreset: (id) => {
        if (id === "none") void patch({ shrinkAfterRip: false });
        else void patch({ shrinkAfterRip: true, sizePreset: "high", encoder: "nvenc_h265", quality: 18 });
      },
      setSizePreset: (id) => void applySizePreset(id as SizePresetId),
      setTab: (t) => setTab(t),
      setShrinkAfterRip: (on) => void patch({ shrinkAfterRip: on }),
      showLog: setShowLog,
      expandTitle: (i) => setExpanded(i),
      addMkvs: () => {
        void addPaths([
          "C:\\Users\\Ben\\Videos\\Spindle\\The Last Lighthouse.mkv",
          "C:\\Users\\Ben\\Videos\\Spindle\\Steel Harbor.mkv",
        ]);
      },
      showAdvanced: setShowAdvanced,
      setSection,
      setGameTab: (t: "library" | "rip" | "import" | "folder" | "sets" | "saves" | "steam") => {
        setSection("games");
        setGameTab(t);
      },
      openOptions: () => setShowOptions(true),
      playFile,
      upscaleFile,
    };
  });

  async function applySizePreset(id: SizePresetId) {
    const p = sizePresetById(id);
    await patch({ sizePreset: id, quality: p.quality, targetSizeGb: id === "custom" ? settings?.targetSizeGb ?? null : null });
  }

  const nvencOk = (tools?.handbrake.nvencEncoders.length ?? 0) > 0;
  const engineOk = Boolean(settings && tools && engineReady(settings, tools));
  const toolsMissing = Boolean(section === "movies" && tab === "disc" && tools && settings && !engineOk);
  const batchShown = batchMode || (batch && batch.phase !== "off");

  if (!settings || !report) return <div className="boot">Starting Spindle…</div>;

  if (!settings.acknowledgedNotice) {
    return (
      <div className="modal-bg">
        <div className="modal">
          <h2>Before you start</h2>
          <p>Spindle is a front end. It doesn't contain any code for getting past copy protection, and it doesn't download any. For movies it runs MakeMKV (which you install yourself) and a bundled HandBrakeCLI to save a DVD you own as a file for your own use, or to make an MKV you already have smaller. For games it can read unprotected PC, PlayStation and PlayStation 2 discs, or import dumps you already made on your own console. It will not decrypt discs or handle console keys.</p>
          <p className="muted">Copy-protection laws differ by country. In the UK, copying a protected disc is not allowed, even for personal use. Spindle can't decide what's legal for you, so check your local rules before you rip a disc.</p>
          <button className="primary" onClick={() => patch({ acknowledgedNotice: true })}>I understand</button>
        </div>
      </div>
    );
  }

  const ripEstimate = chosen && settings.shrinkAfterRip ? estimateOutputBytes(titleEstimate(chosen, settings)) : null;
  const shrinkEstimates = mkvs.map((m) => ({ m, e: estimateOutputBytes(mkvEstimate(m, settings)) }));
  const shrinkTotalFrom = shrinkEstimates.reduce((a, x) => a + x.m.sizeBytes, 0);
  const shrinkTotalTo = shrinkEstimates.reduce((a, x) => a + x.e.bytes, 0);

  async function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    const paths = [...e.dataTransfer.files].map((f) => api().pathForFile(f)).filter(Boolean);
    await addPaths(paths);
  }

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo" aria-hidden />
          <div>
            <h1>Spindle</h1>
            <span className="muted">Movies and games from discs you own</span>
          </div>
        </div>
        <nav className="tabs sections" aria-label="Section">
          <button className={`tabbtn ${section === "movies" ? "on" : ""}`} onClick={() => setSection("movies")} disabled={busy && job.kind === "game"}>Movies</button>
          <button className={`tabbtn ${section === "games" ? "on" : ""}`} onClick={() => setSection("games")} disabled={busy && job.kind !== "game"}>Games</button>
          <button className={`tabbtn ${section === "player" ? "on" : ""}`} onClick={() => setSection("player")}>Player</button>
          <button className={`tabbtn ${section === "browser" ? "on" : ""}`} onClick={() => setSection("browser")}>Browser</button>
        </nav>
        {section === "movies" && (
          <nav className="tabs" aria-label="Mode">
            <button className={`tabbtn ${tab === "disc" ? "on" : ""}`} onClick={() => setTab("disc")} disabled={busy && job.kind === "shrink"}>From a disc</button>
            <button className={`tabbtn ${tab === "shrink" ? "on" : ""}`} onClick={() => setTab("shrink")} disabled={busy && job.kind === "rip"}>Make smaller</button>
            <button className={`tabbtn ${tab === "library" ? "on" : ""}`} onClick={() => setTab("library")}>Library</button>
            <button className={`tabbtn ${tab === "watch" ? "on" : ""}`} onClick={() => setTab("watch")}>Watch folders</button>
          </nav>
        )}
        <button className="opts" onClick={() => setShowOptions(true)}>Options</button>
        <div className="chips">
          {settings.ripEngine === "freemkv"
            ? <Chip ok={Boolean(tools!.freemkv?.found)} warn={tools!.freemkv?.untested} label={tools!.freemkv?.found ? `freemkv ${tools!.freemkv.version ?? ""}` : "freemkv missing"} />
            : <Chip ok={tools!.makemkv.found} label={tools!.makemkv.found ? `MakeMKV ${tools!.makemkv.version ?? ""}` : "MakeMKV missing"} />}
          <Chip ok={tools!.handbrake.found} warn={!tools!.handbrake.found} label={tools!.handbrake.found ? `HandBrake ${tools!.handbrake.version ?? ""}${tools!.handbrake.source === "bundled" ? " (bundled)" : ""}` : "HandBrake missing (needed to shrink)"} />
          <Chip ok={tools!.gpu.nvidia && nvencOk} warn label={tools!.gpu.nvidia ? (nvencOk || !tools!.handbrake.found ? tools!.gpu.name ?? "NVIDIA GPU" : `${tools!.gpu.name ?? "NVIDIA GPU"}, no NVENC in HandBrake`) : "No NVIDIA GPU found"} />
          {demo && <span className="chip demo">demo</span>}
        </div>
      </header>

      {toolsMissing && (
        <section className="setup">
          <h2>{engineLabel(settings)} is needed to rip movie DVDs</h2>
          <p className="muted">Spindle doesn't include or download a ripping program, and includes no decryption code. Choose the one you use, install it yourself, then press Check again. HandBrakeCLI is bundled with this app for shrinking.</p>
          <EngineCard settings={settings} tools={tools!} onPatch={patch} onReport={setReport} onError={setNotice} />
          <div className="tool-cards">
            <div className={`tool-card ${tools!.handbrake.found ? "ok" : ""}`}>
              <h3>HandBrakeCLI {tools!.handbrake.found ? (tools!.handbrake.source === "bundled" ? "✓ bundled" : "✓") : "(needed to shrink)"}</h3>
              <p>Makes the movie smaller, from the disc or from an MKV you already have. Spindle ships the official Windows CLI (GPL) and uses it by default. You can still pick a copy you installed yourself in Options.</p>
              {tools!.handbrake.found ? <code>{tools!.handbrake.path}</code> : (
                <div className="row">
                  <button className="primary" onClick={() => api().openDownload("handbrake")}>Open handbrake.fr download page</button>
                  <button onClick={async () => { const r = await api().browseTool("handbrake").catch((e: Error) => { setNotice(String(e.message || e)); return null; }); if (r) setReport(r); }}>I have it, find it…</button>
                </div>
              )}
            </div>
          </div>
          <div className="row">
            <button onClick={async () => { const r = await refreshTools(); if (engineReady(settings, r.tools)) await refreshDrives(); }}>Check again</button>
          </div>
        </section>
      )}

      {section === "movies" && tab === "disc" && settings.ripEngine !== "freemkv" && report.tools.makemkv.found && !report.trackRule.keepsAll && (
        <section className="banner warn">
          <div>
            <strong>MakeMKV is set to skip some audio or subtitle languages.</strong>
            <div className="muted">Spindle needs it to keep every track. This changes one line in MakeMKV's settings file and saves a backup next to it.</div>
          </div>
          <button className="primary" onClick={async () => { const r = await api().keepAllTracks(); if (!r.ok) setNotice(r.error || "Couldn't update the settings."); await refreshTools(); }}>Keep all tracks</button>
        </section>
      )}

      {section === "movies" && notice && (
        <section className="banner err">
          <div>{notice}</div>
          <button onClick={() => setNotice(null)}>Dismiss</button>
        </section>
      )}

      {section === "movies" && (tab === "disc" && batchShown ? (
        <main>
          <BatchPanel settings={settings} state={batch} job={job} engineName={engineLabel(settings)} engineOk={engineOk} onClose={() => setBatchMode(false)} onError={setNotice} />
          <div className="side">
            <ProgressCard job={job} settings={settings} showLog={showLog} setShowLog={setShowLog} logLines={logLines} logRef={logRef} shrinkOn={batch?.options.shrink ?? settings.shrinkAfterRip} onPlay={playFile} />
          </div>
        </main>
      ) : tab === "disc" ? (
        <main>
          <section className="card disc">
            <div className="card-head">
              <h2>1. Disc <span className="muted small engine-tag">via {engineLabel(settings)}</span></h2>
              <div className="row">
                <button disabled={!engineOk || busy} onClick={() => setBatchMode(true)}>Batch…</button>
                <button disabled={!engineOk || busy} onClick={() => refreshDrives()}>Refresh drives</button>
              </div>
            </div>
            {drives.length === 0 ? (
              <p className="muted">{driveError || (engineOk ? "No optical drive found. Plug one in, then press Refresh drives." : `Set up ${engineLabel(settings)} first.`)}</p>
            ) : (
              <div className="row">
                <select value={driveIndex ?? ""} onChange={(e) => { setDriveIndex(Number(e.target.value)); setRead(null); setSelected(null); }} disabled={busy}>
                  {drives.map((d) => (
                    <option key={d.index} value={d.index}>
                      {d.device} {d.driveName}{d.state === "inserted" ? ` — ${d.discName || "disc"}` : d.state === "empty" ? " — empty" : ""}
                    </option>
                  ))}
                </select>
                <button id="read-disc" className="primary" disabled={!drive || (drive.state !== "inserted" && drive.state !== "unknown") || reading || busy} onClick={readDisc}>
                  {reading ? "Reading disc…" : "Read disc"}
                </button>
              </div>
            )}
            {reading && <p className="muted">Reading the disc can take a minute or two. Spindle hasn't frozen.</p>}
            {read?.error && <p className="error-text">{read.error}</p>}
            {read && read.disc.problems.length > 0 && !read.error && settings.ripEngine === "freemkv" && read.disc.problems.map((p) => <p key={p} className="warn-text small">⚠ {p}</p>)}

            {titles.length > 0 && pick && (
              <>
                <div className={`pick ${pick.confidence}`}>
                  <span className="badge">{pick.confidence === "high" ? "Main movie found" : pick.confidence === "medium" ? "Check this pick" : "Not sure"}</span>
                  <span>{pick.summary}</span>
                </div>
                <table className="titles">
                  <thead>
                    <tr><th /><th>Title</th><th>Length</th><th>Chapters</th><th>Size</th><th>Audio</th><th>Subs</th><th /></tr>
                  </thead>
                  <tbody>
                    {titles.map((t) => (
                      <TitleRow key={t.index} t={t} isMain={pick.index === t.index} selected={selected === t.index} expanded={expanded === t.index}
                        reasons={pick.scores.find((s) => s.index === t.index)?.reasons ?? []}
                        disabled={busy} onSelect={() => setSelected(t.index)} onExpand={() => setExpanded(expanded === t.index ? null : t.index)} />
                    ))}
                  </tbody>
                </table>
                <p className="muted small">Pick any other row to rip it instead. Titles under {Math.round(settings.minLengthSec / 60)} minutes are hidden.</p>
              </>
            )}
          </section>

          <div className="side">
            <section className="card output">
              <h2>2. Save as</h2>
              <label>Movie name
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Movie name" disabled={busy} />
              </label>
              <MovieDetailsPanel
                enabled={settings.movieDetails}
                seed={name}
                durationSec={chosen?.durationSec}
                disabled={busy}
                secrets={secrets}
                onSecrets={async () => setSecrets(await api().secretStatus())}
                onToggle={(on) => { void patch({ movieDetails: on }); if (!on) setPicked(null); }}
                onPick={setPicked}
                picked={picked}
              />
              <label>Folder
                <div className="row">
                  <input readOnly value={settings.outputDir} />
                  <button disabled={busy} onClick={async () => { const f = await api().chooseFolder(); if (f) await patch({ outputDir: f }); }}>Choose…</button>
                </div>
              </label>
              <label className="check shrink-toggle">
                <input type="checkbox" checked={settings.shrinkAfterRip} disabled={busy} onChange={(e) => patch({ shrinkAfterRip: e.target.checked })} />
                Shrink after ripping
              </label>
              {settings.shrinkAfterRip ? (
                <>
                  <ShrinkControls settings={settings} nvenc={tools!.handbrake.nvencEncoders} handbrake={tools!.handbrake.found} disabled={busy} advanced={showAdvanced} onAdvanced={setShowAdvanced} onPatch={patch} onPreset={applySizePreset} />
                  {ripEstimate && chosen && (
                    <p className={`estimate ${ripEstimate.mayNotShrink ? "warn" : ""}`}>
                      {ripEstimate.mayNotShrink
                        ? "This setting may not make the file smaller than the lossless rip."
                        : `About ${formatBytes(ripEstimate.bytes)} after shrinking${chosen.sizeBytes ? ` · from ${formatBytes(chosen.sizeBytes)}, ${formatSaved(chosen.sizeBytes, ripEstimate.bytes)}` : ""}`}
                      {ripEstimate.note ? ` ${ripEstimate.note}` : ""}
                    </p>
                  )}
                  <label className="check"><input type="checkbox" checked={settings.keepLossless} disabled={busy} onChange={(e) => patch({ keepLossless: e.target.checked })} /> Also keep the original lossless copy</label>
                </>
              ) : (
                <p className="muted small">The file will be a lossless copy of the disc, usually 4–8 GB. Turn on Shrink after ripping to make it smaller with your GPU.</p>
              )}
              <label className="check"><input type="checkbox" checked={settings.ejectWhenDone} disabled={busy} onChange={(e) => patch({ ejectWhenDone: e.target.checked })} /> Eject the disc when done</label>
              <p className="muted small keep">Always kept: every audio track, every subtitle track and the chapter marks.{settings.shrinkAfterRip && settings.audioMode === "copy" ? " Audio is copied as it is, not re-encoded." : ""}{settings.shrinkAfterRip && settings.audioMode !== "copy" ? " Audio is re-encoded to stereo to save more." : ""}</p>

              {!busy || job.kind === "shrink" ? (
                <button className="go" disabled={!chosen || !engineOk || (settings.shrinkAfterRip && !tools!.handbrake.found) || busy} onClick={startRip}>
                  {job.stage === "done" && job.kind !== "shrink" ? "Rip another copy" : settings.shrinkAfterRip ? "Rip and shrink" : "Rip movie"}
                  {chosen && <small>{formatDuration(chosen.durationSec)} · {settings.shrinkAfterRip && ripEstimate ? `about ${formatBytes(ripEstimate.bytes)}` : formatBytes(chosen.sizeBytes)}</small>}
                </button>
              ) : (
                <button className="stop" onClick={() => api().cancelJob()}>Cancel</button>
              )}
            </section>
            <ProgressCard job={job} settings={settings} showLog={showLog} setShowLog={setShowLog} logLines={logLines} logRef={logRef} shrinkOn={settings.shrinkAfterRip} onPlay={playFile} />
          </div>
        </main>
      ) : tab === "shrink" ? (
        <main>
          <section className="card files">
            <div className="card-head">
              <h2>1. Files to make smaller</h2>
              <button disabled={busy} onClick={async () => { const picked = await api().pickMkvs(); if (picked?.length) await addPaths(picked); }}>Add MKV files…</button>
            </div>
            <div
              className={`drop ${dragOver ? "over" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
            >
              Drop MKV files here, or use Add MKV files…
            </div>
            {mkvs.length === 0 ? (
              <p className="muted">No files yet. You can shrink a movie you already ripped, or any other MKV.</p>
            ) : (
              <ul className="mkv-list">
                {shrinkEstimates.map(({ m, e }) => (
                  <li key={m.path}>
                    <div className="mkv-name">{m.name}</div>
                    <div className="muted small">
                      {formatBytes(m.sizeBytes)}
                      {m.durationSec ? ` · ${formatDuration(m.durationSec)}` : ""}
                      {m.audioTracks ? ` · ${m.audioTracks} audio` : ""}
                      {m.subtitleTracks ? ` · ${m.subtitleTracks} subs` : ""}
                      {" → "}
                      {e.mayNotShrink ? "may not get smaller" : `about ${formatBytes(e.bytes)}`}
                    </div>
                    {m.error && <div className="error-text">{m.error}</div>}
                    <span className="item-actions">
                      <button className="link" disabled={Boolean(m.error)} onClick={() => playFile(m.path)}>Play</button>
                      <button className="link" disabled={busy} onClick={() => setMkvs((cur) => cur.filter((x) => x.path !== m.path))}>Remove</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {mkvs.length > 1 && (
              <p className="estimate">Together: {formatBytes(shrinkTotalFrom)} → about {formatBytes(shrinkTotalTo)} · {formatSaved(shrinkTotalFrom, shrinkTotalTo)}</p>
            )}
          </section>

          <div className="side">
            <section className="card output">
              <h2>2. How small</h2>
              <ShrinkControls settings={settings} nvenc={tools!.handbrake.nvencEncoders} handbrake={tools!.handbrake.found} disabled={busy} advanced={showAdvanced} onAdvanced={setShowAdvanced} onPatch={patch} onPreset={applySizePreset} />
              <MovieDetailsPanel
                enabled={settings.movieDetails}
                seed={mkvs[0]?.name || ""}
                durationSec={mkvs[0]?.durationSec}
                disabled={busy}
                secrets={secrets}
                onSecrets={async () => setSecrets(await api().secretStatus())}
                onToggle={(on) => { void patch({ movieDetails: on }); if (!on) setPicked(null); }}
                onPick={setPicked}
                picked={picked}
              />
              <label>Save to
                <select
                  disabled={busy}
                  value={settings.shrinkOutputDir ? "folder" : "beside"}
                  onChange={async (e) => {
                    if (e.target.value === "beside") await patch({ shrinkOutputDir: null });
                    else {
                      const f = await api().chooseFolder();
                      if (f) await patch({ shrinkOutputDir: f });
                    }
                  }}
                >
                  <option value="beside">Beside the original, as “Name (smaller).mkv”</option>
                  <option value="folder">{settings.shrinkOutputDir ? settings.shrinkOutputDir : "A folder I choose…"}</option>
                </select>
              </label>
              {settings.shrinkOutputDir && (
                <div className="row">
                  <input readOnly value={settings.shrinkOutputDir} />
                  <button disabled={busy} onClick={async () => { const f = await api().chooseFolder(); if (f) await patch({ shrinkOutputDir: f }); }}>Choose…</button>
                </div>
              )}
              <label className="check">
                <input type="checkbox" checked={settings.deleteOriginal} disabled={busy} onChange={(e) => patch({ deleteOriginal: e.target.checked })} />
                Delete the original after a successful shrink
              </label>
              {settings.deleteOriginal && <p className="warn-text">The original is permanently deleted only after the new file is saved and its tracks have been checked. If anything looks wrong, it is kept.</p>}
              <p className="muted small keep">Always kept: every audio track, every subtitle track and the chapter marks. Files are never overwritten.</p>

              {!busy || job.kind === "rip" ? (
                <button className="go" disabled={!mkvs.length || !tools!.handbrake.found || busy} onClick={startShrink}>
                  {job.stage === "done" && job.kind === "shrink" ? "Shrink more files" : "Make smaller"}
                  {mkvs.length > 0 && <small>{mkvs.length} file{mkvs.length === 1 ? "" : "s"} · about {formatBytes(shrinkTotalTo)}</small>}
                </button>
              ) : (
                <button className="stop" onClick={() => api().cancelJob()}>Cancel</button>
              )}
            </section>
            <ProgressCard job={job} settings={settings} showLog={showLog} setShowLog={setShowLog} logLines={logLines} logRef={logRef} shrinkOn onPlay={playFile} />
          </div>
        </main>
      ) : tab === "watch" ? (
        <WatchView settings={settings} nvenc={tools!.handbrake.nvencEncoders} onSettings={setSettings} />
      ) : (
        <main className="single">
          <LibraryView folder={settings.outputDir} onPlay={playFile} onUpscale={upscaleFile} />
        </main>
      ))}
      {browserSeen && <BrowserView active={section === "browser"} request={browseRequest} />}
      {prompt && (
        <div className="modal-bg soft">
          <div className="modal prompt-modal">
            <DiscPromptBody info={prompt} onChoose={(c) => { setPrompt(null); void api().chooseDisc(c); }} />
          </div>
        </div>
      )}
      <div className={section === "player" ? "player-wrap" : "player-wrap hidden"}>
        <PlayerView active={section === "player"} request={playRequest} aiRequest={aiRequest} demo={demo} />
      </div>
      {section === "games" && settings && (
        <GamesView
          initialTab={gameTab}
          gamesDir={settings.gamesDir}
          compressToChd={settings.compressToChd}
          busyMovie={busy && job.kind !== "game"}
          onPatchDir={async () => { const f = await api().chooseFolder(); if (f) await patch({ gamesDir: f }); }}
          onPatchChd={(on) => void patch({ compressToChd: on })}
          settings={settings ?? undefined}
          onSettings={setSettings}
        />
      )}
      {showOptions && settings && (
        <OptionsModal
          settings={settings ?? undefined}
          tools={tools!}
          secrets={secrets}
          onClose={() => setShowOptions(false)}
          onPatch={patch}
          onSecrets={async () => setSecrets(await api().secretStatus())}
          onTools={async () => setReport(await api().detectTools())}
          onReport={setReport}
          onSettings={setSettings}
          onError={setNotice}
          platform={platform}
          focus={optionsFocus}
        />
      )}
      <footer className="muted small">Spindle {version} · bundled HandBrakeCLI, chdman, VLC engine (no libdvdcss), FFmpeg and Real-ESRGAN (see licences) · includes no decryption code · MakeMKV and freemkv are separate programs you install yourself</footer>
    </div>
  );
}

function ShrinkControls({ settings, nvenc, handbrake, disabled, advanced, onAdvanced, onPatch, onPreset }: {
  settings: Settings;
  nvenc: string[];
  handbrake: boolean;
  disabled: boolean;
  advanced: boolean;
  onAdvanced: (on: boolean) => void;
  onPatch: (p: Partial<Settings>) => void;
  onPreset: (id: SizePresetId) => void;
}) {
  const preset = sizePresetById(settings.sizePreset);
  return (
    <>
      <div className="sizes" role="group" aria-label="Size">
        {SIZE_PRESETS.map((p) => (
          <button key={p.id} type="button" className={`sizebtn ${settings.sizePreset === p.id ? "on" : ""}`} disabled={disabled || !handbrake} onClick={() => onPreset(p.id)}>
            <strong>{p.label}</strong>
            {p.id !== "custom" && <span>~{p.id === "high" ? "3–4 GB" : `${p.typicalGb} GB`}</span>}
          </button>
        ))}
      </div>
      <p className="muted small">{preset.detail}</p>
      <div className="two">
        <label>Encoder
          <select value={settings.encoder} disabled={disabled || !handbrake} onChange={(e) => onPatch({ encoder: e.target.value as EncoderId, hwAuto: false })}>
            {ENCODERS.map((enc) => {
              const noNv = enc.needsNvenc && handbrake && !nvenc.includes(enc.id);
              return <option key={enc.id} value={enc.id} disabled={!handbrake || Boolean(noNv)}>{enc.label}{!handbrake ? " (needs HandBrakeCLI)" : noNv ? " (no NVENC found)" : ""}</option>;
            })}
          </select>
        </label>
        <label>Audio
          <select value={settings.audioMode} disabled={disabled} onChange={(e) => onPatch({ audioMode: e.target.value as AudioMode })}>
            {AUDIO_MODES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </label>
      </div>
      <p className="muted small">{ENCODERS.find((e) => e.id === settings.encoder)?.detail} {AUDIO_MODES.find((a) => a.id === settings.audioMode)?.detail}</p>
      <button className="link" type="button" onClick={() => onAdvanced(!advanced)}>{advanced ? "Hide advanced" : "Advanced quality…"}</button>
      {advanced && (
        <div className="advanced">
          <label>Quality (lower is larger and sharper)
            <div className="row">
              <input type="range" min={QUALITY_MIN} max={QUALITY_MAX} value={settings.quality} disabled={disabled || Boolean(settings.targetSizeGb)}
                onChange={(e) => onPatch({ sizePreset: "custom", quality: Number(e.target.value), targetSizeGb: null })} />
              <span className="cq">{settings.quality}</span>
            </div>
          </label>
          <label>Or aim for a target size (GB)
            <input type="number" min={0.2} max={40} step={0.1} placeholder="e.g. 1.5" disabled={disabled}
              value={settings.targetSizeGb ?? ""}
              onChange={(e) => {
                const v = e.target.value === "" ? null : Number(e.target.value);
                onPatch({ sizePreset: "custom", targetSizeGb: v && v > 0 ? v : null });
              }} />
          </label>
        </div>
      )}
    </>
  );
}

function ProgressCard({ job, settings, showLog, setShowLog, logLines, logRef, shrinkOn, onPlay }: {
  job: JobState; settings: Settings; showLog: boolean; setShowLog: (v: boolean) => void; logLines: string[]; logRef: React.RefObject<HTMLDivElement | null>; shrinkOn: boolean; onPlay: (p: string) => void;
}) {
  if (job.stage === "idle" && !logLines.length) return null;
  const shrinkStep = job.kind === "shrink" || shrinkOn;
  return (
    <section className={`card progress ${job.stage}`}>
      <div className="card-head">
        <h2>{job.stage === "done" ? "Done" : job.stage === "failed" ? "Failed" : job.stage === "cancelled" ? "Cancelled" : job.stage === "idle" ? "Log" : "Working"}{job.movieName ? `: ${job.movieName}` : ""}</h2>
        <button onClick={() => setShowLog(!showLog)}>{showLog ? "Hide log" : "Show log"}</button>
      </div>
      {job.kind !== "shrink" && (
        <div className="steps">
          <Step label="Rip from disc" state={job.stage === "ripping" ? "now" : job.stage === "idle" ? "todo" : job.stage === "failed" && job.percent < 50 ? "bad" : "done"} />
          {shrinkStep && <Step label="Make smaller" state={job.stage === "encoding" ? "now" : job.stage === "finishing" || job.stage === "done" ? "done" : "todo"} />}
          <Step label="Save and check" state={job.stage === "finishing" ? "now" : job.stage === "done" ? "done" : "todo"} />
        </div>
      )}
      {job.kind === "shrink" && job.queueTotal ? <p className="muted small">File {(job.queueIndex ?? 0) + 1} of {job.queueTotal}</p> : null}
      <div className={`bar ${job.indeterminate ? "indeterminate" : ""}`}><div style={{ width: job.indeterminate ? undefined : `${Math.min(100, job.percent)}%` }} /></div>
      <div className="bar-meta">
        <span>{job.stageLabel}{job.engine === "freemkv" && job.stage === "ripping" ? " (freemkv)" : ""}</span>
        <span>{job.indeterminate ? "size unknown" : `${Math.round(job.percent)}%`}{job.fps ? ` · ${Math.round(job.fps)} fps` : ""}{job.eta ? ` · ${job.eta} left` : ""}</span>
      </div>
      {job.error && <p className="error-text">{job.error}</p>}
      {job.warnings.map((w) => <p key={w} className="warn-text">⚠ {w}</p>)}
      {job.queue && job.queue.length > 0 && (
        <ul className="queue-list">
          {job.queue.map((q) => (
            <li key={q.path} className={q.status}>
              <span>{q.status === "done" ? "✓" : q.status === "failed" ? "✕" : q.status === "encoding" ? "●" : q.status === "cancelled" ? "–" : "○"} {q.name}</span>
              <span className="muted small">
                {q.status === "done" && q.outputPath ? <button className="link" onClick={() => onPlay(q.outputPath!)}>Play</button> : null}{" "}
                {q.status === "done" && q.outputBytes !== undefined
                  ? `${formatBytes(q.sourceBytes)} → ${formatBytes(q.outputBytes)}${q.savedPercent ? ` · ${q.savedPercent}% smaller` : ""}`
                  : q.error || q.status}
              </span>
            </li>
          ))}
        </ul>
      )}
      {job.stage === "done" && (
        <div className="outputs">
          {job.sourceBytes && job.outputBytes ? (
            <p className="saved">{formatBytes(job.sourceBytes)} → {formatBytes(job.outputBytes)} · {formatSaved(job.sourceBytes, job.outputBytes)}</p>
          ) : null}
          {job.outputs.map((o) => (
            <div key={o} className="row">
              <code>{o}</code>
              {/\.(mkv|mp4|m4v)$/i.test(o) && <button className="primary" onClick={() => onPlay(o)}>Play</button>}
              <button onClick={() => api().reveal(o)}>Show in folder</button>
            </div>
          ))}
          {job.kind !== "shrink" && settings.ejectWhenDone && <p className="muted small">The disc is ejected when the file is saved.</p>}
        </div>
      )}
      {showLog && <div className="log" ref={logRef}>{logLines.length ? logLines.map((l, i) => <div key={i}>{l}</div>) : <div className="muted">No output yet.</div>}</div>}
    </section>
  );
}

function Chip({ ok, warn, label }: { ok: boolean; warn?: boolean; label: string }) {
  return <span className={`chip ${ok ? "ok" : warn ? "warn" : "bad"}`}><i />{label}</span>;
}

function Step({ label, state }: { label: string; state: "todo" | "now" | "done" | "bad" }) {
  return <span className={`step ${state}`}>{state === "done" ? "✓" : state === "bad" ? "✕" : state === "now" ? "●" : "○"} {label}</span>;
}

function TitleRow({ t, isMain, selected, expanded, reasons, disabled, onSelect, onExpand }: {
  t: TitleInfo; isMain: boolean; selected: boolean; expanded: boolean; reasons: string[]; disabled: boolean; onSelect: () => void; onExpand: () => void;
}) {
  const audio = t.streams.filter((s) => s.kind === "audio");
  const subs = t.streams.filter((s) => s.kind === "subtitle");
  const label = useMemo(() => (isMain ? "Main" : ""), [isMain]);
  return (
    <>
      <tr className={`${selected ? "sel" : ""} ${isMain ? "main" : ""}`} onClick={() => !disabled && onSelect()}>
        <td><input type="radio" name="title" checked={selected} disabled={disabled} onChange={onSelect} aria-label={`Title ${t.index + 1}`} /></td>
        <td>#{t.index + 1} {label && <span className="tag">{label}</span>}</td>
        <td>{formatDuration(t.durationSec)}</td>
        <td>{t.chapters}</td>
        <td>{formatBytes(t.sizeBytes)}</td>
        <td>{audio.length}</td>
        <td>{subs.length}</td>
        <td><button className="link" onClick={(e) => { e.stopPropagation(); onExpand(); }}>{expanded ? "Hide" : "Details"}</button></td>
      </tr>
      {expanded && (
        <tr className="detail"><td /><td colSpan={7}>
          <div className="streams">
            <div><strong>Audio</strong>{audio.map((s) => <div key={s.index}>{s.langName || s.langCode || "Unknown"} · {s.codec} {s.description || ""}</div>)}</div>
            <div><strong>Subtitles</strong>{subs.length ? subs.map((s) => <div key={s.index}>{s.langName || s.langCode || "Unknown"}</div>) : <div className="muted">None</div>}</div>
            <div><strong>Why</strong>{reasons.length ? reasons.map((r) => <div key={r}>{r}</div>) : <div className="muted">Not a candidate</div>}</div>
          </div>
        </td></tr>
      )}
    </>
  );
}


function OptionsModal({ settings, tools, secrets, onClose, onPatch, onSecrets, onTools, onReport, onSettings, onError, platform, focus }: {
  settings: Settings;
  tools: NonNullable<ToolReport["tools"]>;
  secrets: SecretStatus | null;
  onClose: () => void;
  onPatch: (p: Partial<Settings>) => void;
  onSecrets: () => Promise<void>;
  onTools: () => Promise<void>;
  onReport: (r: ToolReport) => void;
  onSettings: (s: Settings) => void;
  onError: (m: string) => void;
  platform: string;
  focus: string | null;
}) {
  useEffect(() => {
    if (focus) window.setTimeout(() => document.getElementById(focus)?.scrollIntoView({ block: "start" }), 30);
  }, [focus]);
  const [tmdb, setTmdb] = useState("");
  const [igdbId, setIgdbId] = useState("");
  const [igdbSecret, setIgdbSecret] = useState("");
  const api = () => window.spindle;
  const [ssUser, setSsUser] = useState("");
  const [ssPass, setSsPass] = useState("");
  const [ssDev, setSsDev] = useState("");
  const [ssDevPass, setSsDevPass] = useState("");
  const [raKey, setRaKey] = useState("");
  async function save2(id: import("../shared/secrets").SecretId, value: string) {
    const r = await api().setSecret(id, value);
    if (!r.ok) onError(r.error || "Couldn't save.");
    await onSecrets();
  }
  async function save(id: "tmdb" | "igdbClientId" | "igdbClientSecret", value: string) {
    const r = await api().setSecret(id, value);
    if (r.ok) {
      if (id === "tmdb") setTmdb("");
      if (id === "igdbClientId") setIgdbId("");
      if (id === "igdbClientSecret") setIgdbSecret("");
      await onSecrets();
    }
  }
  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal wide">
        <h2>Options</h2>
        <h3 id="opt-engine">Rip engine</h3>
        <EngineCard settings={settings} tools={tools} onPatch={onPatch} onReport={onReport} onError={onError} />
        <h3 id="opt-hardware">Hardware</h3>
        <HardwarePanel settings={settings} nvenc={tools.handbrake.nvencEncoders} onSettings={onSettings} />
        <h3 id="opt-background">Background</h3>
        <BackgroundSettings settings={settings} onPatch={onPatch} platform={platform} />
        <h3 id="opt-timeouts">Disc reading timeouts</h3>
        <p className="muted small">Protected DVDs can take several minutes to scan, and a drive needs time to spin up a new disc. Spindle waits this long before it gives up and says why. A rip itself is never stopped for being quiet.</p>
        <div className="row">
          <label className="inline">Scan a disc (minutes)
            <input type="number" min={1} max={360} style={{ width: 80 }} value={Math.round((settings.discScanTimeoutSec ?? 1800) / 60)} onChange={(e) => onPatch({ discScanTimeoutSec: Math.max(1, Number(e.target.value) || 30) * 60 })} />
          </label>
          <label className="inline">List drives (minutes)
            <input type="number" min={1} max={60} style={{ width: 80 }} value={Math.round((settings.driveListTimeoutSec ?? 300) / 60)} onChange={(e) => onPatch({ driveListTimeoutSec: Math.max(1, Number(e.target.value) || 5) * 60 })} />
          </label>
          <label className="inline">Wait for a disc to spin up (seconds)
            <input type="number" min={10} max={1800} style={{ width: 80 }} value={settings.driveReadyWaitSec ?? 120} onChange={(e) => onPatch({ driveReadyWaitSec: Math.max(10, Number(e.target.value) || 120) })} />
          </label>
        </div>
        <h3>HandBrake</h3>
        <label className="check">
          <input type="checkbox" checked={settings.useBundledHandbrake} onChange={async (e) => { await onPatch({ useBundledHandbrake: e.target.checked }); await onTools(); }} />
          Use the HandBrakeCLI bundled with Spindle
        </label>
        <p className="muted small">{tools.handbrake.found ? `${tools.handbrake.source === "bundled" ? "Bundled" : "Installed"} ${tools.handbrake.version ?? ""} — ${tools.handbrake.path}` : "Not found."} Licensed under the GPL; see the licences folder in the install.</p>
        <div className="row">
          <button onClick={async () => { const r = await api().browseTool("handbrake"); if (r) await onTools(); }}>Use a different HandBrakeCLI…</button>
        </div>
        <h3>Movie details</h3>
        <label className="check">
          <input type="checkbox" checked={settings.movieDetails} onChange={(e) => onPatch({ movieDetails: e.target.checked })} />
          Look up title, year, overview and poster (TMDb)
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.plexFolders} onChange={(e) => onPatch({ plexFolders: e.target.checked })} />
          Save as Title (Year)/Title (Year).mkv with poster.jpg
        </label>
        <p className="muted small">Needs a free API key from themoviedb.org. {secrets?.keys.tmdb ? "A key is saved on this computer." : "No key saved yet."} {secrets && !secrets.available ? "This computer can’t encrypt stored keys, so Spindle won’t save them." : ""}</p>
        <div className="row">
          <input type="password" autoComplete="off" placeholder="TMDb API key" value={tmdb} onChange={(e) => setTmdb(e.target.value)} />
          <button className="primary" disabled={!tmdb.trim()} onClick={() => void save("tmdb", tmdb)}>Save</button>
          <button onClick={() => api().openDownload("tmdb")}>Get a key…</button>
        </div>
        <h3 id="opt-games">Game details</h3>
        <p className="muted small">Optional. IGDB uses a free Twitch developer client ID and secret. ScreenScraper needs your ScreenScraper account plus developer credentials that ScreenScraper issues to application developers (ask on their forum). Credentials are stored encrypted on this computer.</p>
        {([
          ["screenscraperUser", "ScreenScraper username", ssUser, setSsUser, false],
          ["screenscraperPassword", "ScreenScraper password", ssPass, setSsPass, true],
          ["screenscraperDevId", "ScreenScraper developer ID", ssDev, setSsDev, true],
          ["screenscraperDevPassword", "ScreenScraper developer password", ssDevPass, setSsDevPass, true],
        ] as const).map(([id, ph, val, setVal, pw]) => (
          <div className="row" key={id}>
            <input type={pw ? "password" : "text"} placeholder={ph} autoComplete="off" value={val} onChange={(e) => setVal(e.target.value)} />
            <button disabled={!val.trim()} onClick={() => void save2(id, val).then(() => setVal(""))}>Save</button>
            {id === "screenscraperUser" && <button onClick={() => api().openDownload("screenscraper")}>ScreenScraper…</button>}
          </div>
        ))}
        <p className="muted small">Saved: IGDB {secrets?.keys.igdbClientId ? "✓" : "—"} · ScreenScraper account {secrets?.keys.screenscraperUser ? "✓" : "—"} · ScreenScraper developer {secrets?.keys.screenscraperDevId ? "✓" : "—"}</p>
        <div className="row">
          <input type="password" autoComplete="off" placeholder="IGDB / Twitch client ID" value={igdbId} onChange={(e) => setIgdbId(e.target.value)} />
          <button disabled={!igdbId.trim()} onClick={() => void save("igdbClientId", igdbId)}>Save</button>
        </div>
        <div className="row">
          <input type="password" autoComplete="off" placeholder="IGDB / Twitch client secret" value={igdbSecret} onChange={(e) => setIgdbSecret(e.target.value)} />
          <button disabled={!igdbSecret.trim()} onClick={() => void save("igdbClientSecret", igdbSecret)}>Save</button>
          <button onClick={() => api().openDownload("igdb")}>Twitch console…</button>
        </div>
        <h3>Games folder and chdman</h3>
        <div className="row">
          <input readOnly value={settings.gamesDir} />
          <button onClick={async () => { const f = await api().chooseFolder(); if (f) onPatch({ gamesDir: f }); }}>Choose…</button>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.compressToChd} onChange={(e) => onPatch({ compressToChd: e.target.checked })} />
          Compress CD/DVD images to CHD with the bundled chdman
        </label>
        <p className="muted small">chdman comes from MAME and is included with its licences. DolphinTool (for RVZ) and all emulators and BIOS files are not bundled.</p>
        <label>chdman used for CHD compression</label>
        <div className="row">
          <input readOnly value={tools.chdman.found ? `${tools.chdman.source === "bundled" ? "Bundled" : "Your own"} ${tools.chdman.version ?? ""} — ${tools.chdman.path}` : "Not found"} />
          <button onClick={async () => { if (await api().browseTool("chdman")) await onTools(); }}>Choose chdman…</button>
          {settings.chdmanPath && <button onClick={() => void onPatch({ chdmanPath: undefined })}>Use bundled</button>}
          <button onClick={() => api().openDownload("mame")}>MAME…</button>
        </div>
        <h3 id="opt-ra">RetroAchievements</h3>
        <label className="check">
          <input type="checkbox" checked={!!settings.raEnabled} onChange={(e) => onPatch({ raEnabled: e.target.checked })} />
          Turn on RetroAchievements in the emulator at launch (DuckStation, PCSX2; Dolphin uses its own RetroAchievements settings)
        </label>
        <label className="check">
          <input type="checkbox" checked={!!settings.raHardcore} disabled={!settings.raEnabled} onChange={(e) => onPatch({ raHardcore: e.target.checked })} />
          Hardcore mode (no save states or cheats); unticked = softcore
        </label>
        <div className="row">
          <input placeholder="RetroAchievements username" autoComplete="off" value={settings.raUser || ""} onChange={(e) => onPatch({ raUser: e.target.value })} />
        </div>
        <div className="row">
          <input type="password" placeholder="RetroAchievements Web API key" autoComplete="off" value={raKey} onChange={(e) => setRaKey(e.target.value)} />
          <button disabled={!raKey.trim()} onClick={() => void save2("raApiKey", raKey).then(() => setRaKey(""))}>Save key</button>
          <button onClick={() => api().openDownload("retroachievements")}>Get key…</button>
        </div>
        <RaCheck />
        <p className="muted small">The Web API key lets Spindle check the login here. You still sign in to RetroAchievements inside each emulator once; Spindle never stores your RetroAchievements password. Playtime is tracked by Spindle from launch to exit whether or not RetroAchievements is on.</p>
        <div className="row">
          <button className="primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
