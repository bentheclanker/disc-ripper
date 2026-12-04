// Redump verification: public DAT downloads per system, and a verified / unknown / bad label.
import type { DatFile, MatchStatus } from "./dat";
import { matchHashes, matchSet, parseDat, type FileHash } from "./dat";
import type { GamePlatform } from "./games";
import { readZip } from "./zipread";
import { type VerifyLabel, verifyLabel, VERIFY_TEXT } from "./verifyLabels";

export type { VerifyLabel };
export { verifyLabel, VERIFY_TEXT };

/** Redump's public DAT download (a ZIP holding one Logiqx DAT). Auto-download is allowed by Redump staff (forum topic 18562). */
export const REDUMP_DAT_BASE = "https://redump.org/datfile/";

export interface RedumpSystem {
  code: string;
  label: string;
  platform?: GamePlatform;
}

export const REDUMP_SYSTEMS: RedumpSystem[] = [
  { code: "psx", label: "Sony PlayStation", platform: "ps1" },
  { code: "ps2", label: "Sony PlayStation 2", platform: "ps2" },
  { code: "ss", label: "Sega Saturn", platform: "saturn" },
  { code: "dc", label: "Sega Dreamcast", platform: "dreamcast" },
  { code: "mcd", label: "Sega Mega CD & Sega CD", platform: "segacd" },
  { code: "gc", label: "Nintendo GameCube", platform: "gamecube" },
  { code: "wii", label: "Nintendo Wii", platform: "wii" },
  { code: "xbox", label: "Microsoft Xbox", platform: "xbox" },
  { code: "xbox360", label: "Microsoft Xbox 360", platform: "xbox360" },
  { code: "ps3", label: "Sony PlayStation 3", platform: "ps3" },
  { code: "pc", label: "IBM PC compatible", platform: "pc" },
];

export function redumpDatUrl(code: string): string {
  if (!/^[a-z0-9_-]{1,16}$/i.test(code)) throw new Error("Unknown Redump system.");
  return `${REDUMP_DAT_BASE}${code}/`;
}

export function redumpSystemFor(platform: GamePlatform): RedumpSystem | undefined {
  return REDUMP_SYSTEMS.find((s) => s.platform === platform);
}

/** Get the DAT XML out of a download: a ZIP, or plain XML. */
export function datXmlFromDownload(buf: Buffer): { xml: string; name: string } {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const entries = readZip(buf).filter((e) => /\.(dat|xml)$/i.test(e.name));
    if (!entries.length) throw new Error("The ZIP from Redump has no DAT file in it.");
    const e = entries.sort((a, b) => b.data.length - a.data.length)[0];
    return { xml: e.data.toString("utf8"), name: e.name.split(/[/\\]/).pop() || e.name };
  }
  const text = buf.toString("utf8");
  if (/<datafile[\s>]/i.test(text)) return { xml: text, name: "redump.dat" };
  throw new Error("Redump didn't return a DAT file.");
}



export interface VerifyResult {
  label: VerifyLabel;
  status: MatchStatus;
  datName?: string;
  gameName?: string;
  summary: string;
}

/** Check one dump's tracks against every loaded DAT (the platform's DAT first). */
export function verifyAgainstDats(dats: { name: string; dat: DatFile }[], files: FileHash[], prefer?: string): VerifyResult {
  if (!dats.length) return { label: "unknown", status: "incomplete", summary: "No Redump DAT loaded yet. Import one or download it from Redump." };
  if (!files.length) return { label: "unknown", status: "incomplete", summary: "Nothing to check." };
  const ordered = [...dats].sort((a, b) => Number(b.name === prefer) - Number(a.name === prefer));
  let mismatch: VerifyResult | undefined;
  for (const d of ordered) {
    const m = files.length > 1 ? matchSet(d.dat, files) : matchHashes(d.dat, files[0]);
    if (m.status === "ok") return { label: "verified", status: "ok", datName: d.name, gameName: m.game?.name, summary: `${m.summary.replace(/\.$/, "")} in ${d.name}.` };
    if (m.status === "mismatch" && !mismatch) mismatch = { label: "bad", status: "mismatch", datName: d.name, summary: `${m.summary.replace("the imported DAT", d.name)}` };
  }
  if (mismatch) return mismatch;
  return { label: "unknown", status: "not-in-dat", summary: `Not in any loaded DAT (${ordered.map((d) => d.name).join(", ")}).` };
}

export function parseDatSafe(xml: string): DatFile {
  const d = parseDat(xml);
  if (!d.games.length) throw new Error("That file has no games in it; is it a Redump DAT?");
  return d;
}
