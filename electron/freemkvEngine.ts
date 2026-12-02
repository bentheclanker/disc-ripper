// Runs the user's own freemkv CLI to scan a disc. Spindle passes no keys or keydb and has no decryption code.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { discFromFreemkv, freemkvScanArgs, parseInfoTitles, scanFilesFor, stripAnsi, titleFromFreemkvJson } from "../shared/freemkv";
import type { DiscInfo, TitleInfo } from "../shared/types";
import { runStreaming } from "./run";

export interface FreemkvScan {
  disc: DiscInfo & { degraded: boolean };
  log: string;
  error?: string;
}

function collect(exe: string, args: string[], timeoutMs: number): Promise<{ text: string; code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let text = "";
    let timedOut = false;
    const h = runStreaming(exe, args, (l) => { text += l + "\n"; });
    const t = setTimeout(() => { timedOut = true; h.cancel(); }, timeoutMs);
    void h.done.then((r) => { clearTimeout(t); resolve({ text, code: r.code, timedOut }); });
  });
}

/**
 * Title structure via `freemkv <source> json://<tmp>/scan.json -t all` (structured, no media written).
 * If that output can't be read, fall back to `freemkv info <source>` text (titles only: degraded).
 */
export async function scanWithFreemkv(exe: string, source: string, timeoutMs = 600_000): Promise<FreemkvScan> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spindle-freemkv-"));
  try {
    const base = path.join(dir, "scan.json");
    const r = await collect(exe, freemkvScanArgs(source, base), timeoutMs);
    if (r.timedOut) return { disc: discFromFreemkv([], "", false), log: r.text, error: "freemkv took too long to read the disc." };
    const titles: TitleInfo[] = [];
    let unreadable = 0;
    for (const { title, file } of scanFilesFor("scan.json", fs.readdirSync(dir))) {
      try {
        const t = titleFromFreemkvJson(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")), title);
        if (t) titles.push(t);
        else unreadable++;
      } catch {
        unreadable++;
      }
    }
    if (titles.length && !unreadable) return { disc: discFromFreemkv(titles, r.text, false), log: r.text };
    const problem = stripAnsi(r.text).match(/^\s*Error:\s*(.+)$/m)?.[1];
    // Degraded: the text listing from `freemkv info`.
    const info = await collect(exe, ["info", source, "--language", "en"], timeoutMs);
    const fallback = parseInfoTitles(info.text);
    if (fallback.length) return { disc: discFromFreemkv(fallback, info.text, true), log: r.text + info.text };
    return {
      disc: discFromFreemkv([], r.text, true),
      log: r.text + info.text,
      error: problem || stripAnsi(info.text).match(/^\s*Error:\s*(.+)$/m)?.[1] || "Spindle couldn't read freemkv's output. Check the disc, update freemkv, or switch the rip engine to MakeMKV in Options.",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
