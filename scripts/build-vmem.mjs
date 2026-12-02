// Build the libVLC frame-sink shim for Windows (mingw) and Linux (gcc, for tests).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "native", "vmem", "spindle_vmem.c");
const out = path.join(root, "vendor", "vmem");
fs.mkdirSync(out, { recursive: true });
const only = process.argv[2];
if (only !== "linux") {
  execFileSync("x86_64-w64-mingw32-gcc", ["-O2", "-shared", "-static-libgcc", "-o", path.join(out, "spindle_vmem.dll"), src], { stdio: "inherit" });
  console.log("vendor/vmem/spindle_vmem.dll");
}
if (only !== "win") {
  execFileSync("gcc", ["-O2", "-shared", "-fPIC", "-fvisibility=hidden", "-o", path.join(out, "libspindle_vmem.so"), src, "-ldl", "-lpthread"], { stdio: "inherit" });
  console.log("vendor/vmem/libspindle_vmem.so");
}
