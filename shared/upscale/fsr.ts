/**
 * Parameter maths for the live upscalers (pure, unit-tested).
 * FSR 1 constants follow AMD's FidelityFX FSR 1.0 (MIT) FsrEasuCon / FsrRcasCon.
 */

export interface Rect { x: number; y: number; w: number; h: number }

/** Display aspect ratio of a stored frame with a sample (pixel) aspect ratio. */
export function displayAspect(width: number, height: number, sarNum = 1, sarDen = 1): number {
  if (!width || !height) return 16 / 9;
  const sar = sarNum > 0 && sarDen > 0 ? sarNum / sarDen : 1;
  return (width * sar) / height;
}

/** Largest rect with the given aspect inside a box, centred, whole pixels. */
export function fitRect(aspect: number, boxW: number, boxH: number, boxX = 0): Rect {
  if (boxW <= 0 || boxH <= 0) return { x: boxX, y: 0, w: 0, h: 0 };
  let w = boxW;
  let h = Math.round(boxW / aspect);
  if (h > boxH) {
    h = boxH;
    w = Math.round(boxH * aspect);
  }
  return { x: boxX + Math.floor((boxW - w) / 2), y: Math.floor((boxH - h) / 2), w, h };
}

/** Where pictures go in compare modes: one rect, or two halves for side by side. */
export function layoutRects(aspect: number, canvasW: number, canvasH: number, mode: "off" | "split" | "side"): Rect[] {
  if (mode !== "side") return [fitRect(aspect, canvasW, canvasH)];
  const half = Math.floor(canvasW / 2);
  return [fitRect(aspect, half, canvasH, 0), fitRect(aspect, canvasW - half, canvasH, half)];
}

export interface EasuConstants { con0: [number, number, number, number]; con1: [number, number, number, number]; con2: [number, number, number, number]; con3: [number, number, number, number] }

/** FsrEasuCon with the input viewport equal to the whole input image. */
export function easuConstants(inW: number, inH: number, outW: number, outH: number): EasuConstants {
  return {
    con0: [inW / outW, inH / outH, 0.5 * (inW / outW) - 0.5, 0.5 * (inH / outH) - 0.5],
    con1: [1 / inW, 1 / inH, 1 / inW, -1 / inH],
    con2: [-1 / inW, 2 / inH, 1 / inW, 2 / inH],
    con3: [0, 4 / inH, 0, 0],
  };
}

/** Input-space position (texel units, centres on integers) EASU samples for an output pixel. */
export function easuSourcePos(outX: number, outY: number, c: EasuConstants): [number, number] {
  return [outX * c.con0[0] + c.con0[2], outY * c.con0[1] + c.con0[3]];
}

/** RCAS sharpness: 0 = strongest, each +1 halves it. AMD's limit for the lobe. */
export const RCAS_LIMIT = 0.25 - 1 / 16;
export function rcasConstant(stops: number): number {
  return Math.pow(2, -Math.max(0, Math.min(2, stops)));
}

/** RCAS on one channel for a "+" neighbourhood, mirroring the shader (for tests). */
export function rcasPixel(b: number, d: number, e: number, f: number, h: number, sharp: number): number {
  const mn4 = Math.min(b, d, f, h);
  const mx4 = Math.max(b, d, f, h);
  const hitMin = Math.min(mn4, e) / (4 * mx4);
  const hitMax = (1 - Math.max(mx4, e)) / (4 * mn4 - 4);
  const lobeCh = Math.max(-hitMin, hitMax);
  const lobe = Math.max(-RCAS_LIMIT, Math.min(lobeCh, 0)) * sharp;
  return (lobe * (b + d + f + h) + e) / (4 * lobe + 1);
}

/** FSR's luma approximation used for edge direction. */
export function easuLuma(r: number, g: number, b: number): number {
  return g + 0.5 * (r + b);
}

export type YuvMatrix = "bt601" | "bt709";
export function yuvMatrixFor(height: number, width = 0): YuvMatrix {
  return height >= 720 || width >= 1280 ? "bt709" : "bt601";
}

/** Limited-range YCbCr → RGB as a column-major mat3 plus offset, for the shader. */
export function yuvToRgb(m: YuvMatrix): { mat: number[]; offset: [number, number, number] } {
  const [kr, kb] = m === "bt709" ? [0.2126, 0.0722] : [0.299, 0.114];
  const kg = 1 - kr - kb;
  const ys = 255 / 219;
  const cs = 255 / 224;
  const rv = 2 * (1 - kr);
  const bu = 2 * (1 - kb);
  const gu = (-2 * kb * (1 - kb)) / kg;
  const gv = (-2 * kr * (1 - kr)) / kg;
  // columns: Y, U, V contributions
  const mat = [ys, ys, ys, 0, gu * cs, bu * cs, rv * cs, gv * cs, 0];
  const y0 = 16 / 255;
  const c0 = 128 / 255;
  const offset: [number, number, number] = [
    -(ys * y0 + rv * cs * c0),
    -(ys * y0 + gu * cs * c0 + gv * cs * c0),
    -(ys * y0 + bu * cs * c0),
  ];
  return { mat, offset };
}

/** Output size for the upscaled picture: the on-screen rect in device pixels, capped. */
export function upscaleTarget(rect: Rect, maxPixels = 3840 * 2160): { w: number; h: number } {
  let { w, h } = rect;
  const px = w * h;
  if (px > maxPixels) {
    const k = Math.sqrt(maxPixels / px);
    w = Math.floor(w * k);
    h = Math.floor(h * k);
  }
  return { w: Math.max(1, w), h: Math.max(1, h) };
}
