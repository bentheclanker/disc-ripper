// v0.6.1 screenshots (52+): Compress folder, and the new disc-reading timeouts in Options.
import * as fs from "node:fs";
import * as path from "node:path";
import { root, runAutomation } from "./automation-lib.mjs";

const outDir = path.join(root, "screenshots");
fs.mkdirSync(outDir, { recursive: true });
const shot = (n) => path.join(outDir, n);
const js = (code) => ({ js: `(async () => { ${code} })()` });
const sleep = (ms) => `await new Promise(r=>setTimeout(r,${ms}));`;
const size = { width: 1280, height: 1100 };
function check(label, r) {
  if (r.status !== 0 || r.errors.length) {
    console.error(label, r.status, r.errors, r.lines.slice(-5), r.stderr.slice(-1200));
    throw new Error(`${label} failed`);
  }
  console.log(label, "ok");
}

check("52 compress folder running", await runAutomation([{ wait: 1500 }, { shot: shot("52-compress-folder-running.png") }], { ...size, extraArgs: ["--demo-scenario=folder"] }));
check("53 compress folder summary", await runAutomation([{ wait: 1500 }, { shot: shot("53-compress-folder-summary.png") }], { ...size, extraArgs: ["--demo-scenario=folder-done"] }));
check("54 options timeouts", await runAutomation([{ wait: 900 }, js(`window.__demo.openOptions(); ${sleep(500)} document.getElementById('opt-timeouts')?.scrollIntoView({block:'start'}); ${sleep(400)}`), { wait: 400, shot: shot("54-options-disc-reading-timeouts.png") }], { ...size, extraArgs: ["--demo-scenario=games"] }));

for (const f of fs.readdirSync(outDir).filter((f) => /^5[2-9]-.*\.png$/.test(f)).sort()) {
  const st = fs.statSync(path.join(outDir, f));
  console.log(f, st.size);
  if (st.size < 8000) throw new Error(`${f} too small`);
}
