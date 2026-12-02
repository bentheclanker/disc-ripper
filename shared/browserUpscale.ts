// The in-app browser's live upscaler: choosing the main <video>, address bar input, and why a video can't be upscaled.

export interface VideoCandidate {
  id: number;
  /** Visible area in CSS pixels. */
  area: number;
  videoWidth: number;
  videoHeight: number;
  paused: boolean;
  readyState: number;
  muted: boolean;
}

/** The biggest visible video, preferring one that is playing and has frames. */
export function pickMainVideo(cands: VideoCandidate[]): number | null {
  let best: { id: number; score: number } | null = null;
  for (const c of cands) {
    if (c.area < 120 * 68 || c.readyState < 1) continue;
    const score = c.area * (c.paused ? 0.6 : 1) * (c.videoWidth > 0 ? 1 : 0.3) * (c.muted && c.area < 400 * 225 ? 0.5 : 1);
    if (!best || score > best.score) best = { id: c.id, score };
  }
  return best?.id ?? null;
}

export type BlockReason = "drm" | "tainted" | "no-webgl" | "no-video" | null;

export function blockMessage(r: BlockReason): string {
  switch (r) {
    case "drm":
      return "This video is protected with DRM (Encrypted Media Extensions). Spindle doesn't include Widevine or any way around DRM, so it can't play or upscale it. For RTX Video Super Resolution on streaming sites, use Chrome or Edge.";
    case "tainted":
      return "This video comes from another site that doesn't allow its frames to be read (no CORS), so the browser won't let Spindle upscale it. It still plays normally.";
    case "no-webgl":
      return "WebGL2 isn't available here, so the live upscaler can't run.";
    case "no-video":
      return "No video on this page yet. Start playing one to upscale it.";
    default:
      return "";
  }
}

export const RTX_HINT = "RTX Video Super Resolution is an NVIDIA driver feature of Chrome and Edge. Turn on NVIDIA app → System → Displays → RTX Video Enhancement and watch in Chrome or Edge to use it, including on DRM streaming sites Spindle can't play.";

/** Address bar: URLs pass through, bare hosts get https://, anything else becomes a search. */
export function normalizeAddress(input: string, searchBase = "https://duckduckgo.com/?q="): string {
  const t = input.trim();
  if (!t) return "about:blank";
  if (/^(https?|file|about):/i.test(t)) return t;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(t)) return `http://${t}`;
  if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(t)) return `https://${t}`;
  return searchBase + encodeURIComponent(t);
}

/** Only web URLs may load in the browser tab. */
export function allowedBrowserUrl(u: string): boolean {
  return /^(https?:|about:blank)/i.test(u);
}

export interface OverlayBox { left: number; top: number; width: number; height: number; pxW: number; pxH: number }

/** Canvas box over the video, in device pixels capped at 4K so a huge window can't blow up the GPU. */
export function overlayBox(rect: { left: number; top: number; width: number; height: number }, dpr: number, maxW = 3840, maxH = 2160): OverlayBox {
  const s = Math.min(1, maxW / Math.max(1, rect.width * dpr), maxH / Math.max(1, rect.height * dpr));
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, pxW: Math.max(1, Math.round(rect.width * dpr * s)), pxH: Math.max(1, Math.round(rect.height * dpr * s)) };
}

export interface GuestStatus {
  url: string;
  state: "idle" | "upscaling" | "blocked" | "off";
  reason: BlockReason;
  srcW?: number;
  srcH?: number;
  outW?: number;
  outH?: number;
  mode?: string;
  passes?: number;
  videos: number;
}

export function statusLine(s: GuestStatus | null): string {
  if (!s) return "";
  if (s.state === "blocked") return blockMessage(s.reason);
  if (s.state === "off") return s.videos ? "Upscaler off. The page plays as normal." : "";
  if (s.state === "idle") return blockMessage("no-video");
  const mode = s.mode === "anime4k" ? `Anime4K (${s.passes ?? 0} passes)` : s.mode === "fsr" ? "FSR 1" : "bilinear";
  return `Upscaling ${s.srcW}×${s.srcH} → ${s.outW}×${s.outH} · ${mode}`;
}
