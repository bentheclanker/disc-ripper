// Preload for the Browser tab's <webview>. Runs in the page's (sandboxed, isolated) renderer.
// Draws an upscaled copy of the page's main <video> on a canvas laid over it, using Spindle's FSR 1 / Anime4K WebGL2 pipeline.
// It only reads frames the browser itself allows: DRM (EME) video and cross-origin video without CORS are detected and left alone.
import { ipcRenderer } from "electron";
import { GlPipeline, type Compare, type LiveUpscaler } from "../src/player/glPipeline";
import { overlayBox, pickMainVideo, type BlockReason, type GuestStatus, type VideoCandidate } from "../shared/browserUpscale";

interface GuestSettings { enabled: boolean; upscaler: LiveUpscaler; compare: Compare; split: number; sharpness: number }
let cfg: GuestSettings = { enabled: false, upscaler: "fsr", compare: "off", split: 0.5, sharpness: 0.2 };

const encrypted = new WeakSet<HTMLVideoElement>();
const tainted = new WeakSet<HTMLVideoElement>();
const ids = new WeakMap<HTMLVideoElement, number>();
let nextId = 1;
let canvas: HTMLCanvasElement | null = null;
let gl: GlPipeline | null = null;
let glFailed = false;
let lastSent = "";
let lastSentAt = 0;
let lastTime = -1;
let lastVideo: HTMLVideoElement | null = null;

// "encrypted" fires when a page's media needs a key: that's EME/DRM.
document.addEventListener("encrypted", (e) => { if (e.target instanceof HTMLVideoElement) encrypted.add(e.target); }, true);

ipcRenderer.on("upscale:set", (_e, s: Partial<GuestSettings>) => {
  cfg = { ...cfg, ...s };
  lastTime = -1;
});

function idOf(v: HTMLVideoElement): number {
  let id = ids.get(v);
  if (!id) { id = nextId++; ids.set(v, id); }
  return id;
}

function ensureCanvas(): HTMLCanvasElement {
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.setAttribute("data-spindle-upscale", "1");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, { position: "fixed", pointerEvents: "none", zIndex: "2147483647", left: "0", top: "0", width: "0", height: "0", display: "none" });
  }
  // In page fullscreen the overlay has to live inside the fullscreen element to be seen.
  const fs = document.fullscreenElement;
  const parent = fs && !(fs instanceof HTMLVideoElement) ? fs : document.documentElement;
  if (canvas.parentElement !== parent) parent.appendChild(canvas);
  return canvas;
}

function hide() {
  if (canvas) canvas.style.display = "none";
}

function report(s: GuestStatus) {
  const key = JSON.stringify(s);
  const now = Date.now();
  if (key === lastSent && now - lastSentAt < 2000) return;
  lastSent = key;
  lastSentAt = now;
  ipcRenderer.sendToHost("upscale:status", s);
}

function blockedFor(v: HTMLVideoElement): BlockReason {
  if (v.mediaKeys || encrypted.has(v)) return "drm";
  if (tainted.has(v)) return "tainted";
  return null;
}

function frame() {
  requestAnimationFrame(frame);
  const videos = Array.from(document.querySelectorAll("video"));
  const cands: VideoCandidate[] = videos.map((v) => {
    const r = v.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return { id: idOf(v), area: w * h, videoWidth: v.videoWidth, videoHeight: v.videoHeight, paused: v.paused, readyState: v.readyState, muted: v.muted };
  });
  const pick = pickMainVideo(cands);
  const v = pick === null ? null : videos.find((x) => ids.get(x) === pick) ?? null;
  const base = { url: location.href, videos: videos.length };
  if (!v) { hide(); report({ ...base, state: cfg.enabled ? "idle" : "off", reason: cfg.enabled ? "no-video" : null }); return; }
  const blocked = blockedFor(v);
  if (blocked) { hide(); report({ ...base, state: "blocked", reason: blocked }); return; }
  if (!cfg.enabled) { hide(); report({ ...base, state: "off", reason: null }); return; }
  if (v.readyState < 2 || !v.videoWidth) { hide(); report({ ...base, state: "idle", reason: "no-video" }); return; }
  if (!gl && !glFailed) {
    try { gl = new GlPipeline(ensureCanvas()); } catch { glFailed = true; }
  }
  if (!gl) { hide(); report({ ...base, state: "blocked", reason: "no-webgl" }); return; }
  const c = ensureCanvas();
  const box = overlayBox(v.getBoundingClientRect(), devicePixelRatio || 1);
  Object.assign(c.style, { display: "block", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  const resized = c.width !== box.pxW || c.height !== box.pxH;
  if (resized) { c.width = box.pxW; c.height = box.pxH; }
  gl.upscaler = cfg.upscaler;
  gl.compare = cfg.compare;
  gl.split = cfg.split;
  gl.sharpness = cfg.sharpness;
  const newFrame = v !== lastVideo || v.currentTime !== lastTime;
  if (newFrame) {
    try {
      gl.uploadRgba(v, v.videoWidth, v.videoHeight);
    } catch (err) {
      // A cross-origin video without CORS "taints" WebGL: the browser refuses to hand over its pixels.
      if (err instanceof DOMException && err.name === "SecurityError") tainted.add(v);
      hide();
      report({ ...base, state: "blocked", reason: tainted.has(v) ? "tainted" : "no-webgl" });
      return;
    }
    lastVideo = v;
    lastTime = v.currentTime;
  }
  gl.render();
  const st = gl.lastStats;
  report({ ...base, state: "upscaling", reason: null, srcW: st?.srcW, srcH: st?.srcH, outW: st?.outW, outH: st?.outH, mode: st?.mode, passes: st?.anime4kPasses });
}

window.addEventListener("DOMContentLoaded", () => requestAnimationFrame(frame));
