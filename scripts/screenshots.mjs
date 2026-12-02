import * as fs from "node:fs";
import * as path from "node:path";
import { root, runAutomation } from "./automation-lib.mjs";

const outDir = path.join(root, "screenshots");
fs.mkdirSync(outDir, { recursive: true });
const shot = (n) => path.join(outDir, n);
const js = (code) => ({ js: `(async () => { ${code} })()` });
const click = (text) => js(`const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(text)})); if(!b) throw new Error('no button '+${JSON.stringify(text)}); b.click(); await new Promise(r=>setTimeout(r,700));`);

function check(label, r) {
  if (r.status !== 0 || r.errors.length) {
    console.error(label, r.status, r.errors, r.stderr.slice(-1500));
    throw new Error(`${label} failed`);
  }
  console.log(label, "ok");
}

check("01 setup", await runAutomation([{ wait: 900, shot: shot("01-setup-tools-missing.png") }], { extraArgs: ["--demo-scenario=missing"] }));
check("02 notice", await runAutomation([{ wait: 700, shot: shot("02-first-run-notice.png") }], { extraArgs: ["--demo-scenario=ready", "--notice=show"] }));
check("03 main title", await runAutomation([{ wait: 700 }, click("Read disc"), { wait: 600, shot: shot("03-main-movie-found.png") }], { extraArgs: ["--demo-scenario=ready"] }));
check("04 decoys", await runAutomation([{ wait: 700 }, click("Read disc"), js("window.__demo.expandTitle(2)"), { wait: 500, shot: shot("04-decoy-disc-details.png") }], { extraArgs: ["--demo-scenario=decoys"] }));
check("05 encoding", await runAutomation([{ wait: 700 }, click("Read disc"), js("window.__demo.setPreset('nvenc_h265_quality')"), { wait: 400 }, click("Rip movie"), js("window.__demo.showLog(true)"), { wait: 500, shot: shot("05-ripping-nvenc-progress.png") }], { extraArgs: ["--demo-scenario=ready"] }));
check("06 done", await runAutomation([{ wait: 700 }, click("Read disc"), click("Rip movie"), { wait: 400, shot: shot("06-finished.png") }], { extraArgs: ["--demo-scenario=ready", "--demo-job=done"] }));

for (const f of fs.readdirSync(outDir)) {
  const st = fs.statSync(path.join(outDir, f));
  if (st.size < 8000) throw new Error(`${f} too small`);
  console.log(f, st.size);
}
