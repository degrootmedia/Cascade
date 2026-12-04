/**
 * Edits to whole objects of a video: putting a project file in, taking objects
 * out, turning them off, and filing them in folders of the timeline. Pure, like
 * the edits in ops.ts.
 */
import { addClip, fitted } from "./clip.js";
import { resolveGsap, tweenTargets, type GsapBlock, type GsapMotionPath, type GsapTween } from "./gsap-block.js";
import { LIBRARY, LOTTIE_PREFIX, PARTICLE_PRESETS } from "./library.js";
import { frameMs, snapToFrame } from "./ops.js";
import { is3dElement, LIMITS, MOGRAPH_SPEC_VERSION, type MographElement, type MographSpec } from "./spec.js";
import type { MographAsset } from "./types.js";

/** A free element id made from a file name. */
export function newElementId(spec: MographSpec, name: string): string {
  const stem = name.replace(/\.[A-Za-z0-9]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40) || "item";
  const taken = new Set(spec.elements.map((e) => e.id));
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = `${stem}-${n}`;
  return id;
}

/** Put a project file in the video, in front and in the middle. A video clip starts at `atMs`; anything else is there from the start. */
export function addAsset(spec: MographSpec, id: string, asset: MographAsset, atMs: number): MographSpec {
  if (asset.kind === "video") return addClip(spec, id, asset, atMs);
  if (asset.kind === "image") {
    // A vector drawing is as sharp at any size; a photo is not enlarged.
    const grow = /\.svg$/i.test(asset.rel) ? Infinity : 1;
    return { ...spec, elements: [...spec.elements, { id, type: "image", name: asset.name, src: asset.rel, props: fitted(spec, asset, grow) }] };
  }
  if (asset.kind === "lottie") {
    // Starts at the playhead and runs once; never larger than its own size, never larger than the frame.
    const run = asset.durationMs ?? 1000;
    const start = Math.max(0, Math.min(snapToFrame(spec, atMs), spec.meta.durationMs - frameMs(spec)));
    const length = Math.max(frameMs(spec), Math.min(run, spec.meta.durationMs - start));
    return { ...spec, elements: [...spec.elements, { id, type: "lottie", name: asset.name, src: asset.rel, start, length, props: fitted(spec, asset, 1) }] };
  }
  if (asset.kind !== "model") return spec;
  // A 3D object needs a camera to be seen by; the first one brings it.
  const camera: MographElement[] = spec.elements.some((e) => e.type === "camera") ? [] : [{ id: newElementId(spec, "camera"), type: "camera" }];
  return { ...spec, elements: [...spec.elements, ...camera, { id, type: "model", name: asset.name, src: asset.rel }] };
}

/**
 * Put something built in into the video: a starter Lottie animation (in the
 * middle of the frame, from `atMs`) or a particle preset (over the whole frame).
 */
export function addBuiltIn(spec: MographSpec, id: string, kind: "lottie" | "particles", name: string, atMs: number): MographSpec {
  if (kind === "particles") return PARTICLE_PRESETS.includes(name) ? { ...spec, elements: [...spec.elements, { id, type: "particles", name, preset: name }] } : spec;
  const starter = LIBRARY.lottie.find((e) => e.id === name);
  if (!starter) return spec;
  const [w, h] = starter.size ?? [200, 200];
  const start = Math.max(0, Math.min(snapToFrame(spec, atMs), spec.meta.durationMs - frameMs(spec)));
  const el: MographElement = {
    id,
    type: "lottie",
    name,
    src: `${LOTTIE_PREFIX}${name}`,
    start,
    // One that repeats runs to the end of the video; one that draws on stays drawn (no `length`: to the end).
    ...(starter.loops ? { loop: true } : {}),
    props: { x: Math.round((spec.meta.width - w) / 2), y: Math.round((spec.meta.height - h) / 2), width: w, height: h },
  };
  return { ...spec, elements: [...spec.elements, el] };
}

/** Change fields of one Lottie animation or particle layer (speed, loop, tint, preset, density, ...). A field set to undefined is removed. */
export function setLayerFields(spec: MographSpec, id: string, patch: Partial<Pick<MographElement, "speed" | "loop" | "tint" | "preset" | "density" | "direction" | "seed" | "colors">>): MographSpec {
  return patchElements(spec, [id], (el) => {
    if (el.type !== "lottie" && el.type !== "particles") return el;
    const next: MographElement = { ...el, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as unknown as Record<string, unknown>)[k];
    return next;
  });
}

/** An element with everything inside it, at any depth. */
function withContents(spec: MographSpec, ids: string[]): Set<string> {
  const out = new Set(ids);
  for (let size = -1; size !== out.size; ) {
    size = out.size;
    for (const el of spec.elements) if (el.parent && out.has(el.parent)) out.add(el.id);
  }
  return out;
}

