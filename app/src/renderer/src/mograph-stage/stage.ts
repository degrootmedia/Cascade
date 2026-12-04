/**
 * The stage runtime: one spec in, pixels out. It owns the compiled timeline
 * and the renderers, and exposes a small API (load, seek, measure, rects).
 * The editor drives it through an iframe; the recorder drives the same page
 * in a hidden window. Both see the same code and the same spec, so they show
 * the same frames.
 */
import { loadSpec, is3dElement, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import { compileTimeline, type CompiledTimeline } from "../../../shared/mograph/timeline.js";
import type { MeasureSample, MeasuredElement } from "../../../shared/mograph/check.js";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import { buildGsap, loadGsap, type GsapRunner } from "./gsap-timeline.js";
import { createStage2d, type Stage2d } from "./render2d.js";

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

/** What a 3D renderer has to offer the stage (three.js, loaded on demand). */
export interface Stage3d {
  /** `timeMs`: the instant of the video being drawn (film grain is a new pattern on every frame). */
  apply(state: CompiledTimeline["state"], timeMs?: number): void;
  /** Each mesh's box on screen at the applied instant, for the render check. */
  measure(state: CompiledTimeline["state"]): MeasuredElement[];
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
  /** Topmost element at a stage point, or null. */
  hit(x: number, y: number): string | null;
  /** A stage-space drag converted into the element's own parent space. */
  localDelta(id: string, dx: number, dy: number): { dx: number; dy: number };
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
  /** What the current DOM was built from; a load that only retimes keeps the DOM. */
  let builtFrom = "";

  /** An element without what the timeline hands the renderers at every instant: changing that (moving, trimming, turning off) must not load its files again. */
  const built = ({ props: _p, name: _n, folder: _f, hidden: _h, start: _s, length: _l, trim: _t, speed: _v, volume: _o, ...rest }: MographElement): unknown => rest;

  /** Everything that decides which nodes exist and which values tracks own (not keyframe times or values). */
  const structureOf = (s: MographSpec, assetBase: string): string =>
    JSON.stringify([
      assetBase,
      density,
      quality,
      s.meta.width,
      s.meta.height,
      s.meta.background,
      s.elements.map(built),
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

  /** How opaque an element is on screen at the applied instant: its own opacity times its ancestors'. */
  const shownOpacity = (id: string, parentOf: Map<string, string | undefined>): number => {
    let opacity = 1;
    for (let cur: string | undefined = id; cur; cur = parentOf.get(cur)) {
      const bag = timeline?.state[cur];
      if (bag?.off || bag?.shown === 0) return 0; // turned off, or a video clip outside its time
      opacity *= typeof bag?.opacity === "number" ? bag.opacity : 1;
    }
    return opacity;
  };

  const api: StageApi = {
    async load(raw, assetBase, rebuild = false) {
      const seq = ++loadSeq;
      const loaded = loadSpec(raw);
      if (!loaded.ok) return { ok: false, errors: loaded.errors, warnings: [] };
      const structure = structureOf(loaded.spec, assetBase);
      if (stage2d && !rebuild && structure === builtFrom) {
        // Only keyframes changed (a drag in the timeline): keep every node, swap the timeline.
        spec = loaded.spec;
        timeline = compileTimeline(spec);
        const gsapWarnings = await startGsap();
        if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
        show(timeMs);
        return { ok: true, errors: [], warnings: gsapWarnings };
      }
      builtFrom = "";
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
      show(timeMs);
      const ready = [stage2d.ready, ...(stage3d ? [stage3d.ready] : [])];
      warnings.push(...(await Promise.all(ready)).flat());
      if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
      // Once the fonts are in: where a text's lines break is known only then.
      warnings.push(...(await startGsap()));
      if (seq !== loadSeq) return { ok: false, errors: ["Superseded by a newer load."], warnings: [] };
      show(timeMs);
      // A stage with a missing image is rebuilt next time, so a fixed asset shows up.
      builtFrom = warnings.length ? "" : structure;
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
      const parentOf = new Map(spec.elements.map((e) => [e.id, e.parent]));
      const samples = times.map((t) => {
        show(t);
        const elements: MeasuredElement[] = [];
        for (const [id, node] of stage2d!.nodes) elements.push({ id, ...rectOf(node), opacity: shownOpacity(id, parentOf) });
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
    hit(x, y) {
      if (!stage2d) return null;
      const base = host.getBoundingClientRect();
      const stack = doc.elementsFromPoint(base.left + x * zoom, base.top + y * zoom);
      const parentOf = new Map((spec?.elements ?? []).map((e) => [e.id, e.parent]));
      for (const el of stack) {
        const owner = (el as HTMLElement).closest?.("[data-el]") as HTMLElement | null;
        const id = owner?.dataset.el;
        if (!id || owner!.classList.contains("m-group")) continue;
        // What cannot be seen cannot be picked: an element faded out (itself or
        // through its group) still lies on top of the ones that are showing.
        if (shownOpacity(id, parentOf) < MIN_PICK_OPACITY) continue;
        return id;
      }
      return null;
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
      const inv = m.inverse();
      return { dx: inv.a * dx + inv.c * dy, dy: inv.b * dx + inv.d * dy };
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
