// Versioned backups of emulator saves and save states in a user-chosen sync folder, with conflict detection.
import fs from "node:fs";
import path from "node:path";
import { hashFile } from "../shared/hash";
import { decideSync, emptyManifest, otherVersions, stampFor, syncKey, versionPath, type SaveRoot, type SyncManifest, type SyncVersion, type SyncItem, type SyncReport } from "../shared/savesync";
export type { SyncItem, SyncReport };

export interface DeviceInfo { id: string; name: string }

const MANIFEST = "spindle-saves.json";

/** The current version in the sync folder: the one added last. */
export function newestVersion(versions: SyncVersion[]): SyncVersion | undefined {
  return [...versions].sort((a, b) => b.addedAt - a.addedAt)[0];
}
const STATE = "save-sync-state.json";

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function walk(dir: string, base = dir, out: string[] = [], depth = 0): string[] {
  if (depth > 6) return out;
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) {
    const p = path.join(dir, n);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, base, out, depth + 1);
    else if (st.isFile() && st.size < 512 * 1024 * 1024) out.push(path.relative(base, p));
  }
  return out;
}

export class SaveSync {
  constructor(private localStateDir: string) {}

  private get stateFile() { return path.join(this.localStateDir, STATE); }

  /** Per-file hash this PC last had in common with the sync folder. */
  private bases(): Record<string, string> { return readJson<Record<string, string>>(this.stateFile, {}); }

  conflictsFile(syncDir: string) { return path.join(syncDir, "conflicts.json"); }

  async scan(syncDir: string, roots: SaveRoot[], device: DeviceInfo): Promise<SyncReport> {
    const manifestFile = path.join(syncDir, MANIFEST);
    const manifest = readJson<SyncManifest>(manifestFile, emptyManifest());
    const bases = this.bases();
    const report: SyncReport = { at: Date.now(), pushed: 0, pulled: 0, unchanged: 0, conflicts: [], notes: [], syncDir };
    const seen = new Set<string>();

    const locals = new Map<string, string>();
    for (const r of roots) {
      if (!fs.existsSync(r.dir)) { report.notes.push(`${r.emulator} ${r.kind} folder not found: ${r.dir}`); continue; }
      for (const rel of walk(r.dir)) locals.set(syncKey(r.emulator, r.kind, rel), path.join(r.dir, rel));
    }
    const rootFor = (key: string) => roots.find((r) => key.startsWith(`${r.emulator}/${r.kind}/`));

    const keys = new Set([...locals.keys(), ...Object.keys(manifest.files)]);
    for (const key of keys) {
      seen.add(key);
      const localPath = locals.get(key);
      const localHash = localPath ? (await hashFile(localPath)).sha1 : undefined;
      const versions = manifest.files[key]?.versions ?? [];
      const latest = newestVersion(versions);
      const remoteHash = latest?.sha1;
      const d = decideSync(localHash, remoteHash, bases[key]);
      if (d.action === "none" || d.action === "adopt") {
        if (localHash) bases[key] = localHash;
        report.unchanged++;
        continue;
      }
      if (d.action === "push") {
        const src = localPath!;
        const st = fs.statSync(src);
        const rel = versionPath(key, device.id, stampFor(st.mtimeMs));
        const dest = path.join(syncDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        const entry = manifest.files[key] || { versions: [] };
        entry.versions.push({ id: path.basename(rel), file: rel, sha1: localHash!, size: st.size, mtime: st.mtimeMs, device: device.id, deviceName: device.name, addedAt: Date.now() });
        manifest.files[key] = entry;
        bases[key] = localHash!;
        report.pushed++;
        continue;
      }
      if (d.action === "pull") {
        const root = rootFor(key);
        if (!root) { report.notes.push(`No local folder set for ${key}; skipped.`); continue; }
        const src = path.join(syncDir, latest!.file);
        if (!fs.existsSync(src)) { report.notes.push(`A saved version is missing from the sync folder: ${latest!.file}`); continue; }
        const rel = key.split("/").slice(2).join("/");
        const dest = localPath || path.join(root.dir, rel);
        // Keep the local copy before replacing it.
        if (fs.existsSync(dest)) this.keepLocalBackup(dest, key);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        bases[key] = remoteHash!;
        report.pulled++;
        continue;
      }
      // conflict
      const root = rootFor(key);
      const rel = key.split("/").slice(2).join("/");
      const lp = localPath || (root ? path.join(root.dir, rel) : undefined);
      if (lp && fs.existsSync(lp)) {
        // Store this PC's version too, so neither side is lost.
        const st = fs.statSync(lp);
        if (!versions.some((v) => v.sha1 === localHash)) {
          const vrel = versionPath(key, device.id, stampFor(st.mtimeMs));
          fs.mkdirSync(path.dirname(path.join(syncDir, vrel)), { recursive: true });
          fs.copyFileSync(lp, path.join(syncDir, vrel));
          const entry = manifest.files[key] || { versions: [] };
          entry.versions.push({ id: path.basename(vrel), file: vrel, sha1: localHash!, size: st.size, mtime: st.mtimeMs, device: device.id, deviceName: device.name, addedAt: Date.now() });
          manifest.files[key] = entry;
        }
      }
      report.conflicts.push({ key, action: "conflict", reason: d.reason, localPath: lp, remoteVersion: otherVersions(manifest.files[key]?.versions ?? [], localHash)[0]?.file });
    }
    manifest.devices[device.id] = { name: device.name, lastSync: Date.now() };
    writeJsonAtomic(manifestFile, manifest);
    writeJsonAtomic(this.stateFile, bases);
    writeJsonAtomic(this.conflictsFile(syncDir), report.conflicts);
    return report;
  }

  private keepLocalBackup(file: string, key: string) {
    const dir = path.join(this.localStateDir, "save-backups");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, `${stampFor(Date.now())}-${key.replace(/[\\/]/g, "_")}`));
  }

  /** Resolve a conflict: keep this PC's file (push) or take the sync folder's newest version (pull). */
  async resolve(syncDir: string, roots: SaveRoot[], device: DeviceInfo, key: string, choice: "local" | "remote"): Promise<void> {
    const bases = this.bases();
    const manifestFile = path.join(syncDir, MANIFEST);
    const manifest = readJson<SyncManifest>(manifestFile, emptyManifest());
    const versions = manifest.files[key]?.versions ?? [];
    const root = roots.find((r) => key.startsWith(`${r.emulator}/${r.kind}/`));
    const rel = key.split("/").slice(2).join("/");
    if (!root) throw new Error("No local folder for this save.");
    const local = path.join(root.dir, rel);
    if (choice === "local") {
      if (!fs.existsSync(local)) throw new Error("The local save is missing.");
      const h = (await hashFile(local)).sha1!;
      const st = fs.statSync(local);
      const vrel = versionPath(key, device.id, stampFor(Date.now()));
      fs.mkdirSync(path.dirname(path.join(syncDir, vrel)), { recursive: true });
      fs.copyFileSync(local, path.join(syncDir, vrel));
      // Newest version wins for every PC: record this PC's content as the newest.
      versions.push({ id: path.basename(vrel), file: vrel, sha1: h, size: st.size, mtime: st.mtimeMs, device: device.id, deviceName: device.name, addedAt: Date.now() });
      manifest.files[key] = { versions };
      bases[key] = h;
    } else {
      const localHash = fs.existsSync(local) ? (await hashFile(local)).sha1 : undefined;
      const other = otherVersions(versions, localHash)[0];
      if (!other) throw new Error("No other version in the sync folder.");
      if (fs.existsSync(local)) this.keepLocalBackup(local, key);
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.copyFileSync(path.join(syncDir, other.file), local);
      // Record the chosen content as the newest version so other PCs pick it up too.
      versions.push({ ...other, id: `${other.id}-chosen-${device.id}`, device: device.id, deviceName: device.name, addedAt: Date.now() });
      manifest.files[key] = { versions };
      bases[key] = other.sha1;
    }
    writeJsonAtomic(manifestFile, manifest);
    writeJsonAtomic(this.stateFile, bases);
    const conflicts = readJson<SyncItem[]>(this.conflictsFile(syncDir), []).filter((c) => c.key !== key);
    writeJsonAtomic(this.conflictsFile(syncDir), conflicts);
  }

  versions(syncDir: string, key: string) {
    return readJson<SyncManifest>(path.join(syncDir, MANIFEST), emptyManifest()).files[key]?.versions ?? [];
  }

  manifest(syncDir: string): SyncManifest {
    return readJson<SyncManifest>(path.join(syncDir, MANIFEST), emptyManifest());
  }
}

