// ScreenScraper WebAPI v2: search by name (jeuRecherche.php) with the user's own account and developer credentials.
import { parseScreenScraper, type GameHit } from "./gameMeta";
import type { GamePlatform } from "./games";

export const SS_API = "https://api.screenscraper.fr/api2";

/** ScreenScraper system IDs for the platforms Spindle knows. */
export const SS_SYSTEM: Partial<Record<GamePlatform, number>> = {
  ps1: 57, ps2: 58, ps3: 59, saturn: 22, dreamcast: 23, segacd: 20, gamecube: 13, wii: 16, xbox: 32, xbox360: 33, pc: 135,
};

export interface SsCreds {
  devId?: string;
  devPassword?: string;
  user?: string;
  password?: string;
}

export function ssSearchUrl(creds: SsCreds, query: string, platform?: GamePlatform): string {
  const q = new URLSearchParams({ output: "json", softname: "Spindle", recherche: query });
  if (creds.devId) q.set("devid", creds.devId);
  if (creds.devPassword) q.set("devpassword", creds.devPassword);
  if (creds.user) q.set("ssid", creds.user);
  if (creds.password) q.set("sspassword", creds.password);
  const sys = platform ? SS_SYSTEM[platform] : undefined;
  if (sys) q.set("systemeid", String(sys));
  return `${SS_API}/jeuRecherche.php?${q.toString()}`;
}

export function ssErrorText(status: number, body: string): string {
  if (status === 401 || /login|mot de passe/i.test(body)) return "ScreenScraper refused the login. Check your ScreenScraper user name and password.";
  if (status === 403 || /developpeur|developer/i.test(body)) return "ScreenScraper needs developer credentials (devid / devpassword) for this software, or the API is closed right now.";
  if (status === 429 || status === 430 || status === 431) return "ScreenScraper is busy or your daily limit is used up. Try again later.";
  return `ScreenScraper request failed (${status}).`;
}

export function parseSsSearch(payload: unknown): GameHit[] {
  return parseScreenScraper(payload);
}
