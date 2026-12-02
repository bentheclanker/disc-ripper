// Plays a generated sample through the bundled Windows libVLC (vendor/vlc) + spindle_vmem.dll under wine.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { root } from "./automation-lib.mjs";
import { makeSample } from "./player-smoke.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-winvlc-"));
const exe = path.join(tmp, "vlc_check.exe");
execFileSync("x86_64-w64-mingw32-gcc", ["-O2", "-o", exe, path.join(root, "native", "vmem", "wine_test.c")]);
const sample = makeSample(tmp, "Sample", 10);
const win = (p) => "Z:" + p.replaceAll("/", "\\");
const out = execFileSync("wine", [exe, win(path.join(root, "vendor", "vlc")), win(path.join(root, "vendor", "vmem", "spindle_vmem.dll")), win(sample)],
  { cwd: path.join(root, "vendor", "vlc"), env: { ...process.env, WINEDEBUG: "-all" }, encoding: "utf8", timeout: 120000 });
console.log(out.trim());
fs.rmSync(tmp, { recursive: true, force: true });
if (!/^OK$/m.test(out)) process.exit(1);
