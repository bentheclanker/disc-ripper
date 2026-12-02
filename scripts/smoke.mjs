// End-to-end smoke test of the real (non-demo) app under Xvfb, using fake makemkvcon/HandBrakeCLI scripts.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { root } from "./automation-lib.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-smoke-"));
const userData = path.join(tmp, "ud");
const out = path.join(tmp, "out");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
  acknowledgedNotice: true, outputDir: out, ejectWhenDone: false, shrinkAfterRip: true,
  sizePreset: "balanced", encoder: "nvenc_h265", quality: 24, audioMode: "copy",
  makemkvPath: path.join(root, "tests/fake/makemkvcon"), handbrakePath: path.join(root, "tests/fake/HandBrakeCLI"),
}));
const click = (t) => `(async()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(t)})); if(!b) throw new Error('no button ${t}'); b.click(); await new Promise(r=>setTimeout(r,1500));})()`;
const text = `(async()=>{ await new Promise(r=>setTimeout(r,500)); return document.body.innerText })()`;
const steps = [
  { wait: 1500 },
  { js: `(async()=>{ if(!document.body.innerText.includes('THE_LAST_LIGHTHOUSE')) throw new Error('drive not listed'); })()` },
  { js: click("Read disc") },
  { wait: 800 },
  { js: `(async()=>{ const t=document.body.innerText; if(!t.includes('Main movie found')) throw new Error('main movie not found: '+t.slice(0,300)); })()` },
  { js: click("Rip and shrink") },
  { wait: 6000 },
  { js: `(async()=>{ const t=document.body.innerText; if(!t.includes('Done:')) throw new Error('job not done: '+t.slice(0,600)); })()` },
  { shot: path.join(tmp, "smoke.png") },
];
fs.writeFileSync(path.join(tmp, "auto.json"), JSON.stringify(steps));
const electron = path.join(root, "node_modules", ".bin", "electron");
const env = { ...process.env, HOME: path.join(tmp, "home") };
fs.mkdirSync(env.HOME, { recursive: true });
const p = spawn("xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", electron, root, `--user-data=${userData}`, `--automation=${path.join(tmp, "auto.json")}`, "--no-sandbox", "--disable-gpu-sandbox"], { env, cwd: root });
let log = "";
p.stdout.on("data", (d) => (log += d));
p.stderr.on("data", (d) => (log += d));
const timer = setTimeout(() => p.kill("SIGKILL"), 90000);
p.on("close", (code) => {
  clearTimeout(timer);
  const files = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const ok = code === 0 && files.includes("The Last Lighthouse.mkv") && !files.some((f) => f.startsWith(".spindle-work"));
  console.log(log.split("\n").filter((l) => l.startsWith("[spindle]")).join("\n"));
  console.log("exit", code, "output files:", files);
  if (!ok) { console.error(log.slice(-2000)); process.exit(1); }
  console.log("SMOKE OK");
  fs.rmSync(tmp, { recursive: true, force: true });
});
