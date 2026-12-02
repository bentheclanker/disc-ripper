import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiscRead, ToolReport } from "../shared/api";
import { PRESETS, presetById } from "../shared/handbrake";
import { formatBytes, formatDuration } from "../shared/duration";
import { prettyDiscName } from "../shared/naming";
import type { DriveInfo, EncodePresetId, JobState, Settings, TitleInfo } from "../shared/types";

const idleJob: JobState = { stage: "idle", percent: 0, stagePercent: 0, stageLabel: "", outputs: [], warnings: [] };
const api = () => window.spindle;
const running = (s: JobState) => s.stage === "ripping" || s.stage === "encoding" || s.stage === "finishing";

export function App() {
  const [version, setVersion] = useState("");
  const [demo, setDemo] = useState(false);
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
  const [notice, setNotice] = useState<string | null>(null);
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
    a.info().then((i) => {
      setVersion(i.version);
      setDemo(i.demo);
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
  const preset = settings ? presetById(settings.preset) : PRESETS[0];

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
    const nm = prettyDiscName(r.disc.volumeName || r.disc.name || drive?.discName);
    setName(nm);
  }

  async function patch(p: Partial<Settings>) {
    setSettings(await api().setSettings(p));
  }

  async function start() {
    if (driveIndex === null || selected === null) return;
    setLogLines([]);
    const r = await api().startJob({ driveIndex, titleIndex: selected, movieName: name });
    if (!r.ok) setNotice(r.error || "Couldn't start.");
    else setNotice(null);
  }

  // helpers for screenshots and tests in demo mode
  useEffect(() => {
    if (!demo) return;
    window.__demo = {
      pickTitle: (i) => setSelected(i),
      setName,
      setPreset: (id) => void patch({ preset: id as EncodePresetId }),
      showLog: setShowLog,
      expandTitle: (i) => setExpanded(i),
    };
  });

  const nvencOk = (tools?.handbrake.nvencEncoders.length ?? 0) > 0;
  const toolsMissing = tools && (!tools.makemkv.found || !tools.handbrake.found);

  if (!settings || !report) return <div className="boot">Starting Spindle…</div>;

  if (!settings.acknowledgedNotice) {
    return (
      <div className="modal-bg">
        <div className="modal">
          <h2>Before you start</h2>
          <p>Spindle is a front end. It doesn't contain any code for getting past copy protection, and it doesn't download any. It runs MakeMKV and HandBrake, which you install yourself, to save a DVD you own as a file for your own use.</p>
          <p className="muted">Copy-protection laws differ by country. In the UK, copying a protected disc is not allowed, even for personal use. Spindle can't decide what's legal for you, so check your local rules before you rip a disc.</p>
          <button className="primary" onClick={() => patch({ acknowledgedNotice: true })}>I understand</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo" aria-hidden />
          <div>
            <h1>Spindle</h1>
            <span className="muted">DVD to MKV, main movie first</span>
          </div>
        </div>
        <div className="chips">
          <Chip ok={tools!.makemkv.found} label={tools!.makemkv.found ? `MakeMKV ${tools!.makemkv.version ?? ""}` : "MakeMKV missing"} />
          <Chip ok={tools!.handbrake.found} warn={!tools!.handbrake.found} label={tools!.handbrake.found ? `HandBrake ${tools!.handbrake.version ?? ""}` : "HandBrake missing (optional)"} />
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
              <h3>MakeMKV {tools!.makemkv.found ? "✓" : "(needed)"}</h3>
              <p>Reads the disc and saves the movie as MKV. Free while it is in beta, using a current beta key from the MakeMKV forum, or buy a key from the author.</p>
              {tools!.makemkv.found ? <code>{tools!.makemkv.path}</code> : (
                <div className="row">
                  <button className="primary" onClick={() => api().openDownload("makemkv")}>Open makemkv.com download page</button>
                  <button onClick={async () => { const r = await api().browseTool("makemkv").catch((e) => { setNotice(String(e.message || e)); return null; }); if (r) setReport(r); }}>I have it, find it…</button>
                </div>
              )}
            </div>
            <div className={`tool-card ${tools!.handbrake.found ? "ok" : ""}`}>
              <h3>HandBrakeCLI {tools!.handbrake.found ? "✓" : "(optional)"}</h3>
              <p>Only needed to shrink movies with your NVIDIA card. Get the "Command Line Version" for Windows.</p>
              {tools!.handbrake.found ? <code>{tools!.handbrake.path}</code> : (
                <div className="row">
                  <button className="primary" onClick={() => api().openDownload("handbrake")}>Open handbrake.fr download page</button>
                  <button onClick={async () => { const r = await api().browseTool("handbrake").catch((e) => { setNotice(String(e.message || e)); return null; }); if (r) setReport(r); }}>I have it, find it…</button>
                </div>
              )}
            </div>
          </div>
          <div className="row">
            <button onClick={async () => { const r = await refreshTools(); if (r.tools.makemkv.found) await refreshDrives(); }}>Check again</button>
          </div>
        </section>
      )}

      {report.tools.makemkv.found && !report.trackRule.keepsAll && (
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
          <label>Video quality
            <select value={settings.preset} disabled={busy} onChange={(e) => patch({ preset: e.target.value as EncodePresetId })}>
              {PRESETS.map((p) => {
                const unavailable = p.id !== "none" && !tools!.handbrake.found;
                const noNv = p.needsNvenc && tools!.handbrake.found && !nvencOk;
                return <option key={p.id} value={p.id} disabled={unavailable || Boolean(noNv)}>{p.label}{unavailable ? " (needs HandBrakeCLI)" : noNv ? " (no NVENC found)" : ""}</option>;
              })}
            </select>
            <span className="muted small">{preset.detail}</span>
          </label>
          {preset.id !== "none" && (
            <label className="check"><input type="checkbox" checked={settings.keepLossless} disabled={busy} onChange={(e) => patch({ keepLossless: e.target.checked })} /> Also keep the original lossless copy</label>
          )}
          <label className="check"><input type="checkbox" checked={settings.ejectWhenDone} disabled={busy} onChange={(e) => patch({ ejectWhenDone: e.target.checked })} /> Eject the disc when done</label>
          <p className="muted small keep">Always kept: every audio track, every subtitle track and the chapter marks.{preset.id !== "none" ? " Audio is copied as it is, not re-encoded." : ""}</p>

          {!busy ? (
            <button className="go" disabled={!chosen || !tools!.makemkv.found} onClick={start}>
              {job.stage === "done" ? "Rip another copy" : "Rip movie"}
              {chosen && <small>{formatDuration(chosen.durationSec)} · {formatBytes(chosen.sizeBytes)}{preset.id !== "none" ? " before shrinking" : ""}</small>}
            </button>
          ) : (
            <button className="stop" onClick={() => api().cancelJob()}>Cancel</button>
          )}
        </section>

        {(job.stage !== "idle" || logLines.length > 0) && (
          <section className={`card progress ${job.stage}`}>
            <div className="card-head">
              <h2>{job.stage === "done" ? "Done" : job.stage === "failed" ? "Failed" : job.stage === "cancelled" ? "Cancelled" : "Working"}{job.movieName ? `: ${job.movieName}` : ""}</h2>
              <button onClick={() => setShowLog(!showLog)}>{showLog ? "Hide log" : "Show log"}</button>
            </div>
            <div className="steps">
              <Step label="Rip from disc" state={job.stage === "ripping" ? "now" : job.stage === "idle" ? "todo" : job.stage === "failed" && job.percent < 50 ? "bad" : "done"} />
              {preset.id !== "none" && <Step label="Shrink with NVENC" state={job.stage === "encoding" ? "now" : job.stage === "finishing" || job.stage === "done" ? "done" : "todo"} />}
              <Step label="Save and check" state={job.stage === "finishing" ? "now" : job.stage === "done" ? "done" : "todo"} />
            </div>
            <div className="bar"><div style={{ width: `${Math.min(100, job.percent)}%` }} /></div>
            <div className="bar-meta">
              <span>{job.stageLabel}</span>
              <span>{Math.round(job.percent)}%{job.fps ? ` · ${Math.round(job.fps)} fps` : ""}{job.eta ? ` · ${job.eta} left` : ""}</span>
            </div>
            {job.error && <p className="error-text">{job.error}</p>}
            {job.warnings.map((w) => <p key={w} className="warn-text">⚠ {w}</p>)}
            {job.stage === "done" && (
              <div className="outputs">
                {job.outputs.map((o) => (
                  <div key={o} className="row">
                    <code>{o}</code>
                    <button onClick={() => api().reveal(o)}>Show in folder</button>
                  </div>
                ))}
                {settings.ejectWhenDone && <p className="muted small">The disc is ejected when the file is saved.</p>}
              </div>
            )}
            {showLog && <div className="log" ref={logRef}>{logLines.length ? logLines.map((l, i) => <div key={i}>{l}</div>) : <div className="muted">No output yet.</div>}</div>}
          </section>
        )}
        </div>
      </main>
      <footer className="muted small">Spindle {version} · includes no decryption code · MakeMKV and HandBrake are separate programs by their own authors</footer>
    </div>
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
