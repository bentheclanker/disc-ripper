import * as fs from "node:fs";
import * as path from "node:path";

import { SECRET_IDS, type SecretId } from "../shared/secrets";

export { SECRET_IDS, type SecretId };

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(buf: Buffer): string;
}

/** Store API keys with Electron safeStorage (DPAPI on Windows). Never log values. */
export class SecretStore {
  private data: Record<string, string> = {};
  readonly available: boolean;

  constructor(
    private file: string,
    private safe: SafeStorageLike,
  ) {
    this.available = safe.isEncryptionAvailable();
    if (!this.available) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v !== "string") continue;
        try {
          this.data[k] = safe.decryptString(Buffer.from(v, "base64"));
        } catch {
          /* unreadable entry is dropped */
        }
      }
    } catch {
      /* first run */
    }
  }

  get(id: SecretId): string | undefined {
    const v = this.data[id];
    return v ? v : undefined;
  }

  has(id: SecretId): boolean {
    return Boolean(this.data[id]);
  }

  set(id: SecretId, value: string): { ok: boolean; error?: string } {
    const trimmed = value.trim();
    if (!this.available) return { ok: false, error: "This computer can't encrypt stored keys, so Spindle won't save them." };
    if (!trimmed) {
      delete this.data[id];
    } else {
      this.data[id] = trimmed;
    }
    return this.persist();
  }

  status(): Record<SecretId, boolean> {
    const out = {} as Record<SecretId, boolean>;
    for (const id of SECRET_IDS) out[id] = this.has(id);
    return out;
  }

  private persist(): { ok: boolean; error?: string } {
    if (!this.available) return { ok: false, error: "Encryption is not available." };
    const enc: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.data)) {
      enc[k] = this.safe.encryptString(v).toString("base64");
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(enc, null, 2));
    return { ok: true };
  }
}

/** XOR "cipher" for unit tests only — not used in the app. */
export function testSafeStorage(): SafeStorageLike {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from([...Buffer.from(plain, "utf8")].map((b) => b ^ key)),
    decryptString: (buf) => Buffer.from([...buf].map((b) => b ^ key)).toString("utf8"),
  };
}
