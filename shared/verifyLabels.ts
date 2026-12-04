// Redump verification labels shared with the renderer (no node imports).
import type { MatchStatus } from "./dat";

export type VerifyLabel = "verified" | "unknown" | "bad";

export function verifyLabel(status?: MatchStatus): VerifyLabel {
  if (status === "ok") return "verified";
  if (status === "mismatch") return "bad";
  return "unknown";
}

export const VERIFY_TEXT: Record<VerifyLabel, string> = { verified: "Verified", unknown: "Unknown", bad: "Bad dump" };
