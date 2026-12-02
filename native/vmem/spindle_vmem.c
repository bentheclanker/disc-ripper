/*
 * spindle_vmem: a tiny frame sink for libVLC's video memory callbacks.
 *
 * libVLC decodes into one of three I420 buffers owned here. JavaScript polls
 * spv_copy_latest() from Spindle's player process to copy the newest finished
 * frame, so no JavaScript ever runs on libVLC's video thread (no deadlocks).
 * libVLC is looked up at runtime from the already-loaded library, so the same
 * shim works with the bundled libVLC or a user's own VLC install.
 *
 * Contains no decoding or decryption code.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
#define SPV_EXPORT __declspec(dllexport)
typedef CRITICAL_SECTION spv_mutex;
static void mx_init(spv_mutex *m) { InitializeCriticalSection(m); }
static void mx_lock(spv_mutex *m) { EnterCriticalSection(m); }
static void mx_unlock(spv_mutex *m) { LeaveCriticalSection(m); }
static void mx_free(spv_mutex *m) { DeleteCriticalSection(m); }
static void *find_sym(const char *lib, const char *name) {
  HMODULE h = GetModuleHandleA(lib && *lib ? lib : "libvlc.dll");
  return h ? (void *)GetProcAddress(h, name) : NULL;
}
#else
#include <dlfcn.h>
#include <pthread.h>
#define SPV_EXPORT __attribute__((visibility("default")))
typedef pthread_mutex_t spv_mutex;
static void mx_init(spv_mutex *m) { pthread_mutex_init(m, NULL); }
static void mx_lock(spv_mutex *m) { pthread_mutex_lock(m); }
static void mx_unlock(spv_mutex *m) { pthread_mutex_unlock(m); }
static void mx_free(spv_mutex *m) { pthread_mutex_destroy(m); }
static void *find_sym(const char *lib, const char *name) {
  void *h = dlopen(lib && *lib ? lib : "libvlc.so.5", RTLD_NOW | RTLD_NOLOAD);
  if (!h) h = dlopen(NULL, RTLD_NOW);
  return h ? dlsym(h, name) : NULL;
}
#endif

typedef unsigned (*format_cb)(void **, char *, unsigned *, unsigned *, unsigned *, unsigned *);
typedef void (*cleanup_cb)(void *);
typedef void *(*lock_cb)(void *, void **);
typedef void (*unlock_cb)(void *, void *, void *const *);
typedef void (*display_cb)(void *, void *);
typedef void (*set_callbacks_fn)(void *, lock_cb, unlock_cb, display_cb, void *);
typedef void (*set_format_cb_fn)(void *, format_cb, cleanup_cb);

#define ALIGN(x, a) (((x) + (a) - 1) / (a) * (a))

typedef struct {
  spv_mutex mx;
  uint8_t *buf[3];
  size_t size;
  unsigned width, height;
  unsigned pitch[3], lines[3];
  int latest, reading, writing;
  uint64_t frames;
  uint32_t generation; /* bumps when the format changes */
} spv;

static unsigned on_format(void **opaque, char *chroma, unsigned *width, unsigned *height, unsigned *pitches, unsigned *lines) {
  spv *s = (spv *)*opaque;
  unsigned w = *width, h = *height;
  if (w == 0 || h == 0 || w > 8192 || h > 8192) return 0;
  memcpy(chroma, "I420", 4);
  unsigned cw = (w + 1) / 2;
  pitches[0] = ALIGN(w, 32);
  pitches[1] = pitches[2] = ALIGN(cw, 32);
  lines[0] = ALIGN(h, 16);
  lines[1] = lines[2] = lines[0] / 2;
  size_t size = (size_t)pitches[0] * lines[0] + 2 * (size_t)pitches[1] * lines[1];
  mx_lock(&s->mx);
  for (int i = 0; i < 3; i++) {
    free(s->buf[i]);
    s->buf[i] = (uint8_t *)calloc(1, size + 64);
  }
  s->size = size;
  s->width = w;
  s->height = h;
  for (int i = 0; i < 3; i++) { s->pitch[i] = pitches[i]; s->lines[i] = lines[i]; }
  s->latest = -1;
  s->reading = -1;
  s->writing = -1;
  s->generation++;
  mx_unlock(&s->mx);
  return 1;
}

