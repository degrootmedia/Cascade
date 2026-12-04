/**
 * Pure edits to a Mograph spec: what the timeline editor and the on-canvas
 * handles do. Every function returns a new spec and leaves its input alone,
 * and every result is still a valid spec (keyframes stay ordered, inside the
 * video, on the frame grid).
 */
import { easeFn } from "./easing.js";
import { ELEMENT_PROPS, PART_PROPS, UNIT_PROPS, splitUnits, staticValue, validateSpec, type EaseSpec, type Keyframe, type MographSpec, type MographTrack, type PropValue } from "./spec.js";

export const frameMs = (spec: MographSpec): number => 1000 / spec.meta.fps;

/** Nearest frame boundary, inside the video. */
export function snapToFrame(spec: MographSpec, ms: number): number {
  const f = frameMs(spec);
  const snapped = Math.round(ms / f) * f;
  return Math.round(Math.max(0, Math.min(spec.meta.durationMs, snapped)) * 1000) / 1000;
}

export function findTrack(spec: MographSpec, target: string, property: string, part?: string): number {
  return spec.tracks.findIndex((t) => t.target === target && t.property === property && (t.part ?? "") === (part ?? "") && t.stagger === undefined);
}

function withTrack(spec: MographSpec, index: number, fn: (t: MographTrack) => MographTrack | null): MographSpec {
  const next = fn(spec.tracks[index]);
  const tracks = next ? spec.tracks.map((t, i) => (i === index ? next : t)) : spec.tracks.filter((_, i) => i !== index);
  return { ...spec, tracks };
}

/** Value of one track at an instant (numbers interpolate; colors step at the keyframe). */
export function sampleTrack(track: MographTrack, ms: number): PropValue {
  const kfs = track.keyframes;
  if (ms <= kfs[0].t) return kfs[0].value;
  const last = kfs[kfs.length - 1];
  if (ms >= last.t) return last.value;
  const i = kfs.findIndex((k) => k.t > ms);
  const a = kfs[i - 1];
  const b = kfs[i];
  if (typeof a.value !== "number" || typeof b.value !== "number") return a.value;
  const p = easeFn(b.ease)((ms - a.t) / (b.t - a.t));
  return a.value + (b.value - a.value) * p;
}

/** Retime a keyframe. It cannot pass its neighbours (one frame apart at least) or leave the video. */
export function moveKeyframe(spec: MographSpec, trackIndex: number, kfIndex: number, toMs: number): MographSpec {
  const track = spec.tracks[trackIndex];
  if (!track?.keyframes[kfIndex]) return spec;
  const f = frameMs(spec);
  const prev = track.keyframes[kfIndex - 1];
  const next = track.keyframes[kfIndex + 1];
  const lo = prev ? prev.t + f : 0;
  // The last keyframe of a staggered track stops early enough for its last unit to finish.
  const hi = next ? next.t - f : trackEndLimit(spec, track);
  if (hi < lo) return spec;
  const t = Math.max(snapToFrame(spec, lo), Math.min(snapToFrame(spec, hi), snapToFrame(spec, toMs)));
  if (t === track.keyframes[kfIndex].t) return spec;
  return withTrack(spec, trackIndex, (tr) => ({ ...tr, keyframes: tr.keyframes.map((k, i) => (i === kfIndex ? { ...k, t } : k)) }));
}

export function setKeyframeEase(spec: MographSpec, trackIndex: number, kfIndex: number, ease: EaseSpec | undefined): MographSpec {
  if (!spec.tracks[trackIndex]?.keyframes[kfIndex]) return spec;
  return withTrack(spec, trackIndex, (tr) => ({
    ...tr,
    keyframes: tr.keyframes.map((k, i) => {
      if (i !== kfIndex) return k;
      const { ease: _old, ...rest } = k;
      return ease === undefined || ease === "linear" ? rest : { ...rest, ease };
    }),
  }));
}

