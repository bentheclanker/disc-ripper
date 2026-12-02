/**
 * Minimal libVLC 3 binding through koffi (FFI), plus the spindle_vmem frame sink.
 * Runs inside Spindle's player utility process, never in the renderer.
 */
import * as path from "node:path";
import type { TrackDesc } from "../../shared/player/tracks";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const koffi = require("koffi") as typeof import("koffi");

type Ptr = unknown;

export const VLC_STATE = ["idle", "opening", "buffering", "playing", "paused", "stopped", "ended", "error"] as const;
export type VlcState = (typeof VLC_STATE)[number];

export interface VlcLibs {
  libvlcPath: string;
  libvlccorePath?: string;
  vmemPath: string;
}

export class LibVlc {
  readonly version: string;
  private f: Record<string, (...a: any[]) => any> = {};
  private stopAsync: (mp: Ptr, cb: (err: unknown) => void) => void;
  private vm: Record<string, (...a: any[]) => any> = {};
  private libName: string;
  private TrackDesc: unknown;
  private MediaTrack: unknown;
  private VideoTrack: unknown;

  constructor(libs: VlcLibs) {
    if (libs.libvlccorePath) koffi.load(libs.libvlccorePath);
    const lib = koffi.load(libs.libvlcPath);
    this.libName = path.basename(libs.libvlcPath);
    const vm = koffi.load(libs.vmemPath);
    this.TrackDesc = koffi.struct("libvlc_track_description_t", {
      i_id: "int",
      psz_name: "char *",
      p_next: "void *",
    });
    this.VideoTrack = koffi.struct("libvlc_video_track_t_min", {
      i_height: "unsigned int",
      i_width: "unsigned int",
      i_sar_num: "unsigned int",
      i_sar_den: "unsigned int",
      i_frame_rate_num: "unsigned int",
      i_frame_rate_den: "unsigned int",
    });
    this.MediaTrack = koffi.struct("libvlc_media_track_t_min", {
      i_codec: "uint32_t",
      i_original_fourcc: "uint32_t",
      i_id: "int",
      i_type: "int",
      i_profile: "int",
      i_level: "int",
      detail: "void *",
      i_bitrate: "unsigned int",
      psz_language: "char *",
      psz_description: "char *",
    });
    const defs: Record<string, string> = {
      new: "void *libvlc_new(int argc, const char **argv)",
      release: "void libvlc_release(void *inst)",
      version: "const char *libvlc_get_version()",
      errmsg: "const char *libvlc_errmsg()",
      mediaNewPath: "void *libvlc_media_new_path(void *inst, const char *path)",
      mediaNewLocation: "void *libvlc_media_new_location(void *inst, const char *mrl)",
      mediaAddOption: "void libvlc_media_add_option(void *media, const char *opt)",
      mediaRelease: "void libvlc_media_release(void *media)",
      mediaTracksGet: "unsigned int libvlc_media_tracks_get(void *media, _Out_ void **tracks)",
      mediaTracksRelease: "void libvlc_media_tracks_release(void *tracks, unsigned int count)",
      mpNew: "void *libvlc_media_player_new(void *inst)",
      mpSetMedia: "void libvlc_media_player_set_media(void *mp, void *media)",
      mpGetMedia: "void *libvlc_media_player_get_media(void *mp)",
      mpPlay: "int libvlc_media_player_play(void *mp)",
      mpSetPause: "void libvlc_media_player_set_pause(void *mp, int pause)",
      mpRelease: "void libvlc_media_player_release(void *mp)",
      mpGetTime: "int64_t libvlc_media_player_get_time(void *mp)",
      mpSetTime: "void libvlc_media_player_set_time(void *mp, int64_t t)",
      mpGetLength: "int64_t libvlc_media_player_get_length(void *mp)",
      mpGetState: "int libvlc_media_player_get_state(void *mp)",
      mpIsSeekable: "int libvlc_media_player_is_seekable(void *mp)",
      audioGetVolume: "int libvlc_audio_get_volume(void *mp)",
      audioSetVolume: "int libvlc_audio_set_volume(void *mp, int v)",
      audioGetMute: "int libvlc_audio_get_mute(void *mp)",
      audioSetMute: "void libvlc_audio_set_mute(void *mp, int m)",
      audioTracks: "void *libvlc_audio_get_track_description(void *mp)",
      audioGetTrack: "int libvlc_audio_get_track(void *mp)",
      audioSetTrack: "int libvlc_audio_set_track(void *mp, int id)",
      spuTracks: "void *libvlc_video_get_spu_description(void *mp)",
      spuGet: "int libvlc_video_get_spu(void *mp)",
      spuSet: "int libvlc_video_set_spu(void *mp, int id)",
      trackListRelease: "void libvlc_track_description_list_release(void *p)",
    };
    for (const [k, sig] of Object.entries(defs)) this.f[k] = lib.func(sig);
    const stop = lib.func("void libvlc_media_player_stop(void *mp)");
    // stop() joins libVLC threads, so run it off the JS thread.
    this.stopAsync = (mp, cb) => stop.async(mp, cb);
    this.vm.new = vm.func("void *spv_new()");
    this.vm.attach = vm.func("int spv_attach(void *h, void *mp, const char *lib)");
    this.vm.info = vm.func("void spv_info(void *h, _Out_ uint32_t *info)");
    this.vm.copy = vm.func("uint32_t spv_copy_latest(void *h, _Out_ uint8_t *dst, uint32_t len, uint32_t since)");
    this.vm.size = vm.func("uint32_t spv_frame_size(void *h)");
    this.vm.free = vm.func("void spv_free(void *h)");
    this.version = String(this.f.version() || "");
  }

