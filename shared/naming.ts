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

/** Make a name safe for a Windows file name or folder. */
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

/** "Title (Year)" or "Title", safe for a folder or file base. */
export function plexFolderName(title: string, year?: number): string {
  const base = safeFileName(title || "Movie");
  return year && year >= 1888 && year <= 2100 ? `${base} (${year})` : base;
}

export interface MovieDest {
  folder: string;
  mkvPath: string;
  posterPath: string;
  displayName: string;
}

/**
 * Plex/Jellyfin layout: <root>/<Title (Year)>/<Title (Year)>.mkv
 * plus poster.jpg in the same folder. Never overwrites an existing MKV.
 */
export function movieDestination(
  root: string,
  title: string,
  year: number | undefined,
  exists: (p: string) => boolean,
  join: (...p: string[]) => string,
): MovieDest {
  const displayName = plexFolderName(title, year);
  let folder = join(root, displayName);
  let n = 2;
  while (exists(join(folder, `${displayName}.mkv`))) {
    folder = join(root, `${displayName} (${n++})`);
  }
  return {
    folder,
    mkvPath: join(folder, `${displayName}.mkv`),
    posterPath: join(folder, "poster.jpg"),
    displayName,
  };
}