export function setKeyframeValue(spec: MographSpec, trackIndex: number, kfIndex: number, value: PropValue): MographSpec {
  if (!spec.tracks[trackIndex]?.keyframes[kfIndex]) return spec;
  return withTrack(spec, trackIndex, (tr) => ({ ...tr, keyframes: tr.keyframes.map((k, i) => (i === kfIndex ? { ...k, value } : k)) }));
}

/** Add a keyframe at an instant (or replace the value of one already there). */
export function upsertKeyframe(spec: MographSpec, trackIndex: number, ms: number, value?: PropValue): MographSpec {
  const track = spec.tracks[trackIndex];
  if (!track) return spec;
  const t = snapToFrame(spec, ms);
  const v = value ?? sampleTrack(track, t);
  const at = track.keyframes.findIndex((k) => Math.abs(k.t - t) < 0.0005);
  if (at >= 0) return setKeyframeValue(spec, trackIndex, at, v);
  const keyframes: Keyframe[] = [...track.keyframes, { t, value: v }].sort((a, b) => a.t - b.t);
  return withTrack(spec, trackIndex, (tr) => ({ ...tr, keyframes }));
}

/** Delete a keyframe; a track left with none is removed and the property falls back to its static value. */
export function removeKeyframe(spec: MographSpec, trackIndex: number, kfIndex: number): MographSpec {
  if (!spec.tracks[trackIndex]?.keyframes[kfIndex]) return spec;
  return withTrack(spec, trackIndex, (tr) => {
    const keyframes = tr.keyframes.filter((_, i) => i !== kfIndex);
    return keyframes.length ? { ...tr, keyframes } : null;
  });
}

/** Set a static property on an element. */
export function setProp(spec: MographSpec, elementId: string, property: string, value: PropValue): MographSpec {
  return { ...spec, elements: spec.elements.map((e) => (e.id === elementId ? { ...e, props: { ...e.props, [property]: value } } : e)) };
}

/**
 * Change a property "now": keyframe it when a track already animates it,
 * otherwise change the static value. What dragging an element on the canvas does.
 */
export function setPropAt(spec: MographSpec, elementId: string, property: string, value: PropValue, ms: number): MographSpec {
  const i = findTrack(spec, elementId, property);
  return i >= 0 ? upsertKeyframe(spec, i, ms, value) : setProp(spec, elementId, property, value);
}

/**
 * Apply an editor change, but never to an invalid video: if the result would
 * not pass the validator (which the store would refuse anyway, throwing away
 * the undo history with it), the spec is returned unchanged with the reason.
 */
export function tryEdit(spec: MographSpec, fn: (spec: MographSpec) => MographSpec): { spec: MographSpec; error: string | null } {
  const next = fn(spec);
  if (next === spec) return { spec, error: null };
  const checked = validateSpec(next);
  return checked.ok ? { spec: next, error: null } : { spec, error: checked.errors[0] };
}

