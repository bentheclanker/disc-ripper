import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function runAutomation(steps, { width = 1440, height = 900, extraArgs = [], env = {}, timeoutMs = 180000 } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-auto-"));
  const autoFile = path.join(userData, "automation.json");
  fs.writeFileSync(autoFile, JSON.stringify(steps));
  const electron = path.join(root, "node_modules", ".bin", "electron");
  const args = [
    "-a", "-s", `-screen 0 ${width}x${height}x24`, electron, root,
    `--user-data=${userData}`, `--automation=${autoFile}`, `--width=${width}`, `--height=${height}`,
    "--no-sandbox", "--disable-gpu-sandbox",
    ...extraArgs,
  ];
  const r = await new Promise((resolve) => {
    const p = spawn("xvfb-run", args, { cwd: root, env: { ...process.env, ...env } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (status) => {
      clearTimeout(t);
      resolve({ status, stdout, stderr });
    });
  });
  fs.rmSync(userData, { recursive: true, force: true });
  const lines = (r.stdout || "").split("\n").filter((l) => l.startsWith("[spindle]"));
  const errors = lines.filter((l) => /automation failed|renderer error/.test(l));
  return { status: r.status, lines, errors, stderr: r.stderr || "", stdout: r.stdout || "" };
}

/** Like runAutomation, but with a caller-owned user-data dir (settings prepared in advance) and extra env. */
export function runApp(steps, { userData, env = {}, extraArgs = [], width = 1280, height = 900, timeoutMs = 240000 } = {}) {
  const auto = path.join(userData, `auto-${Date.now()}.json`);
  fs.writeFileSync(auto, JSON.stringify(steps));
  const electron = path.join(root, "node_modules", ".bin", "electron");
  const home = path.join(userData, "home");
  fs.mkdirSync(home, { recursive: true });
  return new Promise((resolve) => {
    const p = spawn("xvfb-run", ["-a", "-s", `-screen 0 ${width}x${height}x24`, electron, root, `--user-data=${userData}`, `--automation=${auto}`, `--width=${width}`, `--height=${height}`, "--no-sandbox", "--disable-gpu-sandbox", ...extraArgs],
      { cwd: root, env: { ...process.env, HOME: home, ...env } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (status) => {
      clearTimeout(t);
      const lines = stdout.split("\n").filter((l) => l.startsWith("[spindle]"));
      resolve({ status, stdout, stderr, lines, errors: lines.filter((l) => /automation failed|renderer error/.test(l)) });
    });
  });
}
