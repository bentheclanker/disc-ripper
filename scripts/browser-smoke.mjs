// Browser tab smoke test: live upscaling on a same-origin video, and the blocked states for
// a cross-origin (tainted) video and an EME (Clear Key) page. Real Electron + WebGL2 under Xvfb.
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { runAutomation } from "./automation-lib.mjs";
import { startBrowserFixtures } from "./browser-fixtures.mjs";
import { GL_FLAGS } from "./player-smoke.mjs";

const js = (code) => ({ js: `(async () => { ${code} })()` });
const status = js(`const s=document.querySelector('.browser-status'); return 'STATUS ' + (s ? s.className + ' | ' + s.textContent : 'none');`);

export async function browserCase(fx, page, { shot, extra = [], waitMs = 5000, size = { width: 1440, height: 900 } } = {}) {
  const steps = [
    { wait: 900 },
    js(`window.__demo.browse(${JSON.stringify(`${fx.base}/${page}`)})`),
    { wait: waitMs },
    ...extra,
    status,
    ...(shot ? [{ wait: 200, shot }] : []),
  ];
  const r = await runAutomation(steps, { ...size, extraArgs: ["--demo-scenario=ready", ...GL_FLAGS] });
  const line = r.lines.find((l) => l.includes("STATUS ")) ?? "";
  return { r, line };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fx = await startBrowserFixtures();
  let fail = 0;
  const expect = (label, line, re) => {
    const ok = re.test(line);
    console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${line.replace(/^\[spindle\] js: /, "")}`);
    if (!ok) fail++;
  };
  try {
    const a = await browserCase(fx, "video.html");
    expect("same-origin video is upscaled", a.line, /live \| .*Upscaling 480×270 → \d+×\d+ · FSR 1/);
    const a2 = await browserCase(fx, "video.html", { extra: [js("document.querySelectorAll('.seg button')[1].click()"), { wait: 1500 }] });
    expect("Anime4K mode", a2.line, /Upscaling 480×270 → .*Anime4K/);
    const b = await browserCase(fx, "cors.html");
    expect("cross-origin video is detected as tainted", b.line, /blocked \| .*another site.*CORS/);
    const c = await browserCase(fx, "drm.html", { waitMs: 6000 });
    expect("EME video is detected as DRM", c.line, /blocked \| .*DRM.*Encrypted Media Extensions.*Chrome or Edge/);
  } finally {
    fx.close();
  }
  if (fail) { console.error(`${fail} browser check(s) failed`); process.exit(1); }
  console.log("browser smoke ok");
}
