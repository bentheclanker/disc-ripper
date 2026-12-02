/**
 * WebGL2 video pipeline: I420 planes → RGB → (FSR 1 EASU+RCAS | Anime4K CNN | bilinear)
 * → on-screen, with split-slider and side-by-side compare.
 */
import type { FrameMsg } from "../../shared/player/protocol";
import { displayAspect, easuConstants, layoutRects, rcasConstant, upscaleTarget, yuvMatrixFor, yuvToRgb, type Rect } from "../../shared/upscale/fsr";
import { parseHookFile, passEnabled, passSize, toGlsl, type HookPass, type SizeEnv } from "../../shared/upscale/mpvHook";
import { COMPOSE_FRAG, EASU_FRAG, RCAS_FRAG, VERT, YUV_FRAG } from "./shaders/common";
import restoreSrc from "./shaders/anime4k/Anime4K_Restore_CNN_S.glsl?raw";
import upscaleSrc from "./shaders/anime4k/Anime4K_Upscale_CNN_x2_S.glsl?raw";

export type LiveUpscaler = "off" | "fsr" | "anime4k";
export type Compare = "off" | "split" | "side";

interface Tex { tex: WebGLTexture; w: number; h: number; fbo?: WebGLFramebuffer; fmt: "rgba8" | "rgba16f" }

export interface PipelineStats { srcW: number; srcH: number; outW: number; outH: number; mode: LiveUpscaler; ms: number; anime4kPasses: number }

