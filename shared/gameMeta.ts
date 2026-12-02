/** Parsing helpers for optional game metadata. Keys are never bundled. */

export interface GameHit {
  id: string;
  source: "igdb" | "screenscraper";
  title: string;
  year?: number;
  overview?: string;
  posterUrl?: string;
}

export function parseIgdbGames(payload: unknown): GameHit[] {
  if (!Array.isArray(payload)) return [];
  const out: GameHit[] = [];
  for (const row of payload) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = r.id;
    const name = typeof r.name === "string" ? r.name : "";
    if (id == null || !name) continue;
    const cover = r.cover && typeof r.cover === "object" ? (r.cover as Record<string, unknown>) : undefined;
    const url = typeof cover?.url === "string" ? cover.url : undefined;
    const date = typeof r.first_release_date === "number" ? r.first_release_date : undefined;
    out.push({
      id: String(id),
      source: "igdb",
      title: name,
      year: date ? new Date(date * 1000).getUTCFullYear() : undefined,
      overview: typeof r.summary === "string" ? r.summary : undefined,
      posterUrl: url ? (url.startsWith("//") ? `https:${url.replace("t_thumb", "t_cover_big")}` : url.replace("t_thumb", "t_cover_big")) : undefined,
    });
  }
  return out;
}

export function parseScreenScraper(payload: unknown): GameHit[] {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const response = (root?.response as Record<string, unknown> | undefined) ?? root;
  if (!response) return [];
  const jeux = response.jeux ?? response.jeu;
  const list = Array.isArray(jeux) ? jeux : jeux ? [jeux] : [];
  const out: GameHit[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = r.id ?? r;
    const names = r.noms ?? r.name;
    const title = firstName(names) || (typeof r.nom === "string" ? r.nom : "");
    if (!title) continue;
    const dates = r.dates ?? r.date;
    const year = firstYear(dates);
    const media = r.medias ?? r.media;
    out.push({
      id: String((r.id as string | number | undefined) ?? title),
      source: "screenscraper",
      title,
      year,
      overview: synopsis(r.synopsis),
      posterUrl: firstMedia(media, ["box-2D", "box-2D-back", "ss", "sstitle"]),
    });
    void id;
  }
  return out;
}

function firstName(names: unknown): string | undefined {
  if (typeof names === "string") return names;
  const list = Array.isArray(names) ? names : names ? [names] : [];
  const prefer = list.find((n) => n && typeof n === "object" && /us|uk|eu|wor|ss/i.test(String((n as Record<string, unknown>).region ?? "")));
  const pick = (prefer || list[0]) as Record<string, unknown> | undefined;
  const t = pick && (pick.text ?? pick.nom ?? pick.name);
  return typeof t === "string" ? t : undefined;
}

function firstYear(dates: unknown): number | undefined {
  const list = Array.isArray(dates) ? dates : dates ? [dates] : [];
  for (const d of list) {
    const text = typeof d === "string" ? d : d && typeof d === "object" ? String((d as Record<string, unknown>).text ?? (d as Record<string, unknown>).date ?? "") : "";
    const m = /(\d{4})/.exec(text);
    if (m) return Number(m[1]);
  }
  return undefined;
}

function synopsis(s: unknown): string | undefined {
  if (typeof s === "string") return s;
  const list = Array.isArray(s) ? s : s ? [s] : [];
  const en = list.find((n) => n && typeof n === "object" && /en|uk/i.test(String((n as Record<string, unknown>).langue ?? (n as Record<string, unknown>).lang ?? "")));
  const pick = (en || list[0]) as Record<string, unknown> | undefined;
  const t = pick && (pick.text ?? pick.synopsis);
  return typeof t === "string" ? t : undefined;
}

function firstMedia(media: unknown, kinds: string[]): string | undefined {
  const list = Array.isArray(media) ? media : media ? [media] : [];
  for (const kind of kinds) {
    const hit = list.find((m) => m && typeof m === "object" && String((m as Record<string, unknown>).type ?? (m as Record<string, unknown>).typee ?? "") === kind);
    const url = hit && typeof hit === "object" ? (hit as Record<string, unknown>).url : undefined;
    if (typeof url === "string") return url;
  }
  return undefined;
}

export function igdbTokenUrl(): string {
  return "https://id.twitch.tv/oauth2/token";
}

export function igdbGamesUrl(): string {
  return "https://api.igdb.com/v4/games";
}
