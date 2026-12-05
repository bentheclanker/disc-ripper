// Notices discs going in and out. Windows: Win32_CDROMDrive (MediaLoaded, VolumeName) via PowerShell.
// Tests/dev: SPINDLE_FAKE_DISCS points at a JSON file [{ "letter": "D", "loaded": true, "label": "X" }].
import * as fs from "node:fs";
import { EventEmitter } from "node:events";
import { isNewDisc } from "../shared/batch";
import { runCollect } from "./run";

export interface DriveMedia { letter: string; loaded: boolean; label?: string; caption?: string; /** test harness only */ source?: string }

export function parseCdromStatus(jsonText: string): DriveMedia[] {
  const t = jsonText.trim();
  if (!t) return [];
  let data: unknown;
  try { data = JSON.parse(t); } catch { return []; }
  const rows = Array.isArray(data) ? data : [data];
  const out: DriveMedia[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const letter = String(r.Drive ?? r.letter ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();
    if (!letter) continue;
    const loaded = r.MediaLoaded === true || r.loaded === true;
    const label = typeof r.VolumeName === "string" ? r.VolumeName : typeof r.label === "string" ? r.label : undefined;
    out.push({ letter, loaded, label: label || undefined, caption: typeof r.Caption === "string" ? r.Caption : undefined, ...(typeof r.source === "string" ? { source: r.source } : {}) });
  }
  return out;
}

export class DiscWatcher extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private last = new Map<string, DriveMedia>();
  private busy = false;
  private primed = false;
  constructor(private intervalMs = 5000, private fakeFile = process.env.SPINDLE_FAKE_DISCS) {
    super();
  }

  get supported(): boolean {
    return process.platform === "win32" || Boolean(this.fakeFile);
  }

  current(): DriveMedia[] {
    return [...this.last.values()];
  }

  start() {
    if (this.timer || !this.supported) return;
    const tick = () => void this.poll();
    tick();
    this.timer = setInterval(tick, this.intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Forget a drive's last state so the same disc counts as new again (after a "rip now"). */
  forget(letter: string) {
    this.last.delete(letter.toUpperCase());
  }

  async read(): Promise<DriveMedia[]> {
    if (this.fakeFile) {
      try { return parseCdromStatus(fs.readFileSync(this.fakeFile, "utf8")); } catch { return []; }
    }
    if (process.platform !== "win32") return [];
    // The query asks the drive about its media, which can stall for a while when a disc is spinning up or being
    // ripped. A slow or failed query must not look like "no drives": keep the last known state instead.
    const r = await runCollect("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_CDROMDrive | Select-Object Drive,MediaLoaded,VolumeName,Caption | ConvertTo-Json -Compress"], 60000);
    const rows = parseCdromStatus(r.stdout);
    if (!rows.length && (r.code !== 0 || !r.stdout.trim()) && this.last.size) return this.current();
    return rows;
  }

  private async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = await this.read();
      for (const d of now) {
        const prev = this.last.get(d.letter);
        // The first poll only records what's already there: a disc left in the drive isn't "inserted".
        if (this.primed && isNewDisc(prev, d)) this.emit("inserted", d);
        if (prev?.loaded && !d.loaded) this.emit("removed", d);
        this.last.set(d.letter, d);
      }
      this.primed = true;
    } finally {
      this.busy = false;
    }
  }
}
