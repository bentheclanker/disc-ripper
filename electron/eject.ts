import { runCollect } from "./run";

/** Eject a disc. `device` is "E:" on Windows or "/dev/sr0" on Linux. Returns true if the command ran cleanly. */
export async function ejectDisc(device: string): Promise<boolean> {
  if (!device) return false;
  if (process.platform === "win32") {
    const letter = /^([A-Za-z]):?/.exec(device)?.[1];
    if (!letter) return false;
    const script = `$d='${letter.toUpperCase()}:'; (New-Object -comObject Shell.Application).Namespace(17).ParseName($d).InvokeVerb('Eject')`;
    const r = await runCollect("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], 15000);
    return r.code === 0;
  }
  const r = await runCollect("eject", [device], 15000);
  return r.code === 0;
}
