/**
 * Edits to whole objects of a video: putting a project file in, taking objects
 * out, turning them off, and filing them in folders of the timeline. Pure, like
 * the edits in ops.ts.
 */
import { addClip, fitted } from "./clip.js";
import { is3dElement, MOGRAPH_SPEC_VERSION, type MographElement, type MographSpec } from "./spec.js";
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
  if (asset.kind !== "model") return spec;
  // A 3D object needs a camera to be seen by; the first one brings it.
  const camera: MographElement[] = spec.elements.some((e) => e.type === "camera") ? [] : [{ id: newElementId(spec, "camera"), type: "camera" }];
  return { ...spec, elements: [...spec.elements, ...camera, { id, type: "model", name: asset.name, src: asset.rel }] };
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
  return { ...spec, kind, elements, tracks: spec.tracks.filter((t) => !gone.has(t.target)) };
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
    meta: { title: asset.name, width: even(w), height: even(h), fps: 30, durationMs: 1000, background: "#7d8590" },
    elements: [],
    tracks: [],
  };
  const still = addAsset(blank, "asset", asset, 0);
  // Close enough for a model to fill the picture.
  return { ...still, elements: still.elements.map((e) => (e.type === "camera" ? { ...e, props: { z: 3.6 } } : e)) };
}
