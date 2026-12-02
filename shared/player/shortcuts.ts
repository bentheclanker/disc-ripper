/** Player keyboard shortcuts (pure, unit-tested). */

export type PlayerAction =
  | { type: "togglePlay" }
  | { type: "fullscreen" }
  | { type: "exitFullscreen" }
  | { type: "seek"; deltaSec: number }
  | { type: "volume"; delta: number }
  | { type: "mute" }
  | { type: "cycleSubtitle" }
  | { type: "cycleAudio" }
  | { type: "toggleUpscaler" }
  | { type: "cycleCompare" }
  | { type: "help" };

export interface KeyInput {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  /** Tag name of the focused element, e.g. "INPUT". */
  targetTag?: string;
  targetType?: string;
  isContentEditable?: boolean;
  repeat?: boolean;
}

export const SHORTCUTS: { keys: string; does: string }[] = [
  { keys: "Space", does: "Play / pause" },
  { keys: "F", does: "Fullscreen on / off" },
  { keys: "Esc", does: "Leave fullscreen" },
  { keys: "← / →", does: "Back / forward 10 s (Shift: 60 s)" },
  { keys: "↑ / ↓", does: "Volume up / down" },
  { keys: "M", does: "Mute" },
  { keys: "S", does: "Next subtitle track (includes Off)" },
  { keys: "A", does: "Next audio track" },
  { keys: "U", does: "Upscaler on / off" },
  { keys: "C", does: "Compare: off → split slider → side by side" },
  { keys: "?", does: "Show these shortcuts" },
];

const TYPING_TAGS = new Set(["TEXTAREA", "SELECT"]);
const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "range", "button", "submit", "color", "file"]);

/** True when a key press belongs to a text field rather than the player. */
export function isTyping(k: KeyInput): boolean {
  if (k.isContentEditable) return true;
  const tag = (k.targetTag || "").toUpperCase();
  if (TYPING_TAGS.has(tag)) return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((k.targetType || "text").toLowerCase());
  return false;
}

export function actionForKey(k: KeyInput, ctx: { fullscreen: boolean }): PlayerAction | null {
  if (k.ctrlKey || k.altKey || k.metaKey) return null;
  if (isTyping(k)) return null;
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  switch (key) {
    case " ":
    case "Spacebar":
      return k.repeat ? null : { type: "togglePlay" };
    case "f":
      return k.repeat ? null : { type: "fullscreen" };
    case "Escape":
      return ctx.fullscreen ? { type: "exitFullscreen" } : null;
    case "ArrowLeft":
      return { type: "seek", deltaSec: k.shiftKey ? -60 : -10 };
    case "ArrowRight":
      return { type: "seek", deltaSec: k.shiftKey ? 60 : 10 };
    case "ArrowUp":
      return { type: "volume", delta: 5 };
    case "ArrowDown":
      return { type: "volume", delta: -5 };
    case "m":
      return k.repeat ? null : { type: "mute" };
    case "s":
      return k.repeat ? null : { type: "cycleSubtitle" };
    case "a":
      return k.repeat ? null : { type: "cycleAudio" };
    case "u":
      return k.repeat ? null : { type: "toggleUpscaler" };
    case "c":
      return k.repeat ? null : { type: "cycleCompare" };
    case "?":
      return { type: "help" };
    default:
      return null;
  }
}

export const VOLUME_MAX = 150;

export function clampVolume(v: number): number {
  return Math.max(0, Math.min(VOLUME_MAX, Math.round(v)));
}

/** New position in ms after a relative seek, kept inside the file. */
export function seekTarget(timeMs: number, deltaSec: number, lengthMs: number): number {
  const t = timeMs + deltaSec * 1000;
  const max = lengthMs > 0 ? Math.max(0, lengthMs - 500) : Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.min(max, Math.round(t)));
}

export type CompareMode = "off" | "split" | "side";
export function nextCompare(m: CompareMode): CompareMode {
  return m === "off" ? "split" : m === "split" ? "side" : "off";
}

export type UpscalerId = "off" | "fsr" | "anime4k" | "rtx";
/** U toggles between Off and the last upscaler the user picked (FSR by default). */
export function toggleUpscaler(current: UpscalerId, lastOn: UpscalerId): UpscalerId {
  if (current !== "off") return "off";
  return lastOn === "off" ? "fsr" : lastOn;
}
