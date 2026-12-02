import * as fs from "node:fs";
import * as path from "node:path";
import type { Settings } from "../shared/types";

export function defaultSettings(videosDir: string): Settings {
  return {
    outputDir: path.join(videosDir, "Spindle"),
    preset: "none",
    keepLossless: false,
    ejectWhenDone: true,
    minLengthSec: 300,
    acknowledgedNotice: false,
  };
}

export class SettingsStore {
  private data: Settings;
  constructor(private file: string, defaults: Settings) {
    this.data = { ...defaults };
    try {
      this.data = { ...defaults, ...JSON.parse(fs.readFileSync(file, "utf8")) };
    } catch {
      /* first run or unreadable: defaults */
    }
  }
  get(): Settings {
    return { ...this.data };
  }
  set(patch: Partial<Settings>): Settings {
    this.data = { ...this.data, ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}