/** Take objects (with what is inside them, and everything animating them) out of the video. Their files stay in the project. */
export function removeElements(spec: MographSpec, ids: string[]): MographSpec {
  const gone = withContents(spec, ids);
  const elements = spec.elements.filter((e) => !gone.has(e.id));
  if (elements.length === spec.elements.length) return spec;
  const kind = spec.kind === "3d" && !elements.some(is3dElement) ? "2d" : spec.kind;
  const { gsap: sequence, post, ...rest } = spec;
  const gsap = sequence && withoutTargets(sequence, spec.elements, gone);
  // Post-processing is done to the picture of the 3D scene: with the last mesh or model gone there is none.
  const keepPost = post && elements.some((e) => e.type === "mesh" || e.type === "model");
  return { ...rest, kind, elements, tracks: spec.tracks.filter((t) => !gone.has(t.target)), ...(gsap ? { gsap } : {}), ...(keepPost ? { post } : {}) };
}

/**
 * A gsap block without the elements that are gone: a tween loses those
 * targets, and goes when none is left or when the line it rides is gone.
 * Every tween that stays keeps the instant it had: "after the one before"
 * would otherwise mean after a different tween.
 */
function withoutTargets(block: GsapBlock, elements: MographElement[], gone: ReadonlySet<string>): GsapBlock | undefined {
  const uses = (tw: GsapTween): boolean => tweenTargets(tw).some((id) => gone.has(id)) || gone.has((tw.to?.motionPath as GsapMotionPath | undefined)?.path ?? "");
  if (!block.tweens.some(uses)) return block;
  const { timings } = resolveGsap(block, new Map(elements.map((e) => [e.id, e])));
  const tweens = block.tweens.flatMap((tw, i): GsapTween[] => {
    const ids = tweenTargets(tw).filter((id) => !gone.has(id));
    if (ids.length === 0 || gone.has((tw.to?.motionPath as GsapMotionPath | undefined)?.path ?? "")) return [];
    const { stagger, ...kept } = tw;
    const spreads = stagger !== undefined && (ids.length > 1 || !!tw.split || !!tw.flip);
    return [{ ...kept, target: Array.isArray(tw.target) ? ids : ids[0], ...(spreads ? { stagger } : {}), position: timings[i].start }];
  });
  return tweens.length ? { ...block, tweens } : undefined;
}

function patchElements(spec: MographSpec, ids: string[], fn: (el: MographElement) => MographElement): MographSpec {
  return { ...spec, elements: spec.elements.map((e) => (ids.includes(e.id) ? fn(e) : e)) };
}

/** Turn objects on or off. */
export const setHidden = (spec: MographSpec, ids: string[], off: boolean): MographSpec => patchElements(spec, ids, ({ hidden: _was, ...el }) => (off ? { ...el, hidden: true } : el));

/** Which of a 3D model's own animations plays, and how fast. */
export const setAnimation = (spec: MographSpec, id: string, patch: { animation?: string; speed?: number }): MographSpec => patchElements(spec, [id], (el) => ({ ...el, ...patch }));

/** File objects in a folder of the timeline (null: in none). */
export const setFolder = (spec: MographSpec, ids: string[], folder: string | null): MographSpec => patchElements(spec, ids, ({ folder: _was, ...el }) => (folder?.trim() ? { ...el, folder: folder.trim() } : el));

/**
 * When the assistant rewrites the whole video, an object it keeps stays in the
 * folder it was in, and turned off if it was, unless the rewrite says otherwise.
 */
export function keepFiling(current: MographSpec, next: unknown): unknown {
  const elements = (next as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return next;
  const was = new Map(current.elements.map((e) => [e.id, e]));
  const kept = elements.map((el: unknown) => {
    const old = el && typeof el === "object" ? was.get((el as MographElement).id) : undefined;
    return old ? { ...(old.folder ? { folder: old.folder } : {}), ...(old.hidden ? { hidden: true } : {}), ...(el as object) } : el;
  });
  return { ...(next as object), elements: kept };
}

/** A still with one asset in it, for looking at: a drawing at its own proportions, a 3D model from the front. */
export function assetPortrait(asset: MographAsset): MographSpec {
  const [w, h] = [asset.width || 1024, asset.height || 768];
  // Large enough to read, small enough to send to a model.
  const scale = Math.min(1568 / Math.max(w, h), Math.max(1, 768 / Math.max(w, h)));
  const even = (n: number): number => Math.max(16, Math.round((n * scale) / 2) * 2);
  const blank: MographSpec = {
    version: MOGRAPH_SPEC_VERSION,
    kind: "2d",
    approach: { id: "explainer", reason: "A still of one project file." },
    // Mid grey: black and white drawings both show on it.
    // (Long enough for a Lottie animation to be looked at anywhere along its run.)
    meta: { title: asset.name, width: even(w), height: even(h), fps: 30, durationMs: Math.min(LIMITS.maxDurationMs, Math.max(1000, asset.kind === "lottie" ? (asset.durationMs ?? 0) : 0)), background: "#7d8590" },
    elements: [],
    tracks: [],
  };
  const placed = addAsset(blank, "asset", asset, 0);
  // A Lottie animation fills the picture, as a drawing does.
  const still = asset.kind === "lottie" ? { ...placed, elements: placed.elements.map((e) => (e.type === "lottie" ? { ...e, props: fitted(blank, asset, Infinity) } : e)) } : placed;
  // Close enough for a model to fill the picture.
  return { ...still, elements: still.elements.map((e) => (e.type === "camera" ? { ...e, props: { z: 3.6 } } : e)) };
}
