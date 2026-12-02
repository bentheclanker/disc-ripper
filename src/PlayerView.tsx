import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlayDisc, PlayerSetup } from "../shared/api";
import type { FromHost, PlayerStatus } from "../shared/player/protocol";
import { actionForKey, clampVolume, nextCompare, seekTarget, SHORTCUTS, toggleUpscaler, type CompareMode, type PlayerAction, type UpscalerId } from "../shared/player/shortcuts";
import { buildTrackMenu, nextTrack, trackSummary, type TrackDesc } from "../shared/player/tracks";
import { AiUpscalePanel } from "./AiUpscalePanel";
import { GlPipeline } from "./player/glPipeline";
import { usePlayerPort } from "./player/usePlayerPort";

const api = () => window.spindle;

export const UPSCALERS: { id: UpscalerId; label: string; short: string }[] = [
  { id: "off", label: "Off (bilinear)", short: "Bilinear" },
  { id: "fsr", label: "FSR 1 (EASU + RCAS)", short: "FSR 1" },
  { id: "anime4k", label: "Anime4K (CNN S, ×2)", short: "Anime4K" },
  { id: "rtx", label: "NVIDIA RTX Video Super Resolution", short: "RTX VSR" },
];

interface Source { path?: string; title: string; kind: "file" | "vobs" | "dvd" }
interface View { playing: boolean; timeMs: number; lengthMs: number; approx?: boolean; volume: number; muted: boolean; audio: TrackDesc[]; audioId: number; subs: TrackDesc[]; subId: number }

