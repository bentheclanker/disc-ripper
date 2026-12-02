// Hardware auto-tuning: what Spindle found, what it picked, and a manual override.
import { useEffect, useState } from "react";
import type { HardwareInfo } from "../shared/api";
import { ENCODERS } from "../shared/size";
import type { EncoderId, Settings } from "../shared/types";
import { EMULATORS } from "../shared/games";
import { gpuTier, planEmuUpscale } from "../shared/emuUpscale";

const api = () => window.spindle;
const SPEEDS = [
  { id: "auto", label: "Auto (encoder default)" },
  { id: "slow", label: "Slow — best quality per MB" },
  { id: "medium", label: "Medium" },
  { id: "fast", label: "Fast — quickest" },
] as const;
const TILES = [0, 100, 200, 300, 400, 512];

export function HardwarePanel({ settings, nvenc, onSettings }: { settings: Settings; nvenc: string[]; onSettings: (s: Settings) => void }) {
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (refresh = false) => {
    setBusy(true);
    try { setHw(await api().hardware(refresh)); } finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  const manual = async (p: Partial<Settings>) => onSettings(await api().setSettings({ ...p, hwAuto: false }));
  const g = hw?.detect.gpu;
  const t = hw?.tune;
  const encLabel = (id: string) => ENCODERS.find((e) => e.id === id)?.label ?? id;
  const aiLabel = (id?: string) => ({ av1_nvenc: "AV1 NVENC", hevc_nvenc: "H.265 NVENC", h264_nvenc: "H.264 NVENC", libsvtav1: "SVT-AV1 (CPU)" } as Record<string, string>)[id ?? ""] ?? id;
  return (
    <div className="hw">
      <div className="hw-grid">
        <div className="hw-box">
          <span className="muted small">Graphics</span>
          <strong>{g?.name ?? (busy ? "Detecting…" : "No GPU found")}</strong>
          <span className="small">{[g?.vramMb ? `${(g.vramMb / 1024).toFixed(g.vramMb % 1024 ? 1 : 0)} GB` : null, g?.driver ? `driver ${g.driver}` : null].filter(Boolean).join(" · ") || "—"}</span>
          {t?.nvenc ? (
            <span className="small">{t.nvenc.label} · H.264 ✓ · H.265 {t.nvenc.hevc ? "✓" : "✕"} · AV1 {t.nvenc.av1 ? "✓" : "✕"}</span>
          ) : <span className="small muted">No NVIDIA encoder</span>}
        </div>
        <div className="hw-box">
          <span className="muted small">Processor</span>
          <strong>{hw?.detect.cpuModel ?? "—"}</strong>
          <span className="small">{hw ? `${hw.detect.cpuThreads} threads` : ""}</span>
        </div>
        <div className="hw-box">
          <span className="muted small">Memory</span>
          <strong>{hw ? `${Math.round(hw.detect.ramGb)} GB RAM` : "—"}</strong>
          <span className="small muted">{hw ? `via ${hw.source}` : ""}</span>
        </div>
      </div>
      {t && (
        <div className="hw-chosen">
          <div><span className="muted small">Shrink encoder</span><strong>{encLabel(t.shrinkEncoder)}</strong></div>
          <div><span className="muted small">Encoder preset</span><strong>{t.encoderSpeed}</strong></div>
          <div><span className="muted small">Files at once</span><strong>{t.parallelJobs}</strong></div>
          <div><span className="muted small">Real-ESRGAN tile</span><strong>{t.esrganTile || "auto"}</strong></div>
          <div><span className="muted small">AI upscale encoder</span><strong>{aiLabel(t.aiEncoder)}</strong></div>
        </div>
      )}
      {t && <ul className="hw-reasons small muted">{t.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {hw && (
        <div className="hw-emu">
          <span className="muted small">Emulator upscaling at launch · {gpuTier(hw.detect).reason}</span>
          <div className="hw-emu-grid">
            {EMULATORS.map((e) => {
              const p = planEmuUpscale(e.id, hw.detect, settings.emuUpscale?.[e.id] || { mode: "auto" }, { baseConfig: "", serial: "auto" });
              return <div key={e.id}><span className="muted small">{e.label}{p.mode === "custom" ? " (yours)" : p.mode === "off" ? " (off)" : ""}</span><strong>{p.mode === "off" ? "Off" : `${p.scaleText}${p.sharpen ? ` + ${e.id === "pcsx2" ? "CAS" : "FSR"}` : ""}`}</strong></div>;
            })}
          </div>
          <span className="muted small">Shown and changeable in each game’s launch dialog. No DLSS: it can’t be injected into emulators. The Player’s RTX mode is unchanged.</span>
        </div>
      )}
      <div className="row">
        <label className="check">
          <input type="checkbox" checked={settings.hwAuto} onChange={async (e) => onSettings(e.target.checked ? await api().applyHardware() : await api().setSettings({ hwAuto: false }))} />
          Use these automatically
        </label>
        <button disabled={busy} onClick={() => void load(true)}>Detect again</button>
      </div>
      <div className={`hw-override ${settings.hwAuto ? "auto" : ""}`}>
        <span className="muted small">{settings.hwAuto ? "In use now (change any of these to override):" : "Manual override in use:"}</span>
        <div className="grid4">
          <label>Shrink encoder
            <select value={settings.encoder} onChange={(e) => void manual({ encoder: e.target.value as EncoderId })}>
              {ENCODERS.map((e) => <option key={e.id} value={e.id} disabled={e.needsNvenc && !nvenc.includes(e.id)}>{e.label}</option>)}
            </select>
          </label>
          <label>Preset
            <select value={settings.encoderSpeed} onChange={(e) => void manual({ encoderSpeed: e.target.value as Settings["encoderSpeed"] })}>
              {SPEEDS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          <label>Files at once
            <select value={settings.parallelJobs} onChange={(e) => void manual({ parallelJobs: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>Real-ESRGAN tile
            <select value={settings.esrganTile} onChange={(e) => void manual({ esrganTile: Number(e.target.value) })}>
              {TILES.map((n) => <option key={n} value={n}>{n || "auto"}</option>)}
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
