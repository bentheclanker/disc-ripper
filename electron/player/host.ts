/**
 * Spindle's player process (Electron utilityProcess). Loads libVLC with koffi,
 * attaches the spindle_vmem frame sink, and streams I420 frames plus status to
 * the renderer over a MessagePort. A crash here never takes the app down.
 */
import { LibVlc } from "./libvlc";
import { estimateDurations, locate } from "../../shared/player/dvd";
import type { FromHost, OpenTarget, PlayerStatus, ToHost, VlcLibSet } from "../../shared/player/protocol";
import { clampVolume } from "../../shared/player/shortcuts";

interface PortLike {
  postMessage(m: unknown): void;
  on(ev: "message", fn: (e: { data: unknown }) => void): void;
  start(): void;
}

const parent = (process as unknown as { parentPort: { on(ev: "message", fn: (e: { data: unknown; ports: PortLike[] }) => void): void; postMessage(m: unknown): void } }).parentPort;

let vlc: LibVlc | null = null;
let inst: unknown = null;
let mp: unknown = null;
let sink: unknown = null;
let port: PortLike | null = null;
let buf = new Uint8Array(0);
let lastFrame = 0;
let inflight = 0;
let target: OpenTarget | null = null;
let vobIndex = 0;
let vobKnown: (number | undefined)[] = [];
let wantAudio: number | null = null;
let wantSpu: number | null = null;
let lastStatus = 0;
let switching = false;
let origin: VlcLibSet["origin"] = "bundled";

const send = (m: FromHost) => port?.postMessage(m);
const log = (m: string) => parent.postMessage({ t: "log", m });

function init(libs: VlcLibSet, args: string[]) {
  if (libs.pluginDir) process.env.VLC_PLUGIN_PATH = libs.pluginDir;
  vlc = new LibVlc({ libvlcPath: libs.libvlcPath, libvlccorePath: libs.libvlccorePath, vmemPath: libs.vmemPath });
  if (!vlc.version.startsWith("3.")) throw new Error(`Spindle needs libVLC 3.x; this one is ${vlc.version}.`);
  origin = libs.origin;
  inst = vlc.newInstance(["--no-video-title-show", "--no-stats", "--no-snapshot-preview", "--no-osd", "--intf=dummy", ...args]);
  const p = vlc.newPlayer(inst);
  mp = p.mp;
  sink = p.sink;
  log(`libVLC ${vlc.version} (${libs.origin}) ready`);
  return vlc.version;
}

function openFile(i: number, startMs = 0) {
  if (!vlc || !target) return;
  const opts = startMs > 0 ? [`:start-time=${(startMs / 1000).toFixed(3)}`] : [];
  const media =
    target.kind === "file" ? vlc.newMedia(inst, { path: target.path }, opts)
    : target.kind === "mrl" ? vlc.newMedia(inst, { mrl: target.mrl }, opts)
    : vlc.newMedia(inst, { path: target.files[i] }, opts);
  vlc.setMedia(mp, media);
  vlc.releaseMedia(media);
  vlc.play(mp);
}

function vobDurations(): number[] {
  if (target?.kind !== "vobs") return [];
  return estimateDurations(target.sizes, vobKnown);
}

function status(): PlayerStatus {
  const v = vlc!;
  let time = v.time(mp);
  let length = v.length(mp);
  let approx = false;
  if (target?.kind === "vobs") {
    if (length > 0) vobKnown[vobIndex] = length;
    const d = vobDurations();
    time = d.slice(0, vobIndex).reduce((a, b) => a + b, 0) + Math.max(0, time);
    length = d.reduce((a, b) => a + b, 0);
    approx = vobKnown.filter(Boolean).length < d.length;
  }
  const sar = v.videoSar(mp);
  let state = v.state(mp) as PlayerStatus["state"];
  if (switching) state = "playing";
  return {
    state,
    timeMs: Math.max(0, time),
    lengthMs: Math.max(0, length),
    approxLength: approx,
    volume: v.volume(mp),
    muted: v.muted(mp),
    audio: v.audioTracks(mp),
    audioId: v.audioTrack(mp),
    subs: v.subtitleTracks(mp),
    subId: v.subtitleTrack(mp),
    sarNum: sar.num,
    sarDen: sar.den,
    fps: sar.fps,
    title: target?.title,
    seekable: target?.kind === "vobs" ? true : v.seekable(mp),
  };
}

function reapplyTracks() {
  if (!vlc) return;
  if (wantAudio !== null && vlc.audioTrack(mp) !== wantAudio && vlc.audioTracks(mp).some((t) => t.id === wantAudio)) vlc.setAudioTrack(mp, wantAudio);
  if (wantSpu !== null && vlc.subtitleTrack(mp) !== wantSpu && (wantSpu < 0 || vlc.subtitleTracks(mp).some((t) => t.id === wantSpu))) vlc.setSubtitleTrack(mp, wantSpu);
}

