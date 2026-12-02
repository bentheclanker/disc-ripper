// Background-mode smoke tests in the real (non-demo) app under Xvfb:
//  A. batch: two discs in a row, eject between them, summary
//  B. disc inserted while the window is open → in-app question → "Rip only" → ripped
//  C. started with --hidden → disc inserted → small prompt window → "Ignore" → nothing ripped
//  D. watch folder: existing files left alone, a new file is shrunk once (original kept), not again after restart
// Discs: a fake drive file (SPINDLE_FAKE_DISCS) pointing at unprotected DVD folders read by the real freemkv CLI.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { root, runApp } from "./automation-lib.mjs";
import { authorTestDisc, canAuthor } from "./test-disc.mjs";

const bin = process.env.FREEMKV_BIN || "/tmp/fmkv/freemkv-cli-x86_64-linux";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-bg-"));
const shotsDir = process.env.SHOTS_DIR;
const results = [];
const ONLY = process.env.ONLY || "ABCD";
const check = (label, ok, info = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${label}${info ? `: ${info}` : ""}`); };
const js = (code) => ({ js: `(async () => { ${code} })()` });
const waitFor = (needle, ms, target) => ({ ...(target ? { target } : {}), js: `(async()=>{ const end=Date.now()+${ms}; while(Date.now()<end){ if(document.body.innerText.includes(${JSON.stringify(needle)})) return 'saw ${needle}'; await new Promise(r=>setTimeout(r,400)); } throw new Error('timeout waiting for ${needle}: '+document.body.innerText.slice(0,700)); })()` });
const click = (t, target) => ({ ...(target ? { target } : {}), js: `(async()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(t)})); if(!b) throw new Error('no button ${t}'); b.click(); await new Promise(r=>setTimeout(r,800)); return 'clicked ${t}'})()` });

function settings(ud, extra) {
  fs.mkdirSync(ud, { recursive: true });
  fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({
    acknowledgedNotice: true, outputDir: path.join(ud, "out"), ejectWhenDone: false, shrinkAfterRip: false, keepLossless: false,
    sizePreset: "balanced", encoder: "x265", hwAuto: false, quality: 24, audioMode: "copy", minLengthSec: 3,
    ripEngine: "freemkv", freemkvPath: bin, handbrakePath: path.join(root, "tests/fake/HandBrakeCLI"), useBundledHandbrake: false,
    watchEnabled: false, discPrompt: false, closeToTray: true, startWithWindows: true, notifications: true, ...extra,
  }));
  return path.join(ud, "out");
}
const writeDiscs = (file, rows) => fs.writeFileSync(file, JSON.stringify(rows));
const readDiscs = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const outputs = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".mkv")) : []);

const haveDiscs = fs.existsSync(bin) && canAuthor();
if (!haveDiscs) console.log(`SKIP A–C: need a freemkv binary (FREEMKV_BIN) plus ffmpeg and dvdauthor`);
const baseEnv = { SPINDLE_DISC_POLL_MS: "700", SPINDLE_MIN_FEATURE_SEC: "20" };

if (haveDiscs) {
  const d1 = authorTestDisc(tmp, "FIRST_FEATURE", 30);
  const d2 = authorTestDisc(tmp, "SECOND_FEATURE", 30);

  // A. Batch
  if (ONLY.includes("A")) {
    const ud = path.join(tmp, "A");
    const out = settings(ud, { batchPattern: "{nn} {disc}" });
    const discs = path.join(ud, "discs.json");
    writeDiscs(discs, [{ letter: "D", loaded: true, label: "FIRST_FEATURE", source: `dir://${d1}` }]);
    // Play the user: when Spindle ejects disc 1, put disc 2 in.
    let swapped = false;
    const timer = setInterval(() => {
      try {
        const rows = readDiscs(discs);
        if (!swapped && rows[0] && !rows[0].loaded) { swapped = true; setTimeout(() => writeDiscs(discs, [{ letter: "D", loaded: true, label: "SECOND_FEATURE", source: `dir://${d2}` }]), 1500); }
      } catch { /* being written */ }
    }, 300);
    const r = await runApp([
      { wait: 1500 },
      click("Batch…"),
      click("Start batch"),
      waitFor("Disc 1 done", 90000),
      waitFor("Disc 2 done", 90000),
      ...(shotsDir ? [{ wait: 300, shot: path.join(shotsDir, "24-batch-real-two-discs.png") }] : []),
      click("Finish batch"),
      waitFor("Finished", 10000),
      js("return 'SUMMARY ' + document.querySelector('.batch-summary')?.innerText.replace(/\\s+/g,' ') + ' | ' + [...document.querySelectorAll('.batch-list li')].map(l=>l.innerText.replace(/\\s+/g,' ')).join(' / ')"),
    ], { userData: ud, env: { ...baseEnv, SPINDLE_FAKE_DISCS: discs } });
    clearInterval(timer);
    const files = outputs(out);
    const summary = r.lines.find((l) => l.includes("SUMMARY")) ?? "";
    check("A batch: two discs ripped with per-disc names, ejected between, summary", r.status === 0 && files.includes("01 First Feature.mkv") && files.includes("02 Second Feature.mkv") && /2 done · 0 failed/.test(summary), `${files.join(", ")} ${summary.replace(/^\[spindle\] js: /, "")}`);
    if (r.status !== 0) console.error(r.lines.join("\n"), r.stderr.split("\n").filter((l) => !/dbus|viz_main|GroupMarker|libnotify|Fontconfig/.test(l)).slice(-25).join("\n"));
  }

  // B. In-app question when the window is open → Rip only
  if (ONLY.includes("B")) {
    const ud = path.join(tmp, "B");
    const out = settings(ud, { discPrompt: true });
    const discs = path.join(ud, "discs.json");
    writeDiscs(discs, [{ letter: "E", loaded: false }]);
    setTimeout(() => writeDiscs(discs, [{ letter: "E", loaded: true, label: "SECOND_FEATURE", source: `dir://${d2}` }]), 4000);
    const r = await runApp([
      { wait: 1000 },
      waitFor("Disc in E:", 20000),
      ...(shotsDir ? [{ wait: 200, shot: path.join(shotsDir, "25-disc-inserted-question-real.png") }] : []),
      js("const t=document.querySelector('.disc-prompt')?.innerText.replace(/\\s+/g,' '); return 'PROMPT ' + t"),
      click("Rip only"),
      waitFor("Done:", 90000),
    ], { userData: ud, env: { ...baseEnv, SPINDLE_FAKE_DISCS: discs } });
    const files = outputs(out);
    const prompt = r.lines.find((l) => l.includes("PROMPT")) ?? "";
    check("B disc question in the open window → Rip only → ripped", r.status === 0 && /Nothing happens until you choose/.test(prompt) && files.includes("Second Feature.mkv"), files.join(", "));
    if (r.status !== 0) console.error(r.lines.join("\n"), r.stderr.split("\n").filter((l) => !/dbus|viz_main|GroupMarker|libnotify|Fontconfig/.test(l)).slice(-25).join("\n"));
  }

  // C. Hidden in the tray → prompt window → Ignore → nothing ripped
  if (ONLY.includes("C")) {
    const ud = path.join(tmp, "C");
    const out = settings(ud, { discPrompt: true });
    const discs = path.join(ud, "discs.json");
    writeDiscs(discs, [{ letter: "D", loaded: false }]);
    setTimeout(() => writeDiscs(discs, [{ letter: "D", loaded: true, label: "FIRST_FEATURE", source: `dir://${d1}` }]), 4000);
    const r = await runApp([
      { wait: 1000, main: "state" },
      waitFor("Disc in D:", 20000, "prompt"),
      { target: "prompt", js: "(async()=>'PROMPTWIN '+document.body.innerText.replace(/\\s+/g,' '))()" },
      ...(shotsDir ? [{ target: "prompt", shot: path.join(shotsDir, "26-tray-disc-prompt-window.png") }] : []),
      // The prompt window closes on click, so click after returning (an awaited click would never resolve).
      { target: "prompt", js: "(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith('Ignore')); if(!b) throw new Error('no Ignore'); setTimeout(()=>b.click(),50); return 'clicking Ignore'})()" },
      { wait: 3000, main: "state" },
    ], { userData: ud, env: { ...baseEnv, SPINDLE_FAKE_DISCS: discs }, extraArgs: ["--hidden", "--tray"] });
    const states = r.lines.filter((l) => l.includes("main: "));
    const files = outputs(out);
    check("C --hidden start: window hidden, tray icon, prompt window asks, Ignore rips nothing", r.status === 0 && /visible=false tray=true/.test(states[0] ?? "") && /job=idle/.test(states[1] ?? "") && files.length === 0 && r.lines.some((l) => l.includes("PROMPTWIN") && l.includes("Rip and shrink")), states.join(" | "));
    if (r.status !== 0) console.error(r.lines.join("\n"), r.stderr.split("\n").filter((l) => !/dbus|viz_main|GroupMarker|libnotify|Fontconfig/.test(l)).slice(-25).join("\n"));
  }
}

