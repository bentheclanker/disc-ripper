// RetroAchievements Web API helpers (user name + Web API key, both supplied by the user).
export const RA_API = "https://retroachievements.org/API";

export interface RaProfile {
  user: string;
  points: number;
  softcorePoints?: number;
  memberSince?: string;
}

export function raProfileUrl(user: string, apiKey: string): string {
  return `${RA_API}/API_GetUserProfile.php?u=${encodeURIComponent(user)}&y=${encodeURIComponent(apiKey)}`;
}

export function parseRaProfile(payload: unknown): RaProfile | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const r = payload as Record<string, unknown>;
  const user = typeof r.User === "string" ? r.User : undefined;
  if (!user) return undefined;
  return {
    user,
    points: Number(r.TotalPoints ?? 0) || 0,
    softcorePoints: r.TotalSoftcorePoints != null ? Number(r.TotalSoftcorePoints) || 0 : undefined,
    memberSince: typeof r.MemberSince === "string" ? r.MemberSince : undefined,
  };
}

export type RaMode = "off" | "softcore" | "hardcore";