  newInstance(args: string[]): Ptr {
    const inst = this.f.new(args.length, args);
    if (!inst) throw new Error(`libVLC could not start: ${this.f.errmsg() || "unknown error"}`);
    return inst;
  }
  releaseInstance(inst: Ptr) { this.f.release(inst); }
  errmsg(): string { return String(this.f.errmsg() || ""); }

  newMedia(inst: Ptr, target: { path?: string; mrl?: string }, options: string[] = []): Ptr {
    const m = target.mrl ? this.f.mediaNewLocation(inst, target.mrl) : this.f.mediaNewPath(inst, target.path);
    if (!m) throw new Error(`libVLC could not open that file: ${this.errmsg() || "unknown error"}`);
    for (const o of options) this.f.mediaAddOption(m, o);
    return m;
  }
  releaseMedia(m: Ptr) { this.f.mediaRelease(m); }

  newPlayer(inst: Ptr): { mp: Ptr; sink: Ptr } {
    const mp = this.f.mpNew(inst);
    const sink = this.vm.new();
    if (this.vm.attach(sink, mp, this.libName) !== 0) throw new Error("Couldn't attach Spindle's video sink to libVLC.");
    return { mp, sink };
  }
  setMedia(mp: Ptr, m: Ptr) { this.f.mpSetMedia(mp, m); }
  play(mp: Ptr): boolean { return this.f.mpPlay(mp) === 0; }
  setPause(mp: Ptr, pause: boolean) { this.f.mpSetPause(mp, pause ? 1 : 0); }
  stop(mp: Ptr): Promise<void> { return new Promise((res) => this.stopAsync(mp, () => res())); }
  releasePlayer(mp: Ptr, sink: Ptr) { this.f.mpRelease(mp); this.vm.free(sink); }
  time(mp: Ptr): number { return Number(this.f.mpGetTime(mp)); }
  length(mp: Ptr): number { return Number(this.f.mpGetLength(mp)); }
  setTime(mp: Ptr, ms: number) { this.f.mpSetTime(mp, Math.max(0, Math.round(ms))); }
  state(mp: Ptr): VlcState { return VLC_STATE[this.f.mpGetState(mp)] ?? "error"; }
  seekable(mp: Ptr): boolean { return this.f.mpIsSeekable(mp) === 1; }
  volume(mp: Ptr): number { return this.f.audioGetVolume(mp); }
  setVolume(mp: Ptr, v: number) { this.f.audioSetVolume(mp, Math.max(0, Math.min(200, Math.round(v)))); }
  muted(mp: Ptr): boolean { return this.f.audioGetMute(mp) === 1; }
  setMute(mp: Ptr, m: boolean) { this.f.audioSetMute(mp, m ? 1 : 0); }

  private readList(head: Ptr): TrackDesc[] {
    const out: TrackDesc[] = [];
    let p = head;
    let guard = 0;
    while (p && guard++ < 256) {
      const d = koffi.decode(p, this.TrackDesc as any) as { i_id: number; psz_name: string | null; p_next: Ptr };
      out.push({ id: d.i_id, name: d.psz_name ?? "" });
      p = d.p_next;
    }
    if (head) this.f.trackListRelease(head);
    return out;
  }
  audioTracks(mp: Ptr): TrackDesc[] { return this.readList(this.f.audioTracks(mp)); }
  audioTrack(mp: Ptr): number { return this.f.audioGetTrack(mp); }
  setAudioTrack(mp: Ptr, id: number): boolean { return this.f.audioSetTrack(mp, id) === 0; }
  subtitleTracks(mp: Ptr): TrackDesc[] { return this.readList(this.f.spuTracks(mp)); }
  subtitleTrack(mp: Ptr): number { return this.f.spuGet(mp); }
  setSubtitleTrack(mp: Ptr, id: number): boolean { return this.f.spuSet(mp, id) === 0; }

  /** Sample aspect ratio of the first video track (1 if unknown). */
  videoSar(mp: Ptr): { num: number; den: number; fps?: number } {
    const media = this.f.mpGetMedia(mp);
    if (!media) return { num: 1, den: 1 };
    const out: Ptr[] = [null];
    const n = this.f.mediaTracksGet(media, out);
    let res: { num: number; den: number; fps?: number } = { num: 1, den: 1 };
    try {
      if (n > 0 && out[0]) {
        const arr = koffi.decode(out[0], koffi.array("void *", n)) as Ptr[];
        for (const tp of arr) {
          const t = koffi.decode(tp, this.MediaTrack as any) as { i_type: number; detail: Ptr };
          if (t.i_type === 1 && t.detail) {
            const v = koffi.decode(t.detail, this.VideoTrack as any) as { i_sar_num: number; i_sar_den: number; i_frame_rate_num: number; i_frame_rate_den: number };
            if (v.i_sar_num > 0 && v.i_sar_den > 0) res = { num: v.i_sar_num, den: v.i_sar_den };
            if (v.i_frame_rate_den > 0) res.fps = v.i_frame_rate_num / v.i_frame_rate_den;
            break;
          }
        }
      }
    } finally {
      if (n > 0 && out[0]) this.f.mediaTracksRelease(out[0], n);
      this.f.mediaRelease(media);
    }
    return res;
  }

  sinkInfo(sink: Ptr) {
    const info = new Uint32Array(8);
    this.vm.info(sink, info);
    return { width: info[0], height: info[1], pitchY: info[2], linesY: info[3], pitchC: info[4], linesC: info[5], generation: info[6], frames: info[7] };
  }
  sinkSize(sink: Ptr): number { return this.vm.size(sink); }
  copyFrame(sink: Ptr, dst: Uint8Array, since: number): number { return this.vm.copy(sink, dst, dst.byteLength, since); }
}