export function PlayerView({ active, request, aiRequest, demo }: { active: boolean; request: { path: string; n: number } | null; aiRequest: { path: string; n: number } | null; demo: boolean }) {
  const [setup, setSetup] = useState<PlayerSetup | null>(null);
  const [status, setStatus] = useState<PlayerStatus | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [upscaler, setUpscaler] = useState<UpscalerId>("fsr");
  const [lastOn, setLastOn] = useState<UpscalerId>("fsr");
  const [compare, setCompare] = useState<CompareMode>("off");
  const [split, setSplit] = useState(0.5);
  const [sharp, setSharp] = useState(0.2);
  const [fullscreen, setFullscreen] = useState(false);
  const [help, setHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [osd, setOsd] = useState<string | null>(null);
  const [discs, setDiscs] = useState<PlayDisc[] | null>(null);
  const [discError, setDiscError] = useState<string | null>(null);
  const [protectedDisc, setProtectedDisc] = useState<{ path: string; note?: string } | null>(null);
  const [stats, setStats] = useState<string>("");
  const [vsr, setVsr] = useState<{ url: string; note?: string; startMs: number } | null>(null);
  const [vsrView, setVsrView] = useState<View | null>(null);
  const [showAi, setShowAi] = useState(false);
  const [glError, setGlError] = useState<string | null>(null);
  const [rects, setRects] = useState<{ x: number; y: number; w: number; h: number }[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pipeRef = useRef<GlPipeline | null>(null);
  const rafRef = useRef(0);
  const osdTimer = useRef<number | undefined>(undefined);
  const dragging = useRef(false);

  const flash = (t: string) => {
    setOsd(t);
    window.clearTimeout(osdTimer.current);
    osdTimer.current = window.setTimeout(() => setOsd(null), 1600);
  };

  const scheduleRender = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const p = pipeRef.current;
      if (!p) return;
      try {
        p.render();
      } catch (err) {
        setGlError(err instanceof Error ? err.message : String(err));
      }
      const s = p.lastStats;
      if (s) setStats(`${s.srcW}×${s.srcH} → ${s.outW}×${s.outH} · ${s.mode === "off" ? "bilinear" : s.mode === "fsr" ? "FSR 1" : `Anime4K (${s.anime4kPasses} passes)`}`);
      const dpr = window.devicePixelRatio || 1;
      setRects(p.lastRects.map((r) => ({ x: r.x / dpr, y: r.y / dpr, w: r.w / dpr, h: r.h / dpr })));
    });
  }, []);

  const { send } = usePlayerPort((m: FromHost, port: MessagePort) => {
    if (m.t === "frame") {
      try {
        pipeRef.current?.upload(m);
      } catch (err) {
        setGlError(err instanceof Error ? err.message : String(err));
      }
      port.postMessage({ t: "ack", n: m.n });
      scheduleRender();
    } else if (m.t === "status") {
      setStatus(m);
      pipeRef.current?.setSar(m.sarNum, m.sarDen);
    } else if (m.t === "error") setError(m.message);
  });

  useEffect(() => {
    void (async () => {
      const s = await api().playerSetup();
      setSetup(s);
      if (s.available) {
        const r = await api().playerConnect();
        if (!r.ok) setError(r.error ?? "The player couldn't start.");
      }
    })();
    return api().onPlayerExit((why) => setError(`${why} Press Play again to restart it.`));
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    try {
      pipeRef.current = new GlPipeline(c);
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err));
      return;
    }
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.max(1, Math.round(c.clientWidth * dpr));
      c.height = Math.max(1, Math.round(c.clientHeight * dpr));
      scheduleRender();
    });
    ro.observe(c);
    return () => {
      ro.disconnect();
      pipeRef.current?.dispose();
      pipeRef.current = null;
    };
  }, [scheduleRender]);

  useEffect(() => {
    const p = pipeRef.current;
    if (!p) return;
    p.upscaler = upscaler === "rtx" ? "off" : upscaler;
    p.compare = upscaler === "rtx" ? "off" : compare;
    p.split = split;
    p.sharpness = sharp;
    scheduleRender();
  }, [upscaler, compare, split, sharp, scheduleRender]);

  useEffect(() => {
    const on = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const playPath = useCallback(async (p: string, startMs?: number) => {
    setError(null);
    setNote(null);
    setVsr(null);
    if (upscaler === "rtx") setUpscaler(lastOn === "rtx" ? "fsr" : lastOn);
    const r = await api().playerPlay(p, startMs);
    if (!r.ok) setError(r.error ?? "Couldn't play that.");
    else setSource({ path: r.path, title: r.title ?? p, kind: "file" });
  }, [upscaler, lastOn]);

  useEffect(() => {
    if (request) void playPath(request.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n]);

  useEffect(() => {
    if (aiRequest) {
      setShowAi(true);
      if (!source?.path || source.path !== aiRequest.path) void playPath(aiRequest.path);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiRequest?.n]);

  // Pause when leaving the Player section.
  useEffect(() => {
    if (!active) {
      if (vsr) videoRef.current?.pause();
      else if (status?.state === "playing") send({ t: "pause" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  async function openFile() {
    const r = await api().playerOpenFile();
    if (!r) return;
    setVsr(null);
    if (upscaler === "rtx") setUpscaler("fsr");
    if (!r.ok) setError(r.error ?? "Couldn't open that file.");
    else { setError(null); setSource({ path: r.path, title: r.title ?? "", kind: "file" }); }
  }

  async function listDiscs() {
    setDiscError(null);
    const r = await api().playerDiscs();
    setDiscs(r.discs);
    if (r.error) setDiscError(r.error);
  }

  async function playDisc(p: string, useUser = false) {
    setError(null);
    setNote(null);
    setDiscs(null);
    setVsr(null);
    if (upscaler === "rtx") setUpscaler("fsr");
    const r = await api().playerPlayDisc(p, useUser);
    if (r.ok) {
      setProtectedDisc(null);
      setSource({ title: r.title ?? p, kind: r.mode === "dvd" ? "dvd" : "vobs" });
      if (r.note) setNote(r.note);
    } else if (r.needsUserVlc && r.note) {
      setProtectedDisc({ path: p, note: r.note });
      setError(r.error ?? null);
    } else {
      setProtectedDisc(null);
      setError(r.error ?? "Couldn't play that disc.");
    }
  }

  async function pickDiscFolder() {
    const f = await api().playerPickDiscFolder();
    if (f) await playDisc(f);
  }

  const view: View | null = vsr
    ? vsrView
    : status
      ? { playing: status.state === "playing" || status.state === "opening" || status.state === "buffering", timeMs: status.timeMs, lengthMs: status.lengthMs, approx: status.approxLength, volume: status.volume, muted: status.muted, audio: status.audio, audioId: status.audioId, subs: status.subs, subId: status.subId }
      : null;

  async function enterVsr() {
    if (!source?.path || source.kind !== "file") {
      flash("RTX VSR mode needs a video file (not a disc)");
      setNote("RTX VSR runs in Chromium's own video player, which can't read DVDs. Using FSR instead.");
      return;
    }
    const r = await api().playerVsrSource(source.path);
    if (!r.ok || !r.url) {
      setNote(`${r.reason ?? "RTX VSR mode isn't possible for this file."}`);
      setUpscaler("fsr");
      return;
    }
    const t = status?.timeMs ?? 0;
    send({ t: "pause" });
    setVsr({ url: r.url, note: r.note, startMs: t });
    setUpscaler("rtx");
    setCompare("off");
    setNote(r.note ?? null);
  }

  function leaveVsr(next: UpscalerId) {
    const t = (videoRef.current?.currentTime ?? 0) * 1000;
    videoRef.current?.pause();
    setVsr(null);
    setVsrView(null);
    setUpscaler(next);
    if (source?.path) void api().playerPlay(source.path, t);
  }

  function selectUpscaler(id: UpscalerId) {
    if (id !== "off") setLastOn(id);
    if (id === "rtx") { void enterVsr(); return; }
    if (upscaler === "rtx") { leaveVsr(id); return; }
    if (id === "anime4k" && pipeRef.current && !pipeRef.current.anime4kAvailable) {
      setNote("Anime4K needs float render targets (EXT_color_buffer_float), which this GPU/driver doesn't offer. Using FSR.");
      setUpscaler("fsr");
      return;
    }
    setUpscaler(id);
    flash(`Upscaler: ${UPSCALERS.find((u) => u.id === id)!.short}`);
  }

  function vsrTracks(): { list: TrackDesc[]; id: number } {
    const at = (videoRef.current as unknown as { audioTracks?: { length: number; [i: number]: { label: string; language: string; enabled: boolean } } })?.audioTracks;
    if (!at) return { list: [], id: -1 };
    const list: TrackDesc[] = [];
    let id = -1;
    for (let i = 0; i < at.length; i++) {
      list.push({ id: i, name: at[i].label || at[i].language || `Audio ${i + 1}` });
      if (at[i].enabled) id = i;
    }
    return { list, id };
  }

  function setAudio(id: number) {
    if (vsr) {
      const at = (videoRef.current as unknown as { audioTracks?: { length: number; [i: number]: { enabled: boolean } } })?.audioTracks;
      if (at) for (let i = 0; i < at.length; i++) at[i].enabled = i === id;
      syncVsr();
    } else send({ t: "audio", id });
  }

  function setSub(id: number) {
    if (!vsr) send({ t: "spu", id });
  }

  function syncVsr() {
    const v = videoRef.current;
    if (!v) return;
    const tr = vsrTracks();
    setVsrView({ playing: !v.paused, timeMs: v.currentTime * 1000, lengthMs: (v.duration || 0) * 1000, volume: Math.round(v.volume * 100), muted: v.muted, audio: tr.list, audioId: tr.id, subs: [], subId: -1 });
  }

  const doAction = (a: PlayerAction) => {
    const v = videoRef.current;
    switch (a.type) {
      case "togglePlay":
        if (vsr && v) void (v.paused ? v.play() : v.pause());
        else send({ t: "toggle" });
        break;
      case "fullscreen":
        if (document.fullscreenElement) void document.exitFullscreen();
        else void wrapRef.current?.requestFullscreen();
        break;
      case "exitFullscreen":
        if (document.fullscreenElement) void document.exitFullscreen();
        break;
      case "seek":
        if (vsr && v) v.currentTime = Math.max(0, v.currentTime + a.deltaSec);
        else if (status) send({ t: "seek", ms: seekTarget(status.timeMs, a.deltaSec, status.lengthMs) });
        flash(`${a.deltaSec > 0 ? "+" : "−"}${Math.abs(a.deltaSec)} s`);
        break;
      case "volume": {
        if (vsr && v) { v.volume = Math.max(0, Math.min(1, v.volume + a.delta / 100)); flash(`Volume ${Math.round(v.volume * 100)}%`); }
        else if (status) { const nv = clampVolume(status.volume + a.delta); send({ t: "volume", v: nv }); flash(`Volume ${nv}%`); }
        break;
      }
      case "mute":
        if (vsr && v) { v.muted = !v.muted; flash(v.muted ? "Muted" : "Sound on"); }
        else if (status) { send({ t: "mute", m: !status.muted }); flash(status.muted ? "Sound on" : "Muted"); }
        break;
      case "cycleSubtitle":
        if (vsr) flash("Subtitles aren't available in RTX VSR mode");
        else if (status) { const id = nextTrack(status.subs, status.subId, "subtitle"); setSub(id); flash(`Subtitles: ${trackSummary(status.subs, id, "subtitle")}`); }
        break;
      case "cycleAudio": {
        const list = view?.audio ?? [];
        if (!list.length || !view) { flash("No other audio tracks"); break; }
        const id = nextTrack(list, view.audioId, "audio");
        setAudio(id);
        flash(`Audio: ${trackSummary(list, id, "audio")}`);
        break;
      }
      case "toggleUpscaler":
        selectUpscaler(toggleUpscaler(upscaler, lastOn));
        break;
      case "cycleCompare":
        if (upscaler === "rtx") flash("Compare isn't available in RTX VSR mode");
        else { const c = nextCompare(compare); setCompare(c); flash(c === "off" ? "Compare off" : c === "split" ? "Compare: split slider" : "Compare: side by side"); }
        break;
      case "help":
        setHelp((h) => !h);
        break;
    }
  };

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const a = actionForKey({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, targetTag: t?.tagName, targetType: (t as HTMLInputElement | null)?.type, isContentEditable: t?.isContentEditable, repeat: e.repeat }, { fullscreen: Boolean(document.fullscreenElement) });
      if (!a) return;
      e.preventDefault();
      doAction(a);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!demo) return;
    const d = window.__demo as unknown as Record<string, unknown> | undefined;
    if (!d) return;
    d.playerUpscaler = (id: UpscalerId) => selectUpscaler(id);
    d.playerCompare = (c: CompareMode, s?: number) => { setCompare(c); if (s !== undefined) setSplit(s); };
    d.playerHelp = (on: boolean) => setHelp(on);
    d.playerAi = (on: boolean) => setShowAi(on);
    d.playerAction = (a: PlayerAction) => doAction(a);
    d.playerDiscs = () => void listDiscs();
  });

  const pointerSplit = (e: React.PointerEvent) => {
    if (compare !== "split" || !rects[0]) return;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - box.left;
    setSplit(Math.max(0.02, Math.min(0.98, (x - rects[0].x) / rects[0].w)));
  };

  const upLabel = UPSCALERS.find((u) => u.id === upscaler)!.short;
  const audioMenu = view ? buildTrackMenu(view.audio, view.audioId, "audio") : [];
  const subMenu = view ? buildTrackMenu(view.subs, view.subId, "subtitle") : [];
  const hasMedia = Boolean(source) && Boolean(view);
  const rtx = setup?.rtx;
  const rtxOk = rtx?.status === "ready";

  const sideLabels = useMemo(() => {
    if (upscaler === "rtx" || compare === "off" || !rects.length) return null;
    if (compare === "side" && rects.length === 2) {
      return [
        { x: rects[0].x + 8, y: rects[0].y + 8, t: "Original (bilinear)" },
        { x: rects[1].x + 8, y: rects[1].y + 8, t: upLabel },
      ];
    }
    const r = rects[0];
    return [
      { x: r.x + 8, y: r.y + 8, t: "Original (bilinear)" },
      { x: r.x + r.w - 8, y: r.y + 8, t: upLabel, right: true },
    ];
  }, [rects, compare, upscaler, upLabel]);

  return (
    <main className="player-main">
      <section className={`player-stage ${fullscreen ? "fs" : ""}`} ref={wrapRef}>
        <div className="screen" onPointerDown={(e) => { dragging.current = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); pointerSplit(e); }} onPointerMove={(e) => dragging.current && pointerSplit(e)} onPointerUp={() => { dragging.current = false; }} onDoubleClick={() => doAction({ type: "fullscreen" })}>
          <canvas ref={canvasRef} className={vsr ? "hidden" : ""} />
          {vsr && (
            <video
              ref={videoRef}
              src={vsr.url}
              autoPlay
              onLoadedMetadata={(e) => { (e.currentTarget as HTMLVideoElement).currentTime = vsr.startMs / 1000; syncVsr(); }}
              onTimeUpdate={syncVsr}
              onPlay={syncVsr}
              onPause={syncVsr}
              onVolumeChange={syncVsr}
              onError={() => { setNote("Chromium couldn't play this file, so RTX VSR isn't possible here. Back to FSR."); leaveVsr("fsr"); }}
            />
          )}
          {!source && (
            <div className="screen-empty">
              <p>Play a movie from your library, open any video file, or play a DVD.</p>
              <div className="row center">
                <button className="primary" onClick={openFile} disabled={!setup?.available}>Open file…</button>
                <button onClick={listDiscs} disabled={!setup?.available}>Play disc…</button>
              </div>
              {setup && !setup.available && <p className="error-text">{setup.error}</p>}
            </div>
          )}
          {sideLabels?.map((l) => (
            <span key={l.t + l.x} className={`cmp-label ${l.right ? "right" : ""}`} style={l.right ? { right: `calc(100% - ${l.x}px)`, top: l.y } : { left: l.x, top: l.y }}>{l.t}</span>
          ))}
          {osd && <div className="osd">{osd}</div>}
          {help && (
            <div className="help-overlay" onClick={() => setHelp(false)}>
              <h3>Keyboard shortcuts</h3>
              <table>
                <tbody>{SHORTCUTS.map((s) => <tr key={s.keys}><td><kbd>{s.keys}</kbd></td><td>{s.does}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
        <div className="controls">
          <button className="ctl play" aria-label={view?.playing ? "Pause" : "Play"} disabled={!hasMedia} onClick={() => doAction({ type: "togglePlay" })}>{view?.playing ? "❚❚" : "▶"}</button>
          <span className="time">{formatClock(view?.timeMs ?? 0)}</span>
          <input
            className="seek"
            type="range"
            min={0}
            max={Math.max(1, view?.lengthMs ?? 1)}
            step={1000}
            value={Math.min(view?.timeMs ?? 0, view?.lengthMs ?? 0)}
            disabled={!hasMedia}
            onChange={(e) => {
              const ms = Number(e.target.value);
              if (vsr && videoRef.current) videoRef.current.currentTime = ms / 1000;
              else send({ t: "seek", ms });
            }}
          />
          <span className="time">{view?.approx ? "≈" : ""}{formatClock(view?.lengthMs ?? 0)}</span>
          <button className="ctl" aria-label="Mute" disabled={!hasMedia} onClick={() => doAction({ type: "mute" })}>{view?.muted ? "🔇" : "🔊"}</button>
          <input className="vol" type="range" min={0} max={vsr ? 100 : 150} value={view?.volume ?? 100} disabled={!hasMedia} onChange={(e) => {
            const v = Number(e.target.value);
            if (vsr && videoRef.current) videoRef.current.volume = v / 100;
            else send({ t: "volume", v });
          }} />
          <label className="ctl-select" title="Audio track (A)">
            <span>Audio</span>
            <select value={view?.audioId ?? -1} disabled={!audioMenu.length} onChange={(e) => setAudio(Number(e.target.value))}>
              {audioMenu.length ? audioMenu.map((m) => <option key={m.id} value={m.id}>{m.label}</option>) : <option value={-1}>—</option>}
            </select>
          </label>
          <label className="ctl-select" title="Subtitles (S)">
            <span>Subtitles</span>
            <select value={subMenu.find((m) => m.checked)?.id ?? -1} disabled={!view || Boolean(vsr) || subMenu.length <= 1} onChange={(e) => setSub(Number(e.target.value))}>
              {subMenu.length ? subMenu.map((m) => <option key={m.id} value={m.id}>{m.label}</option>) : <option value={-1}>Off</option>}
            </select>
          </label>
          <label className="ctl-select" title="Upscaler (U)">
            <span>Upscaler</span>
            <select value={upscaler} onChange={(e) => selectUpscaler(e.target.value as UpscalerId)}>
              {UPSCALERS.map((u) => <option key={u.id} value={u.id}>{u.short}{u.id === "rtx" && !rtxOk ? " (not available)" : ""}</option>)}
            </select>
          </label>
          <button className={`ctl ${compare !== "off" ? "on" : ""}`} title="Compare (C)" disabled={upscaler === "rtx"} onClick={() => doAction({ type: "cycleCompare" })}>{compare === "off" ? "Compare" : compare === "split" ? "Split" : "Side by side"}</button>
          <button className="ctl" title="Fullscreen (F)" onClick={() => doAction({ type: "fullscreen" })}>{fullscreen ? "Exit full" : "Fullscreen"}</button>
          <button className="ctl" title="Shortcuts (?)" onClick={() => setHelp((h) => !h)}>?</button>
        </div>
      </section>

      <div className="side player-side">
        <section className="card">
          <div className="card-head">
            <h2>{source ? source.title : "Nothing playing"}</h2>
          </div>
          <div className="row">
            <button onClick={openFile} disabled={!setup?.available}>Open file…</button>
            <button onClick={listDiscs} disabled={!setup?.available}>Play disc…</button>
            <button disabled={!source?.path || source.kind !== "file"} onClick={() => setShowAi((s) => !s)}>Upscale to a new file…</button>
          </div>
          {discs && (
            <div className="disc-pick">
              {discs.map((d) => (
                <div key={d.path} className="row">
                  <span className="grow">{d.name}{d.hasVideo ? "" : " — no DVD-Video found"}</span>
                  <button className="primary" disabled={!d.hasVideo} onClick={() => playDisc(d.path)}>Play</button>
                </div>
              ))}
              {discError && <p className="muted small">{discError}</p>}
              <div className="row">
                <button onClick={pickDiscFolder}>Open a VIDEO_TS folder…</button>
                <button className="link" onClick={() => setDiscs(null)}>Close</button>
              </div>
            </div>
          )}
          {protectedDisc && (
            <div className="banner warn col">
              <span>{protectedDisc.note}</span>
              <button className="primary" onClick={() => playDisc(protectedDisc.path, true)}>Play with my VLC</button>
            </div>
          )}
          {error && <p className="error-text">{error}</p>}
          {note && <p className="muted small">{note}</p>}
          {glError && <p className="error-text">Video output problem: {glError}</p>}
          {stats && !vsr && <p className="muted small stats">{stats}</p>}
          <p className="muted small">
            Playback: libVLC {setup?.origin === "user" ? "(your VLC install)" : setup?.origin === "system" ? "(system)" : "(bundled VLC 3.0.24)"}. Discs: unprotected DVDs play with the bundled engine; protected ones only through your own VLC with libdvdcss{setup?.userVlc.hasDvdcss ? " (found)" : " (not found)"}.
          </p>
        </section>

        {showAi && source?.path && <AiUpscalePanel path={source.path} title={source.title} onClose={() => setShowAi(false)} onPlay={(p) => void playPath(p)} />}

        {!showAi && (
          <section className="card">
            <h2>Live upscaler</h2>
            <div className="up-list">
              {UPSCALERS.map((u) => (
                <label key={u.id} className={`up-opt ${upscaler === u.id ? "on" : ""}`}>
                  <input type="radio" name="up" checked={upscaler === u.id} onChange={() => selectUpscaler(u.id)} />
                  <span>
                    <strong>{u.label}</strong>
                    <span className="muted small">{UP_NOTES[u.id]}</span>
                  </span>
                </label>
              ))}
            </div>
            {upscaler === "fsr" && (
              <label>RCAS sharpening: {sharp === 0 ? "strongest" : `${sharp.toFixed(1)} stops`}
                <input type="range" min={0} max={2} step={0.1} value={sharp} onChange={(e) => setSharp(Number(e.target.value))} />
              </label>
            )}
            {rtx && (
              <div className={`rtx-box ${rtx.status}`}>
                <strong>{rtx.title}</strong>
                <span className="small">{rtx.detail}</span>
                {upscaler === "rtx" && <span className="small">Now: Chromium's hardware video path. Compare view, subtitles and DVDs aren't available in this mode.</span>}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}

const UP_NOTES: Record<UpscalerId, string> = {
  off: "Plain GPU scaling, for comparison.",
  fsr: "AMD FidelityFX Super Resolution 1 (MIT), edge-adaptive upscale plus sharpening, in WebGL2.",
  anime4k: "Anime4K v4 restore + ×2 CNN (MIT), for animation. Heavier on the GPU.",
  rtx: "NVIDIA's driver upscales video in Chromium's hardware path. Needs an RTX GPU and the driver setting.",
};

function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

