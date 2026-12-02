// Copies the built NSIS installer and portable exe to dist-win/, and fails if an update feed slipped in.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rel = path.join(root, "release");
const exe = fs.existsSync(rel)
  ? fs.readdirSync(rel).filter((f) => /^Spindle-(Setup|Portable)-.*\.exe$/.test(f) && !f.endsWith(".blockmap"))
  : [];
if (!exe.length) throw new Error("No installer or portable build in release/");
if (fs.existsSync(path.join(rel, "latest.yml"))) {
  throw new Error("latest.yml was generated, but auto-update must stay off while the repo is private.");
}
const out = path.join(root, "dist-win");
fs.mkdirSync(out, { recursive: true });
for (const f of exe) {
  fs.copyFileSync(path.join(rel, f), path.join(out, f));
  console.log(`dist-win/${f}  ${(fs.statSync(path.join(out, f)).size / 1048576).toFixed(1)} MB`);
}