/** Guess save and save-state folders for installed emulators (Windows layouts; portable installs next to the exe first). */
export function guessSaveRoots(platform: string, env: Record<string, string | undefined>, home: string, exePaths: Record<string, string | undefined>): SaveRoot[] {
  const docs = platform === "win32" ? path.win32.join(home, "Documents") : path.posix.join(home, ".local", "share");
  const j = platform === "win32" ? path.win32.join : path.posix.join;
  const portable = (id: string) => (exePaths[id] ? path.dirname(exePaths[id]!) : undefined);
  const pick = (cands: (string | undefined)[]) => cands.find((c) => c && fs.existsSync(c));
  const out: SaveRoot[] = [];
  const add = (emulator: SaveRoot["emulator"], kind: SaveRoot["kind"], dir?: string) => { if (dir) out.push({ emulator, kind, dir }); };
  const duck = pick([portable("duckstation") && j(portable("duckstation")!, "memcards"), j(docs, "DuckStation", "memcards")]);
  add("duckstation", "save", duck);
  add("duckstation", "state", pick([portable("duckstation") && j(portable("duckstation")!, "savestates"), j(docs, "DuckStation", "savestates")]));
  add("pcsx2", "save", pick([portable("pcsx2") && j(portable("pcsx2")!, "memcards"), j(docs, "PCSX2", "memcards")]));
  add("pcsx2", "state", pick([portable("pcsx2") && j(portable("pcsx2")!, "sstates"), j(docs, "PCSX2", "sstates")]));
  add("dolphin", "save", pick([portable("dolphin") && j(portable("dolphin")!, "User", "GC"), j(docs, "Dolphin Emulator", "GC")]));
  add("dolphin", "state", pick([portable("dolphin") && j(portable("dolphin")!, "User", "StateSaves"), j(docs, "Dolphin Emulator", "StateSaves")]));
  add("rpcs3", "save", pick([portable("rpcs3") && j(portable("rpcs3")!, "dev_hdd0", "home", "00000001", "savedata"), j(docs, "rpcs3", "dev_hdd0", "home", "00000001", "savedata")]));
  return out;
}
