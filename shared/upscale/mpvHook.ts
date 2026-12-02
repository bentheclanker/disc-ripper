/**
 * Translate mpv "user shader" hook files (as used by Anime4K, MIT) into WebGL2
 * fragment shaders. Only the subset Anime4K's CNN shaders use is supported:
 * //!DESC, HOOK, BIND, SAVE, WIDTH, HEIGHT, COMPONENTS, WHEN, and the NAME_tex,
 * NAME_texOff, NAME_pos, NAME_pt, NAME_size, NAME_mul helpers.
 */

export interface HookPass {
  desc: string;
  hook: string;
  binds: string[];
  save: string;
  width?: string;
  height?: string;
  components: number;
  when?: string;
  body: string;
}

export function parseHookFile(text: string): HookPass[] {
  const passes: HookPass[] = [];
  let cur: HookPass | null = null;
  let inHeader = false;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const m = /^\/\/!(\w+)\s*(.*)$/.exec(line.trim());
    if (m) {
      const [, dir, arg] = m;
      if (!cur || !inHeader) {
        if (cur) passes.push(cur);
        cur = { desc: "", hook: "", binds: [], save: "", components: 4, body: "" };
        inHeader = true;
      }
      switch (dir.toUpperCase()) {
        case "DESC": cur.desc = arg.trim(); break;
        case "HOOK": cur.hook = arg.trim(); break;
        case "BIND": cur.binds.push(arg.trim()); break;
        case "SAVE": cur.save = arg.trim(); break;
        case "WIDTH": cur.width = arg.trim(); break;
        case "HEIGHT": cur.height = arg.trim(); break;
        case "COMPONENTS": cur.components = parseInt(arg, 10) || 4; break;
        case "WHEN": cur.when = arg.trim(); break;
        default: throw new Error(`Unsupported mpv hook directive //!${dir}`);
      }
      continue;
    }
    if (cur) {
      inHeader = false;
      cur.body += line + "\n";
    }
  }
  if (cur) passes.push(cur);
  for (const p of passes) {
    if (!p.save) p.save = p.hook;
    p.binds = p.binds.map((b) => (b === "HOOKED" ? p.hook : b));
  }
  return passes;
}

export type SizeEnv = Record<string, { w: number; h: number }>;

/** Evaluate mpv's reverse-Polish size/condition expressions. */
export function evalRpn(expr: string, env: SizeEnv): number {
  const stack: number[] = [];
  const pop = () => {
    const v = stack.pop();
    if (v === undefined) throw new Error(`Bad expression: ${expr}`);
    return v;
  };
  for (const tok of expr.trim().split(/\s+/)) {
    if (!tok) continue;
    const dim = /^(\w+)\.(w|h|width|height)$/.exec(tok);
    if (dim) {
      const t = env[dim[1]];
      if (!t) throw new Error(`Unknown texture ${dim[1]} in: ${expr}`);
      stack.push(dim[2][0] === "w" ? t.w : t.h);
      continue;
    }
    if (/^-?\d*\.?\d+(e-?\d+)?$/i.test(tok)) {
      stack.push(parseFloat(tok));
      continue;
    }
    if (tok === "!") { stack.push(pop() ? 0 : 1); continue; }
    const b = pop();
    const a = pop();
    switch (tok) {
      case "+": stack.push(a + b); break;
      case "-": stack.push(a - b); break;
      case "*": stack.push(a * b); break;
      case "/": stack.push(a / b); break;
      case ">": stack.push(a > b ? 1 : 0); break;
      case "<": stack.push(a < b ? 1 : 0); break;
      case "=": stack.push(a === b ? 1 : 0); break;
      default: throw new Error(`Unknown operator ${tok} in: ${expr}`);
    }
  }
  if (stack.length !== 1) throw new Error(`Bad expression: ${expr}`);
  return stack[0];
}

/** Output size of a pass given the current texture sizes. */
export function passSize(p: HookPass, env: SizeEnv): { w: number; h: number } {
  const base = env[p.hook] ?? env.MAIN;
  return {
    w: Math.max(1, Math.round(p.width ? evalRpn(p.width, env) : base.w)),
    h: Math.max(1, Math.round(p.height ? evalRpn(p.height, env) : base.h)),
  };
}

export function passEnabled(p: HookPass, env: SizeEnv): boolean {
  return p.when ? evalRpn(p.when, env) !== 0 : true;
}

/** WebGL2 (GLSL ES 3.00) fragment shader for one pass. */
export function toGlsl(p: HookPass): string {
  const lines = ["#version 300 es", "precision highp float;", "precision highp int;", "in vec2 v_pos;", "out vec4 fragColor;"];
  for (const b of unique(p.binds)) {
    lines.push(
      `uniform sampler2D ${b}_raw;`,
      `uniform vec2 ${b}_size;`,
      `#define ${b}_pos v_pos`,
      `#define ${b}_pt (vec2(1.0) / ${b}_size)`,
      `#define ${b}_mul 1.0`,
      `#define ${b}_tex(p) texture(${b}_raw, (p))`,
      `#define ${b}_texOff(off) ${b}_tex(${b}_pos + ${b}_pt * vec2(off))`,
    );
  }
  if (!p.binds.includes("HOOKED")) {
    const h = p.hook;
    lines.push(`#define HOOKED_pos ${h}_pos`, `#define HOOKED_pt ${h}_pt`, `#define HOOKED_size ${h}_size`, `#define HOOKED_tex(p) ${h}_tex(p)`, `#define HOOKED_texOff(o) ${h}_texOff(o)`, `#define HOOKED_raw ${h}_raw`);
  }
  lines.push(p.body.replace(/^\s*\n/, ""), "void main() { fragColor = hook(); }");
  return lines.join("\n");
}

function unique<T>(a: T[]): T[] {
  return [...new Set(a)];
}

/** Every texture a chain reads that it doesn't produce itself (should be just MAIN). */
export function externalInputs(passes: HookPass[]): string[] {
  const made = new Set<string>();
  const need = new Set<string>();
  for (const p of passes) {
    for (const b of p.binds) if (!made.has(b)) need.add(b);
    made.add(p.save);
  }
  return [...need];
}
