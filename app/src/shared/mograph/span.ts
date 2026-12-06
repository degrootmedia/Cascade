/**
 * When each object is on screen: the blocks of the timeline. An object is there
 * for the whole video unless `in` and `out` say otherwise (a video clip or a
 * Lottie animation has `start` and `length` instead, see clip.ts). What is inside
 * another object, or in a folder, is only there while that is too. Keyframes
 * outside the block do nothing until the block reaches them again.
 */
import { clipTiming, isClip } from "./clip.js";
import { own, type MographElement, type MographSpec, type Trim } from "./spec.js";

export interface Span {
  from: number;
  to: number;
}

/** The block of an object or a folder: its own times, whatever it is in. */
export function blockOf(what: MographElement | Trim | undefined, durationMs: number): Span {
  if (what && "type" in what && isClip(what)) {
    const { start, length } = clipTiming(what, durationMs);
    return { from: start, to: Math.min(start + length, durationMs) };
  }
  return { from: what?.in ?? 0, to: Math.min(what?.out ?? durationMs, durationMs) };
}

/** When each object is really on screen: where its own block, the blocks of what it is inside and that of its folder overlap. */
export function liveSpans(spec: MographSpec): Map<string, Span> {
  const { durationMs } = spec.meta;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const out = new Map<string, Span>();
  for (const el of spec.elements) {
    let { from, to } = blockOf(el, durationMs);
    const limit = (by: Span): void => {
      from = Math.min(Math.max(from, by.from), to);
      to = Math.max(from, Math.min(to, by.to));
    };
    let outermost = el;
    while (outermost.parent && byId.has(outermost.parent)) {
      outermost = byId.get(outermost.parent)!;
      limit(blockOf(outermost, durationMs));
    }
    // The view itself is never out of the picture.
    if (el.type !== "camera") limit(blockOf(own(spec.folders ?? {}, outermost.folder), durationMs));
    out.set(el.id, { from, to });
  }
  return out;
}