/** Whether the video shows a project file: as an image or video element, or as an image inside an html element's markup. */
export function usesAsset(spec: MographSpec, rel: string): boolean {
  return spec.elements.some((el) => el.src === rel || (typeof el.html === "string" && [...el.html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(["'])(assets\/[^"']+)\1/gi)].some((m) => m[2] === rel)));
}

/** The latest instant a track's last keyframe may sit at: the end of the video, less the spread of a stagger. */
export function trackEndLimit(spec: MographSpec, track: MographTrack): number {
  if (track.stagger === undefined) return spec.meta.durationMs;
  const el = spec.elements.find((e) => e.id === track.target);
  const units = splitUnits(el?.text ?? "", el?.split).length;
  return spec.meta.durationMs - Math.max(0, units - 1) * track.stagger;
}

/** What a property is at an instant: its track's value when it is animated, otherwise its static value. */
export function valueAt(spec: MographSpec, elementId: string, property: string, ms: number): PropValue {
  const i = findTrack(spec, elementId, property);
  if (i >= 0) return sampleTrack(spec.tracks[i], ms);
  const el = spec.elements.find((e) => e.id === elementId);
  return el ? staticValue(el, property) : 0;
}

/** Start animating a property: a new track with one keyframe at an instant, holding the current value. */
export function addTrack(spec: MographSpec, elementId: string, property: string, ms: number): MographSpec {
  const el = spec.elements.find((e) => e.id === elementId);
  if (!el || !ELEMENT_PROPS[el.type]?.[property] || findTrack(spec, elementId, property) >= 0) return spec;
  return { ...spec, tracks: [...spec.tracks, { target: elementId, property, keyframes: [{ t: snapToFrame(spec, ms), value: staticValue(el, property) }] }] };
}

export function removeTrack(spec: MographSpec, trackIndex: number): MographSpec {
  return spec.tracks[trackIndex] ? { ...spec, tracks: spec.tracks.filter((_, i) => i !== trackIndex) } : spec;
}

/** Change the video's length. Keyframes past the new end are pulled in to it, keeping their order. */
export function setDuration(spec: MographSpec, durationMs: number): MographSpec {
  const f = frameMs(spec);
  const frames = Math.max(1, Math.round(durationMs / f));
  const next = { ...spec, meta: { ...spec.meta, durationMs: Math.round(frames * f * 1000) / 1000 } };
  const tracks = spec.tracks.map((tr) => {
    // Where this track must end: the new end, or earlier when its units are staggered.
    const end = Math.max(0, snapDown(spec, trackEndLimit(next, tr)));
    if (tr.keyframes[tr.keyframes.length - 1].t <= end) return tr;
    const keyframes = tr.keyframes.filter((k, i) => k.t <= end || i === 0 || tr.keyframes[i - 1].t < end);
    const lastIn = keyframes[keyframes.length - 1];
    if (lastIn.t > end) keyframes[keyframes.length - 1] = { ...lastIn, t: end };
    const dedup = keyframes.filter((k, i) => i === 0 || k.t > keyframes[i - 1].t);
    return { ...tr, keyframes: dedup };
  });
  // A narration cue past the new end is spoken from the end; its words are kept.
  const narration = spec.narration?.map((cue) => (cue.t > next.meta.durationMs ? { ...cue, t: next.meta.durationMs } : cue));
  // A video clip that started past the new end starts on the last frame instead.
  const lastFrame = Math.round((frames - 1) * f * 1000) / 1000;
  const elements = spec.elements.map((e) => (e.type === "video" && (e.start ?? 0) > lastFrame ? { ...e, start: lastFrame } : e));
  return { ...next, elements, tracks, ...(narration ? { narration } : {}) };
}

/** The frame at or before an instant. */
function snapDown(spec: MographSpec, ms: number): number {
  const f = frameMs(spec);
  return Math.round(Math.floor(ms / f + 1e-6) * f * 1000) / 1000;
}

/** Properties that can still get a track on an element (not animated yet). */
export function freeProperties(spec: MographSpec, elementId: string): string[] {
  const el = spec.elements.find((e) => e.id === elementId);
  if (!el) return [];
  return Object.keys(ELEMENT_PROPS[el.type] ?? {}).filter((p) => findTrack(spec, elementId, p) < 0);
}

/** Label for a track row. */
export function trackLabel(track: MographTrack): string {
  const where = track.part ? `${track.target} › ${track.part}` : track.target;
  return `${where} · ${track.property}${track.stagger !== undefined ? " (stagger)" : ""}`;
}

export const propKindOf = (spec: MographSpec, track: MographTrack): "number" | "color" => {
  const el = spec.elements.find((e) => e.id === track.target);
  const cat = track.part !== undefined ? PART_PROPS : track.stagger !== undefined ? UNIT_PROPS : el ? ELEMENT_PROPS[el.type] : {};
  return cat[track.property] ?? "number";
};
