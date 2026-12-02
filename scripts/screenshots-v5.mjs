// v0.5 screenshots (20+). Demo UI state except where noted; browser shots use real WebGL2 upscaling of
// local test pages, and the background-smoke shots (24–27) come from real freemkv rips under Xvfb.
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { root, runAutomation } from "./automation-lib.mjs";
import { browserCase } from "./browser-smoke.mjs";
import { startBrowserFixtures } from "./browser-fixtures.mjs";

const outDir = path.join(root, "screenshots");
fs.mkdirSync(outDir, { recursive: true });
const shot = (n) => path.join(outDir, n);
const js = (code) => ({ js: `(async () => { ${code} })()` });
const sleep = (ms) => `await new Promise(r=>setTimeout(r,${ms}));`;
const size = { width: 1280, height: 900 };
const ready = ["--demo-scenario=ready"];
function check(label, r) {
  if (r.status !== 0 || r.errors.length) {
    console.error(label, r.status, r.errors, r.lines.slice(-5), r.stderr.slice(-1200));
    throw new Error(`${label} failed`);
  }
  console.log(label, "ok");
}
const only = process.env.ONLY_SHOTS ? process.env.ONLY_SHOTS.split(",") : null;
const want = (n) => !only || only.includes(n);

if (want("20")) check("20 setup engine", await runAutomation([{ wait: 1000, shot: shot("20-setup-rip-engine-choice.png") }], { ...size, extraArgs: ["--demo-scenario=missing"] }));
if (want("21")) check("21 options engine", await runAutomation([{ wait: 900 }, js(`window.__demo.openOptions(); ${sleep(500)} window.__demo.scrollOptions('opt-engine');`), { wait: 600, shot: shot("21-options-freemkv-engine.png") }], { ...size, extraArgs: ready }));
if (want("22")) check("22 options hardware", await runAutomation([{ wait: 900 }, js(`window.__demo.openOptions(); ${sleep(500)} window.__demo.scrollOptions('opt-hardware');`), { wait: 900, shot: shot("22-options-hardware-autotune.png") }], { ...size, extraArgs: ready }));
if (want("23")) check("23 options background", await runAutomation([{ wait: 900 }, js(`window.__demo.openOptions(); ${sleep(500)} window.__demo.scrollOptions('opt-background');`), { wait: 600, shot: shot("23-options-background-tray.png") }], { ...size, extraArgs: ready }));
if (want("28")) check("28 batch demo", await runAutomation([{ wait: 900 }, js("window.__demo.setBatchMode(true)"), { wait: 900, shot: shot("28-batch-mode-summary.png") }], { ...size, extraArgs: ready }));
if (want("29")) check("29 disc question", await runAutomation([{ wait: 900 }, js("window.__demo.showDiscPrompt(true)"), { wait: 700, shot: shot("29-disc-inserted-question.png") }], { ...size, extraArgs: ready }));
if (want("30")) check("30 watch demo", await runAutomation([{ wait: 900 }, js("window.__demo.setTab('watch')"), { wait: 900, shot: shot("30-watch-folders.png") }], { ...size, extraArgs: ready }));
if (want("31")) check("31 browser start", await runAutomation([{ wait: 900 }, js("window.__demo.setSection('browser')"), { wait: 1200, shot: shot("31-browser-start.png") }], { ...size, extraArgs: ready }));

const anyBrowser = ["32", "33", "34", "35", "36"].some(want);
if (anyBrowser) {
  const fx = await startBrowserFixtures();
  const bsize = { width: 1440, height: 900 };
  try {
    const run = async (n, label, page, opts) => {
      if (!want(n)) return;
      const { r, line } = await browserCase(fx, page, { size: bsize, ...opts });
      check(`${n} ${label}`, r);
      console.log("  ", line.replace(/^\[spindle\] js: /, ""));
    };
    await run("32", "browser fsr", "video.html", { shot: shot("32-browser-live-fsr.png") });
    await run("33", "browser split", "video.html", { extra: [js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Split')?.click()"), { wait: 1500 }], shot: shot("33-browser-split-compare.png") });
    await run("34", "browser anime4k side", "video.html", { extra: [js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Anime4K')?.click(); [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Side by side')?.click()"), { wait: 1500 }], shot: shot("34-browser-anime4k-side-by-side.png") });
    await run("35", "browser tainted", "cors.html", { shot: shot("35-browser-cross-origin-blocked.png") });
    await run("36", "browser drm", "drm.html", { waitMs: 6000, extra: [js("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('RTX Video Super Resolution'))?.click()"), { wait: 400 }], shot: shot("36-browser-drm-explained.png") });
  } finally {
    fx.close();
  }
}

const games = ["--demo-scenario=games"];
const launch = (gid, emu, extra = []) => [{ wait: 1000 }, js(`window.__emuLaunch(${JSON.stringify(gid)}, ${JSON.stringify(emu)})`), { wait: 900 }, ...extra];
if (want("37")) check("37 emu dolphin", await runAutomation([...launch("demo-gc", "dolphin"), { shot: shot("37-emulator-launch-dolphin-auto.png") }], { ...size, extraArgs: games }));
if (want("38")) check("38 emu duckstation", await runAutomation([...launch("demo-ps1", "duckstation"), { shot: shot("38-emulator-launch-duckstation-per-game.png") }], { ...size, extraArgs: games }));
if (want("39")) check("39 emu pcsx2 custom", await runAutomation([...launch("demo-ps1", "pcsx2", [
  js(`[...document.querySelectorAll('.emu-override input[type=radio]')][1].click(); ${sleep(500)} const s=document.querySelector('.emu-override select'); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s,'4'); s.dispatchEvent(new Event('change',{bubbles:true})); ${sleep(500)} document.querySelector('.emu-launch details')?.setAttribute('open',''); ${sleep(300)}`),
]), { shot: shot("39-emulator-launch-pcsx2-override.png") }], { ...size, extraArgs: games }));
if (want("40")) check("40 emu xenia", await runAutomation([...launch("demo-gc", "xenia"), { shot: shot("40-emulator-launch-xenia-fsr.png") }], { ...size, extraArgs: games }));
if (want("41")) check("41 emu rpcs3", await runAutomation([...launch("demo-gc", "rpcs3", [js("document.querySelector('.emu-launch details')?.setAttribute('open','')"), { wait: 300 }]), { shot: shot("41-emulator-launch-rpcs3-fsr.png") }], { ...size, extraArgs: games }));
if (want("42")) check("42 emu xemu", await runAutomation([...launch("demo-gc", "xemu", [js("document.querySelector('.emu-launch details')?.setAttribute('open','')"), { wait: 300 }]), { shot: shot("42-emulator-launch-xemu-config-copy.png") }], { ...size, extraArgs: games }));

// Real-run shots from the background smoke (freemkv + test DVDs); needs FREEMKV_BIN, ffmpeg and dvdauthor.
if (want("24") && !process.env.SKIP_REAL) {
  const r = spawnSync("node", [path.join(root, "scripts/background-smoke.mjs")], { cwd: root, env: { ...process.env, SHOTS_DIR: outDir }, stdio: "inherit", timeout: 900000 });
  if (r.status !== 0) throw new Error("background smoke (real shots) failed");
}

const files = fs.readdirSync(outDir).filter((f) => /^(2\d|3\d|4\d)-.*\.png$/.test(f)).sort();
for (const f of files) {
  const st = fs.statSync(path.join(outDir, f));
  if (st.size < 8000) throw new Error(`${f} too small`);
  console.log(f, st.size);
}
