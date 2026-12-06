/**
 * Edits to whole objects of a video: putting a project file in, taking objects
 * out, turning them off, and filing them in folders of the timeline. Pure, like
 * the edits in ops.ts.
 */
import { addClip, fitted } from "./clip.js";
import { resolveGsap, tweenTargets, type GsapBlock, type GsapMotionPath, type GsapTween } from "./gsap-block.js";
import { LIBRARY, LOTTIE_PREFIX, PARTICLE_PRESETS } from "./library.js";
import { frameMs, snapToFrame } from "./ops.js";
import { ancestorsOf, keepInPlace, parentProblem, type Keep, type KeepNotes } from "./parenting.js";
import { listedFolder } from "./rows.js";
import { blockOf } from "./span.js";
import { is3dElement, LIMITS, MOGRAPH_SPEC_VERSION, own, type ColorTag, type MographElement, type MographSpec, type MographTrack, type PropValue, type Trim } from "./spec.js";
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

/**
 * Where the children of objects about to be removed go: to the nearest of their parents that stays, or to the top
 * level (null). Children of a removed parent are never removed with it.
 */
export function orphanMoves(spec: MographSpec, ids: string[]): Array<{ id: string; to: string | null }> {
  const gone = new Set(ids);
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const up = (id: string): string | null => {
    let p = byId.get(id)?.parent;
    while (p !== undefined && gone.has(p)) p = byId.get(p)?.parent;
    return p ?? null;
  };
  return spec.elements.filter((e) => !gone.has(e.id) && e.parent !== undefined && gone.has(e.parent)).map((e) => ({ id: e.id, to: up(e.id) }));
}

/**
 * Every object, back to front as drawn. Children are drawn inside their parent, so this is each object followed by
 * what is inside it, which differs from the order of `elements` when a parent's contents are not all next to it.
 */
function drawingOrder(spec: MographSpec): string[] {
  const out: string[] = [];
  const walk = (parent: string | undefined): void => {
    for (const e of spec.elements) {
      if (e.parent !== parent) continue;
      out.push(e.id);
      walk(e.id);
    }
  };
  walk(undefined);
  return out;
}

/**
 * Take objects, and everything animating them, out of the video. What was inside them stays: it moves to their
 * parent (orphanMoves), kept where it is on screen when `keep` says how (the stage's frames, see parenting.ts);
 * `noted` hears what could not be kept exactly, for each. Their files stay in the project.
 */
export function removeElements(spec: MographSpec, ids: string[], keep?: ReadonlyMap<string, Keep | null>, noted?: (id: string, notes: KeepNotes) => void): MographSpec {
  const gone = new Set(ids.filter((id) => spec.elements.some((e) => e.id === id)));
  if (!gone.size) return spec;
  let moved = spec;
  // Front first, as drawn: each lands just in front of the parent it leaves, so the ones behind it end up behind it again.
  const order = drawingOrder(spec);
  const moves = orphanMoves(spec, [...gone]).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  for (const { id, to } of moves.reverse()) {
    const r = setParent(moved, id, to, { keep: keep?.get(id) ?? null });
    moved = r.spec;
    if (r.notes) noted?.(id, r.notes);
  }
  const elements = moved.elements.filter((e) => !gone.has(e.id));
  const kind = moved.kind === "3d" && !elements.some(is3dElement) ? "2d" : moved.kind;
  const { gsap: sequence, post, ...rest } = moved;
  const gsap = sequence && withoutTargets(sequence, moved.elements, gone);
  // Post-processing is done to the picture of the 3D scene: with the last mesh or model gone there is none.
  const keepPost = post && elements.some((e) => e.type === "mesh" || e.type === "model");
  return withFolders({ ...rest, kind, elements, tracks: moved.tracks.filter((t) => !gone.has(t.target)), ...(gsap ? { gsap } : {}), ...(keepPost ? { post } : {}) }, spec.folders);
}

/** Where a re-parented object lands in the drawing order, and the folder it takes at the top level. */
export interface ParentSlot {
  at: { frontOf: string } | { behind: string };
  /** At the top level: the folder of the run it lands in (none: in no folder). */
  folder?: string | null;
}

/**
 * Give an object another parent (null: the top level), with everything inside it. It is drawn as its new parent's
 * frontmost child, or, going out to a level, just in front of the parent it was in at that level (or at `slot`).
 * Inside a parent it is in no folder; at the top level it takes the folder it was listed in. With `keep` (the
 * stage's frames) its values are turned into the new parent's space so it does not move on screen.
 */
