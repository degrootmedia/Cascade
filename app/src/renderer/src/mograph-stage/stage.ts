/**
 * The stage runtime: one spec in, pixels out. It owns the compiled timeline
 * and the renderers, and exposes a small API (load, seek, measure, rects).
 * The editor drives it through an iframe; the recorder drives the same page
 * in a hidden window. Both see the same code and the same spec, so they show
 * the same frames.
 */
import { ancestorsOf, originTimes, singular, spaceWithin, type Frame, type Keep } from "../../../shared/mograph/parenting.js";
import { loadSpec, is3dElement, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import { compileTimeline, type CompiledTimeline } from "../../../shared/mograph/timeline.js";
import type { MeasureSample, MeasuredElement } from "../../../shared/mograph/check.js";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import { buildGsap, loadGsap, type GsapRunner } from "./gsap-timeline.js";
import { createStage2d, type Stage2d, type TextLook } from "./render2d.js";

export interface StageLoadResult {
  ok: boolean;
  errors: string[];
  /** Assets that failed to load, in plain words. */
  warnings: string[];
}

export interface StageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An object leaving its parent for `to` (null: the top level). */
export interface ParentMove {
  id: string;
  to: string | null;
}

/**
 * Where a text is and how it looks, for the editor to lay its own copy exactly over it: the space of the group it
 * is in, as the six numbers of a CSS matrix() taking that group's pixels to stage pixels (the identity for a text
 * on the stage itself), and the text in that space.
 */
export interface TextBox extends TextLook {
  space: [number, number, number, number, number, number];
}

/** What a 3D renderer has to offer the stage (three.js, loaded on demand). */
export interface Stage3d {
  /** `timeMs`: the instant of the video being drawn (film grain is a new pattern on every frame). */
  apply(state: CompiledTimeline["state"], timeMs?: number): void;
  /** Each mesh's box on screen at the applied instant, for the render check. */
  measure(state: CompiledTimeline["state"]): MeasuredElement[];
  /** The space of an element's children in the scene at this state (null: the scene's own); null if it is not in the scene. */
  frame(state: CompiledTimeline["state"], id: string | null): Frame | null;
  /** Resolves when every 3D model has loaded, with what went wrong in plain words. */
  ready: Promise<string[]>;
  dispose(): void;
  /** `post`: the post-processing passes that run, in order (empty without a `post` block). */
  info(): { defaultLights: boolean; drawn: boolean; post: string[] };
}

/** Starts the 3D renderer for a spec (three.js, in a file of its own). */
export type Load3d = (host: HTMLElement, spec: MographSpec, density: number, assetUrl: (rel: string) => string, quality: RenderQuality) => Promise<Stage3d>;

export interface StageApi {
  /** `rebuild` redraws from scratch even when only keyframes changed (an asset file was replaced). */
  load(raw: unknown, assetBase: string, rebuild?: boolean): Promise<StageLoadResult>;
  seek(ms: number): void;
  /** Resolves when everything on the stage shows the instant last seeked to (video clips take a moment). */
  settle(): Promise<void>;
  /** The preview is playing: video clips run by themselves, with their sound. */
  setPlaying(on: boolean): void;
  measure(times: number[]): MeasureSample[];
  rects(): Record<string, StageRect>;
  /** What can be picked at a stage point, topmost first. */
  hits(x: number, y: number): string[];
  /** A stage-space drag converted into the element's own parent space. */
  localDelta(id: string, dx: number, dy: number): { dx: number; dy: number };
  /**
   * For objects about to change parent: where the space they are in now and the one they go to lie at instant `ms`
   * (stage pixels in 2D, the scene in 3D), and the point a 2D object turns about (for a box whose size is animated,
   * also at the instants parenting.ts originTimes gives), so their values can be turned into the new space
   * (parenting.ts keepInPlace). null for one that cannot be kept in place: a space that is not
   * there, or that squeezes everything into a point or a line (a parent at scale 0). The stage stays at its instant.
   */
  parentFrames(moves: ParentMove[], ms: number): Record<string, Keep | null>;
  /** Hide a text while the editor types over it (null: show it again). Kept across redraws, also a full rebuild. */
  setEditing(id: string | null): void;
  /** Where a text is and how it looks at the applied instant; null if it is not a text on the stage. */
  textBox(id: string): TextBox | null;
  /** `post`: the 3D post-processing passes in use. `gsap`: whether a gsap timeline is running the spec's `gsap` block. */
  info(): { loaded: boolean; durationMs: number; timeMs: number; quality: RenderQuality; post: string[]; gsap: boolean };
  /**
   * "draft" is the quick look: no bloom in the 3D post-processing and half the
   * particles. "final" (the default) is everything. Takes effect on the next load.
   */
  setQuality(quality: RenderQuality): void;
  /**
   * Shrink (or enlarge) the whole page by `zoom`. The recorder passes
   * 1 / display scale, so one spec pixel is exactly one pixel of the frame on
   * every display. `density` then enlarges the finished picture (1.5 records a
   * 1280 x 720 layout at 1920 x 1080): a transform, so the layout itself, and
   * where every line of text wraps, stays the same. Everything this API
   * reports stays in spec pixels. Takes full effect on the next load.
   */
  setZoom(zoom: number, density?: number): void;
}

/** Below this an element is too faint to be picked with a click in the preview. */
const MIN_PICK_OPACITY = 0.05;

export function createStage(doc: Document, host: HTMLElement, load3d?: Load3d): StageApi {
  let spec: MographSpec | null = null;
  let timeline: CompiledTimeline | null = null;
  let stage2d: Stage2d | null = null;
  let stage3d: Stage3d | null = null;
  /** The spec's `gsap` block as a paused GSAP timeline, set to the video's time on every seek. */
  let gsapRun: GsapRunner | null = null;
  let quality: RenderQuality = "final";
  let timeMs = 0;
  /** The instant the timeline is at (not always `timeMs`: measuring visits others). */
  let shownMs = 0;
  let playing = false;
  let loadSeq = 0;
  /** Recorded pixels per spec pixel (see setZoom). The 3D canvas is drawn at this density. */
  let density = 1;
  /** What the current DOM was built from; a load that only retimes keeps the DOM. Empty after a build that warned. */
  let builtFrom = "";
  /** The same without the words of the texts: a change of words only redraws those texts. Empty after a build that warned. */
  let builtShape = "";
  /** The text the editor is typing over, hidden on the stage. */
  let editingId: string | null = null;

  /** An element without what the timeline hands the renderers at every instant: changing that (moving, trimming, turning off) must not load its files again. */
  const built = ({ props: _p, name: _n, folder: _f, colorTag: _c, hidden: _h, in: _i, out: _u, start: _s, length: _l, trim: _t, speed: _v, volume: _o, ...rest }: MographElement): unknown => rest;
  const wordless = (el: MographElement): unknown => (el.type === "text" ? { ...(built(el) as object), text: null } : built(el));

  /** Everything that decides which nodes exist and which values tracks own (not keyframe times or values). `words: false` leaves out what the texts say. */
  const structureOf = (s: MographSpec, assetBase: string, words = true): string =>
    JSON.stringify([
      assetBase,
      density,
      quality,
      s.meta.width,
      s.meta.height,
      s.meta.background,
      s.elements.map(words ? built : wordless),
      s.tracks.map((t) => [t.target, t.part ?? "", t.property, t.stagger ?? -1]),
      // A particle layer is made for one speed and one size, and the gsap block and the post-processing decide what is built.
      s.elements.filter((e) => e.type === "particles").map((e) => [e.speed ?? 1, e.props?.width ?? 0, e.props?.height ?? 0]),
      s.gsap ?? null,
      s.post ? [s.post, s.meta.fps] : null,
    ]);

  /** Put the timeline at an instant and draw it. The gsap block's values go into the same state the tracks write. */
  const show = (ms: number): void => {
    if (!timeline) return;
    timeline.seek(ms);
    shownMs = Math.max(0, Math.min(timeline.durationMs, ms));
    render();
  };

  const render = () => {
    if (!timeline) return;
    gsapRun?.seek(shownMs / 1000, timeline.state);
    stage3d?.apply(timeline.state, shownMs);
    stage2d?.apply(timeline.state);
  };

  /** Build the gsap timeline for the spec on the stage. On every load: a tween starts from the values the spec has now. */
  const startGsap = async (): Promise<string[]> => {
    gsapRun?.dispose();
    gsapRun = null;
    if (!spec?.gsap || !timeline || !stage2d) return [];
    const [forSpec, forTimeline, on] = [spec, timeline, stage2d];
    try {
      const lib = await loadGsap();
      if (spec !== forSpec || timeline !== forTimeline || stage2d !== on) return [];
      // Built from the video's first instant, whatever the playhead shows: where a text's lines break,
      // how large a part is and where a rider starts are measured on the nodes, and a frame must not
      // depend on where the playhead stood when the spec was loaded. (The caller shows the playhead's instant next.)
      forTimeline.seek(0);
      on.apply(forTimeline.state);
      gsapRun = buildGsap(lib, forSpec, forTimeline.state, on.dom);
      return gsapRun.warnings;
    } catch (e) {
      return [`The gsap timeline could not be built: ${e instanceof Error ? e.message : String(e)}`];
    }
  };

  /** Browser units per spec pixel (see setZoom). The browser reports boxes in those units; they are turned back into spec pixels. */
  let zoom = 1;
  const rectOf = (node: HTMLElement): StageRect => {
    const r = zoomedRectOf(node);
    return zoom === 1 ? r : { x: r.x / zoom, y: r.y / zoom, w: r.w / zoom, h: r.h / zoom };
  };
  const zoomedRectOf = (node: HTMLElement): StageRect => {
    const base = host.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    // A node with no box of its own (a cursor: only a hot spot, its artwork is
    // positioned inside) is as big as what it draws. Marked children (the
    // cursor's click ring) are decoration and do not count.
    let box: { l: number; t: number; r: number; b: number } | null = null;
    for (const child of Array.from(node.children) as HTMLElement[]) {
      if (child.dataset.nobox !== undefined) continue;
      for (const c of [child, ...Array.from(child.children)]) {
        const cr = c.getBoundingClientRect();
        if (cr.width <= 0 || cr.height <= 0) continue;
        box = box ? { l: Math.min(box.l, cr.left), t: Math.min(box.t, cr.top), r: Math.max(box.r, cr.right), b: Math.max(box.b, cr.bottom) } : { l: cr.left, t: cr.top, r: cr.right, b: cr.bottom };
      }
    }
    return box ? { x: box.l - base.left, y: box.t - base.top, w: box.r - box.l, h: box.b - box.t } : { x: r.left - base.left, y: r.top - base.top, w: 0, h: 0 };
  };

  /**
   * How opaque an element is on screen at the applied instant: its own opacity times that of the groups it is in
   * (only a group passes its opacity on; what is off or outside its time takes its children with it).
   */
  const shownOpacity = (id: string, byId: Map<string, MographElement>): number => {
    let opacity = 1;
    for (let cur: MographElement | undefined = byId.get(id); cur; cur = cur.parent !== undefined ? byId.get(cur.parent) : undefined) {
      const bag = timeline?.state[cur.id];
      if (bag?.off || bag?.shown === 0) return 0; // turned off, or outside its time
      if (cur.id === id || cur.type === "group") opacity *= typeof bag?.opacity === "number" ? bag.opacity : 1;
    }
    return opacity;
  };

  /** Lay out what is turned off (display: none) on the way from these nodes to the stage, for `fn`, and put it back. Nothing is painted meanwhile. */
  const laidOut = <T,>(nodes: HTMLElement[], fn: () => T): T => {
    const off: HTMLElement[] = [];
    for (const n of nodes) for (let p: HTMLElement | null = n; p && p !== host; p = p.parentElement) if (p.style.display === "none" && !off.includes(p)) off.push(p);
    for (const p of off) p.style.display = "block";
    try {
      return fn();
    } finally {
      for (const p of off) p.style.display = "none";
    }
  };

  /** The point a node turns and scales about, as the browser resolved it (it must be laid out: see `laidOut`). */
  const originOf = (node: HTMLElement): [number, number] => {
    const [ox, oy] = getComputedStyle(node).transformOrigin.split(" ").map(parseFloat);
    return [ox || 0, oy || 0];
  };

  /**
   * Where the space of `id`'s children lies on the stage at the applied instant, in spec pixels (null: the stage's own
   * space): the stage's space, then, from the outermost object `id` is inside to `id` itself, each one's transform
   * about its resolved origin, read from its own node. A group's children are inside its node, at its top-left; another
   * element's are in a holder that takes the same two values, but only while that element is shown (turned off, the
   * browser resolves no origin for it), so the holders are not read. Every node on the way must be laid out (`laidOut`).
   */
  const frameOf = (id: string | null): Frame | null => {
    if (!stage2d || !spec) return null;
    let frame: Frame = spaceOf(stage2d.root);
    if (id === null) return frame;
    for (const el of [...ancestorsOf(spec, id).reverse(), spec.elements.find((e) => e.id === id)]) {
      const node = el && stage2d.nodes.get(el.id);
      if (!node) return null;
      const transform = getComputedStyle(node).transform;
      const m = new DOMMatrix(transform === "none" ? undefined : transform);
      frame = spaceWithin(frame, [m.a, m.b, m.c, m.d, m.e, m.f], originOf(node));
    }
    return frame;
  };

  /** The space of the node a text sits in, in stage pixels: three probes put in it and read back, so every group's transform, origin and the page's zoom are in it. */
  const spaceOf = (parent: HTMLElement): TextBox["space"] => {
    const probes = [
      [0, 0],
      [1000, 0],
      [0, 1000],
    ].map(([x, y]) => {
      const probe = doc.createElement("div");
      probe.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:0;height:0;`;
      parent.appendChild(probe);
      return probe;
    });
    const base = host.getBoundingClientRect();
    const [o, ex, ey] = probes.map((p) => {
      const r = p.getBoundingClientRect();
      return { x: (r.left - base.left) / zoom, y: (r.top - base.top) / zoom };
    });
    for (const p of probes) p.remove();
    return [(ex.x - o.x) / 1000, (ex.y - o.y) / 1000, (ey.x - o.x) / 1000, (ey.y - o.y) / 1000, o.x, o.y];
  };

  /** The texts whose words differ between two specs of the same shape. */
  const reworded = (from: MographSpec, to: MographSpec): MographElement[] => {
    const was = new Map(from.elements.map((e) => [e.id, e.text]));
    return to.elements.filter((e) => e.type === "text" && was.get(e.id) !== e.text);
  };

  const api: StageApi = {
    async load(raw, assetBase, rebuild = false) {
      const seq = ++loadSeq;
      const loaded = loadSpec(raw);
      if (!loaded.ok) return { ok: false, errors: loaded.errors, warnings: [] };
      const structure = structureOf(loaded.spec, assetBase);
      const shape = structureOf(loaded.spec, assetBase, false);
      // Only the words of some texts changed (the artist typing): those texts are filled again, nothing is loaded again.
      const words = stage2d && spec && !rebuild && shape === builtShape ? reworded(spec, loaded.spec) : [];
      if (stage2d && !rebuild && (structure === builtFrom || words.length)) {
        // Only keyframes (a drag in the timeline) or words changed: keep every node, swap the timeline.
        spec = loaded.spec;
        // The gsap timeline gives its nodes back first: SplitText puts back the HTML it split, the old words with it.
        // (retext also fills each text with new nodes, so a revert that came later would land on the old, detached ones.)
        gsapRun?.dispose();
        gsapRun = null;
        stage2d.retext(words);
        timeline = compileTimeline(spec);
        const gsapWarnings = await startGsap();
        if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
        show(timeMs);
        builtFrom = structure;
        return { ok: true, errors: [], warnings: gsapWarnings };
      }
      builtFrom = "";
      builtShape = "";
      gsapRun?.dispose();
      gsapRun = null;
      stage2d?.dispose();
      stage3d?.dispose();
      stage3d = null;
      spec = loaded.spec;
      host.style.width = `${spec.meta.width}px`;
      host.style.height = `${spec.meta.height}px`;
      host.style.background = spec.meta.background;
      timeline = compileTimeline(spec);
      const warnings: string[] = [];
      const assetUrl = (rel: string): string => `${assetBase}${encodeURIComponent(rel)}`;
      // Said out loud, never a silently empty frame.
      if (!load3d && spec.elements.some(is3dElement)) warnings.push("This spec has 3D elements (mesh, model, light, camera), and this stage has no 3D renderer, so they are not drawn.");
      if (load3d && spec.elements.some(is3dElement)) {
        try {
          stage3d = await load3d(host, spec, density, assetUrl, quality);
        } catch (e) {
          warnings.push(`The 3D scene could not start: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (seq !== loadSeq) {
          stage3d?.dispose();
          return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
        }
      }
      stage2d = createStage2d(doc, host, spec, { assetUrl, pixels: density, quality });
      stage2d.setPlaying(playing);
      // Before the first draw: a text being typed over never shows twice.
      stage2d.setEditing(editingId);
      show(timeMs);
      const ready = [stage2d.ready, ...(stage3d ? [stage3d.ready] : [])];
      warnings.push(...(await Promise.all(ready)).flat());
      if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
      // Once the fonts are in: where a text's lines break is known only then.
      warnings.push(...(await startGsap()));
      if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
      show(timeMs);
      // A stage with a missing image is rebuilt next time, also for a change of words, so a fixed asset shows up
      // (the recorder keeps one stage for every render: it must never keep a node that failed).
      builtFrom = warnings.length ? "" : structure;
      builtShape = warnings.length ? "" : shape;
      return { ok: true, errors: [], warnings };
    },
    seek(ms) {
      timeMs = ms;
      show(ms);
    },
    async settle() {
      await stage2d?.settle();
    },
    setPlaying(on) {
      playing = on;
      stage2d?.setPlaying(on);
    },
    measure(times) {
      if (!timeline || !stage2d || !spec) return [];
      const keep = timeMs;
      const byId = new Map(spec.elements.map((e) => [e.id, e]));
      const samples = times.map((t) => {
        show(t);
        const elements: MeasuredElement[] = [];
        for (const [id, node] of stage2d!.nodes) elements.push({ id, ...rectOf(node), opacity: shownOpacity(id, byId) });
        // Meshes and models are measured where the camera projects them.
        if (stage3d) elements.push(...stage3d.measure(timeline!.state));
        // What is turned off is not part of the video, so there is nothing to judge.
        // The state, and what gsap moves on the nodes themselves (letters, a drawn line), which the state does not hold.
        return { t, elements: elements.filter((e) => !timeline!.state[e.id]?.off), stateHash: JSON.stringify(timeline!.state) + (gsapRun?.signature() ?? "") };
      });
      api.seek(keep);
      return samples;
    },
    rects() {
      const out: Record<string, StageRect> = {};
      if (stage2d) for (const [id, node] of stage2d.nodes) if (!timeline?.state[id]?.off) out[id] = rectOf(node);
      return out;
    },
    hits(x, y) {
      if (!stage2d) return [];
      const base = host.getBoundingClientRect();
      const stack = doc.elementsFromPoint(base.left + x * zoom, base.top + y * zoom);
      const byId = new Map((spec?.elements ?? []).map((e) => [e.id, e]));
      const ids = new Set<string>();
      for (const el of stack) {
        const owner = (el as HTMLElement).closest?.("[data-el]") as HTMLElement | null;
        const id = owner?.dataset.el;
        if (!id || owner!.classList.contains("m-group")) continue;
        // What cannot be seen cannot be picked: an element faded out (itself or
        // through its group) still lies on top of the ones that are showing.
        if (shownOpacity(id, byId) >= MIN_PICK_OPACITY) ids.add(id);
      }
      return [...ids];
    },
    localDelta(id, dx, dy) {
      const node = stage2d?.nodes.get(id);
      const parent = node?.parentElement;
      if (!node || !parent || parent === stage2d?.root) return { dx, dy };
      // Undo the cumulative transform of the ancestors between the stage and this element.
      let m = new DOMMatrix();
      const chain: HTMLElement[] = [];
      for (let p: HTMLElement | null = parent; p && p !== stage2d?.root; p = p.parentElement) chain.unshift(p);
      for (const p of chain) m = m.multiply(new DOMMatrix(getComputedStyle(p).transform === "none" ? undefined : getComputedStyle(p).transform));
      // A parent at scale 0 squeezes its space to a point: no drag on screen says how far to move in it.
      if (singular([m.a, m.b, m.c, m.d, m.e, m.f])) return { dx: 0, dy: 0 };
      const inv = m.inverse();
      return { dx: inv.a * dx + inv.c * dy, dy: inv.b * dx + inv.d * dy };
    },
    parentFrames(moves, ms) {
      const out: Record<string, Keep | null> = {};
      if (!timeline || !spec) return out;
      const keep = timeMs;
      const s = spec;
      show(ms);
      try {
        const byId = new Map(s.elements.map((e) => [e.id, e]));
        const fine = (f: Frame | null): f is Frame => !!f && !singular(f);
        /** The node of `of` and of everything it is inside: what must be laid out to measure where it is. */
        const chain = (of: string | null): HTMLElement[] => (of === null ? [] : [of, ...ancestorsOf(s, of).map((a) => a.id)].flatMap((i) => stage2d?.nodes.get(i) ?? []));
        /** Boxes whose size is animated: their origin is also read at other instants, once every frame (all at `ms`) is known. */
        const sized: Array<{ id: string; node: HTMLElement; nodes: HTMLElement[]; times: number[] }> = [];
        for (const { id, to } of moves) {
          const el = byId.get(id);
          if (el && is3dElement(el)) {
            const [from, next] = [stage3d?.frame(timeline.state, el.parent ?? null) ?? null, stage3d?.frame(timeline.state, to) ?? null];
            out[id] = fine(from) && fine(next) ? { from, to: next, at: ms } : null;
            continue;
          }
          const node = stage2d?.nodes.get(id);
          const now = el?.parent === undefined ? null : el.parent;
          const [was, target] = [now, to].map((p) => (p === null ? undefined : stage2d?.nodes.get(p)));
          if (!node || (now !== null && !was) || (to !== null && !target)) {
            out[id] = null;
            continue;
          }
          const nodes = [...chain(id), ...chain(to)];
          out[id] = laidOut(nodes, () => {
            // From the space its parent gives its children now to the one its new parent gives them, worked out the
            // same way (also when a parent, or anything it is inside, is turned off).
            const from = frameOf(now);
            const next = frameOf(to);
            return fine(from) && fine(next) ? { from, to: next, at: ms, origin: originOf(node) } : null;
          });
          const times = out[id] ? originTimes(s, id, ms) : null;
          if (times) sized.push({ id, node, nodes, times });
        }
        for (const { id, node, nodes, times } of sized) {
          const origins = times.map((t): [number, number, number] => {
            show(t);
            return [t, ...laidOut(nodes, () => originOf(node))];
          });
          out[id] = { ...out[id]!, origins };
        }
      } finally {
        api.seek(keep);
      }
      return out;
    },
    setEditing(id) {
      editingId = id;
      stage2d?.setEditing(id);
    },
    textBox(id) {
      const node = stage2d?.nodes.get(id);
      const look = timeline && stage2d ? stage2d.textLook(id, timeline.state) : null;
      if (!node?.parentElement || !look) return null;
      return { ...look, space: spaceOf(node.parentElement) };
    },
    info() {
      return { loaded: !!timeline, durationMs: timeline?.durationMs ?? 0, timeMs, quality, post: stage3d?.info().post ?? [], gsap: !!gsapRun };
    },
    setQuality(next) {
      if (next !== "final" && next !== "draft") throw new Error(`The stage quality is "final" or "draft", not ${String(next)}.`);
      quality = next;
    },
    setZoom(next, nextDensity = 1) {
      for (const v of [next, nextDensity]) if (!Number.isFinite(v) || v <= 0) throw new Error(`The stage zoom must be a number above 0, not ${v}.`);
      zoom = next * nextDensity;
      density = nextDensity;
      doc.documentElement.style.zoom = next === 1 ? "" : String(next);
      host.style.transformOrigin = density === 1 ? "" : "0 0";
      host.style.transform = density === 1 ? "" : `scale(${density})`;
    },
  };
  return api;
}

/** Messages between the editor and the stage iframe. */
export type StageRequest = { mograph: true; id: number; cmd: keyof StageApi; args: unknown[] };
export type StageReply = { mograph: true; id: number; result?: unknown; error?: string } | { mograph: true; event: "ready" };
