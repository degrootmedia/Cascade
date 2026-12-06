/**
 * Pure edits to a Mograph spec: what the timeline editor and the on-canvas
 * handles do. Every function returns a new spec and leaves its input alone,
 * and every result is still a valid spec (keyframes stay ordered, inside the
 * video, on the frame grid).
 */
import { easeFn } from "./easing.js";
import { ELEMENT_PROPS, PART_PROPS, UNIT_PROPS, is3dElement, splitUnits, staticValue, validateSpec, type EaseSpec, type Keyframe, type MographSpec, type MographTrack, type PropValue, type Trim } from "./spec.js";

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

const withTrack = (spec: MographSpec, index: number, fn: (t: MographTrack) => MographTrack): MographSpec => ({ ...spec, tracks: spec.tracks.map((t, i) => (i === index ? fn(t) : t)) });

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

/** A keyframe by its place in the spec. */
export interface KeyframeRef {
  track: number;
  index: number;
}

const keyframeAt = (spec: MographSpec, ref: KeyframeRef): Keyframe | undefined => spec.tracks[ref.track]?.keyframes[ref.index];
export const sameKeyframe = (a: KeyframeRef, b: KeyframeRef): boolean => a.track === b.track && a.index === b.index;

/**
 * Retime keyframes together: `lead` (one of them) goes to `toMs` and the others
 * keep their distance from it. None of them can pass a keyframe that stays
 * behind (one frame apart at least) or leave the video, so the first one to
 * reach its limit stops them all.
 */
export function moveKeyframes(spec: MographSpec, refs: KeyframeRef[], lead: KeyframeRef, toMs: number): MographSpec {
  const from = keyframeAt(spec, lead);
  if (!from) return spec;
  const f = frameMs(spec);
  const moving = new Map<number, Set<number>>();
  for (const r of refs) if (keyframeAt(spec, r)) (moving.get(r.track) ?? moving.set(r.track, new Set()).get(r.track)!).add(r.index);
  let back = -Infinity;
  let ahead = Infinity;
  for (const [ti, picked] of moving) {
    const kfs = spec.tracks[ti].keyframes;
    for (const i of picked) {
      if (i === 0) back = Math.max(back, -kfs[i].t);
      else if (!picked.has(i - 1)) back = Math.max(back, kfs[i - 1].t + f - kfs[i].t);
      // The last keyframe of a staggered track stops early enough for its last unit to finish.
      if (i === kfs.length - 1) ahead = Math.min(ahead, trackEndLimit(spec, spec.tracks[ti]) - kfs[i].t);
      else if (!picked.has(i + 1)) ahead = Math.min(ahead, kfs[i + 1].t - f - kfs[i].t);
    }
  }
  if (moving.size === 0 || ahead < back) return spec;
  const by = Math.max(snapToFrame(spec, from.t + back), Math.min(snapToFrame(spec, from.t + ahead), snapToFrame(spec, toMs))) - from.t;
  if (by === 0) return spec;
  const tracks = spec.tracks.map((tr, ti) => {
    const picked = moving.get(ti);
    if (!picked) return tr;
    const end = trackEndLimit(spec, tr);
    return { ...tr, keyframes: tr.keyframes.map((k, i) => (picked.has(i) ? { ...k, t: Math.round(Math.max(0, Math.min(end, k.t + by)) * 1000) / 1000 } : k)) };
  });
  // Snapping the lead to a frame can cost another keyframe up to half a frame of its room.
  const ordered = [...moving.keys()].every((ti) => tracks[ti].keyframes.every((k, i, all) => i === 0 || k.t > all[i - 1].t));
  return ordered ? { ...spec, tracks } : spec;
}

/** Retime one keyframe. */
export const moveKeyframe = (spec: MographSpec, trackIndex: number, kfIndex: number, toMs: number): MographSpec => {
  const ref = { track: trackIndex, index: kfIndex };
  return moveKeyframes(spec, [ref], ref, toMs);
};

