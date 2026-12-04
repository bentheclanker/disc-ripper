// v0.6 smoke: real chdman CHD compression + verification, Redump verification (ZIP DAT), disc-set .m3u,
// Steam shortcuts.vdf export into a fake userdata with backup, and two-PC save sync with a conflict.
// Run: node scripts/games-v6-smoke.mjs
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { root } from "./automation-lib.mjs";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-v6-smoke-"));
const bundle = path.join(work, "v6.cjs");
await build({
  stdin: {
    contents: `
      export { hashFiles, dataFilesFor, verifyChdAgainstOriginal } from "../electron/gameFiles";
      export { findDiscSets, m3uContent, m3uFileName } from "../shared/discset";
      export { chdmanCreateArgs, chdmanKindFor } from "../shared/games";
      export { datXmlFromDownload, verifyAgainstDats } from "../shared/redump";
      export { parseDat } from "../shared/dat";
      export { findSteamUsers, exportToSteam } from "../electron/steamExport";
      export { parseBinaryVdf, listShortcuts } from "../shared/steam";
      export { SaveSync } from "../electron/saveSync";
    `,
    resolveDir: path.join(root, "scripts"),
    loader: "ts",
  },
  bundle: true, platform: "node", format: "cjs", outfile: bundle, external: ["electron"], logLevel: "error",
  alias: { electron: path.join(root, "tests/fake/electron.cjs") },
});
const m = createRequire(import.meta.url)(bundle);
const results = [];
const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };

const chdman = ["/usr/bin/chdman", path.join(root, "vendor/chdman/chdman")].find((p) => fs.existsSync(p));

// 1. CHD: cue/bin -> chd, verified; delete-original path checked by hashing
if (chdman) {
  const d = path.join(work, "chd");
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, "disc.bin"), Buffer.alloc(2352 * 300, 5));
  fs.writeFileSync(path.join(d, "disc.cue"), 'FILE "disc.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
  const orig = await m.hashFiles(m.dataFilesFor(path.join(d, "disc.cue")));
  execFileSync(chdman, m.chdmanCreateArgs(path.join(d, "disc.cue"), path.join(d, "disc.chd"), m.chdmanKindFor("ps1", "cue")));
  const v = await m.verifyChdAgainstOriginal(chdman, path.join(d, "disc.chd"), orig, work);
  ok("CHD created and verified against original (cue/bin)", v.ok, v.message);
  // Redump: build a DAT from the original hashes, zipped like Redump's download
  const esc = (s) => s;
  const datXml = `<?xml version="1.0"?><datafile><header><name>Sony - PlayStation</name><version>smoke</version></header>` +
    orig.map((o, i) => `<game name="Smoke Disc (USA)"><description>Smoke Disc (USA)</description><rom name="Smoke Disc (USA) (Track ${i + 1}).bin" size="${o.size ?? fs.statSync(path.join(d, "disc.bin")).size}" crc="${o.crc ?? o.crc32}" md5="${o.md5}" sha1="${esc(o.sha1)}"/></game>`).join("") + `</datafile>`;
  const zip = execFileSync("python3", ["-c", "import io,sys,zipfile\nb=io.BytesIO()\nwith zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z: z.writestr('Sony - PlayStation.dat', sys.stdin.buffer.read())\nsys.stdout.buffer.write(b.getvalue())"], { input: datXml });
  const { xml, name } = m.datXmlFromDownload(zip);
  const dats = [{ name, dat: m.parseDat(xml) }];
  const rv = m.verifyAgainstDats(dats, orig.map((o) => ({ ...o, crc: o.crc ?? o.crc32 })));
  ok("Redump verification of original dump → verified", rv.label === "verified", rv.summary);
  const chdSide = m.verifyAgainstDats(dats, v.extracted?.map((o) => ({ ...o, crc: o.crc ?? o.crc32 })) ?? []);
  ok("Redump verification of data extracted from the CHD → verified", chdSide.label === "verified", chdSide.summary);
  const bad = m.verifyAgainstDats(dats, [{ sha1: "1".repeat(40), name: "x.bin" }]);
  ok("Unknown hash → unknown", bad.label === "unknown", bad.label);
} else ok("chdman available", false, "no chdman found");

