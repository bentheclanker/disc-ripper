const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "vs"]);
const NOISE = /\b(DISC|DISK|D)\s*\d+\b|\b(WS|FS|PAL|NTSC|R[1-8]|SE|DVD|WIDESCREEN|FULLSCREEN|SPECIAL_EDITION)\b/gi;

/** "THE_GRAND_ADVENTURE_WS" -> "The Grand Adventure" */
export function prettyDiscName(raw: string | undefined): string {
  if (!raw) return "Movie";
  let s = raw.replace(/[_.]+/g, " ").replace(NOISE, " ").replace(/\s+/g, " ").trim();
  if (!s) s = raw.trim();
  const words = s.toLowerCase().split(" ");
  return words
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** Make a name safe for a Windows file name. */
export function safeFileName(name: string): string {
  let s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `${s}_`;
  if (!s) s = "Movie";
  return s.slice(0, 150);
}

/** Pick a path that doesn't clash with existing files, using an `exists` check. */
export function uniqueName(base: string, ext: string, exists: (name: string) => boolean): string {
  let name = `${base}${ext}`;
  let n = 2;
  while (exists(name)) name = `${base} (${n++})${ext}`;
  return name;
}
