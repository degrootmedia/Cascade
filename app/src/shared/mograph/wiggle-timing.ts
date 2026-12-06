/**
 * When a CustomWiggle swings, worked out without GSAP, so the validator can refuse a wiggle that flickers.
 *
 * CustomWiggle (GSAP 3.15) puts swing k (0 to n - 1) at the instant xEase((k + 1/2) / n) of the run. xEase is
 * straight time for easeOut, easeInOut and uniform, so the swings are evenly spaced. For "anticipate" it is the
 * anticipate curve: a wind-up of about 40% of the run, then the rest of the swings bunched together. A
 * `timingEase` replaces it with that GSAP ease, which can bunch them anywhere, or (back, elastic, bounce, steps)
 * put two at the same instant or one before the other.
 */

type Ease = (p: number) => number;

const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;

/** An ease built in to GSAP from its "in" form, as GSAP's _insertEase makes the other two. */
function family(easeIn: Ease, kind: string): Ease {
  if (kind === "in") return easeIn;
  if (kind === "inOut") return (p) => (p < 0.5 ? easeIn(p * 2) / 2 : 1 - easeIn((1 - p) * 2) / 2);
  return (p) => 1 - easeIn(1 - p);
}

/** An inOut made from an out, as GSAP's _easeInOutFromOut. */
const inOutFromOut =
  (out: Ease): Ease =>
  (p) =>
    p < 0.5 ? (1 - out(1 - p * 2)) / 2 : 0.5 + out((p - 0.5) * 2) / 2;

/** From an out, the kind asked for (as GSAP's back and elastic). */
const fromOut = (out: Ease, kind: string): Ease => (kind === "out" ? out : kind === "in" ? (p) => 1 - out(1 - p) : inOutFromOut(out));

function bounceOut(p: number): number {
  const [n, c] = [7.5625, 2.75];
  return p < 1 / c ? n * p * p : p < 2 / c ? n * (p - 1.5 / c) ** 2 + 0.75 : p < 2.5 / c ? n * (p - 2.25 / c) ** 2 + 0.9375 : n * (p - 2.625 / c) ** 2 + 0.984375;
}

/**
 * A GSAP ease by name, as the validator allows them (gsap-block.ts, EASE_RE), computed as GSAP 3 computes it.
 * A name without .in, .out or .inOut is the out form, as in GSAP. null for a name that is not one of them.
 */
export function gsapEase(name: string): Ease | null {
  const m = /^([a-z]+[1-4]?)(?:\.(in|out|inOut))?(?:\(\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\))?$/.exec(name);
  if (!m) return null;
  const [, base, kind = "out", a, b] = m;
  const arg = a === undefined ? undefined : Number(a);
  const power = /^power([1-4])$/.exec(base);
  if (base === "none" && !m[2] && arg === undefined) return (p) => p;
  if (power && arg === undefined) return family((p) => p ** (Number(power[1]) + 1), kind);
  if (base === "sine" && arg === undefined) return family((p) => (p === 1 ? 1 : 1 - Math.cos(p * HALF_PI)), kind);
  if (base === "expo" && arg === undefined) return family((p) => 2 ** (10 * (p - 1)) * p + p ** 6 * (1 - p), kind);
  if (base === "circ" && arg === undefined) return family((p) => 1 - Math.sqrt(1 - p * p), kind);
  if (base === "bounce" && arg === undefined) return family((p) => 1 - bounceOut(1 - p), kind);
  if (base === "back" && b === undefined) {
    const o = arg ?? 1.70158;
    return fromOut((p) => (p ? (p - 1) * (p - 1) * ((o + 1) * (p - 1) + o) + 1 : 0), kind);
  }
  if (base === "elastic") {
    const amp = arg;
    const p1 = amp !== undefined && amp >= 1 ? amp : 1;
    const period = (b === undefined ? 0 : Number(b)) || (kind === "inOut" ? 0.45 : 0.3);
    const p2 = period / (amp !== undefined && amp < 1 ? amp : 1);
    const p3 = (p2 / TWO_PI) * (Math.asin(1 / p1) || 0);
    const w = TWO_PI / p2;
    return fromOut((p) => (p === 1 ? 1 : p1 * 2 ** (-10 * p) * Math.sin((p - p3) * w) + 1), kind);
  }
  if (base === "steps" && !m[2] && arg !== undefined && b === undefined) {
    const n = arg;
    return (p) => (((n + 1) * Math.min(1 - 1e-8, Math.max(0, p))) | 0) / n;
  }
  return null;
}

/** CustomWiggle's anticipate curve (CustomWiggle.js, _eases.anticipate). */
const ANTICIPATE = [0, 0, 0, 0.222, 0.024, 0.386, 0, 0.4, 0.18, 0.455, 0.65, 0.646, 0.7, 0.67, 0.9, 0.76, 1, 0.846, 1, 1];

/**
 * A curve of cubic Bezier segments read as an ease: y at time x. A segment that does not move forward in time is
 * left out, as CustomEase drops points that go back (the anticipate curve's first one jumps from 0 to 0.4 at once).
 */
function pathEase(v: number[]): Ease {
  const segments: number[][] = [];
  for (let i = 0; i + 7 < v.length; i += 6) if (v[i + 6] > v[i]) segments.push(v.slice(i, i + 8));
  return (x) => {
    const s = segments.find((g) => x <= g[6]) ?? segments[segments.length - 1];
    const at = (t: number, k: number): number => {
      const u = 1 - t;
      return u * u * u * s[k] + 3 * u * u * t * s[k + 2] + 3 * u * t * t * s[k + 4] + t * t * t * s[k + 6];
    };
    let [lo, hi] = [0, 1];
    for (let n = 0; n < 50; n++) {
      const mid = (lo + hi) / 2;
      if (at(mid, 0) < x) lo = mid;
      else hi = mid;
    }
    return at((lo + hi) / 2, 1);
  };
}

export interface WiggleTiming {
  wiggles?: number;
  type?: string;
  timingEase?: string;
}

/** CustomWiggle's xEase: the instant of the run at which a point of the wiggle's time falls. */
export function swingTime(w: WiggleTiming): Ease {
  return (w.timingEase !== undefined ? gsapEase(w.timingEase) : null) ?? (w.type === "anticipate" ? pathEase(ANTICIPATE) : (p) => p);
}

/** The instants of a wiggle's swings, as fractions of its run (CustomWiggle.js, _create). */
export function wiggleSwings(w: WiggleTiming, count = 10): number[] {
  const n = w.wiggles ?? count;
  const time = swingTime(w);
  return Array.from({ length: n }, (_, k) => time((k + 0.5) / n));
}

/**
 * The least time from one swing to the next, as a fraction of the run: 1 / n when they are evenly spaced. The
 * way out to the first swing and back from the last are half swings, so they count twice. 0 or less: two swings
 * at the same instant, or one before the one before it.
 */
export function wiggleSpacing(w: WiggleTiming, count = 10): number {
  const at = wiggleSwings(w, count);
  return Math.min(2 * at[0], ...at.slice(1).map((t, k) => t - at[k]), 2 * (1 - at[at.length - 1]));
}
