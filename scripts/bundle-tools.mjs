// Download and verify the official third-party tools Spindle bundles into vendor/:
// HandBrakeCLI, chdman (MAME), VLC 3 (libVLC, trimmed, WITHOUT libdvdcss), FFmpeg (LGPL shared; the GPL build embeds libdvdcss),
// Real-ESRGAN ncnn-vulkan, plus the spindle_vmem shim built from native/vmem.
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

// ---------------------------------------------------------------- VLC 3 (libVLC)
// Official VLC win64 build, trimmed to what libVLC playback needs. The DVD access
// plugins embed libdvdcss, so they are removed, and every remaining plugin is
// checked for libdvdcss so none can slip in.
const VLC_DROP_TOP = new Set(["vlc.exe", "vlc-cache-gen.exe", "axvlc.dll", "npvlc.dll", "vlc.ico", "sdk", "lua", "skins", "msi", "locale", "languages"]);
const VLC_DROP_PLUGIN_DIRS = new Set(["gui", "lua", "stream_out", "access_output", "mux", "visualization", "services_discovery", "video_splitter", "control"]);
const VLC_DROP_PLUGINS = new Set(["libdvdnav_plugin.dll", "libdvdread_plugin.dll"]);
const vlcArchive = path.join(cache, path.basename(manifest.vlc.url));
await fetchTo(manifest.vlc.url, vlcArchive);
mustHash(vlcArchive, manifest.vlc.sha256, "VLC archive");
const vlcDir = path.join(root, "vendor", "vlc");
const vlcStamp = path.join(vlcDir, ".bundled-" + manifest.vlc.version);
if (!fs.existsSync(vlcStamp)) {
  fs.rmSync(vlcDir, { recursive: true, force: true });
  const unpack = path.join(cache, "vlc-unpack");
  fs.rmSync(unpack, { recursive: true, force: true });
  execFileSync("7z", ["x", "-y", `-o${unpack}`, vlcArchive], { stdio: "ignore" });
  const srcDir = path.join(unpack, `vlc-${manifest.vlc.version}`);
  fs.mkdirSync(vlcDir, { recursive: true });
  for (const name of fs.readdirSync(srcDir)) {
    if (VLC_DROP_TOP.has(name) || name === "plugins") continue;
    fs.cpSync(path.join(srcDir, name), path.join(vlcDir, name), { recursive: true });
  }
  const pSrc = path.join(srcDir, "plugins");
  for (const dir of fs.readdirSync(pSrc)) {
    if (VLC_DROP_PLUGIN_DIRS.has(dir)) continue;
    for (const f of fs.readdirSync(path.join(pSrc, dir))) {
      if (VLC_DROP_PLUGINS.has(f)) continue;
      fs.mkdirSync(path.join(vlcDir, "plugins", dir), { recursive: true });
      fs.copyFileSync(path.join(pSrc, dir, f), path.join(vlcDir, "plugins", dir, f));
    }
  }
  // Plugin cache (faster start-up). Needs wine; libVLC still works without it.
  try {
    execFileSync("wine", [path.join(srcDir, "vlc-cache-gen.exe"), path.join(vlcDir, "plugins")], { stdio: "ignore", timeout: 180000, env: { ...process.env, WINEDEBUG: "-all" } });
  } catch (e) {
    console.warn("vlc-cache-gen under wine failed; shipping without plugins.dat:", e.message);
  }
  fs.writeFileSync(vlcStamp, new Date().toISOString());
}
const dvdcssHits = [];
(function scan(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) scan(p);
    else if (/\.dll$/i.test(f.name) && fs.readFileSync(p).includes(Buffer.from("dvdcss", "latin1"))) dvdcssHits.push(path.relative(vlcDir, p));
  }
})(vlcDir);
if (dvdcssHits.length) throw new Error(`libdvdcss found in bundled VLC files: ${dvdcssHits.join(", ")}`);
for (const f of ["libvlc.dll", "libvlccore.dll", "plugins/codec/libavcodec_plugin.dll", "plugins/demux/libmkv_plugin.dll", "plugins/demux/libes_plugin.dll", "plugins/demux/libps_plugin.dll", "plugins/text_renderer/libfreetype_plugin.dll", "plugins/video_output/libvmem_plugin.dll", "plugins/audio_output/libmmdevice_plugin.dll"]) {
  if (!fs.existsSync(path.join(vlcDir, f))) throw new Error(`bundled VLC is missing ${f}`);
}
console.log(`vendor/vlc  ${(dirSize(vlcDir) / 1048576).toFixed(1)} MB, no libdvdcss (checked every DLL)${fs.existsSync(path.join(vlcDir, "plugins", "plugins.dat")) ? ", plugins.dat generated" : ""}`);

// ---------------------------------------------------------------- FFmpeg (LGPL, shared)
// Not the GPL build: BtbN's GPL variant statically links libdvdread/libdvdnav *with libdvdcss*.
const ffZip = path.join(cache, path.basename(manifest.ffmpeg.url));
await fetchTo(manifest.ffmpeg.url, ffZip);
mustHash(ffZip, manifest.ffmpeg.sha256, "FFmpeg zip");
const ffDir = path.join(root, "vendor", "ffmpeg");
const ffStamp = path.join(ffDir, ".source");
if (fs.existsSync(ffDir) && (!fs.existsSync(ffStamp) || fs.readFileSync(ffStamp, "utf8") !== manifest.ffmpeg.url)) fs.rmSync(ffDir, { recursive: true, force: true });
if (!fs.existsSync(path.join(ffDir, "ffmpeg.exe"))) {
  const unpack = path.join(cache, "ffmpeg-unpack");
  fs.rmSync(unpack, { recursive: true, force: true });
  execFileSync("unzip", ["-q", "-o", ffZip, "-d", unpack]);
  const top = path.join(unpack, fs.readdirSync(unpack)[0]);
  fs.mkdirSync(ffDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(top, "bin"))) {
    if (f === "ffplay.exe") continue;
    fs.copyFileSync(path.join(top, "bin", f), path.join(ffDir, f));
  }
  fs.copyFileSync(path.join(top, "LICENSE.txt"), path.join(ffDir, "LICENSE.txt"));
  fs.writeFileSync(ffStamp, manifest.ffmpeg.url);
}
console.log(`vendor/ffmpeg  ${(dirSize(ffDir) / 1048576).toFixed(1)} MB`);

