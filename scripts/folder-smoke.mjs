// Compress folder smoke test: the real app (Xvfb Electron) and the real chdman, driven through the same IPC the
// window uses. Temp files only: a ~760 MB sparse PS2 "DVD" ISO (above a CD's capacity, so createdvd is used),
// a CD-sized ISO, a PS1 cue/bin, and an image with no empty sectors that must be skipped.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runApp } from "./automation-lib.mjs";

const chdman = process.env.CHDMAN || "/usr/bin/chdman";
if (!fs.existsSync(chdman)) { console.log(`SKIP: no chdman at ${chdman} (set CHDMAN)`); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-folder-"));
const lib = path.join(tmp, "Games");
fs.mkdirSync(path.join(lib, "PS2"), { recursive: true });
fs.mkdirSync(path.join(lib, "PS1"), { recursive: true });
const rnd = (n) => crypto.randomBytes(n);

// 1. DVD-sized (> 737,280,000 bytes) sparse ISO: mostly empty with some real data at both ends and in the middle
const dvd = path.join(lib, "PS2", "Big Empty Game.iso");
{
  const size = 760 * 1024 * 1024;
  const fd = fs.openSync(dvd, "w");
  fs.ftruncateSync(fd, size);
  for (const off of [0, Math.floor(size / 2 / 2048) * 2048, size - 8 * 1024 * 1024]) fs.writeSync(fd, rnd(6 * 1024 * 1024), 0, 6 * 1024 * 1024, off);
  fs.closeSync(fd);
}
// 2. CD-sized PS2 ISO (half empty)
{
  const buf = Buffer.alloc(40000 * 2048);
  rnd(20000 * 2048).copy(buf, 20000 * 2048);
  fs.writeFileSync(path.join(lib, "PS2", "Small Disc.iso"), buf);
}
// 3. PS1 cue/bin, raw 2352 sectors, 70% empty data areas
{
  const sectors = 12000;
  const buf = Buffer.alloc(sectors * 2352);
  for (let i = 0; i < sectors; i++) { buf.fill(0xff, i * 2352, i * 2352 + 24); if (i >= sectors * 0.7) rnd(2048).copy(buf, i * 2352 + 24); }
  fs.writeFileSync(path.join(lib, "PS1", "Cd Game.bin"), buf);
  fs.writeFileSync(path.join(lib, "PS1", "Cd Game.cue"), 'FILE "Cd Game.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n');
}
// 4. no empty sectors at all: below any threshold
fs.writeFileSync(path.join(lib, "PS2", "Packed.iso"), rnd(30000 * 2048));

const ud = path.join(tmp, "ud");
fs.mkdirSync(ud, { recursive: true });
fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ acknowledgedNotice: true, chdmanPath: chdman, watchEnabled: false, discPrompt: false }));
const outFile = path.join(tmp, "result.json");
const steps = [
  { wait: 1500 },
  { js: `(async()=>{
      const api = window.spindle;
      const sc = await api.folderScan(${JSON.stringify(lib)}, { recursive: true, thresholdPercent: 5 });
      const run = await api.folderRun({ recursive: true, thresholdPercent: 5, tryEverything: false, scanMode: 'quick', deleteOriginals: false });
      const end = Date.now() + 200000; let st;
      while (Date.now() < end) { st = await api.folderState(); if (st.phase === 'finished') break; await new Promise(r=>setTimeout(r,500)); }
      return 'RESULT ' + JSON.stringify({ listed: sc.items.map(i=>[i.rel,i.kind,i.status]), run, phase: st.phase, summary: st.summary, items: st.items.map(i=>({rel:i.rel,status:i.status,message:i.message,chd:i.chdBytes})) });
    })()` },
];
const r = await runApp(steps, { userData: ud, timeoutMs: 280000 });
const line = r.lines.find((l) => l.includes("RESULT "));
let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name} ${extra}`); if (!ok) failed++; };
check("app exited cleanly", r.status === 0 && !r.errors.length, r.errors.join("; "));
check("got a result", Boolean(line));
if (line) {
  const res = JSON.parse(line.slice(line.indexOf("RESULT ") + 7).replace(/'$/, ""));
  console.log(JSON.stringify(res.summary), res.items.map((i) => `${i.rel}: ${i.status}`).join(" | "));
  check("4 images listed", res.listed.length === 4);
  const by = Object.fromEntries(res.items.map((i) => [i.rel.replace(/\\/g, "/"), i]));
  check("big DVD ISO converted", by["PS2/Big Empty Game.iso"]?.status === "done", by["PS2/Big Empty Game.iso"]?.message);
  check("small ISO converted", by["PS2/Small Disc.iso"]?.status === "done", by["PS2/Small Disc.iso"]?.message);
  check("PS1 cue converted", by["PS1/Cd Game.cue"]?.status === "done", by["PS1/Cd Game.cue"]?.message);
  check("packed image skipped", by["PS2/Packed.iso"]?.status === "skipped", by["PS2/Packed.iso"]?.message);
  check("summary 3/1/0", res.summary?.converted === 3 && res.summary?.skipped === 1 && res.summary?.failed === 0);
  const info = (f) => execFileSync(chdman, ["info", "-i", f]).toString();
  check("DVD ISO used createdvd", /Tag='DVD /.test(info(path.join(lib, "PS2", "Big Empty Game.chd"))));
  check("small ISO used createcd", /Tag='CHT/.test(info(path.join(lib, "PS2", "Small Disc.chd"))));
  check("PS1 used createcd", /Tag='CHT/.test(info(path.join(lib, "PS1", "Cd Game.chd"))));
  check("originals kept", fs.existsSync(dvd) && fs.existsSync(path.join(lib, "PS1", "Cd Game.bin")));
  check("no packed CHD / partials", !fs.existsSync(path.join(lib, "PS2", "Packed.chd")) && !fs.readdirSync(path.join(lib, "PS2")).some((f) => f.endsWith(".spindle-part")));
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.error(r.stderr.slice(-1500)); process.exit(1); }
console.log("folder smoke ok");
