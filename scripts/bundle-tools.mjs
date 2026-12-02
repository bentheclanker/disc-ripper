// Download and verify official HandBrakeCLI and chdman (from MAME) into vendor/.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "vendor", "manifest.json"), "utf8"));
const cache = process.env.SPINDLE_BUNDLE_CACHE || "/tmp/spindle-bundle";
fs.mkdirSync(cache, { recursive: true });

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function fetchTo(url, dest) {
  if (fs.existsSync(dest)) return dest;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed ${res.status}: ${url}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

function mustHash(file, expected, label) {
  const got = sha256(file);
  if (got !== expected) throw new Error(`${label} checksum mismatch.\n expected ${expected}\n got      ${got}`);
}

const hbZip = path.join(cache, path.basename(manifest.handbrake.url));
await fetchTo(manifest.handbrake.url, hbZip);
mustHash(hbZip, manifest.handbrake.sha256, "HandBrakeCLI zip");
const hbDir = path.join(root, "vendor", "handbrake");
fs.mkdirSync(path.join(hbDir, "doc"), { recursive: true });
const hbExe = path.join(hbDir, "HandBrakeCLI.exe");
if (!fs.existsSync(hbExe)) {
  execFileSync("unzip", ["-o", hbZip, "-d", path.join(cache, "handbrake-unpack")]);
  const unpacked = path.join(cache, "handbrake-unpack");
  const exe = findFile(unpacked, "HandBrakeCLI.exe");
  if (!exe) throw new Error("HandBrakeCLI.exe not in zip");
  fs.copyFileSync(exe, hbExe);
  const doc = path.join(unpacked, "doc");
  if (fs.existsSync(doc)) for (const f of fs.readdirSync(doc)) fs.copyFileSync(path.join(doc, f), path.join(hbDir, "doc", f));
}
console.log(`vendor/handbrake/HandBrakeCLI.exe  ${(fs.statSync(hbExe).size / 1048576).toFixed(1)} MB`);

const mameExe = path.join(cache, path.basename(manifest.mame.url));
await fetchTo(manifest.mame.url, mameExe);
mustHash(mameExe, manifest.mame.sha256, "MAME package");
const chdDir = path.join(root, "vendor", "chdman");
fs.mkdirSync(chdDir, { recursive: true });
const chd = path.join(chdDir, "chdman.exe");
if (!fs.existsSync(chd)) {
  const unpack = path.join(cache, "mame-unpack");
  fs.mkdirSync(unpack, { recursive: true });
  try {
    execFileSync("7z", ["x", "-y", `-o${unpack}`, mameExe], { stdio: "inherit" });
  } catch {
    execFileSync("innoextract", ["-d", unpack, mameExe], { stdio: "inherit" });
  }
  const found = findFile(unpack, "chdman.exe");
  if (!found) throw new Error("chdman.exe not in the MAME package");
  fs.copyFileSync(found, chd);
  const copy = findFile(unpack, "COPYING") || findFile(unpack, "LICENSE");
  if (copy) fs.copyFileSync(copy, path.join(chdDir, "COPYING"));
}
console.log(`vendor/chdman/chdman.exe  ${fs.statSync(chd).size} bytes`);

function findFile(dir, name) {
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) stack.push(p);
      else if (f.name === name) return p;
    }
  }
}

// Refresh licence copies used in the installer.
const lic = path.join(root, "licenses");
fs.mkdirSync(lic, { recursive: true });
const hbCopy = path.join(hbDir, "doc", "COPYING");
const hbLic = path.join(hbDir, "doc", "LICENSE");
const mameCopy = path.join(chdDir, "COPYING");
if (fs.existsSync(hbCopy)) fs.copyFileSync(hbCopy, path.join(lic, "HANDBRAKE-COPYING"));
if (fs.existsSync(hbLic)) fs.copyFileSync(hbLic, path.join(lic, "HANDBRAKE-LICENSE"));
if (fs.existsSync(mameCopy)) fs.copyFileSync(mameCopy, path.join(lic, "MAME-COPYING"));
console.log("bundle-tools: ok");
