/**
 * Easing for the Mograph timeline: an EaseSpec (plain JSON) becomes a function
 * from progress 0..1 to eased progress. The maths is Anime.js's; `irregular`
 * is rebuilt on a seeded generator, because Anime's draws fresh random numbers
 * each time and the editor and the recorder must show the same motion.
 */
import { eases, cubicBezier, spring, steps } from "animejs";
import type { EaseSpec } from "./spec.js";

export type EaseFn = (t: number) => number;

const linear: EaseFn = (t) => t;

/** Small deterministic generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A jittery line from 0 to 1 through `count` random-offset points; same seed, same line. */
function irregular(count: number, randomness: number, seed: number): EaseFn {
  const rnd = seeded(seed);
  const n = Math.max(1, Math.round(count));
  const points = [0];
  for (let i = 1; i < n; i++) {
    const base = i / n;
    points.push(base + (rnd() * 2 - 1) * randomness * (1 / n));
  }
  points.push(1);
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const pos = t * n;
    const i = Math.min(n - 1, Math.floor(pos));
    return points[i] + (points[i + 1] - points[i]) * (pos - i);
  };
}

export function easeFn(spec: EaseSpec | undefined): EaseFn {
  if (spec === undefined || spec === "linear") return linear;
  if (typeof spec === "string") {
    const named = (eases as unknown as Record<string, unknown>)[spec];
    if (typeof named !== "function") return linear;
    // Parametric eases (back, elastic) are factories; the plain ones are the curve itself.
    const probe = (named as (t?: number) => unknown)();
    return typeof probe === "function" ? (probe as EaseFn) : (named as EaseFn);
  }
  switch (spec.type) {
    case "bezier":
      return cubicBezier(spec.x1, spec.y1, spec.x2, spec.y2) as EaseFn;
    case "spring":
      return spring({ mass: spec.mass ?? 1, stiffness: spec.stiffness ?? 100, damping: spec.damping ?? 10, velocity: spec.velocity ?? 0 }).ease as EaseFn;
    case "steps":
      return steps(spec.steps, spec.from === "start") as EaseFn;
    case "irregular":
      return irregular(spec.steps, spec.randomness ?? 1, spec.seed ?? 1);
    case "hold":
      return (t) => (t >= 1 ? 1 : 0);
    default:
      return linear;
  }
}

/** Short label for an ease, for the editor. */
export function easeLabel(spec: EaseSpec | undefined): string {
  if (spec === undefined) return "linear";
  if (typeof spec === "string") return spec;
  return spec.type;
}

/** The eases the picker offers first; each is a complete EaseSpec. */
export const EASE_PRESETS: Array<{ label: string; ease: EaseSpec }> = [
  { label: "Linear", ease: "linear" },
  { label: "Ease out", ease: "outCubic" },
  { label: "Ease in", ease: "inCubic" },
  { label: "Ease in-out", ease: "inOutCubic" },
  { label: "Snappy out", ease: "outExpo" },
  { label: "Overshoot", ease: "outBack" },
  { label: "Bounce", ease: "outBounce" },
  { label: "Elastic", ease: "outElastic" },
  { label: "Spring", ease: { type: "spring", mass: 1, stiffness: 120, damping: 12, velocity: 0 } },
  { label: "Steps", ease: { type: "steps", steps: 6, from: "end" } },
  { label: "Irregular", ease: { type: "irregular", steps: 10, randomness: 1, seed: 1 } },
  { label: "Custom curve", ease: { type: "bezier", x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 } },
  { label: "Hold", ease: { type: "hold" } },
];
