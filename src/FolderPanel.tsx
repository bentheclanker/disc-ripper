// Compress folder (v0.6.1): turn every CD/DVD image in a folder into a CHD, one at a time.
import { useEffect, useState } from "react";
import { formatBytes } from "../shared/duration";
import { PLATFORMS, platformById, type GamePlatform } from "../shared/games";
import { DEFAULT_FOLDER_OPTIONS, summaryLines, type FolderItem, type FolderOptions, type FolderState } from "../shared/folderChd";
import type { Settings } from "../shared/types";

const api = () => window.spindle;

const ICON: Record<FolderItem["status"], string> = { queued: "○", scanning: "◌", compressing: "●", verifying: "●", done: "✓", skipped: "–", failed: "✕", cancelled: "–" };
const CHD_PLATFORMS = PLATFORMS.filter((p) => p.canChd);

export function FolderPanel({ settings, onError }: { settings: Settings; onError: (m: string | null) => void }) {
  const [state, setState] = useState<FolderState | null>(null);
  const [opts, setOpts] = useState<FolderOptions>({
    ...DEFAULT_FOLDER_OPTIONS,
    recursive: settings.folderRecursive ?? false,
    thresholdPercent: settings.folderThresholdPct ?? 5,
    tryEverything: settings.folderTryEverything ?? false,
    scanMode: settings.folderFullScan ? "full" : "quick",
  });
  const [deleteOriginals, setDeleteOriginals] = useState(false);

  useEffect(() => {
    void api().folderState().then((s) => { setState(s); if (s.phase !== "idle") setOpts((o) => ({ ...s.options, deleteOriginals: false, ...(s.phase === "ready" ? {} : {}), scanMode: s.options.scanMode ?? o.scanMode })); });
    return api().onFolderState(setState);
  }, []);

  const phase = state?.phase ?? "idle";
  const running = phase === "running";
  const items = state?.items ?? [];
  const queued = items.filter((i) => i.status === "queued").length;

  const pick = async () => {
    const folder = await api().folderPick();
    if (!folder) return;
    onError(null);
    setState(await api().folderScan(folder, opts));
  };
  const rescan = async (next: FolderOptions) => {
    setOpts(next);
    if (state?.folder && !running) setState(await api().folderScan(state.folder, next));
  };
  const start = async () => {
    if (deleteOriginals && !window.confirm("Delete each original image once its CHD has been checked against it? This can't be undone. Images that are skipped or fail are never deleted.")) return;
    const r = await api().folderRun({ ...opts, deleteOriginals });
    if (!r.ok) onError(r.error || "Couldn't start.");
  };

  return (
    <section className="card folder">
      <div className="card-head">
        <h2>Compress a folder of games</h2>
        {phase === "finished" && <button onClick={() => void api().folderReset().then(() => setState(null))}>Start over</button>}
      </div>
      {(phase === "idle" || phase === "ready") && (
        <p className="muted small">
          Choose a folder. Spindle finds the PS1, PS2, Saturn, Dreamcast and Sega CD images in it (.cue/.bin, .gdi, .iso), quickly looks for empty sectors to estimate what a CHD would save, and skips games that wouldn't save enough.
          Each CHD is checked against its original (chdman verify, then extracted and compared) before it counts as done. Your files are only changed if you tick the box below.
        </p>
      )}
      {(phase === "idle" || phase === "ready") && (
        <div className="folder-opts">
          <div className="row">
            <button onClick={() => void pick()}>{state?.folder ? "Choose another folder…" : "Choose a folder…"}</button>
            {state?.folder && <span className="small mono">{state.folder}</span>}
          </div>
          <label className="check"><input type="checkbox" checked={opts.recursive} onChange={(e) => void rescan({ ...opts, recursive: e.target.checked })} /> Include subfolders</label>
          <label>Treat the images as
            <select value={opts.platform} onChange={(e) => void rescan({ ...opts, platform: e.target.value as GamePlatform | "auto" })}>
              <option value="auto">Work it out from folder and file names (PS2, Saturn…)</option>
              {CHD_PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <div className="row">
            <label>Skip a game when the estimated saving is under
              <span className="inline"><input type="number" min={0} max={100} step={1} style={{ width: 70 }} disabled={opts.tryEverything} value={opts.thresholdPercent} onChange={(e) => setOpts({ ...opts, thresholdPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} /> %</span>
            </label>
            <label className="check"><input type="checkbox" checked={opts.tryEverything} onChange={(e) => setOpts({ ...opts, tryEverything: e.target.checked })} /> Try everything (don't skip anything)</label>
          </div>
          <label className="check"><input type="checkbox" checked={opts.scanMode === "full"} disabled={opts.tryEverything} onChange={(e) => setOpts({ ...opts, scanMode: e.target.checked ? "full" : "quick" })} /> Read the whole image for the estimate (slower; the quick scan samples about 256 MB per image)</label>
          <label className="check warn-text"><input type="checkbox" checked={deleteOriginals} onChange={(e) => setDeleteOriginals(e.target.checked)} /> Delete the original image after its CHD has been checked</label>
          <button className="go" disabled={!state?.folder || queued === 0} onClick={() => void start()}>
            Compress {queued || ""} image{queued === 1 ? "" : "s"}
            <small>{deleteOriginals ? "Originals are deleted once each CHD is checked" : "Originals are kept"}</small>
          </button>
        </div>
      )}
      {state && state.message && <div className={`batch-status ${running ? "working" : phase === "finished" ? "finished" : ""}`}><span className="badge">{running ? "Working" : phase === "finished" ? "Finished" : "Ready"}</span><span>{state.message}</span>{running && <button className="small" onClick={() => void api().folderCancel()} disabled={state.cancelRequested}>{state.cancelRequested ? "Cancelling…" : "Cancel"}</button>}</div>}
      {phase === "finished" && state?.summary && (
        <div className="folder-summary">
          {summaryLines(state.summary, formatBytes).map((l, i) => <p key={i}><strong>{l}</strong></p>)}
        </div>
      )}
      {items.length > 0 && (
        <ol className="batch-list folder-list">
          {items.map((i) => (
            <li key={i.id} className={i.status}>
              <span className="bi-icon">{ICON[i.status]}</span>
              <div className="bi-main">
                <strong title={i.path}>{i.rel}</strong>
                <span className="muted small">
                  {platformById(i.platform).label} · {i.kind === "dvd" ? "DVD (createdvd)" : i.kind === "cd" ? "CD (createcd)" : "not converted"} · {formatBytes(i.sizeBytes)}
                  {i.zeroPercent !== undefined ? ` · ${i.zeroPercent.toFixed(1)}% empty sectors${i.sampled ? " (sampled)" : ""}` : ""}
                </span>
                {(i.status === "scanning" || i.status === "compressing" || i.status === "verifying") && (
                  <>
                    <div className="bar"><div style={{ width: `${Math.max(2, Math.min(100, i.percent))}%` }} /></div>
                    <span className="muted small">{i.stageLabel} {Math.round(i.percent)}%</span>
                  </>
                )}
                {i.message && <span className={`small ${i.status === "failed" ? "error-text" : "muted"}`}>{i.message}</span>}
              </div>
              <span className="muted small">{i.savedBytes ? `−${formatBytes(i.savedBytes)}` : i.status === "queued" ? "waiting" : ""}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
