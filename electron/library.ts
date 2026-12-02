import * as fs from "node:fs";
import * as path from "node:path";
import type { GameEntry } from "../shared/games";

export class GameLibrary {
  private entries: GameEntry[] = [];

  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { entries?: GameEntry[] };
      this.entries = Array.isArray(raw.entries) ? raw.entries : [];
    } catch {
      this.entries = [];
    }
  }

  list(): GameEntry[] {
    return this.entries.slice().sort((a, b) => a.title.localeCompare(b.title) || a.platform.localeCompare(b.platform));
  }

  get(id: string): GameEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  upsert(entry: GameEntry): GameEntry {
    const i = this.entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) this.entries[i] = entry;
    else this.entries.push(entry);
    this.save();
    return entry;
  }

  remove(id: string): boolean {
    const n = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length === n) return false;
    this.save();
    return true;
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ entries: this.entries }, null, 2));
  }
}

export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
