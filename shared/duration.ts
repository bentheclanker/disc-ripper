/** Parse "H:MM:SS", "MM:SS", "01h02m03s" or plain seconds into seconds. */
export function parseDuration(text: string | undefined): number {
  if (!text) return 0;
  const t = text.trim();
  const hms = /^(\d+)h(\d+)m(\d+)s$/i.exec(t);
  if (hms) return +hms[1] * 3600 + +hms[2] * 60 + +hms[3];
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t));
  const parts = t.split(":").map((p) => parseInt(p, 10));
  if (parts.some((p) => Number.isNaN(p))) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function formatBytes(n: number | undefined): string {
  if (!n || n <= 0) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i >= 3 ? 2 : 1)} ${u[i]}`;
}
