/**
 * Honest RTX Video Super Resolution status (pure, unit-tested).
 *
 * What actually happens: NVIDIA RTX VSR is applied by the NVIDIA driver to
 * video that Chromium (and so Electron) presents through a hardware video
 * overlay. Chromium asks for it with a D3D11 video-processor stream extension
 * on NVIDIA GPUs when on mains power; the driver only does it when "Super
 * resolution" is switched on in the NVIDIA app / Control Panel. Frames that
 * Spindle draws itself (libVLC → WebGL) never go through that path.
 */

export interface GpuFacts {
  platform: string;
  vendorId?: number;
  name?: string;
  /** NVIDIA-style driver version, e.g. "566.36". */
  driver?: string;
  onBattery?: boolean;
}

export type RtxStatus = "ready" | "driver-old" | "not-rtx" | "not-nvidia" | "not-windows" | "unknown";

export interface RtxAssessment {
  status: RtxStatus;
  series?: number;
  title: string;
  detail: string;
}

export const NVIDIA_VENDOR = 0x10de;

/** Windows reports NVIDIA drivers like 31.0.15.6636 → 566.36. */
export function nvidiaDriverFromWindows(v: string): string | undefined {
  if (/^\d{3}\.\d{2}$/.test(v)) return v;
  const parts = v.split(".");
  if (parts.length !== 4) return undefined;
  const digits = (parts[2] + parts[3].padStart(4, "0")).slice(-5);
  if (!/^\d{5}$/.test(digits)) return undefined;
  return `${parseInt(digits.slice(0, 3), 10)}.${digits.slice(3)}`;
}

export function compareVersion(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export function rtxSeries(name?: string): number | undefined {
  const m = /RTX\s*(20|30|40|50)\d{2}/i.exec(name ?? "");
  return m ? parseInt(m[1], 10) : undefined;
}

export function minDriverFor(series?: number): string {
  return series === 20 ? "545.84" : "531.18";
}

export function assessRtx(g: GpuFacts): RtxAssessment {
  const howTo = "Turn on NVIDIA app → System → Displays → RTX Video Enhancement → Super resolution (or NVIDIA Control Panel → Adjust video image settings → RTX video enhancement).";
  if (g.platform !== "win32") return { status: "not-windows", title: "RTX Video Super Resolution is Windows-only", detail: "It's applied by NVIDIA's Windows driver. Spindle uses FSR instead." };
  if (g.vendorId !== undefined && g.vendorId !== NVIDIA_VENDOR) return { status: "not-nvidia", title: "No NVIDIA GPU found", detail: "RTX VSR needs an NVIDIA GeForce RTX 20-series or newer. Spindle uses FSR instead." };
  if (!g.name && g.vendorId === undefined) return { status: "unknown", title: "Couldn't identify the GPU", detail: `If you have an RTX card: ${howTo}` };
  const series = rtxSeries(g.name);
  const isRtx = /RTX/i.test(g.name ?? "");
  if (!isRtx) return { status: "not-rtx", title: `${g.name ?? "This NVIDIA GPU"} isn't an RTX card`, detail: "RTX VSR needs GeForce RTX 20-series or newer. Spindle uses FSR instead." };
  const need = minDriverFor(series);
  if (g.driver && compareVersion(g.driver, need) < 0) {
    return { status: "driver-old", series, title: `Driver ${g.driver} is too old for RTX VSR`, detail: `Update to ${need} or newer from nvidia.com, then ${howTo.charAt(0).toLowerCase()}${howTo.slice(1)}` };
  }
  const battery = g.onBattery ? " You're on battery: Chromium only asks for VSR on mains power." : "";
  return {
    status: "ready", series,
    title: `${g.name}${g.driver ? `, driver ${g.driver}` : ""}: RTX VSR can work`,
    detail: `Spindle plays the file in Chromium's hardware video path and asks for VSR, but the NVIDIA driver decides. ${howTo} Spindle can't read back whether the driver applied it to a frame; the NVIDIA app's "status indicator" can show it.${battery}`,
  };
}

/** Codecs Chromium's own decoder handles (so RTX VSR mode can play them). */
export function chromiumCanPlay(video: string, audio: string[]): { ok: boolean; reason?: string } {
  const v = video.toLowerCase();
  const okVideo = ["h264", "hevc", "vp9", "av1", "vp8"].includes(v);
  if (!okVideo) return { ok: false, reason: `Chromium can't decode ${video.toUpperCase() || "this video"} (DVD MPEG-2 for example), so RTX VSR mode isn't possible. Using FSR with libVLC.` };
  const bad = audio.map((a) => a.toLowerCase()).filter((a) => !["aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le", "pcm_s24le", "pcm_f32le"].includes(a));
  if (bad.length === audio.length && audio.length > 0) return { ok: false, reason: `Chromium can't play the ${bad[0].toUpperCase()} audio in this file, so RTX VSR mode would be silent. Using FSR with libVLC.` };
  return { ok: true, reason: bad.length ? `Some audio tracks (${[...new Set(bad)].join(", ").toUpperCase()}) can't be played in RTX VSR mode.` : undefined };
}