export class GlPipeline {
  readonly gl: WebGL2RenderingContext;
  private progs = new Map<string, { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null> }>();
  private planes: Tex[] = [];
  private rgb: Tex | null = null;
  private pool = new Map<string, Tex>();
  private frameW = 0;
  private frameH = 0;
  private hasFrame = false;
  private sar: [number, number] = [1, 1];
  private anime4k: HookPass[] = [];
  readonly floatOk: boolean;
  upscaler: LiveUpscaler = "fsr";
  compare: Compare = "off";
  split = 0.5;
  sharpness = 0.2;
  lastStats: PipelineStats | null = null;
  lastRects: Rect[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 isn't available, so the live upscalers can't run.");
    this.gl = gl;
    this.floatOk = Boolean(gl.getExtension("EXT_color_buffer_float"));
    this.anime4k = [...parseHookFile(restoreSrc), ...parseHookFile(upscaleSrc)];
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  get anime4kAvailable() { return this.floatOk; }

  private program(key: string, frag: string) {
    const hit = this.progs.get(key);
    if (hit) return hit;
    const gl = this.gl;
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader ${key}: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program ${key}: ${gl.getProgramInfoLog(p)}`);
    const entry = { p, u: new Map<string, WebGLUniformLocation | null>() };
    this.progs.set(key, entry);
    return entry;
  }

  private use(key: string, frag: string) {
    const e = this.program(key, frag);
    this.gl.useProgram(e.p);
    const loc = (n: string) => {
      if (!e.u.has(n)) e.u.set(n, this.gl.getUniformLocation(e.p, n));
      return e.u.get(n) ?? null;
    };
    return loc;
  }

  private makeTex(w: number, h: number, fmt: "r8" | "rgba8" | "rgba16f", filter: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    const [ifmt, f, type] = fmt === "r8" ? [gl.R8, gl.RED, gl.UNSIGNED_BYTE] : fmt === "rgba8" ? [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE] : [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT];
    gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h);
    void f; void type;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private target(key: string, w: number, h: number, fmt: "rgba8" | "rgba16f"): Tex {
    const hit = this.pool.get(key);
    if (hit && hit.w === w && hit.h === h && hit.fmt === fmt) return hit;
    const gl = this.gl;
    if (hit) {
      gl.deleteTexture(hit.tex);
      if (hit.fbo) gl.deleteFramebuffer(hit.fbo);
    }
    const tex = this.makeTex(w, h, fmt, gl.LINEAR);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t: Tex = { tex, w, h, fbo, fmt };
    this.pool.set(key, t);
    return t;
  }

  setSar(num: number, den: number) {
    this.sar = num > 0 && den > 0 ? [num, den] : [1, 1];
  }

  /** Upload one I420 frame from the player process. */
  upload(f: FrameMsg) {
    const gl = this.gl;
    const cw = (f.w + 1) >> 1;
    const ch = (f.h + 1) >> 1;
    if (f.w !== this.frameW || f.h !== this.frameH || !this.planes.length) {
      for (const p of this.planes) gl.deleteTexture(p.tex);
      this.planes = [
        { tex: this.makeTex(f.w, f.h, "r8", gl.LINEAR), w: f.w, h: f.h, fmt: "rgba8" },
        { tex: this.makeTex(cw, ch, "r8", gl.LINEAR), w: cw, h: ch, fmt: "rgba8" },
        { tex: this.makeTex(cw, ch, "r8", gl.LINEAR), w: cw, h: ch, fmt: "rgba8" },
      ];
      this.frameW = f.w;
      this.frameH = f.h;
    }
    const offs = [0, f.pitchY * f.linesY, f.pitchY * f.linesY + f.pitchC * f.linesC];
    const pitches = [f.pitchY, f.pitchC, f.pitchC];
    this.planes.forEach((p, i) => {
      gl.bindTexture(gl.TEXTURE_2D, p.tex);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pitches[i]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, p.w, p.h, gl.RED, gl.UNSIGNED_BYTE, f.data, offs[i]);
    });
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    this.hasFrame = true;
    this.toRgb();
  }

  private bindTex(unit: number, tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  private drawTo(t: Tex | null, vp?: Rect) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t?.fbo ?? null);
    if (t) gl.viewport(0, 0, t.w, t.h);
    else if (vp) gl.viewport(vp.x, this.canvas.height - vp.y - vp.h, vp.w, vp.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private toRgb() {
    const gl = this.gl;
    this.rgb = this.target("rgb", this.frameW, this.frameH, "rgba8");
    const u = this.use("yuv", YUV_FRAG);
    const { mat, offset } = yuvToRgb(yuvMatrixFor(this.frameH, this.frameW));
    gl.uniform1f(u("u_flipY"), 0);
    gl.uniformMatrix3fv(u("u_m"), false, mat);
    gl.uniform3f(u("u_off"), offset[0], offset[1], offset[2]);
    ["u_y", "u_u", "u_v"].forEach((n, i) => {
      this.bindTex(i, this.planes[i].tex);
      gl.uniform1i(u(n), i);
    });
    this.drawTo(this.rgb);
  }

  /** Load a still RGB image instead of video (demo mode and tests). */
  uploadRgba(img: TexImageSource, w: number, h: number) {
    const gl = this.gl;
    this.frameW = w;
    this.frameH = h;
    const t = this.target("rgb", w, h, "rgba8");
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.rgb = t;
    this.hasFrame = true;
  }

  private runFsr(outW: number, outH: number): Tex {
    const gl = this.gl;
    const src = this.rgb!;
    const easu = this.target("easu", outW, outH, "rgba8");
    let u = this.use("easu", EASU_FRAG);
    const c = easuConstants(src.w, src.h, outW, outH);
    gl.uniform1f(u("u_flipY"), 0);
    gl.uniform4f(u("u_con0"), ...c.con0);
    gl.uniform2i(u("u_inSize"), src.w, src.h);
    this.bindTex(0, src.tex);
    gl.uniform1i(u("u_src"), 0);
    this.drawTo(easu);
    const rcas = this.target("rcas", outW, outH, "rgba8");
    u = this.use("rcas", RCAS_FRAG);
    gl.uniform1f(u("u_flipY"), 0);
    gl.uniform1f(u("u_sharp"), rcasConstant(this.sharpness));
    gl.uniform2i(u("u_size"), outW, outH);
    this.bindTex(0, easu.tex);
    gl.uniform1i(u("u_src"), 0);
    this.drawTo(rcas);
    return rcas;
  }

  private runAnime4k(outW: number, outH: number): { tex: Tex; passes: number } {
    const gl = this.gl;
    const textures = new Map<string, Tex>([["MAIN", this.rgb!]]);
    const env: SizeEnv = { MAIN: { w: this.rgb!.w, h: this.rgb!.h }, OUTPUT: { w: outW, h: outH } };
    let ran = 0;
    let mainGen = 0;
    this.anime4k.forEach((p, idx) => {
      if (!passEnabled(p, env)) return;
      const size = passSize(p, env);
      const key = p.save === "MAIN" ? `a4k:MAIN:${mainGen++ % 2}` : `a4k:${p.save}`;
      const out = this.target(key, size.w, size.h, "rgba16f");
      const u = this.use(`a4k:${idx}`, toGlsl(p));
      gl.uniform1f(u("u_flipY"), 0);
      p.binds.forEach((b, unit) => {
        const t = textures.get(b);
        if (!t) throw new Error(`Anime4K pass ${p.desc} needs ${b}`);
        this.bindTex(unit, t.tex);
        gl.uniform1i(u(`${b}_raw`), unit);
        gl.uniform2f(u(`${b}_size`), t.w, t.h);
      });
      this.drawTo(out);
      textures.set(p.save, out);
      env[p.save] = { w: size.w, h: size.h };
      ran++;
    });
    return { tex: textures.get("MAIN")!, passes: ran };
  }

  /** Draw the current frame to the canvas. Call on resize and after each upload. */
  render() {
    const gl = this.gl;
    const t0 = performance.now();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.hasFrame || !this.rgb) return;
    const aspect = displayAspect(this.frameW, this.frameH, this.sar[0], this.sar[1]);
    const rects = layoutRects(aspect, this.canvas.width, this.canvas.height, this.compare);
    this.lastRects = rects;
    const upRect = rects[rects.length - 1];
    const tgt = upscaleTarget(upRect);
    let up: Tex = this.rgb;
    let passes = 0;
    let mode: LiveUpscaler = this.upscaler;
    if (mode === "anime4k" && !this.floatOk) mode = "fsr";
    if (mode === "fsr") up = this.runFsr(tgt.w, tgt.h);
    else if (mode === "anime4k") {
      const r = this.runAnime4k(tgt.w, tgt.h);
      up = r.tex;
      passes = r.passes;
    }
    const u = this.use("compose", COMPOSE_FRAG);
    gl.uniform1f(u("u_flipY"), 1);
    this.bindTex(0, this.rgb.tex);
    this.bindTex(1, up.tex);
    gl.uniform1i(u("u_a"), 0);
    gl.uniform1i(u("u_b"), 1);
    if (this.compare === "side") {
      gl.uniform1i(u("u_mode"), 0);
      this.drawTo(null, rects[0]);
      gl.uniform1i(u("u_mode"), 1);
      this.drawTo(null, rects[1]);
    } else {
      const r = rects[0];
      gl.uniform1i(u("u_mode"), this.compare === "split" ? 2 : mode === "off" ? 0 : 1);
      gl.uniform1f(u("u_split"), this.split);
      gl.uniform4f(u("u_rect"), r.x, this.canvas.height - r.y - r.h, r.w, r.h);
      this.drawTo(null, r);
    }
    this.lastStats = { srcW: this.frameW, srcH: this.frameH, outW: tgt.w, outH: tgt.h, mode, ms: performance.now() - t0, anime4kPasses: passes };
  }

  clear() {
    this.hasFrame = false;
    this.render();
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.pool.values()) { gl.deleteTexture(t.tex); if (t.fbo) gl.deleteFramebuffer(t.fbo); }
    for (const p of this.planes) gl.deleteTexture(p.tex);
    for (const p of this.progs.values()) gl.deleteProgram(p.p);
    this.pool.clear();
    this.progs.clear();
  }
}