// 2. Disc sets → m3u
{
  const d = path.join(work, "sets");
  fs.mkdirSync(d);
  const games = [1, 2, 3].map((n) => { const p = path.join(d, `Quest (Disc ${n}).chd`); fs.writeFileSync(p, "x"); return { id: `q${n}`, platform: "ps1", title: `Quest (Disc ${n})`, path: p }; });
  games.push({ id: "s", platform: "ps1", title: "Solo", path: path.join(d, "Solo.chd") });
  const sets = m.findDiscSets(games);
  const file = path.join(d, m.m3uFileName(sets[0]));
  fs.writeFileSync(file, m.m3uContent(sets[0], d));
  const lines = fs.readFileSync(file, "utf8").trim().split(/\r?\n/);
  ok("Disc set detected and .m3u written in disc order", sets.length === 1 && lines.length === 3 && /Disc 1/.test(lines[0]) && /Disc 3/.test(lines[2]), lines.join(" | "));
}

// 3. Steam export to fake userdata
{
  const steam = path.join(work, "Steam");
  const cfg = path.join(steam, "userdata", "111", "config");
  fs.mkdirSync(cfg, { recursive: true });
  const { users } = m.findSteamUsers(steam);
  const cover = path.join(work, "cover.png");
  fs.writeFileSync(cover, Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
  const item = { gameId: "q1", appName: "Quest", exe: "C:\\Spindle\\Spindle.exe", startDir: "C:\\Spindle", launchOptions: "--launch-game=q1", coverPath: cover };
  const r1 = m.exportToSteam(users[0], [item]);
  const r2 = m.exportToSteam(users[0], [{ ...item, gameId: "s", appName: "Solo", launchOptions: "--launch-game=s" }, { ...item, appName: "Quest renamed" }]);
  const list = m.listShortcuts(m.parseBinaryVdf(fs.readFileSync(path.join(cfg, "shortcuts.vdf"))));
  const backups = fs.readdirSync(cfg).filter((f) => f.includes("spindle-backup"));
  const grid = fs.existsSync(path.join(cfg, "grid")) ? fs.readdirSync(path.join(cfg, "grid")) : [];
  ok("Steam export writes shortcuts.vdf, updates own entry, backs up", list.length === 2 && backups.length >= 1, `${list.length} shortcuts, backups: ${backups.join(",")}, grid: ${grid.join(",")}`);
  void r1; void r2;
}

// 4. Two-PC save sync
{
  const sync = path.join(work, "sync");
  const a = path.join(work, "pcA", "memcards");
  const b = path.join(work, "pcB", "memcards");
  for (const d of [sync, a, b]) fs.mkdirSync(d, { recursive: true });
  const A = new m.SaveSync(path.join(work, "pcA"));
  const B = new m.SaveSync(path.join(work, "pcB"));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const roots = (dir) => [{ emulator: "duckstation", kind: "save", dir }];
  fs.writeFileSync(path.join(a, "card.mcd"), "A1");
  const r1 = await A.scan(sync, roots(a), { id: "a", name: "PC A" });
  const r2 = await B.scan(sync, roots(b), { id: "b", name: "PC B" });
  const pulled = fs.readFileSync(path.join(b, "card.mcd"), "utf8");
  await sleep(1100);
  fs.writeFileSync(path.join(a, "card.mcd"), "A2");
  fs.writeFileSync(path.join(b, "card.mcd"), "B2");
  const r3 = await A.scan(sync, roots(a), { id: "a", name: "PC A" });
  const r4 = await B.scan(sync, roots(b), { id: "b", name: "PC B" });
  ok("Save sync: push from PC A, pull on PC B", r1.pushed === 1 && pulled === "A1", `pushed ${r1.pushed}, pulled ${r2.pulled}`);
  ok("Save sync: change on both PCs → conflict", r3.conflicts.length + r4.conflicts.length >= 1, `conflicts A ${r3.conflicts.length} / B ${r4.conflicts.length}`);
}

const failed = results.filter((r) => !r.pass);
console.log(`v0.6 smoke: ${results.length - failed.length}/${results.length} passed; work dir ${work}`);
process.exit(failed.length ? 1 : 0);