export function setParent(spec: MographSpec, id: string, parent: string | null, opts: { keep?: Keep | null; slot?: ParentSlot } = {}): { spec: MographSpec; error: string | null; notes: KeepNotes | null } {
  const el = spec.elements.find((e) => e.id === id);
  if (!el) return { spec, error: "That object is no longer in the video.", notes: null };
  const error = parentProblem(spec, id, parent);
  if (error) return { spec, error, notes: null };
  if ((el.parent ?? null) === parent && !opts.slot) return { spec, error: null, notes: null };
  let next = spec;
  let notes: KeepNotes | null = null;
  if ((el.parent ?? null) !== parent && opts.keep) ({ spec: next, notes } = keepInPlace(next, id, opts.keep));
  const folder = parent !== null ? undefined : opts.slot ? (opts.slot.folder ?? undefined) : listedFolder(spec, id);
  next = patchElements(next, [id], ({ parent: _p, folder: _f, ...rest }) => ({ ...rest, ...(parent !== null ? { parent } : {}), ...(folder ? { folder } : {}) }));
  const at = opts.slot?.at ?? placeFor(spec, id, parent);
  if (at) next = moveLayers(next, [id], at);
  return { spec: withFolders(next, spec.folders), error: null, notes };
}

/** Frontmost among a new parent's children; or, going out to a level, just in front of the parent it was in there. */
function placeFor(spec: MographSpec, id: string, parent: string | null): ParentSlot["at"] | null {
  const chain = ancestorsOf(spec, id);
  const out = chain.find((a) => (a.parent ?? null) === parent);
  if (out) return { frontOf: out.id };
  if (parent === null) return null;
  const mine = withContents(spec, [id]);
  const siblings = spec.elements.filter((e) => e.parent === parent && !mine.has(e.id));
  return { frontOf: siblings.length ? siblings[siblings.length - 1].id : parent };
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

/**
 * Put objects, with everything inside them, directly in front of another object or directly behind it.
 * Only the drawing order changes: not what moves, when, or what is inside what.
 */
export function moveLayers(spec: MographSpec, ids: string[], to: { frontOf: string } | { behind: string }): MographSpec {
  const moving = withContents(spec, ids);
  const rest = spec.elements.filter((e) => !moving.has(e.id));
  const at = rest.findIndex((e) => e.id === ("behind" in to ? to.behind : to.frontOf));
  if (at < 0) return spec;
  const cut = "behind" in to ? at : at + 1;
  return { ...spec, elements: [...rest.slice(0, cut), ...spec.elements.filter((e) => moving.has(e.id)), ...rest.slice(cut)] };
}

function patchElements(spec: MographSpec, ids: string[], fn: (el: MographElement) => MographElement): MographSpec {
  return { ...spec, elements: spec.elements.map((e) => (ids.includes(e.id) ? fn(e) : e)) };
}

/**
 * Change the words of a text, and nothing else: its font, size, color, place and motion stay as they are. One
 * thing follows the words: a typewriter (`chars`) value that showed the whole old text shows the whole new one, so
 * longer words still finish typing. A value part-way through (and -1, "all") is left alone.
 *
 * `base`: the spec from before an editing session began. While the artist types, every keystroke is measured
 * against the words from then, not the last keystroke's: otherwise a short word on the way ("L") would pull a
 * part-way keyframe down to its length for good.
 */
export function setText(spec: MographSpec, id: string, text: string, base: MographSpec = spec): MographSpec {
  const el = spec.elements.find((e) => e.id === id);
  if (el?.type !== "text" || el.text === text) return spec;
  const from = base.elements.find((e) => e.id === id);
  const start = from?.type === "text" ? from : el;
  const whole = (v: PropValue, was: number): PropValue => (typeof v === "number" && v >= was ? text.length : v);
  const was = (start.text ?? "").length;
  const chars = start.props?.chars !== undefined ? whole(start.props.chars, was) : el.props?.chars !== undefined ? whole(el.props.chars, (el.text ?? "").length) : undefined;
  const next = patchElements(spec, [id], (e) => ({ ...e, text, ...(chars !== undefined && e.props ? { props: { ...e.props, chars } } : {}) }));
  const typed = (t: MographTrack): boolean => t.target === id && t.property === "chars" && t.stagger === undefined && t.part === undefined;
  if (!spec.tracks.some(typed)) return next;
  return {
    ...next,
    tracks: spec.tracks.map((t, i) => {
      if (!typed(t)) return t;
      // The same track as before the session (same keyframes at the same times): its values from then. Otherwise its own.
      const b = base.tracks[i];
      const same = !!b && typed(b) && b.keyframes.length === t.keyframes.length && b.keyframes.every((k, j) => k.t === t.keyframes[j].t);
      const [src, len] = same ? [b, was] : [t, (el.text ?? "").length];
      return { ...t, keyframes: t.keyframes.map((k, j) => ({ ...k, value: whole(src.keyframes[j].value, len) })) };
    }),
  };
}

/** Turn objects on or off. */
export const setHidden = (spec: MographSpec, ids: string[], off: boolean): MographSpec => patchElements(spec, ids, ({ hidden: _was, ...el }) => (off ? { ...el, hidden: true } : el));

/** Which of a 3D model's own animations plays, and how fast. */
export const setAnimation = (spec: MographSpec, id: string, patch: { animation?: string; speed?: number }): MographSpec => patchElements(spec, [id], (el) => ({ ...el, ...patch }));

/** The spec with these colors and times of folders, less those of folders nothing is in. */
function withFolders(spec: MographSpec, folders: MographSpec["folders"]): MographSpec {
  const { folders: _was, ...rest } = spec;
  const used = Object.entries(folders ?? {}).filter(([name, look]) => Object.keys(look).length && spec.elements.some((e) => e.folder === name));
  return used.length ? { ...rest, folders: Object.fromEntries(used) } : rest;
}

/** File objects in a folder of the timeline (null: in none). */
export function setFolder(spec: MographSpec, ids: string[], folder: string | null): MographSpec {
  const filed = patchElements(spec, ids, ({ folder: _was, ...el }) => (folder?.trim() ? { ...el, folder: folder.trim() } : el));
  return withFolders(filed, spec.folders);
}

/** The color a folder is marked with. */
export const folderTag = (spec: MographSpec, name: string | undefined): ColorTag | undefined => own(spec.folders ?? {}, name)?.colorTag;

/** Rename a folder (null: take it apart). It keeps its color and its times, unless it joins a folder that has its own. */
export function renameFolder(spec: MographSpec, from: string, to: string | null): MographSpec {
  const ids = spec.elements.filter((e) => e.folder === from).map((e) => e.id);
  const name = to?.trim() ?? "";
  const { colorTag, ...times } = own(spec.folders ?? {}, from) ?? {};
  const joins = name !== from && spec.elements.some((e) => e.folder === name);
  const look = { ...(colorTag ? { colorTag } : {}), ...(joins ? own(spec.folders ?? {}, name) : times) };
  return withFolders(setFolder(spec, ids, name), { ...spec.folders, [name]: look });
}

/** Mark a folder with a color (null: the default look). */
export function setFolderTag(spec: MographSpec, name: string, tag: ColorTag | null): MographSpec {
  const { colorTag: _was, ...times } = own(spec.folders ?? {}, name) ?? {};
  return withFolders(spec, { ...spec.folders, [name]: { ...times, ...(tag ? { colorTag: tag } : {}) } });
}

/**
 * Drag an end of the block of an object, or of a folder, to an instant. A block is never shorter than a frame. Back at
 * the start or the end of the video there is nothing left to say, so the field goes. Keyframes are not touched.
 */
export function trimBlock(spec: MographSpec, what: { id: string } | { folder: string }, edge: "in" | "out", toMs: number): MographSpec {
  const trim = (was: Trim): Trim => {
    const { durationMs } = spec.meta;
    const { from, to } = blockOf({ in: was.in, out: was.out }, durationMs);
    const f = frameMs(spec);
    const [lo, hi] = edge === "in" ? [0, to - f] : [from + f, durationMs];
    const at = Math.round(Math.max(lo, Math.min(hi, snapToFrame(spec, toMs))) * 1000) / 1000;
    const { [edge]: _was, ...rest } = was;
    return Math.abs(at - (edge === "in" ? 0 : durationMs)) < 0.01 ? rest : { ...rest, [edge]: at };
  };
  if ("folder" in what) return withFolders(spec, { ...spec.folders, [what.folder]: trim(own(spec.folders ?? {}, what.folder) ?? {}) });
  return patchElements(spec, [what.id], (el) => trim(el) as MographElement);
}

/** Mark objects' tracks with a color (null: the default look). */
export const setColorTag = (spec: MographSpec, ids: string[], tag: ColorTag | null): MographSpec => patchElements(spec, ids, ({ colorTag: _was, ...el }) => (tag ? { ...el, colorTag: tag } : el));

/**
 * When the assistant rewrites the whole video, an object it keeps stays in the
 * folder it was in, turned off if it was, and colors stay, unless the rewrite says otherwise. (When things are on
 * screen is up to the rewrite, like all its timing.)
 */
export function keepFiling(current: MographSpec, next: unknown): unknown {
  const elements = (next as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return next;
  const was = new Map(current.elements.map((e) => [e.id, e]));
  const kept = elements.map((el: unknown) => {
    const old = el && typeof el === "object" ? was.get((el as MographElement).id) : undefined;
    // Only what is at the top level is in a folder: the one it was listed in (also when it was inside something).
    const folder = old && (el as MographElement).parent === undefined ? listedFolder(current, old.id) : undefined;
    return old ? { ...(folder ? { folder } : {}), ...(old.hidden ? { hidden: true } : {}), ...(old.colorTag ? { colorTag: old.colorTag } : {}), ...(el as object) } : el;
  });
  const colors = Object.entries(current.folders ?? {}).flatMap(([name, { colorTag }]) => (colorTag ? [[name, { colorTag }] as const] : []));
  return { ...(colors.length ? { folders: Object.fromEntries(colors) } : {}), ...(next as object), elements: kept };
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