/** The same keyframes after the video changed (keyframes were added, removed or retimed). Ones that are gone are left out. */
export function followKeyframes(before: MographSpec, after: MographSpec, refs: KeyframeRef[]): KeyframeRef[] {
  return refs.flatMap((r) => {
    const track = before.tracks[r.track];
    const kf = track?.keyframes[r.index];
    if (!kf) return [];
    const ti = after.tracks.findIndex((t) => t.target === track.target && t.property === track.property && t.part === track.part && (t.stagger === undefined) === (track.stagger === undefined));
    const now = after.tracks[ti]?.keyframes;
    if (!now) return [];
    const index = now.length === track.keyframes.length ? r.index : now.findIndex((k) => k === kf || Math.abs(k.t - kf.t) < 0.001);
    return index >= 0 ? [{ track: ti, index }] : [];
  });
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

/** Properties that are a part of something: less than none and more than all of it mean nothing. */
const PARTS = ["opacity", "draw", "press", "dim", "metalness", "roughness"];

/** What one pixel of a sideways drag adds to a property's number. */
export function valueStep(spec: MographSpec, track: MographTrack): number {
  const el = spec.elements.find((e) => e.id === track.target);
  return PARTS.includes(track.property) || /^scale/.test(track.property) || (!!el && is3dElement(el) && !/^rot|^fov/.test(track.property)) ? 0.01 : 1;
}

/**
 * Give a keyframe another value and change the ones selected with it by the same percentage. (Only those of the same
 * property of the same object.) Zero has no percentage: when either keyframe began at 0, the same amount is added
 * instead. `from` is the video as the drag found it: a drag is always worked out from there, so it cannot add up.
 */
export function changeValues(spec: MographSpec, refs: KeyframeRef[], lead: KeyframeRef, value: number, from: MographSpec = spec): MographSpec {
  const was = keyframeAt(from, lead)?.value;
  const track = spec.tracks[lead.track];
  if (typeof was !== "number" || !track) return spec;
  const inRange = (v: number): number => (PARTS.includes(track.property) ? Math.max(0, Math.min(1, v)) : v);
  const to = inRange(value);
  const keyframes = track.keyframes.map((k, index) => {
    const old = from.tracks[lead.track].keyframes[index]?.value;
    const isLead = index === lead.index;
    if (typeof old !== "number" || !(isLead || refs.some((r) => r.track === lead.track && r.index === index))) return k;
    const v = isLead ? to : to === was ? old : inRange(Math.round((old === 0 || was === 0 ? old + to - was : (old * to) / was) * 10_000) / 10_000);
    return v === k.value ? k : { ...k, value: v };
  });
  return keyframes.every((k, i) => k === track.keyframes[i]) ? spec : withTrack(spec, lead.track, (tr) => ({ ...tr, keyframes }));
}

/** After a drag in the preview changed keyframes at the playhead: the same change for those selected together with them. */
export function changeSelected(from: MographSpec, next: MographSpec, refs: KeyframeRef[], ms: number): MographSpec {
  const t = snapToFrame(from, ms);
  return refs.reduce((s, lead) => {
    const value = keyframeAt(s, lead)?.value;
    const there = Math.abs((keyframeAt(from, lead)?.t ?? Infinity) - t) < 0.0005;
    return there && typeof value === "number" ? changeValues(s, refs, lead, value, from) : s;
  }, next);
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

/** Delete keyframes; a track left with none is removed and the property falls back to its static value. */
export function removeKeyframes(spec: MographSpec, refs: KeyframeRef[]): MographSpec {
  if (!refs.some((r) => keyframeAt(spec, r))) return spec;
  const tracks = spec.tracks.map((tr, track) => ({ ...tr, keyframes: tr.keyframes.filter((_, index) => !refs.some((r) => sameKeyframe(r, { track, index }))) }));
  return { ...spec, tracks: tracks.filter((tr) => tr.keyframes.length) };
}

export const removeKeyframe = (spec: MographSpec, trackIndex: number, kfIndex: number): MographSpec => removeKeyframes(spec, [{ track: trackIndex, index: kfIndex }]);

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
  // What started past the new end starts on the last frame instead.
  const lastFrame = Math.round((frames - 1) * f * 1000) / 1000;
  const inside = <T extends Trim>(x: T): T => ((x.in ?? 0) > lastFrame ? { ...x, in: lastFrame } : x);
  const elements = spec.elements.map((e) => ((e.type === "video" || e.type === "lottie") && (e.start ?? 0) > lastFrame ? { ...e, start: lastFrame } : inside(e)));
  const folders = spec.folders && Object.fromEntries(Object.entries(spec.folders).map(([name, folder]) => [name, inside(folder)]));
  return { ...next, elements, tracks, ...(folders ? { folders } : {}), ...(narration ? { narration } : {}) };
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
