export interface OpticalDriveInfo {
  id: string;
  letter?: string;
  path: string;
  name: string;
  media?: string;
}

/** Parse Get-CimInstance Win32_CDROMDrive JSON (one object or an array). */
export function parseWindowsOptical(jsonText: string): OpticalDriveInfo[] {
  const text = jsonText.trim();
  if (!text) return [];
  let data: unknown;
  try { data = JSON.parse(text); } catch { return []; }
  const rows = Array.isArray(data) ? data : [data];
  const out: OpticalDriveInfo[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const letter = String(r.Drive || r.Id || "").replace(/[^A-Za-z]/g, "").toUpperCase();
    if (!letter) continue;
    const volume = typeof r.VolumeName === "string" && r.VolumeName ? r.VolumeName : "";
    const caption = typeof r.Caption === "string" ? r.Caption : "Optical drive";
    const media = typeof r.MediaType === "string" ? r.MediaType : undefined;
    out.push({
      id: letter,
      letter,
      path: `${letter}:\\`,
      name: volume ? `${letter}: ${volume}` : `${letter}: ${caption}`,
      media,
    });
  }
  return out;
}
