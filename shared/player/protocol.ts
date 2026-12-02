/** Messages between the renderer and Spindle's libVLC player process. */
import type { TrackDesc } from "./tracks";

export interface VlcLibSet {
  libvlcPath: string;
  libvlccorePath?: string;
  pluginDir?: string;
  vmemPath: string;
  /** "bundled", "user" (the user's own VLC install) or "system" (Linux dev). */
  origin: "bundled" | "user" | "system";
}

export type OpenTarget =
  | { kind: "file"; path: string; title?: string }
  | { kind: "mrl"; mrl: string; title?: string }
  | { kind: "vobs"; files: string[]; sizes: number[]; title?: string };

export type ToHost =
  | { t: "open"; target: OpenTarget; startMs?: number }
  | { t: "play" }
  | { t: "pause" }
  | { t: "toggle" }
  | { t: "seek"; ms: number }
  | { t: "volume"; v: number }
  | { t: "mute"; m: boolean }
  | { t: "audio"; id: number }
  | { t: "spu"; id: number }
  | { t: "stop" }
  | { t: "ack"; n: number };

export type HostState = "idle" | "opening" | "buffering" | "playing" | "paused" | "stopped" | "ended" | "error";

export interface PlayerStatus {
  state: HostState;
  timeMs: number;
  lengthMs: number;
  approxLength?: boolean;
  volume: number;
  muted: boolean;
  audio: TrackDesc[];
  audioId: number;
  subs: TrackDesc[];
  subId: number;
  sarNum: number;
  sarDen: number;
  fps?: number;
  title?: string;
  seekable: boolean;
}

export interface FrameMsg {
  t: "frame";
  n: number;
  w: number;
  h: number;
  pitchY: number;
  linesY: number;
  pitchC: number;
  linesC: number;
  data: Uint8Array;
}

export type FromHost =
  | { t: "ready"; version: string; origin: VlcLibSet["origin"] }
  | ({ t: "status" } & PlayerStatus)
  | FrameMsg
  | { t: "error"; message: string };
