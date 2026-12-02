// Batch mode: rip disc after disc. Spindle ejects each finished disc and waits for the next.
import { useEffect, useState } from "react";
import { batchName, summariseBatch, type BatchItem, type BatchOptions, type BatchState } from "../shared/batch";
import { formatBytes } from "../shared/duration";
import type { JobState, Settings } from "../shared/types";

const api = () => window.spindle;

const ICON: Record<BatchItem["status"], string> = { reading: "◌", ripping: "●", encoding: "●", done: "✓", failed: "✕", skipped: "–", cancelled: "–" };

export function useBatch(): [BatchState | null, (s: BatchState | null) => void] {
  const [state, setState] = useState<BatchState | null>(null);
  useEffect(() => {
    void api().batchState().then(setState);
    return api().onBatchState(setState);
  }, []);
  return [state, setState];
}

export function BatchPanel({ settings, state, job, engineName, engineOk, onClose, onError }: {
  settings: Settings;
  state: BatchState | null;
  job: JobState;
  engineName: string;
  engineOk: boolean;
  onClose: () => void;
  onError: (m: string) => void;
}) {
  const [opts, setOpts] = useState<BatchOptions>({ pattern: settings.batchPattern || "{disc}", shrink: settings.shrinkAfterRip, unsure: settings.batchUnsure || "rip-best" });
  const phase = state?.phase ?? "off";
  const active = phase === "waiting" || phase === "working" || phase === "stopping";
  const items = state?.items ?? [];
  const sum = summariseBatch(items);
  const preview = [1, 2].map((n) => batchName(opts.pattern, n, n === 1 ? "HIGH_PLAINS_DRIFTER" : "THE_LAST_LIGHTHOUSE_WS")).join(", ");
  return (
    <section className="card batch">
      <div className="card-head">
        <h2>Batch: rip several discs</h2>
        {!active && <button onClick={onClose}>Back to one disc</button>}
      </div>
      {phase === "off" ? (
        <>
          <p className="muted small">Insert a disc and start. When it's done Spindle ejects it and waits for the next one, picks the main movie each time with {engineName}, and keeps going until you press Finish batch.</p>
          <label>File name for each disc
            <input value={opts.pattern} onChange={(e) => setOpts({ ...opts, pattern: e.target.value })} spellCheck={false} />
          </label>
          <p className="muted small">Tokens: {"{disc}"} disc name, {"{n}"} / {"{nn}"} disc number, {"{date}"} today. Example: {preview}</p>
          <label className="check"><input type="checkbox" checked={opts.shrink} onChange={(e) => setOpts({ ...opts, shrink: e.target.checked })} /> Shrink each movie after ripping ({settings.sizePreset} preset)</label>
          <label>When Spindle isn't sure which title is the movie
            <select value={opts.unsure} onChange={(e) => setOpts({ ...opts, unsure: e.target.value as BatchOptions["unsure"] })}>
              <option value="rip-best">Rip its best guess and flag it in the summary</option>
              <option value="skip">Skip the disc (eject it) so I can rip it by hand</option>
            </select>
          </label>
          <button className="go" disabled={!engineOk} onClick={async () => { const r = await api().batchStart(opts); if (!r.ok) onError(r.error || "Couldn't start the batch."); }}>
            Start batch
            <small>Insert the first disc now, or after you press start</small>
          </button>
        </>
      ) : (
        <>
          <div className={`batch-status ${phase}`}>
            <span className="badge">{phase === "waiting" ? "Waiting for a disc" : phase === "working" ? "Working" : phase === "stopping" ? "Finishing" : "Finished"}</span>
            <span>{state?.message}</span>
          </div>
          {phase === "working" && job.stage !== "idle" && (
            <div className="bar"><div style={{ width: `${Math.min(100, job.percent)}%` }} /></div>
          )}
          <ol className="batch-list">
            {items.map((i) => (
              <li key={i.n} className={i.status}>
                <span className="bi-icon">{ICON[i.status]}</span>
                <div className="bi-main">
                  <strong>{i.name}</strong>
                  <span className="muted small">{i.discLabel ? `${i.discLabel} · ` : ""}{i.titleIndex !== undefined ? `title ${i.titleIndex + 1}` : ""}{i.confidence ? ` · ${i.confidence} confidence` : ""}</span>
                  {i.warnings?.map((w) => <span key={w} className="warn-text small">⚠ {w}</span>)}
                  {i.error && <span className="error-text small">{i.error}</span>}
                </div>
                <span className="bi-tail small">
                  {i.status === "done" && i.outputBytes ? `${formatBytes(i.sourceBytes ?? 0)} → ${formatBytes(i.outputBytes)}${i.savedPercent ? ` · ${i.savedPercent}% smaller` : ""}` : i.status === "ripping" || i.status === "encoding" ? `${i.status} ${i.percent ?? 0}%` : i.status}
                </span>
              </li>
            ))}
            {phase === "waiting" && <li className="next"><span className="bi-icon">○</span><div className="bi-main"><strong>Disc {items.length + 1}</strong><span className="muted small">Insert the next disc</span></div></li>}
          </ol>
          {(phase === "finished" || items.length > 0) && (
            <div className="batch-summary">
              <strong>{sum.done} done · {sum.failed} failed · {sum.skipped} skipped</strong>
              {sum.outputBytes > 0 && <span className="muted small">{formatBytes(sum.sourceBytes)} on disc → {formatBytes(sum.outputBytes)} saved as files</span>}
            </div>
          )}
          <div className="row">
            {active ? (
              <>
                <button className="primary" onClick={() => api().batchStop()}>{phase === "waiting" ? "Finish batch" : "Finish after this disc"}</button>
                {phase === "working" && <button className="stop" onClick={() => api().cancelJob()}>Cancel and end batch</button>}
              </>
            ) : (
              <>
                <button className="primary" onClick={() => api().batchReset()}>New batch</button>
                <button onClick={async () => { await api().batchReset(); onClose(); }}>Done</button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
