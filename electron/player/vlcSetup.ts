/**
 * Where Spindle finds libVLC: the bundled copy (no libdvdcss), the user's own
 * VLC install (used only for protected DVDs, and only when it has libdvdcss),
 * or on Linux dev boxes the system libVLC.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { VlcLibSet } from "../../shared/player/protocol";
import { runCollect } from "../run";

export interface BundleLoc { isPackaged: boolean; resourcesPath: string; appRoot: string }

function vmemPath(loc: BundleLoc): string {
  const name = process.platform === "win32" ? "spindle_vmem.dll" : "libspindle_vmem.so";
  const packaged = path.join(loc.resourcesPath, "vmem", name);
  if (loc.isPackaged && fs.existsSync(packaged)) return packaged;
  return path.join(loc.appRoot, "vendor", "vmem", name);
}

export function bundledLibs(loc: BundleLoc): VlcLibSet | null {
  if (process.platform === "win32") {
    const dir = loc.isPackaged ? path.join(loc.resourcesPath, "vlc") : path.join(loc.appRoot, "vendor", "vlc");
    const libvlc = path.join(dir, "libvlc.dll");
    if (!fs.existsSync(libvlc)) return null;
    return { libvlcPath: libvlc, libvlccorePath: path.join(dir, "libvlccore.dll"), pluginDir: path.join(dir, "plugins"), vmemPath: vmemPath(loc), origin: "bundled" };
  }
  // Linux / macOS development and CI: the system libVLC 3.
  const candidates = ["/usr/lib/x86_64-linux-gnu/libvlc.so.5", "/usr/lib64/libvlc.so.5", "/usr/lib/libvlc.so.5", "/usr/local/lib/libvlc.so.5"];
  const lib = candidates.find((c) => fs.existsSync(c));
  if (!lib) return null;
  const vm = vmemPath(loc);
  if (!fs.existsSync(vm)) return null;
  return { libvlcPath: lib, vmemPath: vm, origin: "system" };
}

export interface UserVlc {
  found: boolean;
  dir?: string;
  hasDvdcss: boolean;
  is64bit?: boolean;
  note: string;
}

/** Look for "dvdcss" inside the DVD access plugins (VLC links libdvdcss statically). */
export function pluginHasDvdcss(pluginsDir: string): boolean {
  const files = [
    path.join(pluginsDir, "access", "libdvdnav_plugin.dll"),
    path.join(pluginsDir, "access", "libdvdread_plugin.dll"),
    path.join(pluginsDir, "access", "libdvdnav_plugin.so"),
  ];
  for (const f of files) {
    try {
      if (fileContains(f, "dvdcss_open")) return true;
    } catch { /* missing */ }
  }
  const dir = path.dirname(pluginsDir);
  return ["libdvdcss-2.dll", "libdvdcss.dll"].some((n) => fs.existsSync(path.join(dir, n)));
}

export function fileContains(file: string, needle: string): boolean {
  const data = fs.readFileSync(file);
  return data.includes(Buffer.from(needle, "latin1"));
}

/** PE header machine type: 0x8664 = x64. */
export function peIs64(file: string): boolean | undefined {
  try {
    const fd = fs.openSync(file, "r");
    const head = Buffer.alloc(4096);
    fs.readSync(fd, head, 0, 4096, 0);
    fs.closeSync(fd);
    const off = head.readUInt32LE(0x3c);
    if (off + 6 > head.length || head.toString("latin1", off, off + 4) !== "PE\0\0") return undefined;
    return head.readUInt16LE(off + 4) === 0x8664;
  } catch {
    return undefined;
  }
}

export async function detectUserVlc(): Promise<UserVlc> {
  if (process.platform !== "win32") {
    const css = ["/usr/lib/x86_64-linux-gnu/libdvdcss.so.2", "/usr/lib64/libdvdcss.so.2", "/usr/lib/libdvdcss.so.2"].some((p) => fs.existsSync(p));
    return { found: css, hasDvdcss: css, note: css ? "System libdvdcss found; the system libVLC will use it." : "No system libdvdcss." };
  }
  const dirs: string[] = [];
  for (const key of ["HKLM\\SOFTWARE\\VideoLAN\\VLC", "HKCU\\SOFTWARE\\VideoLAN\\VLC"]) {
    const r = await runCollect("reg", ["query", key, "/v", "InstallDir"], 5000);
    const m = /InstallDir\s+REG_SZ\s+(.+)/i.exec(r.stdout);
    if (m) dirs.push(m[1].trim());
  }
  for (const env of ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"]) {
    const base = process.env[env];
    if (base) dirs.push(path.join(base, env === "LOCALAPPDATA" ? "Programs\\VideoLAN\\VLC" : "VideoLAN\\VLC"));
  }
  let first32: string | undefined;
  for (const dir of [...new Set(dirs)]) {
    const lib = path.join(dir, "libvlc.dll");
    if (!fs.existsSync(lib)) continue;
    const is64 = peIs64(lib);
    if (is64 === false) { first32 ??= dir; continue; }
    const hasDvdcss = pluginHasDvdcss(path.join(dir, "plugins"));
    return {
      found: true, dir, is64bit: true, hasDvdcss,
      note: hasDvdcss
        ? "Your own VLC install includes libdvdcss. Spindle can hand protected DVDs to it; Spindle itself contains no decryption code."
        : "Your VLC install doesn't seem to include libdvdcss, so protected DVDs won't play.",
    };
  }
  if (first32) return { found: true, dir: first32, is64bit: false, hasDvdcss: false, note: "Your VLC is the 32-bit build. Spindle is 64-bit, so it needs the 64-bit VLC from videolan.org." };
  return { found: false, hasDvdcss: false, note: "VLC media player isn't installed." };
}

export function userLibs(u: UserVlc, loc: BundleLoc): VlcLibSet | null {
  if (!u.found || !u.dir || u.is64bit === false) {
    if (process.platform !== "win32" && u.hasDvdcss) return bundledLibs(loc);
    return null;
  }
  return { libvlcPath: path.join(u.dir, "libvlc.dll"), libvlccorePath: path.join(u.dir, "libvlccore.dll"), pluginDir: path.join(u.dir, "plugins"), vmemPath: vmemPath(loc), origin: "user" };
}
