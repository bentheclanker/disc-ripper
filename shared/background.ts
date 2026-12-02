// Background mode: tray, start with Windows, disc-insert prompts and notifications.

export type DiscChoice = "rip-shrink" | "rip" | "ignore" | "open";

export const HIDDEN_ARG = "--hidden";

export interface LoginItemPlan {
  openAtLogin: boolean;
  path?: string;
  args: string[];
}

/** What to pass to app.setLoginItemSettings. Portable builds must point at the portable exe, not the temp copy. */
export function loginItemPlan(enabled: boolean, portableExe?: string): LoginItemPlan {
  return { openAtLogin: enabled, path: portableExe || undefined, args: enabled ? [HIDDEN_ARG] : [] };
}

export function startsHidden(argv: string[]): boolean {
  return argv.includes(HIDDEN_ARG);
}

export interface DiscPromptInfo {
  letter: string;
  label?: string;
  name: string;
  engine: "makemkv" | "freemkv";
  shrink: boolean;
  /** Seconds before the prompt goes away by itself (it never acts on its own). */
  timeoutSec: number;
}

export function discPromptText(p: DiscPromptInfo): { title: string; body: string } {
  return {
    title: `Disc in ${p.letter}: ${p.name}`,
    body: `What should Spindle do? Rip and shrink, rip only, or ignore. Nothing happens until you choose.`,
  };
}

/** The prompt never acts by itself: a timeout or closed prompt means "ignore". */
export function resolveChoice(raw: unknown): DiscChoice {
  return raw === "rip-shrink" || raw === "rip" || raw === "open" ? raw : "ignore";
}

export function jobNotice(kind: "rip" | "shrink" | "watch" | "batch" | "ai", ok: boolean, name: string, detail?: string): { title: string; body: string } {
  const what = { rip: "Rip", shrink: "Shrink", watch: "Watch folder", batch: "Batch", ai: "AI upscale" }[kind];
  return { title: `${what} ${ok ? "finished" : "failed"}: ${name}`, body: detail || (ok ? "Done." : "See Spindle for details.") };
}

export function trayTooltip(parts: { job?: string; watching: number; batch?: string }): string {
  const bits = ["Spindle"];
  if (parts.job) bits.push(parts.job);
  if (parts.batch) bits.push(parts.batch);
  if (parts.watching) bits.push(`watching ${parts.watching} folder${parts.watching === 1 ? "" : "s"}`);
  return bits.join(" · ").slice(0, 127);
}