function tick() {
  if (!vlc || !mp) return;
  const size = vlc.sinkSize(sink);
  if (size && inflight < 2) {
    if (buf.byteLength !== size) buf = new Uint8Array(size);
    const n = vlc.copyFrame(sink, buf, lastFrame);
    if (n) {
      lastFrame = n;
      const i = vlc.sinkInfo(sink);
      inflight++;
      send({ t: "frame", n, w: i.width, h: i.height, pitchY: i.pitchY, linesY: i.linesY, pitchC: i.pitchC, linesC: i.linesC, data: buf });
    }
  }
  const now = Date.now();
  if (now - lastStatus > 200) {
    lastStatus = now;
    const st = vlc.state(mp);
    if (target?.kind === "vobs" && st === "ended" && vobIndex < target.files.length - 1 && !switching) {
      vobKnown[vobIndex] = vlc.length(mp) || vobKnown[vobIndex];
      vobIndex++;
      switching = true;
      openFile(vobIndex);
      setTimeout(() => { switching = false; reapplyTracks(); }, 400);
    } else if (st === "playing") {
      reapplyTracks();
    }
    try {
      send({ t: "status", ...status() });
    } catch (err) {
      log(`status failed: ${err instanceof Error ? err.message : err}`);
    }
  }
}

async function handle(m: ToHost) {
  if (!vlc) return;
  switch (m.t) {
    case "open": {
      await vlc.stop(mp);
      target = m.target;
      vobIndex = 0;
      vobKnown = [];
      wantAudio = null;
      wantSpu = null;
      lastFrame = 0;
      inflight = 0;
      if (target.kind === "vobs" && m.startMs) {
        const d = estimateDurations(target.sizes, []);
        if (d.every((x) => x > 0)) {
          const l = locate(d, m.startMs);
          vobIndex = l.index;
        }
      }
      openFile(vobIndex, target.kind === "vobs" ? 0 : m.startMs ?? 0);
      break;
    }
    case "play": vlc.setPause(mp, false); break;
    case "pause": vlc.setPause(mp, true); break;
    case "toggle": {
      const s = vlc.state(mp);
      if (s === "ended" || s === "stopped") {
        if (target) { vobIndex = 0; openFile(0); }
      } else vlc.setPause(mp, s === "playing");
      break;
    }
    case "seek": {
      if (target?.kind === "vobs") {
        const d = vobDurations();
        const l = locate(d, m.ms);
        if (l.index !== vobIndex) {
          vobIndex = l.index;
          switching = true;
          await vlc.stop(mp);
          openFile(vobIndex, l.offsetMs);
          setTimeout(() => { switching = false; reapplyTracks(); }, 400);
        } else vlc.setTime(mp, l.offsetMs);
      } else {
        const s = vlc.state(mp);
        if ((s === "ended" || s === "stopped") && target) openFile(0, m.ms);
        else vlc.setTime(mp, m.ms);
      }
      break;
    }
    case "volume": vlc.setVolume(mp, clampVolume(m.v)); break;
    case "mute": vlc.setMute(mp, m.m); break;
    case "audio": wantAudio = m.id; vlc.setAudioTrack(mp, m.id); break;
    case "spu": {
      wantSpu = m.id;
      vlc.setSubtitleTrack(mp, m.id);
      // Nudge to the same time so the cue on screen now appears straight away.
      const t = vlc.time(mp);
      if (m.id >= 0 && t > 0 && vlc.state(mp) === "playing") vlc.setTime(mp, t);
      break;
    }
    case "stop": await vlc.stop(mp); target = null; break;
    case "ack": inflight = Math.max(0, inflight - 1); break;
  }
}

parent.on("message", (e) => {
  const msg = e.data as { t: string; libs?: VlcLibSet; args?: string[]; msg?: ToHost };
  if (msg.t === "init") {
    try {
      const version = init(msg.libs!, msg.args ?? []);
      parent.postMessage({ t: "inited", version });
    } catch (err) {
      parent.postMessage({ t: "init-failed", message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (msg.t === "port" && e.ports?.[0]) {
    port = e.ports[0];
    inflight = 0;
    port.on("message", (ev) => {
      void handle(ev.data as ToHost).catch((err) => send({ t: "error", message: err instanceof Error ? err.message : String(err) }));
    });
    port.start();
    if (vlc) send({ t: "ready", version: vlc.version, origin });
    return;
  }
  if (msg.t === "control") {
    void handle(msg.msg!).catch((err) => send({ t: "error", message: err instanceof Error ? err.message : String(err) }));
    return;
  }
  if (msg.t === "shutdown") {
    void (async () => {
      try {
        if (vlc && mp) {
          await vlc.stop(mp);
          vlc.releasePlayer(mp, sink);
          vlc.releaseInstance(inst);
        }
      } finally {
        process.exit(0);
      }
    })();
  }
});

setInterval(tick, 5);