// ---------------------------------------------------------------- Real-ESRGAN ncnn-vulkan
const esrZip = path.join(cache, path.basename(manifest.realesrgan.url));
await fetchTo(manifest.realesrgan.url, esrZip);
mustHash(esrZip, manifest.realesrgan.sha256, "Real-ESRGAN zip");
const esrDir = path.join(root, "vendor", "realesrgan");
if (!fs.existsSync(path.join(esrDir, "realesrgan-ncnn-vulkan.exe"))) {
  const unpack = path.join(cache, "esr-unpack");
  fs.rmSync(unpack, { recursive: true, force: true });
  execFileSync("unzip", ["-q", "-o", esrZip, "-d", unpack]);
  fs.mkdirSync(path.join(esrDir, "models"), { recursive: true });
  for (const f of ["realesrgan-ncnn-vulkan.exe", "vcomp140.dll", "README_windows.md"]) fs.copyFileSync(path.join(unpack, f), path.join(esrDir, f));
  for (const f of fs.readdirSync(path.join(unpack, "models"))) fs.copyFileSync(path.join(unpack, "models", f), path.join(esrDir, "models", f));
}
console.log(`vendor/realesrgan  ${(dirSize(esrDir) / 1048576).toFixed(1)} MB`);
// Linux build too, only for the real end-to-end test on dev/CI boxes (not shipped).
if (process.platform === "linux") {
  const lz = path.join(cache, path.basename(manifest.realesrgan.linuxUrl));
  await fetchTo(manifest.realesrgan.linuxUrl, lz);
  mustHash(lz, manifest.realesrgan.linuxSha256, "Real-ESRGAN Linux zip");
  const ld = path.join(root, "vendor", "realesrgan-linux");
  if (!fs.existsSync(path.join(ld, "realesrgan-ncnn-vulkan"))) {
    fs.mkdirSync(ld, { recursive: true });
    execFileSync("unzip", ["-q", "-o", "-j", lz, "realesrgan-ncnn-vulkan", "-d", ld]);
    fs.chmodSync(path.join(ld, "realesrgan-ncnn-vulkan"), 0o755);
  }
}

// ---------------------------------------------------------------- no embedded libdvdcss anywhere
// Strings only libdvdcss itself contains (its env vars / cache tag). Programs that merely *try to load*
// a user's libdvdcss-2.dll at run time (HandBrakeCLI's libdvdread) don't contain these.
{
  const markers = ["DVDCSS_METHOD", "DVDCSS_CACHE", "cache directory tag created by libdvdcss"].map((m) => Buffer.from(m, "latin1"));
  const hits = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(dll|exe)$/i.test(f.name)) { const b = fs.readFileSync(p); if (markers.some((m) => b.includes(m))) hits.push(path.relative(root, p)); } } };
  for (const d of ["handbrake", "chdman", "vlc", "ffmpeg", "realesrgan", "vmem"]) if (fs.existsSync(path.join(root, "vendor", d))) walk(path.join(root, "vendor", d));
  if (hits.length) throw new Error(`embedded libdvdcss found in: ${hits.join(", ")}`);
  console.log("no embedded libdvdcss in any bundled binary");
}

// ---------------------------------------------------------------- spindle_vmem shim
execFileSync(process.execPath, [path.join(root, "scripts", "build-vmem.mjs"), process.platform === "linux" ? "" : "win"].filter(Boolean), { stdio: "inherit" });

// ---------------------------------------------------------------- licences
const copyLic = (from, to) => { if (fs.existsSync(from)) fs.copyFileSync(from, path.join(lic, to)); else throw new Error(`missing licence ${from}`); };
copyLic(path.join(vlcDir, "COPYING.txt"), "VLC-COPYING.txt");
copyLic(path.join(vlcDir, "AUTHORS.txt"), "VLC-AUTHORS.txt");
copyLic(path.join(ffDir, "LICENSE.txt"), "FFMPEG-LICENSE.txt");
copyLic(path.join(root, "node_modules", "koffi", "LICENSE.txt"), "KOFFI-LICENSE.txt");
for (const cand of ["/usr/share/common-licenses/GPL-3"]) if (fs.existsSync(cand)) fs.copyFileSync(cand, path.join(lic, "GPL-3.0.txt"));
for (const cand of ["/usr/share/common-licenses/LGPL-2.1"]) if (fs.existsSync(cand)) fs.copyFileSync(cand, path.join(lic, "LGPL-2.1.txt"));
for (const [name, url] of Object.entries(manifest.realesrgan.licenses)) {
  const dest = path.join(lic, name);
  if (!fs.existsSync(dest)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`licence download failed ${url}`);
    fs.writeFileSync(dest, await r.text());
  }
}
if (!fs.existsSync(path.join(lic, "LGPL-2.1.txt"))) throw new Error("LGPL-2.1 text missing");

function dirSize(d) {
  let t = 0;
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    t += f.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return t;
}
console.log("bundle-tools: ok");
