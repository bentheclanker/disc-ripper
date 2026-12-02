import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { displayAspect, easuConstants, easuLuma, easuSourcePos, fitRect, layoutRects, rcasConstant, rcasPixel, RCAS_LIMIT, upscaleTarget, yuvMatrixFor, yuvToRgb } from "../shared/upscale/fsr";
import { evalRpn, externalInputs, parseHookFile, passEnabled, passSize, toGlsl } from "../shared/upscale/mpvHook";
import { EASU_FRAG, RCAS_FRAG } from "../src/player/shaders/common";

describe("FSR 1 parameter maths", () => {
  it("EASU constants match FsrEasuCon for a DVD → 1080p upscale", () => {
    const c = easuConstants(720, 480, 1440, 1080);
    expect(c.con0[0]).toBeCloseTo(0.5);
    expect(c.con0[1]).toBeCloseTo(480 / 1080);
    expect(c.con0[2]).toBeCloseTo(0.5 * 0.5 - 0.5);
    expect(c.con0[3]).toBeCloseTo(0.5 * (480 / 1080) - 0.5);
    expect(c.con1).toEqual([1 / 720, 1 / 480, 1 / 720, -1 / 480]);
    expect(c.con2).toEqual([-1 / 720, 2 / 480, 1 / 720, 2 / 480]);
    expect(c.con3).toEqual([0, 4 / 480, 0, 0]);
  });
  it("maps output pixel centres onto input texel centres", () => {
    const c = easuConstants(100, 100, 200, 200);
    // output pixel 0 (centre 0.5) sits a quarter texel left of input texel 0's centre
    expect(easuSourcePos(0, 0, c)).toEqual([-0.25, -0.25]);
    expect(easuSourcePos(1, 1, c)).toEqual([0.25, 0.25]);
    const same = easuConstants(64, 64, 64, 64);
    expect(easuSourcePos(10, 3, same)).toEqual([10, 3]);
  });
  it("RCAS constant and lobe behave like AMD's", () => {
    expect(rcasConstant(0)).toBe(1);
    expect(rcasConstant(1)).toBe(0.5);
    expect(rcasConstant(5)).toBe(0.25); // clamped to 2 stops
    expect(RCAS_LIMIT).toBeCloseTo(0.1875);
    // flat area stays flat
    expect(rcasPixel(0.5, 0.5, 0.5, 0.5, 0.5, 1)).toBeCloseTo(0.5);
    // a bright centre on a dark ring gets brighter (sharpened), never past 1
    const sharpened = rcasPixel(0.2, 0.2, 0.6, 0.2, 0.2, 1);
    expect(sharpened).toBeGreaterThan(0.6);
    expect(sharpened).toBeLessThanOrEqual(1);
    // less sharpening at higher stops
    expect(rcasPixel(0.2, 0.2, 0.6, 0.2, 0.2, rcasConstant(2))).toBeLessThan(sharpened);
    expect(easuLuma(1, 1, 1)).toBe(2);
  });
  it("shaders contain the FSR kernel constants", () => {
    expect(EASU_FRAG).toContain("2.0 / 5.0 * d2 - 1.0");
    expect(EASU_FRAG).toContain("25.0 / 16.0");
    expect(EASU_FRAG).toContain("(1.0 / 4.0 - 0.04)");
    expect((EASU_FRAG.match(/easuTap\(aC/g) || []).length).toBe(12);
    expect(RCAS_FRAG).toContain("0.187500");
  });
  it("fits pictures with their pixel aspect ratio", () => {
    expect(displayAspect(720, 480, 32, 27)).toBeCloseTo(16 / 9);
    expect(displayAspect(720, 480, 8, 9)).toBeCloseTo(4 / 3);
    expect(displayAspect(1920, 1080)).toBeCloseTo(16 / 9);
    expect(fitRect(16 / 9, 1920, 1200)).toEqual({ x: 0, y: 60, w: 1920, h: 1080 });
    expect(fitRect(4 / 3, 1920, 1080)).toEqual({ x: 240, y: 0, w: 1440, h: 1080 });
    const side = layoutRects(16 / 9, 1920, 1080, "side");
    expect(side).toHaveLength(2);
    expect(side[0].w).toBe(960);
    expect(side[1].x).toBe(960);
    expect(layoutRects(16 / 9, 1920, 1080, "split")).toHaveLength(1);
    expect(upscaleTarget({ x: 0, y: 0, w: 7680, h: 4320 })).toEqual({ w: 3840, h: 2160 });
  });
  it("picks BT.601 for SD and BT.709 for HD, limited range", () => {
    expect(yuvMatrixFor(480)).toBe("bt601");
    expect(yuvMatrixFor(720)).toBe("bt709");
    const { mat, offset } = yuvToRgb("bt709");
    const apply = (y: number, u: number, v: number) => [0, 1, 2].map((r) => mat[r] * y + mat[3 + r] * u + mat[6 + r] * v + offset[r]);
    const black = apply(16 / 255, 128 / 255, 128 / 255);
    const white = apply(235 / 255, 128 / 255, 128 / 255);
    black.forEach((x) => expect(x).toBeCloseTo(0, 5));
    white.forEach((x) => expect(x).toBeCloseTo(1, 5));
    const red601 = (() => { const t = yuvToRgb("bt601"); return [0, 1, 2].map((r) => t.mat[r] * (81 / 255) + t.mat[3 + r] * (90 / 255) + t.mat[6 + r] * (240 / 255) + t.offset[r]); })();
    expect(red601[0]).toBeGreaterThan(0.95);
    expect(red601[1]).toBeLessThan(0.05);
  });
});

const restore = fs.readFileSync("src/player/shaders/anime4k/Anime4K_Restore_CNN_S.glsl", "utf8");
const upscale = fs.readFileSync("src/player/shaders/anime4k/Anime4K_Upscale_CNN_x2_S.glsl", "utf8");

describe("mpv hook → WebGL2 translation (Anime4K)", () => {
  it("parses the vendored Anime4K shaders", () => {
    const r = parseHookFile(restore);
    const u = parseHookFile(upscale);
    expect(r).toHaveLength(4);
    expect(u).toHaveLength(5);
    expect(u[4].binds).toEqual(["MAIN", "conv2d_last_tf"]);
    expect(u[4].save).toBe("MAIN");
    expect(u[4].width).toBe("conv2d_last_tf.w 2 *");
    expect(externalInputs([...r, ...u])).toEqual(["MAIN"]);
  });
  it("evaluates RPN sizes and WHEN conditions", () => {
    const env = { MAIN: { w: 720, h: 480 }, OUTPUT: { w: 1920, h: 1080 }, conv2d_last_tf: { w: 720, h: 480 } };
    expect(evalRpn("conv2d_last_tf.w 2 *", env)).toBe(1440);
    expect(evalRpn("OUTPUT.w MAIN.w / 1.200 > OUTPUT.h MAIN.h / 1.200 > *", env)).toBe(1);
    expect(evalRpn("OUTPUT.w MAIN.w / 1.200 >", { ...env, OUTPUT: { w: 800, h: 500 } })).toBe(0);
    expect(evalRpn("MAIN.w 2 - !", env)).toBe(0);
    expect(() => evalRpn("FOO.w", env)).toThrow(/Unknown texture/);
    const u = parseHookFile(upscale);
    expect(passSize(u[4], env)).toEqual({ w: 1440, h: 960 });
    expect(passEnabled(u[0], env)).toBe(true);
    expect(passEnabled(u[0], { ...env, OUTPUT: { w: 720, h: 480 } })).toBe(false);
  });
  it("emits GLSL ES 3.00 with the mpv helper macros", () => {
    const u = parseHookFile(upscale);
    const g = toGlsl(u[4]);
    expect(g.startsWith("#version 300 es")).toBe(true);
    expect(g).toContain("uniform sampler2D conv2d_last_tf_raw;");
    expect(g).toContain("#define MAIN_tex(p) texture(MAIN_raw, (p))");
    expect(g).toContain("#define conv2d_last_tf_pt (vec2(1.0) / conv2d_last_tf_size)");
    expect(g).toContain("void main() { fragColor = hook(); }");
    expect(g).not.toContain("//!");
    const r = parseHookFile(restore);
    expect(toGlsl(r[1])).toContain("#define conv2d_tf_texOff(off) conv2d_tf_tex(conv2d_tf_pos + conv2d_tf_pt * vec2(off))");
  });
  it("rejects directives it doesn't support", () => {
    expect(() => parseHookFile("//!HOOK MAIN\n//!COMPUTE 8 8\nvec4 hook(){return vec4(0.);}")).toThrow(/COMPUTE/);
  });
});