static void on_cleanup(void *opaque) {
  spv *s = (spv *)opaque;
  mx_lock(&s->mx);
  s->latest = -1;
  mx_unlock(&s->mx);
}

static void *on_lock(void *opaque, void **planes) {
  spv *s = (spv *)opaque;
  mx_lock(&s->mx);
  int pick = 0;
  for (int i = 0; i < 3; i++) {
    if (i != s->latest && i != s->reading) { pick = i; break; }
  }
  s->writing = pick;
  uint8_t *b = s->buf[pick];
  planes[0] = b;
  planes[1] = b + (size_t)s->pitch[0] * s->lines[0];
  planes[2] = (uint8_t *)planes[1] + (size_t)s->pitch[1] * s->lines[1];
  mx_unlock(&s->mx);
  return (void *)(intptr_t)(pick + 1);
}

static void on_unlock(void *opaque, void *picture, void *const *planes) {
  (void)opaque; (void)picture; (void)planes;
}

static void on_display(void *opaque, void *picture) {
  spv *s = (spv *)opaque;
  int idx = (int)(intptr_t)picture - 1;
  mx_lock(&s->mx);
  if (idx >= 0 && idx < 3) {
    s->latest = idx;
    s->frames++;
  }
  s->writing = -1;
  mx_unlock(&s->mx);
}

SPV_EXPORT void *spv_new(void) {
  spv *s = (spv *)calloc(1, sizeof(spv));
  if (!s) return NULL;
  mx_init(&s->mx);
  s->latest = s->reading = s->writing = -1;
  return s;
}

/* Returns 0 on success, -1 if libVLC's callback setters could not be found. */
SPV_EXPORT int spv_attach(void *handle, void *media_player, const char *libname) {
  spv *s = (spv *)handle;
  set_callbacks_fn set_cb = (set_callbacks_fn)find_sym(libname, "libvlc_video_set_callbacks");
  set_format_cb_fn set_fmt = (set_format_cb_fn)find_sym(libname, "libvlc_video_set_format_callbacks");
  if (!s || !media_player || !set_cb || !set_fmt) return -1;
  set_cb(media_player, on_lock, on_unlock, on_display, s);
  set_fmt(media_player, on_format, on_cleanup);
  return 0;
}

/* info: [width, height, pitch0, lines0, pitch1, lines1, generation, frames_lo] */
SPV_EXPORT void spv_info(void *handle, uint32_t *info) {
  spv *s = (spv *)handle;
  mx_lock(&s->mx);
  info[0] = s->width; info[1] = s->height;
  info[2] = s->pitch[0]; info[3] = s->lines[0];
  info[4] = s->pitch[1]; info[5] = s->lines[1];
  info[6] = s->generation; info[7] = (uint32_t)s->frames;
  mx_unlock(&s->mx);
}

/* Copy the newest frame if it is newer than `since`. Returns the frame number, or 0. */
SPV_EXPORT uint32_t spv_copy_latest(void *handle, uint8_t *dst, uint32_t dst_len, uint32_t since) {
  spv *s = (spv *)handle;
  mx_lock(&s->mx);
  int r = s->latest;
  uint32_t n = (uint32_t)s->frames;
  if (r < 0 || n == since || !s->buf[r] || dst_len < s->size) { mx_unlock(&s->mx); return 0; }
  s->reading = r;
  size_t size = s->size;
  uint8_t *src = s->buf[r];
  mx_unlock(&s->mx);
  memcpy(dst, src, size);
  mx_lock(&s->mx);
  s->reading = -1;
  mx_unlock(&s->mx);
  return n;
}

SPV_EXPORT uint32_t spv_frame_size(void *handle) {
  spv *s = (spv *)handle;
  mx_lock(&s->mx);
  uint32_t n = (uint32_t)s->size;
  mx_unlock(&s->mx);
  return n;
}

/* Call only after the media player has been stopped and released. */
SPV_EXPORT void spv_free(void *handle) {
  spv *s = (spv *)handle;
  if (!s) return;
  for (int i = 0; i < 3; i++) free(s->buf[i]);
  mx_free(&s->mx);
  free(s);
}
