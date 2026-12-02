import * as fs from "node:fs";
import * as path from "node:path";
import { root, runAutomation } from "./automation-lib.mjs";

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

const expected = [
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
