/* Windows check of the bundled libVLC + spindle_vmem shim (run under wine in CI). */
#include <windows.h>
#include <stdio.h>
#include <stdint.h>

typedef void *(*fn_new)(int, const char *const *);
typedef void *(*fn_media_new_path)(void *, const char *);
typedef void *(*fn_mp_new)(void *);
typedef void (*fn_set_media)(void *, void *);
typedef int (*fn_play)(void *);
typedef const char *(*fn_version)(void);
typedef void *(*fn_spv_new)(void);
typedef int (*fn_spv_attach)(void *, void *, const char *);
typedef void (*fn_spv_info)(void *, uint32_t *);
typedef struct td { int i_id; char *psz_name; struct td *p_next; } td;
typedef td *(*fn_tracks)(void *);

int main(int argc, char **argv) {
  if (argc < 4) { printf("usage: wine_test vlcdir shim.dll media\n"); return 2; }
  char p[MAX_PATH];
  snprintf(p, sizeof p, "%s\\libvlccore.dll", argv[1]);
  if (!LoadLibraryA(p)) { printf("FAIL load libvlccore %lu\n", GetLastError()); return 1; }
  snprintf(p, sizeof p, "%s\\libvlc.dll", argv[1]);
  HMODULE vlc = LoadLibraryA(p);
  if (!vlc) { printf("FAIL load libvlc %lu\n", GetLastError()); return 1; }
  HMODULE shim = LoadLibraryA(argv[2]);
  if (!shim) { printf("FAIL load shim\n"); return 1; }
  printf("libvlc %s\n", ((fn_version)GetProcAddress(vlc, "libvlc_get_version"))());
  const char *args[] = { "--no-video-title-show", "--aout=dummy", "--quiet" };
  void *inst = ((fn_new)GetProcAddress(vlc, "libvlc_new"))(3, args);
  if (!inst) { printf("FAIL libvlc_new\n"); return 1; }
  void *mp = ((fn_mp_new)GetProcAddress(vlc, "libvlc_media_player_new"))(inst);
  void *sink = ((fn_spv_new)GetProcAddress(shim, "spv_new"))();
  if (((fn_spv_attach)GetProcAddress(shim, "spv_attach"))(sink, mp, "libvlc.dll") != 0) { printf("FAIL attach\n"); return 1; }
  void *m = ((fn_media_new_path)GetProcAddress(vlc, "libvlc_media_new_path"))(inst, argv[3]);
  ((fn_set_media)GetProcAddress(vlc, "libvlc_media_player_set_media"))(mp, m);
  ((fn_play)GetProcAddress(vlc, "libvlc_media_player_play"))(mp);
  Sleep(4000);
  uint32_t info[8] = {0};
  ((fn_spv_info)GetProcAddress(shim, "spv_info"))(sink, info);
  printf("frame %ux%u pitch %u frames %u\n", info[0], info[1], info[2], info[7]);
  int n = 0;
  for (td *t = ((fn_tracks)GetProcAddress(vlc, "libvlc_audio_get_track_description"))(mp); t; t = t->p_next) { printf("audio %d %s\n", t->i_id, t->psz_name); n++; }
  for (td *t = ((fn_tracks)GetProcAddress(vlc, "libvlc_video_get_spu_description"))(mp); t; t = t->p_next) printf("spu %d %s\n", t->i_id, t->psz_name);
  if (info[7] < 10 || n < 2) { printf("FAIL playback\n"); return 1; }
  printf("OK\n");
  ExitProcess(0);
}
