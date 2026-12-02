import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { root, runAutomation } from "./automation-lib.mjs";
import { GL_FLAGS, makeSample } from "./player-smoke.mjs";

const outDir = path.join(root, "screenshots");
fs.mkdirSync(outDir, { recursive: true });
const shot = (n) => path.join(outDir, n);
const js = (code) => ({ js: `(async () => { ${code} })()` });
const click = (text) => js(`const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(text)})); if(!b) throw new Error('no button '+${JSON.stringify(text)}); b.click(); await new Promise(r=>setTimeout(r,700));`);
const size = { width: 1180, height: 1080 };

function check(label, r) {
  if (r.status !== 0 || r.errors.length) {
    console.error(label, r.status, r.errors, r.stderr.slice(-1500));
    throw new Error(`${label} failed`);
  }
  console.log(label, "ok");
}

check("01 setup", await runAutomation([{ wait: 900, shot: shot("01-setup-tools-missing.png") }], { ...size, extraArgs: ["--demo-scenario=missing"] }));
check("02 notice", await runAutomation([{ wait: 700, shot: shot("02-first-run-notice.png") }], { ...size, extraArgs: ["--demo-scenario=ready", "--notice=show"] }));
check("03 main title", await runAutomation([{ wait: 700 }, click("Read disc"), { wait: 700, shot: shot("03-main-movie-found.png") }], { ...size, extraArgs: ["--demo-scenario=ready"] }));
check("04 decoys", await runAutomation([{ wait: 700 }, click("Read disc"), js("window.__demo.expandTitle(2)"), { wait: 500, shot: shot("04-decoy-disc-details.png") }], { ...size, extraArgs: ["--demo-scenario=decoys"] }));
check("05 encoding", await runAutomation(
  [{ wait: 700 }, click("Read disc"), { wait: 400 }, click("Rip and shrink"), { wait: 400 }, js("document.querySelector('.progress')?.scrollIntoView({block:'end'})"), { wait: 300, shot: shot("05-ripping-nvenc-progress.png") }],
  { ...size, extraArgs: ["--demo-scenario=ready", "--demo-job=encode"] },
));
check("06 done", await runAutomation(
  [{ wait: 700 }, click("Read disc"), { wait: 300 }, click("Rip and shrink"), { wait: 300 }, js("document.querySelector('.progress')?.scrollIntoView({block:'end'})"), { wait: 300, shot: shot("06-finished.png") }],
  { ...size, extraArgs: ["--demo-scenario=ready", "--demo-job=done"] },
));
check("07 shrink queue", await runAutomation(
  [{ wait: 900, shot: shot("07-make-smaller-queue.png") }],
  { ...size, extraArgs: ["--demo-scenario=shrink"] },
));
check("08 shrink done", await runAutomation(
  [{ wait: 700 }, js("document.querySelector('.progress')?.scrollIntoView({block:'end'})"), { wait: 300, shot: shot("08-make-smaller-done.png") }],
  { ...size, extraArgs: ["--demo-scenario=shrink-done"] },
));

check("09 movie details", await runAutomation([
  { wait: 700 },
  click("Read disc"),
  { wait: 1400, shot: shot("09-movie-details.png") },
], { ...size, extraArgs: ["--demo-scenario=movie-details"] }));

check("10 games library", await runAutomation([
  { wait: 900, shot: shot("10-games-library.png") },
], { ...size, extraArgs: ["--demo-scenario=games"] }));

check("11 games rip", await runAutomation([
  { wait: 900, shot: shot("11-games-rip.png") },
], { ...size, extraArgs: ["--demo-scenario=games-rip"] }));

check("12 games import", await runAutomation([
  { wait: 900, shot: shot("12-games-import.png") },
], { ...size, extraArgs: ["--demo-scenario=games-import"] }));

// v0.4 player shots: demo UI state, but real libVLC decoding of a generated 720x480 anamorphic MPEG-2 sample.
const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-shots-"));
const media = makeSample(mediaDir, "High Plains Drifter (1973)", 40,
  "mandelbrot=size=720x480:rate=30000/1001:maxiter=300:start_scale=0.012:end_scale=0.009:start_x=-0.7435669:start_y=0.1314023,drawtext=text='Spindle':fontsize=56:fontcolor=white:borderw=3:x=40:y=40");
const pArgs = ["--demo-scenario=ready", `--demo-media=${media}`, "--player-audio=dummy", ...GL_FLAGS];
const pSize = { width: 1440, height: 900 };
const playDemo = [{ wait: 900 }, js("window.__demo.playFile('C:\\\\Users\\\\me\\\\Videos\\\\Spindle\\\\High Plains Drifter (1973)\\\\High Plains Drifter (1973).mkv')"), { wait: 1500 },
  js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'s'})); await new Promise(r=>setTimeout(r,6000)); window.dispatchEvent(new KeyboardEvent('keydown',{key:' '})); await new Promise(r=>setTimeout(r,600));")];
check("13 player fsr", await runAutomation([...playDemo, { wait: 300, shot: shot("13-player-fsr.png") }], { ...pSize, extraArgs: pArgs }));
check("14 split compare", await runAutomation([...playDemo, js("window.__demo.playerCompare('split', 0.5)"), { wait: 800, shot: shot("14-player-split-compare.png") }], { ...pSize, extraArgs: pArgs }));
check("15 side by side", await runAutomation([...playDemo, js("window.__demo.playerUpscaler('anime4k'); await new Promise(r=>setTimeout(r,800)); window.__demo.playerCompare('side')"), { wait: 1000, shot: shot("15-player-side-by-side-anime4k.png") }], { ...pSize, extraArgs: pArgs }));
check("16 shortcuts", await runAutomation([...playDemo, js("window.__demo.playerHelp(true)"), { wait: 500, shot: shot("16-player-shortcuts.png") }], { ...pSize, extraArgs: pArgs }));
check("17 ai upscale", await runAutomation([{ wait: 900 }, js("window.__demo.upscaleFile('C:\\\\Users\\\\me\\\\Videos\\\\Spindle\\\\High Plains Drifter (1973)\\\\High Plains Drifter (1973).mkv')"), { wait: 1500, shot: shot("17-ai-upscale-to-file.png") }], { ...pSize, extraArgs: pArgs }));
check("18 library", await runAutomation([{ wait: 900 }, js("window.__demo.setTab('library')"), { wait: 900, shot: shot("18-movie-library.png") }], { ...pSize, extraArgs: pArgs }));
check("19 play disc", await runAutomation([{ wait: 900 }, js("window.__demo.setSection('player'); await new Promise(r=>setTimeout(r,500)); window.__demo.playerDiscs()"), { wait: 1200, shot: shot("19-player-play-disc.png") }], { ...pSize, extraArgs: pArgs }));
fs.rmSync(mediaDir, { recursive: true, force: true });

const expected = [
  "13-player-fsr.png", "14-player-split-compare.png", "15-player-side-by-side-anime4k.png", "16-player-shortcuts.png",
  "17-ai-upscale-to-file.png", "18-movie-library.png", "19-player-play-disc.png",
  "01-setup-tools-missing.png", "02-first-run-notice.png", "03-main-movie-found.png",
  "04-decoy-disc-details.png", "05-ripping-nvenc-progress.png", "06-finished.png",
  "07-make-smaller-queue.png", "08-make-smaller-done.png",
  "09-movie-details.png", "10-games-library.png", "11-games-rip.png", "12-games-import.png",
];
for (const f of expected) {
  const st = fs.statSync(path.join(outDir, f));
  if (st.size < 8000) throw new Error(`${f} too small`);
  console.log(f, st.size);
}
