// Watch folders: new, finished video files are shrunk automatically, once each.
import { useEffect, useState } from "react";
import type { WatchInfo } from "../shared/api";
import { formatBytes } from "../shared/duration";
import { ENCODERS, SIZE_PRESETS } from "../shared/size";
import type { EncoderId, Settings, SizePresetId } from "../shared/types";
import type { WatchFolder } from "../shared/watch";

const api = () => window.spindle;
const base = (p: string) => p.split(/[\\/]/).pop() || p;

export function WatchView({ settings, nvenc, onSettings }: { settings: Settings; nvenc: string[]; onSettings: (s: Settings) => void }) {
  const [info, setInfo] = useState<WatchInfo | null>(null);
  useEffect(() => {
    void api().watchState().then(setInfo);
    return api().onWatchState(setInfo);
  }, []);
  const refresh = async (s?: Settings | null) => {
    if (s) onSettings(s);
    setInfo(await api().watchState());
  };
  const update = async (id: string, patch: Partial<WatchFolder>) => refresh(await api().updateWatchFolder(id, patch));
  const folders = info?.folders ?? settings.watchFolders ?? [];
  const nameOf = (id: string) => base(folders.find((f) => f.id === id)?.path ?? "");
  return (
    <main className="watch">
      <section className="card">
        <div className="card-head">
          <h2>Watch folders</h2>
          <div className="row">
            <label className="check"><input type="checkbox" checked={settings.watchEnabled} onChange={async (e) => refresh(await api().setSettings({ watchEnabled: e.target.checked }))} /> On</label>
            <button className="primary" onClick={async () => refresh(await api().addWatchFolder())}>Add folder…</button>
          </div>
        </div>
        <p className="muted small">New MKV or video files that have finished writing (unchanged for {settings.watchStableSec} s and not locked by another program) are shrunk with the folder's preset. Originals are never touched unless you turn that on for a folder. Every file is logged so nothing is processed twice. Works while Spindle sits in the tray.</p>
        {folders.length === 0 && <p className="empty muted">No folders yet. Add your recordings or downloads folder.</p>}
        {folders.map((f) => (
          <div key={f.id} className={`watch-folder ${f.enabled ? "" : "off"}`}>
            <div className="row spread">
              <label className="check"><input type="checkbox" checked={f.enabled} onChange={(e) => void update(f.id, { enabled: e.target.checked })} /><strong className="wf-path">{f.path}</strong></label>
              <button className="link" onClick={async () => refresh(await api().removeWatchFolder(f.id))}>Remove</button>
            </div>
            <div className="grid4">
              <label>Preset
                <select value={f.preset} onChange={(e) => void update(f.id, { preset: e.target.value as SizePresetId })}>
                  {SIZE_PRESETS.filter((p) => p.id !== "custom").map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label>Encoder
                <select value={f.encoder ?? ""} onChange={(e) => void update(f.id, { encoder: (e.target.value || null) as EncoderId | null })}>
                  <option value="">Same as Spindle ({ENCODERS.find((x) => x.id === settings.encoder)?.label})</option>
                  {ENCODERS.map((x) => <option key={x.id} value={x.id} disabled={x.needsNvenc && !nvenc.includes(x.id)}>{x.label}</option>)}
                </select>
              </label>
              <label>Files
                <select value={f.types} onChange={(e) => void update(f.id, { types: e.target.value as WatchFolder["types"] })}>
                  <option value="mkv">MKV only</option>
                  <option value="video">Any video (MKV, MP4, TS, AVI…)</option>
                </select>
              </label>
              <label>Save to
                <div className="row">
                  <input readOnly value={f.outputDir || "Beside the original, “(smaller)”"} />
                  <button onClick={async () => refresh(await api().chooseWatchOutput(f.id))}>…</button>
                  {f.outputDir && <button title="Beside the original" onClick={() => void update(f.id, { outputDir: null })}>×</button>}
                </div>
              </label>
            </div>
            <div className="row small">
              <label className="check"><input type="checkbox" checked={f.includeSubfolders} onChange={(e) => void update(f.id, { includeSubfolders: e.target.checked })} /> Include subfolders</label>
              <label className="check"><input type="checkbox" checked={f.includeExisting} onChange={(e) => void update(f.id, { includeExisting: e.target.checked })} /> Also shrink files already there</label>
              <label className={`check ${f.deleteOriginal ? "danger" : ""}`}><input type="checkbox" checked={f.deleteOriginal} onChange={(e) => void update(f.id, { deleteOriginal: e.target.checked })} /> Delete the original after a good shrink</label>
            </div>
            {f.deleteOriginal && <p className="warn-text small">⚠ Originals in this folder are permanently deleted (not sent to the Recycle Bin) once the smaller copy is checked. Off by default.</p>}
          </div>
        ))}
      </section>
      <div className="side">
        <section className="card">
          <div className="card-head">
            <h2>Now</h2>
            <button onClick={async () => setInfo(await api().watchScanNow())}>Check now</button>
          </div>
          {info?.activity.length ? (
            <ul className="queue-list">
              {info.activity.map((a) => (
                <li key={a.path} className={a.status}>
                  <span>{a.status === "encoding" ? "●" : a.status === "done" ? "✓" : a.status === "failed" ? "✕" : "○"} {base(a.path)}</span>
                  <span className="muted small">{a.status === "encoding" ? `${Math.round(a.percent)}%${a.eta ? ` · ${a.eta} left` : ""}` : a.status === "waiting" ? "queued" : a.error || a.status}</span>
                  {a.status === "encoding" && <div className="bar thin"><div style={{ width: `${a.percent}%` }} /></div>}
                </li>
              ))}
            </ul>
          ) : <p className="muted small">{settings.watchEnabled && folders.some((f) => f.enabled) ? "Watching. Nothing to do right now." : "Watching is off."}</p>}
          <p className="muted small">Up to {settings.parallelJobs} file{settings.parallelJobs === 1 ? "" : "s"} at once ({settings.hwAuto ? "hardware auto-tune" : "your setting"}).</p>
        </section>
        <section className="card">
          <h2>Processed</h2>
          {info?.log.length ? (
            <ul className="watch-log">
              {info.log.slice(0, 30).map((e) => (
                <li key={e.key + e.at}>
                  <span className={`wl-res ${e.result}`}>{e.result === "done" ? "✓" : e.result === "failed" ? "✕" : "–"}</span>
                  <span className="wl-name" title={e.path}>{base(e.path)}</span>
                  <span className="muted small">{e.result === "done" && e.outputBytes ? `${formatBytes(e.sourceBytes ?? 0)} → ${formatBytes(e.outputBytes)}` : e.result === "skipped-existing" ? "already there" : e.result === "skipped-small" ? "too small" : e.error ?? ""} · {nameOf(e.folderId)} · {new Date(e.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">Nothing yet.</p>}
        </section>
      </div>
    </main>
  );
}
