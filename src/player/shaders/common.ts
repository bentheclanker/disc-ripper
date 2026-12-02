/** GLSL for the live pipeline. FSR 1 EASU/RCAS are ports of AMD FidelityFX FSR 1.0 (MIT). */

export const VERT = `#version 300 es
uniform float u_flipY;
out vec2 v_pos;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_pos = vec2(p.x, mix(p.y, 1.0 - p.y, u_flipY));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const YUV_FRAG = `#version 300 es
precision highp float;
in vec2 v_pos;
out vec4 o;
uniform sampler2D u_y;
uniform sampler2D u_u;
uniform sampler2D u_v;
uniform mat3 u_m;
uniform vec3 u_off;
void main() {
  vec3 yuv = vec3(texture(u_y, v_pos).r, texture(u_u, v_pos).r, texture(u_v, v_pos).r);
  o = vec4(clamp(u_m * yuv + u_off, 0.0, 1.0), 1.0);
}`;

// FSR 1 EASU, scalar path, with 12 texelFetch taps instead of textureGather.
export const EASU_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform sampler2D u_src;
uniform vec4 u_con0;
uniform ivec2 u_inSize;

vec3 tap(ivec2 p) { return texelFetch(u_src, clamp(p, ivec2(0), u_inSize - 1), 0).rgb; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void easuSet(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
  float dc = lD - lC;
  float cb = lC - lB;
  float lenX = max(abs(dc), abs(cb));
  lenX = lenX > 0.0 ? 1.0 / lenX : 0.0;
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX *= lenX;
  len += lenX * w;
  float ec = lE - lC;
  float ca = lC - lA;
  float lenY = max(abs(ec), abs(ca));
  lenY = lenY > 0.0 ? 1.0 / lenY : 0.0;
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY *= lenY;
  len += lenY * w;
}

void easuTap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c) {
  vec2 v;
  v.x = off.x * dir.x + off.y * dir.y;
  v.y = off.x * (-dir.y) + off.y * dir.x;
  v *= len;
  float d2 = min(v.x * v.x + v.y * v.y, clp);
  float wB = 2.0 / 5.0 * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = 25.0 / 16.0 * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  aC += c * w;
  aW += w;
}

void main() {
  vec2 pp = floor(gl_FragCoord.xy) * u_con0.xy + u_con0.zw;
  vec2 fp = floor(pp);
  pp -= fp;
  ivec2 f0 = ivec2(fp);
  vec3 b = tap(f0 + ivec2(0, -1)); vec3 c = tap(f0 + ivec2(1, -1));
  vec3 e = tap(f0 + ivec2(-1, 0)); vec3 f = tap(f0);               vec3 g = tap(f0 + ivec2(1, 0)); vec3 h = tap(f0 + ivec2(2, 0));
  vec3 i = tap(f0 + ivec2(-1, 1)); vec3 j = tap(f0 + ivec2(0, 1)); vec3 k = tap(f0 + ivec2(1, 1)); vec3 l = tap(f0 + ivec2(2, 1));
  vec3 n = tap(f0 + ivec2(0, 2)); vec3 oo = tap(f0 + ivec2(1, 2));
  float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(f), gL = luma(g), hL = luma(h);
  float iL = luma(i), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(oo);
  vec2 dir = vec2(0.0);
  float len = 0.0;
  easuSet(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  easuSet(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  easuSet(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  easuSet(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < 1.0 / 32768.0;
  dirR = zro ? 1.0 : inversesqrt(dirR);
  dir.x = zro ? 1.0 : dir.x;
  dir *= vec2(dirR);
  len = len * 0.5;
  len *= len;
  float stretch = (dir.x * dir.x + dir.y * dir.y) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = 1.0 / lob;
  vec3 min4 = min(min(f, g), min(j, k));
  vec3 max4 = max(max(f, g), max(j, k));
  vec3 aC = vec3(0.0);
  float aW = 0.0;
  easuTap(aC, aW, vec2( 0.0, -1.0) - pp, dir, len2, lob, clp, b);
  easuTap(aC, aW, vec2( 1.0, -1.0) - pp, dir, len2, lob, clp, c);
  easuTap(aC, aW, vec2(-1.0,  1.0) - pp, dir, len2, lob, clp, i);
  easuTap(aC, aW, vec2( 0.0,  1.0) - pp, dir, len2, lob, clp, j);
  easuTap(aC, aW, vec2( 0.0,  0.0) - pp, dir, len2, lob, clp, f);
  easuTap(aC, aW, vec2(-1.0,  0.0) - pp, dir, len2, lob, clp, e);
  easuTap(aC, aW, vec2( 1.0,  1.0) - pp, dir, len2, lob, clp, k);
  easuTap(aC, aW, vec2( 2.0,  1.0) - pp, dir, len2, lob, clp, l);
  easuTap(aC, aW, vec2( 2.0,  0.0) - pp, dir, len2, lob, clp, h);
  easuTap(aC, aW, vec2( 1.0,  0.0) - pp, dir, len2, lob, clp, g);
  easuTap(aC, aW, vec2( 1.0,  2.0) - pp, dir, len2, lob, clp, oo);
  easuTap(aC, aW, vec2( 0.0,  2.0) - pp, dir, len2, lob, clp, n);
  o = vec4(min(max4, max(min4, aC / aW)), 1.0);
}`;

// FSR 1 RCAS (no noise detection), luma-agnostic per-channel lobe.
export const RCAS_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform sampler2D u_src;
uniform float u_sharp;
uniform ivec2 u_size;
vec3 at(ivec2 p) { return texelFetch(u_src, clamp(p, ivec2(0), u_size - 1), 0).rgb; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 b = at(p + ivec2(0, -1));
  vec3 d = at(p + ivec2(-1, 0));
  vec3 e = at(p);
  vec3 f = at(p + ivec2(1, 0));
  vec3 h = at(p + ivec2(0, 1));
  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));
  vec3 hitMin = min(mn4, e) / max(4.0 * mx4, vec3(1e-5));
  vec3 hitMax = (vec3(1.0) - max(mx4, e)) / min(4.0 * mn4 - vec3(4.0), vec3(-1e-5));
  vec3 lobeRGB = max(-hitMin, hitMax);
  float lobe = max(-${(0.25 - 1 / 16).toFixed(6)}, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * u_sharp;
  o = vec4(clamp((lobe * (b + d + h + f) + e) / (4.0 * lobe + 1.0), 0.0, 1.0), 1.0);
}`;

export const COMPOSE_FRAG = `#version 300 es
precision highp float;
in vec2 v_pos;
out vec4 o;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform int u_mode;
uniform float u_split;
uniform vec4 u_rect;
void main() {
  vec3 a = texture(u_a, v_pos).rgb;
  vec3 b = texture(u_b, v_pos).rgb;
  vec3 c = u_mode == 0 ? a : (u_mode == 1 ? b : (v_pos.x < u_split ? a : b));
  if (u_mode == 2) {
    float sx = u_rect.x + u_split * u_rect.z;
    if (abs(gl_FragCoord.x - sx) < 1.5) c = vec3(1.0, 0.478, 0.271);
  }
  o = vec4(c, 1.0);
}`;
