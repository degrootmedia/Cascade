/**
 * Video clips on the timeline: which moment of a clip shows at which moment of
 * the video, and the edits the timeline bar makes (move, trim, speed, sound).
 *
 * A clip is shown from `start` for `length` ms. `trim` is how far into the file
 * it begins and `speed` how fast it runs. Past the end of the file its last
 * frame holds. Pure: the preview, the recorder, the review check and the sound
 * mix all read these numbers, so they cannot disagree.
 */
import { frameMs, setDuration, snapToFrame } from "./ops.js";
import { LIMITS, type MographElement, type MographSpec } from "./spec.js";
import type { MographAsset } from "./types.js";

export interface ClipTiming {
  start: number;
  length: number;
  trim: number;
  speed: number;
  volume: number;
}

export const CLIP_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4];

const round = (ms: number): number => Math.round(ms * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const clipTiming = (el: MographElement): ClipTiming => ({ start: el.start ?? 0, length: el.length ?? 0, trim: el.trim ?? 0, speed: el.speed ?? 1, volume: el.volume ?? 0 });

/** Keyframe times are rounded to a thousandth of a ms, frame times are not: half a ms keeps a clip from starting one frame late. */
const SLACK_MS = 0.5;

/** Whether a clip is on screen at an instant of the video, and the moment of the file it shows (it waits on its first frame and holds its last). */
export function clipAt(el: MographElement, ms: number, durationMs: number): { shown: boolean; time: number } {
  const { start, length, trim, speed } = clipTiming(el);
  const end = start + length;
  // A clip that runs to the end of the video still shows with the playhead parked on that end.
  const shown = ms >= start - SLACK_MS && (ms < end - SLACK_MS || end >= durationMs - SLACK_MS);
  return { shown, time: round(trim + clamp(ms - start, 0, length) * speed) };
}

const patch = (spec: MographSpec, id: string, next: Partial<MographElement>): MographSpec => ({ ...spec, elements: spec.elements.map((e) => (e.id === id ? { ...e, ...next } : e)) });
const find = (spec: MographSpec, id: string): MographElement | undefined => spec.elements.find((e) => e.id === id && e.type === "video");

/** Slide a clip along the timeline. It may hang over the end of the video (that part is not shown), but it always starts inside it. */
export function moveClip(spec: MographSpec, id: string, toMs: number): MographSpec {
  const el = find(spec, id);
  if (!el) return spec;
  const start = snapToFrame(spec, clamp(toMs, 0, spec.meta.durationMs - frameMs(spec)));
  return start === clipTiming(el).start ? spec : patch(spec, id, { start });
}

/**
 * Drag one edge of a clip. The picture under the rest of the clip stays where
 * it is, so the left edge moves `trim` along with `start`. An edge stops where
 * the file has no more picture (`fileMs`, when known).
 */
export function trimClip(spec: MographSpec, id: string, edge: "start" | "end", toMs: number, fileMs?: number): MographSpec {
  const el = find(spec, id);
  if (!el) return spec;
  const { start, length, trim, speed } = clipTiming(el);
  const end = start + length;
  const f = frameMs(spec);
  if (edge === "start") {
    const at = clamp(snapToFrame(spec, toMs), Math.max(0, start - trim / speed), end - f);
    if (Math.abs(at - start) < 0.001) return spec;
    return patch(spec, id, { start: round(at), trim: round(Math.max(0, trim + (at - start) * speed)), length: round(end - at) });
  }
  const last = fileMs === undefined ? LIMITS.maxDurationMs : start + (fileMs - trim) / speed;
  const at = clamp(snapToFrame(spec, toMs), start + f, Math.max(start + f, last));
  return Math.abs(at - end) < 0.001 ? spec : patch(spec, id, { length: round(at - start) });
}

/** Change how fast a clip runs. It keeps showing the same stretch of the file, so it gets shorter or longer. */
export function setClipSpeed(spec: MographSpec, id: string, speed: number): MographSpec {
  const el = find(spec, id);
  if (!el) return spec;
  const now = clipTiming(el);
  if (now.speed === speed) return spec;
  const length = clamp((now.length * now.speed) / speed, frameMs(spec), LIMITS.maxDurationMs);
  return patch(spec, id, { speed, length: round(length) });
}

export function setClipVolume(spec: MographSpec, id: string, volume: number): MographSpec {
  return find(spec, id) ? patch(spec, id, { volume: clamp(Math.round(volume * 100) / 100, 0, 1) }) : spec;
}

/** Take a clip (and anything animating it) out of the video. The file stays in the project. */
export function removeClip(spec: MographSpec, id: string): MographSpec {
  return find(spec, id) ? { ...spec, elements: spec.elements.filter((e) => e.id !== id), tracks: spec.tracks.filter((t) => t.target !== id) } : spec;
}

/** A free element id made from a file name. */
export function newClipId(spec: MographSpec, name: string): string {
  const stem = name.replace(/\.[A-Za-z0-9]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40) || "clip";
  const taken = new Set(spec.elements.map((e) => e.id));
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = `${stem}-${n}`;
  return id;
}

/**
 * Put a clip in the video at an instant: in front, whole, centred. The video
 * grows when the clip would run past its end (up to the longest video allowed).
 */
export function addClip(spec: MographSpec, id: string, asset: MographAsset, atMs: number): MographSpec {
  const { width: W, height: H } = spec.meta;
  const start = Math.min(snapToFrame(spec, atMs), LIMITS.maxDurationMs - frameMs(spec));
  const length = round(Math.min(asset.durationMs ?? spec.meta.durationMs, LIMITS.maxDurationMs - start));
  const w = asset.width || W;
  const h = asset.height || H;
  const fit = Math.min(W / w, H / h);
  const width = Math.round(w * fit);
  const height = Math.round(h * fit);
  const el: MographElement = {
    id,
    type: "video",
    name: asset.name,
    src: asset.rel,
    start,
    length,
    ...(asset.hasAudio ? { volume: 1 } : {}),
    props: { x: Math.round((W - width) / 2), y: Math.round((H - height) / 2), width, height },
  };
  const end = start + length;
  const frames = Math.ceil(end / frameMs(spec) - 1e-6);
  const longer = end > spec.meta.durationMs + SLACK_MS ? setDuration(spec, Math.min(LIMITS.maxDurationMs, frames * frameMs(spec))) : spec;
  return { ...longer, elements: [...longer.elements, el] };
}