// D. Watch folder (fake HandBrakeCLI; no discs needed)
if (ONLY.includes("D")) {
  const ud = path.join(tmp, "D");
  const watch = path.join(tmp, "watched");
  fs.mkdirSync(watch, { recursive: true });
  const big = (f, mb) => { const fd = fs.openSync(f, "w"); fs.ftruncateSync(fd, mb * 1024 * 1024); fs.closeSync(fd); };
  big(path.join(watch, "Already here.mkv"), 60);
  const folder = { id: "wtest", path: watch, enabled: true, preset: "balanced", encoder: null, outputDir: null, types: "mkv", includeSubfolders: false, deleteOriginal: false, includeExisting: false };
  settings(ud, { watchEnabled: true, watchStableSec: 2, watchFolders: [folder] });
  // A recording appears and is still being written for a few seconds.
  const writer = setTimeout(async () => {
    const f = path.join(watch, "Match night.mkv");
    const fd = fs.openSync(f, "w");
    for (let i = 0; i < 4; i++) { fs.writeSync(fd, Buffer.alloc(16 * 1024 * 1024, i)); await new Promise((r) => setTimeout(r, 900)); }
    fs.closeSync(fd);
  }, 3000);
  const r = await runApp([
    { wait: 1200 },
    js("window.__demo?.setTab?.('watch'); [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Watch folders')?.click(); await new Promise(r=>setTimeout(r,400)); return 'tab'"),
    waitFor("Match night.mkv", 30000),
    js("const end=Date.now()+30000; while(Date.now()<end){ const t=document.querySelector('.watch-log')?.innerText||''; if(/✓\\s*Match night\\.mkv/.test(t)) break; await new Promise(r=>setTimeout(r,500)); } return 'LOG ' + (document.querySelector('.watch-log')?.innerText.replace(/\\s+/g,' ') ?? 'none')"),
    ...(shotsDir ? [{ wait: 200, shot: path.join(shotsDir, "27-watch-folder-real-run.png") }] : []),
  ], { userData: ud, env: { SPINDLE_WATCH_INTERVAL_MS: "700" } });
  clearTimeout(writer);
  const files = fs.readdirSync(watch).sort();
  const logLine = r.lines.find((l) => l.includes("LOG ")) ?? "";
  const first = r.status === 0 && files.includes("Match night (smaller).mkv") && files.includes("Match night.mkv") && files.includes("Already here.mkv") && !files.includes("Already here (smaller).mkv");
  check("D watch folder: new file shrunk once when finished writing, original kept, existing file left alone", first, `${files.join(", ")}`);
  // Second launch: the processed log stops it being done again.
  const before = fs.statSync(path.join(watch, "Match night (smaller).mkv")).mtimeMs;
  const r2 = await runApp([{ wait: 6000 }, js("return 'ACT ' + (document.body.innerText.includes('Match night') ? 'mentions' : 'quiet')")], { userData: ud, env: { SPINDLE_WATCH_INTERVAL_MS: "700" } });
  const after = fs.statSync(path.join(watch, "Match night (smaller).mkv")).mtimeMs;
  const files2 = fs.readdirSync(watch).sort();
  const log = JSON.parse(fs.readFileSync(path.join(ud, "watch-log.json"), "utf8"));
  check("D watch folder: not processed again after restart (persistent log)", r2.status === 0 && before === after && files2.length === files.length && log.filter((e) => e.result === "done").length === 1, `${log.length} log entries, ${files2.join(", ")}`);
  if (!first) console.error(logLine, r.lines.join("\n"), r.stderr.slice(-1500));
}

fs.rmSync(tmp, { recursive: true, force: true });
if (results.some((x) => !x)) { console.error("background smoke FAILED"); process.exit(1); }
console.log("background smoke ok");
