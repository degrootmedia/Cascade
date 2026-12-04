/**
 * The shared timeline core. A spec compiles to ONE paused Anime.js timeline
 * that drives plain state objects; `seek(ms)` puts every animated value where
 * it belongs at that instant. Renderers (2D DOM, three.js) never interpolate:
 * they read `state` and apply it. Nothing here touches the DOM, so the same
 * code runs in the stage page, in the editor and in tests.
 *
 * State keys: `<elementId>` for an element, `<elementId>::<part>` for a named
 * node inside an html element, `<elementId>@<n>` for unit n of a split text.
 * An element that is turned off has `off: 1` in its state.
 */
import { createTimeline } from "animejs";
import { clipAt, clipTiming } from "./clip.js";
import { easeFn } from "./easing.js";
import { ELEMENT_PROPS, offElements, splitUnits, staticValue, type MographSpec, type MographTrack, type PropValue } from "./spec.js";

export type TimelineState = Record<string, Record<string, PropValue>>;

export interface CompiledTimeline {
  durationMs: number;
  state: TimelineState;
  /** Move to an instant, clamped to the video's length. */
  seek(ms: number): void;
  /** Number of units per split text element (for the renderer to build spans). */
  units: Record<string, number>;
}

export const partKey = (id: string, part: string): string => `${id}::${part}`;
export const unitKey = (id: string, index: number): string => `${id}@${index}`;

function addTrack(tl: ReturnType<typeof createTimeline>, bag: Record<string, PropValue>, track: MographTrack, offsetMs: number): void {
  const kfs = track.keyframes;
  bag[track.property] = kfs[0].value;
  if (kfs.length < 2) return;
  const segments = kfs.slice(1).map((kf, i) => ({
    ...(i === 0 ? { from: kfs[0].value } : {}),
    to: kf.value,
    duration: kf.t - kfs[i].t,
    ease: easeFn(kf.ease),
  }));
  tl.add(bag, { [track.property]: segments }, kfs[0].t + offsetMs);
}

export function compileTimeline(spec: MographSpec): CompiledTimeline {
  const state: TimelineState = {};
  const units: Record<string, number> = {};
  for (const el of spec.elements) {
    const bag: Record<string, PropValue> = {};
    for (const prop of Object.keys(ELEMENT_PROPS[el.type] ?? {})) bag[prop] = staticValue(el, prop);
    state[el.id] = bag;
    if (el.type === "text" && el.split && el.split !== "none") units[el.id] = splitUnits(el.text ?? "", el.split).length;
  }
  const tl = createTimeline({ autoplay: false, defaults: { ease: "linear" } });
  for (const track of spec.tracks) {
    if (track.stagger !== undefined) {
      const n = units[track.target] ?? 0;
      for (let i = 0; i < n; i++) addTrack(tl, (state[unitKey(track.target, i)] ??= {}), track, i * track.stagger);
    } else if (track.part !== undefined) {
      addTrack(tl, (state[partKey(track.target, track.part)] ??= {}), track, 0);
    } else if (state[track.target]) {
      addTrack(tl, state[track.target], track, 0);
    }
  }
  const durationMs = spec.meta.durationMs;
  for (const id of offElements(spec)) state[id].off = 1;
  // Video clips and Lottie animations are on screen for a stretch of the video and show a moment of their own.
  const clips = spec.elements.filter((e) => e.type === "video" || e.type === "lottie");
  // A 3D model's own animation and a particle layer run on the video's clock.
  const models = spec.elements.filter((e) => e.type === "model" || e.type === "particles");
  for (const el of [...clips, ...models]) {
    const { speed, volume } = clipTiming(el);
    Object.assign(state[el.id], { speed, volume });
  }
  const compiled: CompiledTimeline = {
    durationMs,
    state,
    units,
    seek(ms) {
      const at = Math.max(0, Math.min(durationMs, ms));
      tl.seek(at);
      // A clip's state also says whether it is on screen and which moment of its file it shows.
      for (const el of clips) {
        const c = clipAt(el, at, durationMs);
        state[el.id].shown = c.shown ? 1 : 0;
        state[el.id].time = c.time;
      }
      for (const el of models) state[el.id].time = at;
    },
  };
  compiled.seek(0);
  return compiled;
}

/** A copy of every animated value at one instant (the live `state` is reused between seeks). */
export function snapshotAt(compiled: CompiledTimeline, ms: number): TimelineState {
  compiled.seek(ms);
  const out: TimelineState = {};
  for (const [k, bag] of Object.entries(compiled.state)) out[k] = { ...bag };
  return out;
}
