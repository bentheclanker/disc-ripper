import { useEffect, useMemo, useState } from "react";
import type { AiJobView, AiToolsStatus } from "../shared/api";
import { AI_ENCODERS, AI_MODELS, DEFAULT_AI, estimateAi, formatEta, planUpscale, validScale, type AiOptions, type SourceInfo } from "../shared/aiUpscale";
import { formatBytes, formatDuration } from "../shared/duration";

const api = () => window.spindle;

export function AiUpscalePanel({ path, title, onClose, onPlay }: { path: string; title: string; onClose: () => void; onPlay: (p: string) => void }) {
  const [src, setSrc] = useState<SourceInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tools, setTools] = useState<AiToolsStatus | null>(null);
  const [o, setO] = useState<AiOptions>(DEFAULT_AI);
  const [job, setJob] = useState<AiJobView | null>(null);

  useEffect(() => {
    setSrc(null);
    setErr(null);
    void api().aiTools().then(setTools);
    void api().aiProbe(path).then((r) => (r.ok && r.source ? setSrc(r.source) : setErr(r.error ?? "Couldn't read that file.")));
  }, [path]);

  useEffect(() => api().onAiState(setJob), []);

  // Hardware auto-tune picks the default encoder (AV1 NVENC on RTX 40/50, else HEVC/H.264 NVENC, else SVT-AV1).
  useEffect(() => {
    void api().getSettings().then(async (s) => {
      if (!s.hwAuto) return;
      const hw = await api().hardware();
      setO((cur) => ({ ...cur, encoder: hw.tune.aiEncoder }));
    });
  }, []);

  const est = useMemo(() => (src ? estimateAi(src, o) : null), [src, o]);
  const plan = useMemo(() => (src ? planUpscale(src, o) : null), [src, o]);
  const running = job && ["probing", "upscaling", "muxing"].includes(job.stage);
  const model = AI_MODELS.find((m) => m.id === o.model)!;
  const set = (p: Partial<AiOptions>) => setO((cur) => {
    const next = { ...cur, ...p };
    next.scale = validScale(next.model, next.scale);
    return next;
  });

  return (
    <section className="card ai">
      <div className="card-head">
        <h2>Upscale to a new file (AI)</h2>
        <button className="link" onClick={onClose}>Close</button>
      </div>
      <p className="muted small">Real-ESRGAN (ncnn-vulkan, bundled) upscales every frame on your GPU, then ffmpeg (bundled) encodes it and copies every audio track, subtitle and chapter from <strong>{title}</strong> into a new MKV. Best quality, but slow.</p>
      {tools && !tools.ok && <p className="error-text">{tools.error}</p>}
      {err && <p className="error-text">{err}</p>}
      <div className="grid2">
        <label>Model
          <select value={o.model} disabled={Boolean(running)} onChange={(e) => set({ model: e.target.value as AiOptions["model"] })}>
            {AI_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <label>Scale
          <select value={o.scale} disabled={Boolean(running) || model.scales.length === 1} onChange={(e) => set({ scale: Number(e.target.value) })}>
            {model.scales.map((s) => <option key={s} value={s}>×{s}</option>)}
          </select>
        </label>
        <label>Final size
          <select value={o.target} disabled={Boolean(running)} onChange={(e) => set({ target: e.target.value as AiOptions["target"] })}>
            <option value="1080p">1080p (square pixels)</option>
            <option value="2160p">4K / 2160p (square pixels)</option>
            <option value="native">Keep the model's size</option>
          </select>
        </label>
        <label>Encoder
          <select value={o.encoder} disabled={Boolean(running)} onChange={(e) => set({ encoder: e.target.value as AiOptions["encoder"] })}>
            {AI_ENCODERS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
        <label>Quality {o.quality} {o.quality <= 18 ? "(very high)" : o.quality <= 22 ? "(high)" : "(smaller)"}
          <input type="range" min={14} max={30} value={o.quality} disabled={Boolean(running)} onChange={(e) => set({ quality: Number(e.target.value) })} />
        </label>
        <label>Deinterlace
          <select value={o.deinterlace} disabled={Boolean(running)} onChange={(e) => set({ deinterlace: e.target.value as AiOptions["deinterlace"] })}>
            <option value="auto">Auto{src ? (src.interlaced ? " (interlaced source)" : " (progressive source)") : ""}</option>
            <option value="on">Always (bwdif)</option>
            <option value="off">Never</option>
          </select>
        </label>
      </div>
      <p className="muted small">{model.note}</p>
      {src && est && plan && (
        <div className="estimate-box">
          <div><span className="muted">Source</span> {src.width}×{src.height}{src.sarNum !== src.sarDen ? ` (SAR ${src.sarNum}:${src.sarDen})` : ""} · {formatDuration(src.durationSec)} · {src.frames.toLocaleString()} frames</div>
          <div><span className="muted">Output</span> {plan.outW}×{plan.outH} · {src.audio.length} audio · {src.subtitles.length} subtitle · {src.chapters} chapters kept</div>
          <div><span className="muted">Size</span> about {formatBytes(est.bytes)}</div>
          <div><span className="muted">Time</span> about {formatEta(est.seconds)}</div>
          <div><span className="muted">Temp space</span> about {formatBytes(est.tempBytes)} (frames are processed in 20-second chunks and deleted as it goes)</div>
          <div className="muted small">{est.note}</div>
        </div>
      )}
      {job && job.stage !== "idle" && (
        <div className={`ai-progress ${job.stage}`}>
          <div className="bar"><i style={{ width: `${job.percent}%` }} /></div>
          <div className="row spread">
            <span>{job.stage === "upscaling" ? `Upscaling chunk ${job.chunk ?? 1} of ${job.chunks ?? "?"}` : job.stage === "muxing" ? "Adding audio, subtitles and chapters…" : job.stage === "probing" ? "Reading the file…" : job.stage === "done" ? "Done" : job.stage === "cancelled" ? "Cancelled" : "Failed"}</span>
            <span>{job.percent.toFixed(1)}%</span>
          </div>
          {job.stage === "upscaling" && <div className="muted small">{job.framesDone.toLocaleString()} / {job.framesTotal.toLocaleString()} frames{job.fps ? ` · ${job.fps} fps` : ""} · {formatEta(job.etaSec)} left</div>}
          {job.error && <p className="error-text">{job.error}</p>}
          {job.stage === "done" && job.output && (
            <div className="row">
              <code className="grow">{job.output}</code>
              <button className="primary" onClick={() => onPlay(job.output!)}>Play</button>
              <button onClick={() => api().reveal(job.output!)}>Show in folder</button>
            </div>
          )}
        </div>
      )}
      <div className="row">
        {running ? (
          <button className="stop" onClick={() => api().aiCancel()}>Cancel</button>
        ) : (
          <button className="primary" disabled={!src || !tools?.ok} onClick={async () => { const r = await api().aiStart(path, o); if (!r.ok) setErr(r.error ?? "Couldn't start."); }}>Start upscale</button>
        )}
      </div>
    </section>
  );
}
