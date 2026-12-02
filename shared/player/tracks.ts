/** Audio and subtitle track menus for the player (pure, unit-tested). */

export interface TrackDesc {
  id: number;
  name: string;
}

export type TrackKind = "audio" | "subtitle";

export interface TrackMenuItem {
  id: number;
  label: string;
  checked: boolean;
}

/** libVLC names look like "Track 1 - [English]" or "Disable". Make them readable. */
export function cleanTrackName(name: string, index: number, kind: TrackKind): string {
  let n = (name || "").trim();
  if (/^disable$/i.test(n)) return "Off";
  n = n.replace(/^Track\s+\d+\s*-\s*/i, "").replace(/^Track\s+\d+$/i, "");
  n = n.replace(/^\[(.*)\]$/, "$1").replace(/\s*-\s*\[(.*?)\]/g, " ($1)").replace(/\[(.*?)\]/g, "$1").trim();
  if (!n) return kind === "audio" ? `Audio ${index}` : `Subtitles ${index}`;
  return n;
}

/**
 * Build a menu. Subtitles always start with "Off" (id -1). Audio drops libVLC's
 * "Disable" entry because turning the sound off is what mute is for.
 */
export function buildTrackMenu(list: TrackDesc[], current: number, kind: TrackKind): TrackMenuItem[] {
  const real = list.filter((t) => t.id >= 0 && !/^disable$/i.test(t.name.trim()));
  const items: TrackMenuItem[] = real.map((t, i) => ({ id: t.id, label: cleanTrackName(t.name, i + 1, kind), checked: t.id === current }));
  const seen = new Map<string, number>();
  for (const it of items) {
    const k = it.label.toLowerCase();
    const c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    if (c > 1) it.label = `${it.label} ${c}`;
  }
  if (kind === "subtitle") items.unshift({ id: -1, label: "Off", checked: current < 0 || !real.some((t) => t.id === current) });
  return items;
}

/** The track the S or A key moves to. Subtitles cycle through Off. */
export function nextTrack(list: TrackDesc[], current: number, kind: TrackKind): number {
  const menu = buildTrackMenu(list, current, kind);
  if (!menu.length) return current;
  const i = menu.findIndex((m) => m.id === current);
  const next = menu[(i + 1) % menu.length];
  return next.id;
}

export function trackSummary(list: TrackDesc[], current: number, kind: TrackKind): string {
  const item = buildTrackMenu(list, current, kind).find((m) => m.checked);
  return item ? item.label : kind === "subtitle" ? "Off" : "—";
}
