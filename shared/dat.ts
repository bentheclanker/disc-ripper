/**
 * Parse a Logiqx/Redump-style DAT (XML) and match dumped files by CRC32, MD5
 * or SHA-1. DATs are never bundled; the user imports their own copy.
 */

export interface DatRom {
  name: string;
  size?: number;
  crc?: string;
  md5?: string;
  sha1?: string;
}

export interface DatGame {
  name: string;
  description?: string;
  category?: string;
  roms: DatRom[];
}

export interface DatFile {
  name?: string;
  description?: string;
  version?: string;
  homepage?: string;
  games: DatGame[];
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
  return m ? m[1] : undefined;
};

const hex = (s: string | undefined): string | undefined => (s ? s.trim().toLowerCase() : undefined);

/** Pull games and roms out of a DAT XML string. Ignores a leading XML declaration and comments. */
export function parseDat(xml: string): DatFile {
  const header = xml.slice(0, xml.search(/<game[\s>]/i) >= 0 ? xml.search(/<game[\s>]/i) : 2000);
  const headerName = /<name>\s*([^<]+)\s*<\/name>/i.exec(header)?.[1];
  const headerDesc = /<description>\s*([^<]+)\s*<\/description>/i.exec(header)?.[1];
  const headerVer = /<version>\s*([^<]+)\s*<\/version>/i.exec(header)?.[1];
  const homepage = /<homepage>\s*([^<]+)\s*<\/homepage>/i.exec(header)?.[1];
  const games: DatGame[] = [];
  const gameRe = /<game\b([^>]*)>([\s\S]*?)<\/game>/gi;
  let gm: RegExpExecArray | null;
  while ((gm = gameRe.exec(xml))) {
    const name = attr(gm[1], "name") || /<description>\s*([^<]+)\s*<\/description>/i.exec(gm[2])?.[1] || "Unknown";
    const description = /<description>\s*([^<]+)\s*<\/description>/i.exec(gm[2])?.[1];
    const category = /<category>\s*([^<]+)\s*<\/category>/i.exec(gm[2])?.[1];
    const roms: DatRom[] = [];
    const romRe = /<rom\b([^>]*)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = romRe.exec(gm[2]))) {
      const tag = rm[1];
      const rname = attr(tag, "name");
      if (!rname) continue;
      const sizeRaw = attr(tag, "size");
      roms.push({
        name: rname,
        size: sizeRaw && /^\d+$/.test(sizeRaw) ? parseInt(sizeRaw, 10) : undefined,
        crc: hex(attr(tag, "crc")),
        md5: hex(attr(tag, "md5")),
        sha1: hex(attr(tag, "sha1")),
      });
    }
    games.push({ name, description, category, roms });
  }
  return { name: headerName, description: headerDesc, version: headerVer, homepage, games };
}

export interface FileHash {
  name?: string;
  size?: number;
  crc?: string;
  md5?: string;
  sha1?: string;
}

export type MatchStatus = "ok" | "mismatch" | "not-in-dat" | "incomplete";

export interface DatMatch {
  status: MatchStatus;
  game?: DatGame;
  rom?: DatRom;
  /** Which hash agreed, when status is ok. */
  matchedBy?: "sha1" | "md5" | "crc";
  summary: string;
}

function same(a?: string, b?: string): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/**
 * Find a DAT rom that matches the given hashes. SHA-1 wins, then MD5, then CRC32.
 * If a hash is present on both sides and disagrees, that's a mismatch (even if
 * another weaker hash would have matched a different rom).
 */
export function matchHashes(dat: DatFile, file: FileHash): DatMatch {
  const sha1 = hex(file.sha1);
  const md5 = hex(file.md5);
  const crc = hex(file.crc);
  if (!sha1 && !md5 && !crc) return { status: "incomplete", summary: "No checksums were calculated for this file." };

  const conflicts: DatRom[] = [];
  for (const game of dat.games) {
    for (const rom of game.roms) {
      if (sha1 && rom.sha1 && sha1 !== rom.sha1) {
        if (same(md5, rom.md5) || same(crc, rom.crc)) conflicts.push(rom);
        continue;
      }
      if (md5 && rom.md5 && md5 !== rom.md5) {
        if (same(crc, rom.crc) && !sha1) conflicts.push(rom);
        continue;
      }
    }
  }

  const find = (pred: (r: DatRom) => boolean): { game: DatGame; rom: DatRom } | undefined => {
    for (const game of dat.games) for (const rom of game.roms) if (pred(rom)) return { game, rom };
    return undefined;
  };

  const bySha = sha1 ? find((r) => same(r.sha1, sha1)) : undefined;
  if (bySha) return { status: "ok", game: bySha.game, rom: bySha.rom, matchedBy: "sha1", summary: `Matches ${bySha.game.name} (SHA-1).` };
  const byMd5 = md5 ? find((r) => same(r.md5, md5)) : undefined;
  if (byMd5) return { status: "ok", game: byMd5.game, rom: byMd5.rom, matchedBy: "md5", summary: `Matches ${byMd5.game.name} (MD5).` };
  const byCrc = crc ? find((r) => same(r.crc, crc)) : undefined;
  if (byCrc) return { status: "ok", game: byCrc.game, rom: byCrc.rom, matchedBy: "crc", summary: `Matches ${byCrc.game.name} (CRC32).` };

  if (conflicts.length) {
    return { status: "mismatch", summary: "A checksum for this file disagrees with the imported DAT." };
  }
  return { status: "not-in-dat", summary: "No game in the imported DAT has these checksums." };
}

/** Match a set of dumps (for example every track of a BIN/CUE) against one DAT game. */
export function matchSet(dat: DatFile, files: FileHash[]): DatMatch {
  if (!files.length) return { status: "incomplete", summary: "Nothing to check." };
  const results = files.map((f) => matchHashes(dat, f));
  const ok = results.filter((r) => r.status === "ok");
  if (ok.length === files.length) {
    const gameName = ok[0].game?.name;
    const sameGame = ok.every((r) => r.game?.name === gameName);
    return {
      status: "ok",
      game: ok[0].game,
      matchedBy: ok[0].matchedBy,
      summary: sameGame ? `All ${files.length} tracks match ${gameName}.` : `All tracks matched, but they belong to more than one DAT game.`,
    };
  }
  if (results.some((r) => r.status === "mismatch")) return { status: "mismatch", summary: "One or more checksums disagree with the imported DAT." };
  if (ok.length) return { status: "mismatch", summary: `${ok.length} of ${files.length} tracks match the DAT; the rest were not found.` };
  if (results.every((r) => r.status === "incomplete")) return { status: "incomplete", summary: "No checksums were calculated." };
  return { status: "not-in-dat", summary: "No game in the imported DAT has these checksums." };
}
