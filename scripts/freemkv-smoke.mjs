// freemkv engine smoke test: the real freemkv CLI (user-supplied, never bundled; set FREEMKV_BIN) reads an
// unprotected DVD folder authored here with ffmpeg + dvdauthor, then Spindle rips it (and shrinks with a fake HandBrakeCLI).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { root, runApp } from "./automation-lib.mjs";
import { authorTestDisc, canAuthor } from "./test-disc.mjs";

const bin = process.env.FREEMKV_BIN || "/tmp/fmkv/freemkv-cli-x86_64-linux";
if (!fs.existsSync(bin)) { console.log(`SKIP: no freemkv binary at ${bin} (set FREEMKV_BIN). Spindle never bundles freemkv.`); process.exit(0); }
if (!canAuthor()) { console.log("SKIP: needs ffmpeg and dvdauthor"); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-fmkv-"));
const disc = authorTestDisc(tmp, "SMOKE_TEST_MOVIE");
const version = execFileSync(bin, ["--version"]).toString().trim();
console.log(`freemkv ${version}; disc ${disc}`);
const click = (t) => ({ js: `(async()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(t)})); if(!b) throw new Error('no button ${t}'); if(b.disabled) throw new Error('disabled ${t}'); b.click(); await new Promise(r=>setTimeout(r,1000));})()` });
const waitFor = (needle, ms) => ({ js: `(async()=>{ const end=Date.now()+${ms}; while(Date.now()<end){ if(document.body.innerText.includes(${JSON.stringify(needle)})) return 'saw ${needle}'; await new Promise(r=>setTimeout(r,500)); } throw new Error('timeout waiting for ${needle}: '+document.body.innerText.slice(0,900)); })()` });

let failed = 0;
for (const shrink of [false, true]) {
  const ud = path.join(tmp, `ud-${shrink}`);
  const out = path.join(tmp, `out-${shrink}`);
  fs.mkdirSync(ud, { recursive: true });
  fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({
    acknowledgedNotice: true, outputDir: out, ejectWhenDone: false, shrinkAfterRip: shrink, keepLossless: false,
    sizePreset: "balanced", encoder: "x265", hwAuto: false, quality: 24, audioMode: "copy", minLengthSec: 3,
    ripEngine: "freemkv", freemkvPath: bin, handbrakePath: path.join(root, "tests/fake/HandBrakeCLI"), useBundledHandbrake: false,
    watchEnabled: false, discPrompt: false,
  }));
  const steps = [
    { wait: 1500 },
    waitFor("freemkv source", 10000),
    click("Read disc"),
    waitFor("Pick any other row", 60000),
    { js: `(async()=>{ const rows=[...document.querySelectorAll('table.titles tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ')); if(!document.querySelector('table.titles input:checked')) document.querySelector('table.titles input[type=radio]').click(); await new Promise(r=>setTimeout(r,300)); return 'TITLES '+rows.join(' / '); })()` },
    click(shrink ? "Rip and shrink" : "Rip movie"),
    waitFor("Done:", 120000),
    { js: `(async()=>'DONE '+document.querySelector('.progress')?.innerText.replace(/\\s+/g,' '))()` },
    { shot: path.join(tmp, `freemkv-${shrink}.png`) },
  ];
  const r2 = await runApp(steps, { userData: ud, env: { SPINDLE_FREEMKV_SOURCE: `dir://${disc}`, SPINDLE_FREEMKV_LABEL: "SMOKE_TEST_MOVIE" } });
  console.log(r2.lines.filter((l) => /js:|failed/.test(l)).join("\n"));
  const files = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const mkv = files.find((f) => f.endsWith(".mkv"));
  let probe = "";
  if (mkv && !shrink) probe = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "csv=p=0", path.join(out, mkv)]).toString().trim().replace(/\n/g, " ");
  const ok = r2.status === 0 && Boolean(mkv) && !files.some((f) => f.startsWith(".spindle-work")) && (shrink || /video.*audio.*audio/.test(probe.replace(/mpeg2video,video/, "video")));
  console.log(`${ok ? "PASS" : "FAIL"} freemkv ${shrink ? "rip + shrink" : "rip only"}: ${files.join(", ")} ${probe}`);
  if (!ok) { failed++; console.error(r2.stderr.slice(-1500)); }
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) process.exit(1);
console.log("freemkv smoke ok");

