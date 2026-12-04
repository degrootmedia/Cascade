/**
 * Lottie animation files (Bodymovin JSON): what the app needs to know about
 * one before it plays it, and recoloring. Pure: the importer in main, the
 * stage page and the tests all use it.
 *
 * The player is lottie-web's light build: vector shapes drawn as SVG, no
 * expressions (script inside the file is never run). A file may carry
 * pictures only when they are embedded in it: nothing is fetched.
 */

export const MAX_LOTTIE_BYTES = 4 * 1024 * 1024;

export interface LottieInfo {
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationMs: number;
}

export type LottieCheck = ({ ok: true } & LottieInfo) | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Whether a parsed JSON document is a Lottie animation this app can play, and its size and length. */
export function inspectLottie(raw: unknown): LottieCheck {
  const no = (error: string): LottieCheck => ({ ok: false, error });
  if (!isObj(raw)) return no("This is not a Lottie animation (the file is not a JSON object).");
  const { w, h, fr, ip, op, layers, assets, fonts } = raw;
  if (!isNum(w) || !isNum(h) || !isNum(fr) || !isNum(ip) || !isNum(op) || !Array.isArray(layers)) return no("This is not a Lottie animation (it has no size, frame rate, length or layers).");
  if (w < 1 || h < 1 || w > 8192 || h > 8192) return no(`This animation is ${w} x ${h} pixels; the size must be from 1 to 8192.`);
  if (fr < 1 || fr > 240) return no(`This animation runs at ${fr} frames a second; that must be from 1 to 240.`);
  const frames = op - ip;
  if (!(frames > 0) || frames > 100_000) return no("This animation has no length.");
  if (layers.length === 0) return no("This animation has nothing in it.");
  if (layers.length > 2000) return no(`This animation has ${layers.length} layers; the limit is 2000.`);
  for (const a of Array.isArray(assets) ? assets : []) {
    if (!isObj(a) || Array.isArray(a.layers)) continue; // a group of layers
    // Anything else is a file the player would go and fetch: from `u` + `p`, or as footage (`t: 3`).
    // Only a picture stored inside the animation file is shown; nothing here ever reaches the network.
    const inside = typeof a.p === "string" && a.p.startsWith("data:image/") && (a.u === undefined || a.u === "") && a.t !== 3;
    if (!inside) return no(`This animation uses a separate file (${`${typeof a.u === "string" ? a.u : ""}${typeof a.p === "string" ? a.p : ""}`.slice(0, 60) || "with no name"}). Only pictures stored inside the animation file are supported.`);
  }
  const list = isObj(fonts) && Array.isArray(fonts.list) ? fonts.list : [];
  if (list.some((f) => isObj(f) && typeof f.fPath === "string" && f.fPath.trim() !== "")) return no("This animation loads a font from the web, which is not supported. Convert its text to shapes before exporting it.");
  return { ok: true, width: Math.round(w), height: Math.round(h), fps: fr, frames, durationMs: Math.round((frames / fr) * 1000) };
}

/**
 * A copy of an animation with every solid fill and stroke in one color (0..1
 * components). Gradients keep their colors. For the white starter set this is
 * "the same animation in your color".
 */
export function tintLottie<T>(data: T, rgb: { r: number; g: number; b: number }): T {
  const paint = (k: unknown): unknown => (Array.isArray(k) && k.length >= 3 && k.every(isNum) ? [rgb.r, rgb.g, rgb.b, ...(k as number[]).slice(3)] : k);
  const hex = `#${[rgb.r, rgb.g, rgb.b].map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isObj(node)) return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value);
    if ((node.ty === "fl" || node.ty === "st") && isObj(out.c)) {
      const c = out.c as Record<string, unknown>;
      // Animated: one color per keyframe (`s`, and `e` in older files). Otherwise a single color.
      out.c = { ...c, k: Array.isArray(c.k) && c.k.some(isObj) ? (c.k as unknown[]).map((kf) => (isObj(kf) ? { ...kf, ...(kf.s !== undefined ? { s: paint(kf.s) } : {}), ...(kf.e !== undefined ? { e: paint(kf.e) } : {}) } : kf)) : paint(c.k) };
    }
    if (node.ty === 1 && typeof node.sc === "string") out.sc = hex; // a solid layer
    return out;
  };
  return walk(data) as T;
}
