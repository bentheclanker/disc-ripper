// v0.6 screenshots (43+): demo UI state of the new game features.
import * as fs from "node:fs";
import * as path from "node:path";
import { root, runAutomation } from "./automation-lib.mjs";

const outDir = path.join(root, "screenshots");
fs.mkdirSync(outDir, { recursive: true });
const shot = (n) => path.join(outDir, n);
const js = (code) => ({ js: `(async () => { ${code} })()` });
const sleep = (ms) => `await new Promise(r=>setTimeout(r,${ms}));`;
const size = { width: 1280, height: 960 };
const tall = { width: 1280, height: 1300 };
function check(label, r) {
  if (r.status !== 0 || r.errors.length) {
    console.error(label, r.status, r.errors, r.lines.slice(-5), r.stderr.slice(-1200));
    throw new Error(`${label} failed`);
  }
  console.log(label, "ok");
}
const click = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(b=>b.textContent.trim().startsWith(${JSON.stringify(text)}))?.click()`;
const games = ["--demo-scenario=games"];


check("43 library grid", await runAutomation([{ wait: 1200 }, { shot: shot("43-games-library-grid-verified-badges.png") }], { ...size, extraArgs: games }));
check("44 game actions", await runAutomation([{ wait: 1000 }, js(click(".game-tile", "Harbor Nights")), { wait: 600 }, js(click("button", "Check against Redump")), { wait: 900, shot: shot("44-game-detail-redump-chd-actions.png") }], { ...size, extraArgs: games }));
check("45 cover art", await runAutomation([{ wait: 1000 }, js(click("button", "Cover art & details")), { wait: 400 }, js(click(".gx-sub button", "Search")), { wait: 900, shot: shot("45-cover-art-screenscraper-search.png") }], { ...size, extraArgs: games }));
check("46 profile", await runAutomation([{ wait: 1000 }, js(click("button", "Per-game profile")), { wait: 600, shot: shot("46-per-game-profile.png") }], { ...size, extraArgs: games }));
check("47 disc sets", await runAutomation([{ wait: 1000 }, js(click(".disc-set button", "Create .m3u")), { wait: 700, shot: shot("47-disc-sets-m3u.png") }], { ...size, extraArgs: ["--demo-scenario=sets"] }));
check("48 saves", await runAutomation([{ wait: 1000 }, js(click("button", "Sync now")), { wait: 700, shot: shot("48-save-sync-conflict.png") }], { ...size, extraArgs: ["--demo-scenario=saves"] }));
check("49 steam", await runAutomation([{ wait: 1000 }, js(`[...document.querySelectorAll('.steam-games input[type=checkbox]')].slice(0,2).forEach(c=>c.click()); ${sleep(300)}`), js(click("button", "Export")), { wait: 700, shot: shot("49-steam-shortcuts-export.png") }], { ...size, extraArgs: ["--demo-scenario=steam"] }));
check("50 options", await runAutomation([{ wait: 900 }, js(`window.__demo.openOptions(); ${sleep(500)} document.getElementById('opt-games')?.scrollIntoView({block:'start'}); ${sleep(300)}`), js(click("button", "Check RetroAchievements")), { wait: 700, shot: shot("50-options-retroachievements-screenscraper-chdman.png") }], { ...tall, extraArgs: games }));
check("51 launch", await runAutomation([{ wait: 1000 }, js(`window.__emuLaunch('demo-ff7-1', 'duckstation')`), { wait: 900 }, js(`[...document.querySelectorAll('.emu-launch input[type=checkbox]')].forEach(c=>{ if(!c.checked) c.click(); })`), { wait: 700, shot: shot("51-launch-disc-set-m3u-profile.png") }], { ...size, extraArgs: games }));

for (const f of fs.readdirSync(outDir).filter((f) => /^(4[3-9]|5\d)-.*\.png$/.test(f)).sort()) {
  const st = fs.statSync(path.join(outDir, f));
  console.log(f, st.size);
  if (st.size < 8000) throw new Error(`${f} too small`);
}
