import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiscRead, ToolReport } from "../shared/api";
import { formatBytes, formatDuration } from "../shared/duration";
import { prettyDiscName } from "../shared/naming";
import { AUDIO_MODES, ENCODERS, QUALITY_MAX, QUALITY_MIN, SIZE_PRESETS, estimateOutputBytes, formatSaved, sizePresetById, type EstimateInput } from "../shared/size";
import type { AudioMode, DriveInfo, EncoderId, JobState, MkvInfo, Settings, SizePresetId, TitleInfo } from "../shared/types";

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
  const [tab, setTab] = useState<"disc" | "shrink">("disc");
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
    refreshTools().then((r) => {
      if (r.tools.makemkv.found) void refreshDrives();
    });
    const offS = a.onJobState(setJob);
    const offL = a.onLog((l) => setLogLines((prev) => [...prev.slice(-400), l]));
    return () => {
      offS();
      offL();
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
    const r = await api().startJob({ driveIndex, titleIndex: selected, movieName: name });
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
    const r = await api().startShrink({ paths: mkvs.filter((m) => !m.error).map((m) => m.path) });
    if (!r.ok) setNotice(r.error || "Couldn't start.");
    else setNotice(null);
  }

  useEffect(() => {
    if (!demo) return;
    window.__demo = {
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
    };
  });

  async function applySizePreset(id: SizePresetId) {
    const p = sizePresetById(id);
    await patch({ sizePreset: id, quality: p.quality, targetSizeGb: id === "custom" ? settings?.targetSizeGb ?? null : null });
  }

  const nvencOk = (tools?.handbrake.nvencEncoders.length ?? 0) > 0;
  const toolsMissing = tools && (!tools.makemkv.found || !tools.handbrake.found);

  if (!settings || !report) return <div className="boot">Starting Spindle…</div>;

  if (!settings.acknowledgedNotice) {
    return (
      <div className="modal-bg">
        <div className="modal">
          <h2>Before you start</h2>
          <p>Spindle is a front end. It doesn't contain any code for getting past copy protection, and it doesn't download any. It runs MakeMKV and HandBrake, which you install yourself, to save a DVD you own as a file for your own use, or to make an MKV you already have smaller.</p>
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
            <span className="muted">DVD to MKV, or make a file smaller</span>
          </div>
        </div>
        <nav className="tabs" aria-label="Mode">
          <button className={`tabbtn ${tab === "disc" ? "on" : ""}`} onClick={() => setTab("disc")} disabled={busy && job.kind === "shrink"}>From a disc</button>
          <button className={`tabbtn ${tab === "shrink" ? "on" : ""}`} onClick={() => setTab("shrink")} disabled={busy && job.kind === "rip"}>Make smaller</button>
        </nav>
        <div className="chips">
          <Chip ok={tools!.makemkv.found} label={tools!.makemkv.found ? `MakeMKV ${tools!.makemkv.version ?? ""}` : "MakeMKV missing"} />
          <Chip ok={tools!.handbrake.found} warn={!tools!.handbrake.found} label={tools!.handbrake.found ? `HandBrake ${tools!.handbrake.version ?? ""}` : "HandBrake missing (needed to shrink)"} />
          <Chip ok={tools!.gpu.nvidia && nvencOk} warn label={tools!.gpu.nvidia ? (nvencOk || !tools!.handbrake.found ? tools!.gpu.name ?? "NVIDIA GPU" : `${tools!.gpu.name ?? "NVIDIA GPU"}, no NVENC in HandBrake`) : "No NVIDIA GPU found"} />
          {demo && <span className="chip demo">demo</span>}
        </div>
      </header>

      {toolsMissing && (
        <section className="setup">
          <h2>Set up the tools</h2>
          <p className="muted">Spindle doesn't include or download these. Install them from their official sites, then press Check again.</p>
          <div className="tool-cards">
            <div className={`tool-card ${tools!.makemkv.found ? "ok" : ""}`}>
              <h3>MakeMKV {tools!.makemkv.found ? "✓" : "(needed to rip a disc)"}</h3>
              <p>Reads the disc and saves the movie as MKV. Free while it is in beta, using a current beta key from the MakeMKV forum, or buy a key from the author.</p>
              {tools!.makemkv.found ? <code>{tools!.makemkv.path}</code> : (
                <div className="row">
                  <button className="primary" onClick={() => api().openDownload("makemkv")}>Open makemkv.com download page</button>
                  <button onClick={async () => { const r = await api().browseTool("makemkv").catch((e: Error) => { setNotice(String(e.message || e)); return null; }); if (r) setReport(r); }}>I have it, find it…</button>
                </div>
              )}
            </div>
            <div className={`tool-card ${tools!.handbrake.found ? "ok" : ""}`}>
              <h3>HandBrakeCLI {tools!.handbrake.found ? "✓" : "(needed to shrink)"}</h3>
              <p>Makes the movie smaller, from the disc or from an MKV you already have. Get the "Command Line Version" for Windows.</p>
              {tools!.handbrake.found ? <code>{tools!.handbrake.path}</code> : (
                <div className="row">
                  <button className="primary" onClick={() => api().openDownload("handbrake")}>Open handbrake.fr download page</button>
                  <button onClick={async () => { const r = await api().browseTool("handbrake").catch((e: Error) => { setNotice(String(e.message || e)); return null; }); if (r) setReport(r); }}>I have it, find it…</button>
                </div>
              )}
            </div>
          </div>
          <div className="row">
            <button onClick={async () => { const r = await refreshTools(); if (r.tools.makemkv.found) await refreshDrives(); }}>Check again</button>
          </div>
        </section>
      )}

      {tab === "disc" && report.tools.makemkv.found && !report.trackRule.keepsAll && (
        <section className="banner warn">
          <div>
            <strong>MakeMKV is set to skip some audio or subtitle languages.</strong>
            <div className="muted">Spindle needs it to keep every track. This changes one line in MakeMKV's settings file and saves a backup next to it.</div>
          </div>
          <button className="primary" onClick={async () => { const r = await api().keepAllTracks(); if (!r.ok) setNotice(r.error || "Couldn't update the settings."); await refreshTools(); }}>Keep all tracks</button>
        </section>
      )}

      {notice && (
        <section className="banner err">
          <div>{notice}</div>
          <button onClick={() => setNotice(null)}>Dismiss</button>
        </section>
      )}

      {tab === "disc" ? (
        <main>
          <section className="card disc">
            <div className="card-head">
              <h2>1. Disc</h2>
              <button disabled={!tools!.makemkv.found || busy} onClick={() => refreshDrives()}>Refresh drives</button>
            </div>
            {drives.length === 0 ? (
              <p className="muted">{driveError || (tools!.makemkv.found ? "No optical drive found. Plug one in, then press Refresh drives." : "Install MakeMKV first.")}</p>
            ) : (
              <div className="row">
                <select value={driveIndex ?? ""} onChange={(e) => { setDriveIndex(Number(e.target.value)); setRead(null); setSelected(null); }} disabled={busy}>
                  {drives.map((d) => (
                    <option key={d.index} value={d.index}>
                      {d.device} {d.driveName}{d.state === "inserted" ? ` — ${d.discName || "disc"}` : d.state === "empty" ? " — empty" : ""}
                    </option>
                  ))}
                </select>
                <button className="primary" disabled={!drive || drive.state !== "inserted" || reading || busy} onClick={readDisc}>
                  {reading ? "Reading disc…" : "Read disc"}
                </button>
              </div>
            )}
            {reading && <p className="muted">Reading the disc can take a minute or two. Spindle hasn't frozen.</p>}
            {read?.error && <p className="error-text">{read.error}</p>}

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
                <button className="go" disabled={!chosen || !tools!.makemkv.found || (settings.shrinkAfterRip && !tools!.handbrake.found) || busy} onClick={startRip}>
                  {job.stage === "done" && job.kind !== "shrink" ? "Rip another copy" : settings.shrinkAfterRip ? "Rip and shrink" : "Rip movie"}
                  {chosen && <small>{formatDuration(chosen.durationSec)} · {settings.shrinkAfterRip && ripEstimate ? `about ${formatBytes(ripEstimate.bytes)}` : formatBytes(chosen.sizeBytes)}</small>}
                </button>
              ) : (
                <button className="stop" onClick={() => api().cancelJob()}>Cancel</button>
              )}
            </section>
            <ProgressCard job={job} settings={settings} showLog={showLog} setShowLog={setShowLog} logLines={logLines} logRef={logRef} shrinkOn={settings.shrinkAfterRip} />
          </div>
        </main>
      ) : (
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
                    <button className="link" disabled={busy} onClick={() => setMkvs((cur) => cur.filter((x) => x.path !== m.path))}>Remove</button>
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
            <ProgressCard job={job} settings={settings} showLog={showLog} setShowLog={setShowLog} logLines={logLines} logRef={logRef} shrinkOn />
          </div>
        </main>
      )}
      <footer className="muted small">Spindle {version} · includes no decryption code · MakeMKV and HandBrake are separate programs by their own authors</footer>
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
          <select value={settings.encoder} disabled={disabled || !handbrake} onChange={(e) => onPatch({ encoder: e.target.value as EncoderId })}>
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

function ProgressCard({ job, settings, showLog, setShowLog, logLines, logRef, shrinkOn }: {
  job: JobState; settings: Settings; showLog: boolean; setShowLog: (v: boolean) => void; logLines: string[]; logRef: React.RefObject<HTMLDivElement | null>; shrinkOn: boolean;
}) {
  if (job.stage === "idle" && !logLines.length) return null;
  const shrinkStep = job.kind === "shrink" || shrinkOn;
  return (
    <section className={`card progress ${job.stage}`}>
      <div className="card-head">
        <h2>{job.stage === "done" ? "Done" : job.stage === "failed" ? "Failed" : job.stage === "cancelled" ? "Cancelled" : "Working"}{job.movieName ? `: ${job.movieName}` : ""}</h2>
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
      <div className="bar"><div style={{ width: `${Math.min(100, job.percent)}%` }} /></div>
      <div className="bar-meta">
        <span>{job.stageLabel}</span>
        <span>{Math.round(job.percent)}%{job.fps ? ` · ${Math.round(job.fps)} fps` : ""}{job.eta ? ` · ${job.eta} left` : ""}</span>
      </div>
      {job.error && <p className="error-text">{job.error}</p>}
      {job.warnings.map((w) => <p key={w} className="warn-text">⚠ {w}</p>)}
      {job.queue && job.queue.length > 0 && (
        <ul className="queue-list">
          {job.queue.map((q) => (
            <li key={q.path} className={q.status}>
              <span>{q.status === "done" ? "✓" : q.status === "failed" ? "✕" : q.status === "encoding" ? "●" : q.status === "cancelled" ? "–" : "○"} {q.name}</span>
              <span className="muted small">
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
