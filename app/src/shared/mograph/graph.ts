/**
 * The curve of one animated property, as the graph editor draws and edits it:
 * its value over time, or its speed (value per second). Everything is worked out
 * from the track's keyframes and their eases, and every edit goes back into
 * those. Pure.
 */
import { bezierOf, easeFn, type Bezier } from "./easing.js";
import { setKeyframeEase } from "./ops.js";
import type { EaseSpec, Keyframe, MographSpec, MographTrack } from "./spec.js";

export type GraphKind = "value" | "speed";
export interface GraphPoint {
  t: number;
  y: number;
}
/** A keyframe's handles: "in" shapes the move that arrives at it, "out" the one that leaves it. */
export type HandleSide = "in" | "out";

/** Colors have no curve. */
export const hasCurve = (track: MographTrack): boolean => track.keyframes.every((k) => typeof k.value === "number");

const num = (k: Keyframe): number => Number(k.value);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const round = (v: number): number => Math.round(v * 1000) / 1000;

/** How steep an ease is at `p`. Jumps (steps, hold) have no speed of their own. */
function slopeOf(ease: EaseSpec | undefined, reach: number): (p: number) => number {
  if (typeof ease === "object" && (ease.type === "steps" || ease.type === "hold")) return () => 0;
  const fn = easeFn(ease);
  return (p) => {
    const [a, b] = [Math.max(0, p - reach), Math.min(1, p + reach)];
    return (fn(b) - fn(a)) / (b - a);
  };
}

/** The curve over the whole video, with a point at every keyframe and about every `stepMs` between them. */
export function graphCurve(track: MographTrack, kind: GraphKind, endMs: number, stepMs: number): GraphPoint[] {
  const kfs = track.keyframes;
  const last = kfs[kfs.length - 1];
  const rest = (k: Keyframe): number => (kind === "value" ? num(k) : 0);
  const out: GraphPoint[] = [{ t: 0, y: rest(kfs[0]) }, { t: kfs[0].t, y: rest(kfs[0]) }];
  for (let i = 1; i < kfs.length; i++) {
    const [a, b] = [kfs[i - 1], kfs[i]];
    const n = clamp(Math.ceil((b.t - a.t) / stepMs), 8, 800);
    const at = kind === "value" ? easeFn(b.ease) : slopeOf(b.ease, 0.5 / n);
    const [from, by] = kind === "value" ? [num(a), num(b) - num(a)] : [0, perSecond(a, b)];
    for (let j = 0; j <= n; j++) out.push({ t: a.t + ((b.t - a.t) * j) / n, y: from + by * at(j / n) });
  }
  out.push({ t: last.t, y: rest(last) }, { t: Math.max(endMs, last.t), y: rest(last) });
  return out;
}

/** The speed of the move between two keyframes if it were even. */
const perSecond = (a: Keyframe, b: Keyframe): number => ((num(b) - num(a)) / (b.t - a.t)) * 1000;

/** The shortest handle of the speed graph, as a part of the move: a speed needs some time to hold. */
const MIN_REACH = 0.01;

/** The move a handle shapes. null when there is none, when nothing changes in it, or when its ease is not a Bezier. */
function moveOf(track: MographTrack, index: number, side: HandleSide): { a: Keyframe; b: Keyframe; end: number; bezier: Bezier } | null {
  const end = side === "in" ? index : index + 1;
  const [a, b] = [track.keyframes[end - 1], track.keyframes[end]];
  const bezier = a && b && a.value !== b.value ? bezierOf(b.ease) : null;
  return bezier && { a, b, end, bezier };
}

/** Where a keyframe's handle is in the graph. */
export function graphHandle(track: MographTrack, index: number, side: HandleSide, kind: GraphKind): GraphPoint | null {
  const move = moveOf(track, index, side);
  if (!move) return null;
  const { a, b, bezier } = move;
  const [x, y] = side === "out" ? [bezier.x1, bezier.y1] : [bezier.x2, bezier.y2];
  const t = a.t + (b.t - a.t) * x;
  if (kind === "value") return { t, y: num(a) + (num(b) - num(a)) * y };
  return { t, y: perSecond(a, b) * (side === "out" ? y / Math.max(x, MIN_REACH) : (1 - y) / Math.max(1 - x, MIN_REACH)) };
}

/** How fast a property moves at one of its keyframes: as it leaves it (the last one: as it arrives). */
export function speedAt(track: MographTrack, index: number): number {
  const [from, to] = index < track.keyframes.length - 1 ? [index, index + 1] : [index - 1, index];
  const [a, b] = [track.keyframes[from], track.keyframes[to]];
  return a && b ? perSecond(a, b) * slopeOf(b.ease, 0.002)(from === index ? 0 : 1) : 0;
}

/** Put a keyframe's handle somewhere else: the move it shapes gets a Bezier ease. */
export function dragHandle(spec: MographSpec, trackIndex: number, index: number, side: HandleSide, kind: GraphKind, to: GraphPoint): MographSpec {
  const move = spec.tracks[trackIndex] && moveOf(spec.tracks[trackIndex], index, side);
  if (!move) return spec;
  const { a, b, end } = move;
  const bezier = { ...move.bezier };
  const x = clamp((to.t - a.t) / (b.t - a.t), 0, 1);
  if (side === "out") {
    bezier.x1 = kind === "value" ? x : Math.max(x, MIN_REACH);
    bezier.y1 = kind === "value" ? (to.y - num(a)) / (num(b) - num(a)) : (to.y / perSecond(a, b)) * bezier.x1;
  } else {
    bezier.x2 = kind === "value" ? x : Math.min(x, 1 - MIN_REACH);
    bezier.y2 = kind === "value" ? (to.y - num(a)) / (num(b) - num(a)) : 1 - (to.y / perSecond(a, b)) * (1 - bezier.x2);
  }
  // (The range the spec allows.)
  return setKeyframeEase(spec, trackIndex, end, { type: "bezier", x1: round(bezier.x1), y1: round(clamp(bezier.y1, -3, 4)), x2: round(bezier.x2), y2: round(clamp(bezier.y2, -3, 4)) });
}

/** The smallest round number (1, 2 or 5 and zeros) that is at least `v`: what a pixel of a drag, or a line of the grid, is worth. */
export function niceStep(v: number): number {
  const ten = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((n) => n * ten).find((n) => n >= v * 0.999999)!;
}
