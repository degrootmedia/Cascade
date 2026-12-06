/**
 * The `gsap` block of a spec as ONE paused GSAP timeline. It is never played:
 * `seek(seconds)` sets its time from the video's time, so the editor preview
 * and the recorder show the same instant, and a frame can be rendered again
 * and come out the same.
 *
 * What GSAP animates:
 *   - element properties: copies of the timeline's values ("proxies"), written
 *     back into the shared state after every seek. GSAP never touches the
 *     state itself (it tags every object it animates), so the 2D and 3D
 *     renderers, the editor and the render check keep reading one state;
 *   - the letters, words and lines of a text (SplitText), a line being drawn
 *     (DrawSVG) or changing shape (MorphSVG), and a layout change inside an
 *     html element (Flip): the nodes themselves.
 *
 * GSAP and its plugins come from the npm package, bundled with the app.
 */
import type { GsapMotionPath, GsapTween, GsapVars, PlannedTween } from "../../../shared/mograph/gsap-block.js";
import { customEaseData, parseCustomEase, planGsap, tweenTargets } from "../../../shared/mograph/gsap-block.js";
import type { MographElement, MographSpec, PropValue } from "../../../shared/mograph/spec.js";
import { partKey, type TimelineState } from "../../../shared/mograph/timeline.js";

/** What the builder needs from the 2D renderer: the nodes GSAP animates directly. */
export interface GsapDom {
  /** The node holding a text element's words. */
  text(id: string): HTMLElement | undefined;
  /** The `<path>` of a path shape. `drawn`: GSAP takes over how much of the line shows (drawSVG), so the renderer lets go of it. */
  path(id: string, drawn: boolean): SVGElement | undefined;
  /** A named node inside an html element, and the root of that element's markup. */
  part(id: string, name: string): Element | undefined;
  root(id: string): HTMLElement | undefined;
  /** An element's own size in spec pixels, before any transform. */
  size(id: string): { w: number; h: number };
}

export interface GsapRunner {
  /** Put every tween where it is at `seconds` and write the animated values into `state`. */
  seek(seconds: number, state: TimelineState): void;
  /** Changes whenever a tween on a node (letters, a drawn line, a layout) has moved: the state alone does not show those. */
  signature(): string;
  /** Problems in plain words (a target that is not on the stage, a timeline longer than the video). */
  warnings: string[];
  /** Undo everything GSAP did to the nodes. */
  dispose(): void;
}

type Gsap = typeof import("gsap").gsap;
interface Lib {
  gsap: Gsap;
  SplitText: typeof import("gsap/SplitText").SplitText;
  Flip: typeof import("gsap/Flip").Flip;
  CustomEase: typeof import("gsap/CustomEase").CustomEase;
  CustomWiggle: typeof import("gsap/CustomWiggle").CustomWiggle;
}

let lib: Promise<Lib> | null = null;

/** GSAP, loaded once and only when a spec has a `gsap` block. ScrollTrigger and ScrollSmoother are left out: a video does not scroll. */
export function loadGsap(): Promise<Lib> {
  lib ??= (async () => {
    const [{ gsap }, { SplitText }, { DrawSVGPlugin }, { MotionPathPlugin }, { MorphSVGPlugin }, { Flip }, { CustomEase }, { CustomWiggle }] = await Promise.all([
      import("gsap"),
      import("gsap/SplitText"),
      import("gsap/DrawSVGPlugin"),
      import("gsap/MotionPathPlugin"),
      import("gsap/MorphSVGPlugin"),
      import("gsap/Flip"),
      import("gsap/CustomEase"),
      import("gsap/CustomWiggle"),
    ]);
    // CustomEase before CustomWiggle: a wiggle is made as a CustomEase curve.
    gsap.registerPlugin(SplitText, DrawSVGPlugin, MotionPathPlugin, MorphSVGPlugin, Flip, CustomEase, CustomWiggle);
    gsap.config({ nullTargetWarn: false });
    return { gsap, SplitText, Flip, CustomEase, CustomWiggle };
  })();
  // A load that failed is tried again by the next spec that needs it.
  lib.catch(() => (lib = null));
  return lib;
}

/** A part starts where its stylesheet puts it: no move, full size, fully opaque. */
const PART_START: Record<string, PropValue> = { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, opacity: 1 };

/** A unit of a split text is a node: the spec's property names, as GSAP names them for nodes. */
function unitVars(vars: GsapVars | undefined): Record<string, unknown> | undefined {
  if (!vars) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(vars)) {
    if (k === "rotate") out.rotation = v;
    else if (k === "blur") out.filter = `blur(${Number(v)}px)`;
    else out[k] = v;
  }
  return out;
}

/** A node property under the name the spec gives it. */
const specName = (k: string): string => (k === "rotation" ? "rotate" : k === "filter" ? "blur" : k);

/** The entries of `vars` that `keep` wants, or nothing when there are none. */
function pick(vars: Record<string, unknown> | undefined, keep: (k: string) => boolean): Record<string, unknown> | undefined {
  const out = Object.fromEntries(Object.entries(vars ?? {}).filter(([k]) => keep(k)));
  return Object.keys(out).length ? out : undefined;
}

/** Where an element turns and scales about, as fractions of its size (render2d.ts sets the same origin on its node). */
function originOf(el: MographElement | undefined): [number, number] {
  const o = el?.origin ?? (el?.type === "cursor" || (el?.type === "shape" && el.shape === "path") ? "top left" : "center");
  return [o.includes("left") ? 0 : o.includes("right") ? 1 : 0.5, o.includes("top") ? 0 : o.includes("bottom") ? 1 : 0.5];
}

interface PathRide {
  key: string;
  /** The point on the path, in the path's own coordinates, and the angle along it. */
  proxy: { mx: number; my: number; mr: number };
  start: number;
  /** Where the path's coordinates start on the stage (a path shape draws its `d` from its own x, y). */
  lineX: number;
  lineY: number;
  /** The point of the element that rides the path, and the point it turns and scales about, in its own pixels. */
  alignX: number;
  alignY: number;
  originX: number;
  originY: number;
  rotates: boolean;
  /** Where the element is while it is not riding. */
  rest: { x: PropValue; y: PropValue; rotate: PropValue };
}

export function buildGsap({ gsap, SplitText, Flip, CustomEase, CustomWiggle }: Lib, spec: MographSpec, state: TimelineState, dom: GsapDom): GsapRunner {
  const warnings: string[] = [];
  const byId = new Map<string, MographElement>(spec.elements.map((e) => [e.id, e]));
  const plan: PlannedTween[] = spec.gsap ? planGsap(spec.gsap, spec.elements) : [];
  const proxies = new Map<string, Record<string, PropValue>>();
  const rides: PathRide[] = [];
  const onNodes: gsap.core.Animation[] = [];
  const flipped: Array<{ root: HTMLElement; className: string; parts: Element[]; styles: Array<string | null> }> = [];
  /** Texts whose line breaks were made into `<br>` for SplitText, with what they held before. */
  const broken: Array<{ holder: HTMLElement; text: string }> = [];
  let tl!: gsap.core.Timeline;

  /** Which ways each text is split, by all the tweens on it: one SplitText per text. */
  const splitTypes = new Map<string, { types: Set<string>; mask?: string }>();
  for (const { tween: tw } of plan) {
    if (!tw.split) continue;
    const id = tweenTargets(tw)[0];
    const need = splitTypes.get(id) ?? splitTypes.set(id, { types: new Set() }).get(id)!;
    need.types.add(tw.split);
    // Letters are kept inside their words, so a line never breaks in the middle of one.
    if (tw.split === "chars") need.types.add("words");
    if (tw.mask) need.mask ??= tw.split;
  }
  const splits = new Map<string, InstanceType<Lib["SplitText"]>>();

  /**
   * The spec's own eases, made once per build and given to the tweens as functions. Made with the id "" on
   * purpose: GSAP's ease registry is one for the whole page, so a name would outlive this spec, and a name
   * like "power2.out" would replace GSAP's own (CustomEase registers whatever id it is given).
   */
  const eases = new Map<string, gsap.EaseFunction>();
  for (const [name, def] of Object.entries(spec.gsap?.eases ?? {})) {
    try {
      if ("custom" in def) {
        const read = parseCustomEase(def.custom);
        if ("error" in read) throw new Error(read.error);
        // Only M, C and numbers: the one form GSAP's parser reads the same on every call.
        eases.set(name, CustomEase.create("", customEaseData(read.points)));
      } else {
        const w = def.wiggle;
        eases.set(name, CustomWiggle.create("", { wiggles: w.wiggles ?? 10, type: w.type ?? "easeOut", ...(w.amplitudeEase ? { amplitudeEase: w.amplitudeEase } : {}), ...(w.timingEase ? { timingEase: w.timingEase } : {}) }));
      }
    } catch (e) {
      // CustomEase throws a bare string for data it cannot read.
      throw new Error(`The ease "${name}" could not be made: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const proxyFor = (key: string, names: string[], tw: GsapTween): Record<string, PropValue> => {
    const proxy = proxies.get(key) ?? proxies.set(key, {}).get(key)!;
    const bag = state[key] ?? {};
    for (const n of names) if (!(n in proxy)) proxy[n] = bag[n] ?? PART_START[n] ?? (tw.from?.[n] as PropValue) ?? (tw.to?.[n] as PropValue) ?? 0;
    return proxy;
  };

  /** Take back everything done to the nodes: also what a build that failed halfway had done by then. */
  // (Made empty and filled below: `gsap.context()` with no function returns the context in force, which is none.)
  const ctx = gsap.context(() => undefined);
  const undo = (): void => {
    ctx.revert();
    for (const f of flipped) {
      f.root.classList.remove(f.className);
      f.parts.forEach((node, i) => (f.styles[i] === null ? node.removeAttribute("style") : node.setAttribute("style", f.styles[i] ?? "")));
    }
    for (const b of broken) b.holder.textContent = b.text;
  };

  const build = (): void => {
    tl = gsap.timeline({ paused: true });
    for (const [name, t] of Object.entries(spec.gsap?.labels ?? {})) tl.addLabel(name, t);

    for (const p of plan) {
      const { tween: tw, timing } = p;
      // lazy: false: a value is written the moment the timeline is set to an instant, never a tick later.
      const common: Record<string, unknown> = { duration: timing.duration, ease: eases.get(p.ease) ?? p.ease, lazy: false,...(tw.stagger !== undefined ? { stagger: tw.stagger } : {}), ...(tw.repeat ? { repeat: tw.repeat, yoyo: tw.yoyo === true } : {}) };
      /**
       * One tween of the plan in the timeline, at the instant the shared plan gives it. It becomes two
       * or three GSAP tweens when its `from` values do not all behave alike: a property this tween is
       * the first to animate shows its `from` value from the start of the video; one that an earlier
       * tween has animated must wait its turn (see PlannedTween.heldFromStart). `more`: vars of its own.
       */
      const add = (targets: unknown, from: Record<string, unknown> | undefined, to: Record<string, unknown> | undefined, more: Record<string, unknown> = {}): gsap.core.Tween[] => {
        const t = targets as gsap.TweenTarget;
        const all = { ...common, ...more };
        const place = (made: gsap.core.Tween): gsap.core.Tween => {
          tl.add(made, timing.start);
          return made;
        };
        if (!from) return [place(gsap.to(t, { ...to, ...all }))];
        const out: gsap.core.Tween[] = [];
        for (const held of [true, false]) {
          const f = pick(from, (k) => p.heldFromStart.includes(specName(k)) === held);
          if (!f) continue;
          const goes = pick(to, (k) => k in f);
          out.push(place(goes ? gsap.fromTo(t, f, { ...goes, ...all, immediateRender: held }) : gsap.from(t, { ...f, ...all, immediateRender: held })));
        }
        const rest = pick(to, (k) => !(k in from));
        if (rest) out.push(place(gsap.to(t, { ...rest, ...all })));
        return out;
      };
      const [id] = tweenTargets(tw);

      if (p.kind === "flip" && tw.flip) {
        const root = dom.root(id);
        const parts = tw.flip.parts.map((name) => dom.part(id, name)).filter((n): n is Element => !!n);
        if (!root || parts.length === 0) {
          warnings.push(`The layout change of "${id}" could not be set up: its parts are not on the stage.`);
          continue;
        }
        // Flip writes sizes and places straight onto the parts and tidies up in callbacks, which never run on a
        // timeline that is only ever set to an instant. So their styles are kept here and put back in dispose().
        const styles = parts.map((node) => node.getAttribute("style"));
        // First, Last, Invert, Play: measure, change the layout, and let Flip animate from the old places to the new.
        const before = Flip.getState(parts, { props: "color,backgroundColor,borderRadius,opacity" });
        root.classList.add(tw.flip.className);
        flipped.push({ root, className: tw.flip.className, parts, styles });
        const anim = Flip.from(before, { ...common, absolute: tw.flip.absolute === true, scale: tw.flip.scale === true });
        tl.add(anim, timing.start);
        onNodes.push(anim);
        continue;
      }

      if (p.kind === "split" && tw.split) {
        const holder = dom.text(id);
        const need = splitTypes.get(id);
        if (!holder || !need) {
          warnings.push(`Text "${id}" could not be split: it is not on the stage.`);
          continue;
        }
        // SplitText keeps a `<br>` as the end of a line, but not a line break typed in the text.
        const text = holder.textContent ?? "";
        if (!splits.has(id) && text.includes("\n") && holder.childElementCount === 0) {
          broken.push({ holder, text });
          holder.replaceChildren(...text.split("\n").flatMap((line, i) => (i === 0 ? [line] : [holder.ownerDocument.createElement("br"), line])));
        }
        const split = splits.get(id) ?? splits.set(id, SplitText.create(holder, { type: [...need.types].join(","), aria: "none", ...(need.mask ? { mask: need.mask as "chars" | "words" | "lines" } : {}) })).get(id)!;
        const units = split[tw.split];
        if (!units.length) continue;
        let from = unitVars(tw.from);
        let to = unitVars(tw.to);
        // A blur cannot be worked out against "no filter": say what it starts or ends as.
        if (from?.filter && !to?.filter) to = { ...to, filter: "blur(0px)" };
        if (to?.filter && !from?.filter) from = { ...from, filter: "blur(0px)" };
        // An overshooting ease (back, a wiggle, an own curve) takes the blur below 0, which CSS refuses: it is 0.
        onNodes.push(...add(units, from, to, from?.filter ? { modifiers: { filter: (v: string) => String(v).replace(/blur\(\s*-[^)]*\)/g, "blur(0px)") } } : {}));
        continue;
      }

      if (p.kind === "draw") {
        // Only drawSVG takes over the line's dashes; a line that changes shape keeps its own `draw`.
        const draws = [tw.from, tw.to].some((v) => v && "drawSVG" in v);
        const node = tw.part ? dom.part(id, tw.part) : dom.path(id, draws);
        if (!node) {
          warnings.push(`The line "${id}${tw.part ? ` > ${tw.part}` : ""}" is not on the stage, so it cannot be drawn.`);
          continue;
        }
        // An overshooting ease would ask for less than none of the line (a dash SVG refuses) or more than all.
        const eased = draws ? (eases.get(p.ease) ?? gsap.parseEase(p.ease)) : undefined;
        const ends = eased ? { ease: (t: number): number => Math.min(1, Math.max(0, eased(t))) } : {};
        onNodes.push(...add(node, tw.from as Record<string, unknown> | undefined, tw.to as Record<string, unknown> | undefined, ends));
        continue;
      }

      // Properties of elements, or of one part of an html element.
      const strip = (vars: GsapVars | undefined): Record<string, unknown> | undefined => {
        if (!vars) return undefined;
        const { motionPath: _ride, ...rest } = vars;
        return Object.keys(rest).length ? rest : undefined;
      };
      const from = strip(tw.from);
      const to = strip(tw.to);
      const names = [...new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])];
      const keys = tweenTargets(tw).map((target) => (tw.part ? partKey(target, tw.part) : target));
      if (names.length) add(keys.map((key) => proxyFor(key, names, tw)), from, to);

      const ride = tw.to?.motionPath as GsapMotionPath | undefined;
      if (!ride) continue;
      const line = byId.get(ride.path);
      const [ox, oy] = ride.alignOrigin ?? [0.5, 0.5];
      const rotates = ride.autoRotate !== undefined && ride.autoRotate !== false;
      const made = tweenTargets(tw).map((target) => {
        const bag = state[target] ?? {};
        const { w, h } = dom.size(target);
        const rest = { x: bag.x ?? 0, y: bag.y ?? 0, rotate: bag.rotate ?? 0 };
        const lineX = line ? Number(line.props?.x ?? 0) : 0;
        const lineY = line ? Number(line.props?.y ?? 0) : 0;
        const [fx, fy] = originOf(byId.get(target));
        const proxy = { mx: Number(rest.x) + w * ox - lineX, my: Number(rest.y) + h * oy - lineY, mr: Number(rest.rotate) };
        rides.push({ key: target, proxy, start: timing.start, lineX, lineY, alignX: w * ox, alignY: h * oy, originX: w * fx, originY: h * fy, rotates, rest });
        return proxy;
      });
      add(made, undefined, { motionPath: { path: line ? (line.d ?? "") : ride.path, x: "mx", y: "my", rotation: "mr", autoRotate: ride.autoRotate ?? false, ...(ride.start !== undefined ? { start: ride.start } : {}), ...(ride.end !== undefined ? { end: ride.end } : {}) } });
    }

    // Run through once and back: every tween now knows where it starts, so any instant can be asked for in any order.
    tl.progress(1, true).progress(0, true);
  };
  try {
    ctx.add(build);
  } catch (e) {
    undo();
    throw e;
  }
  const ridesOf = new Map<string, PathRide[]>();
  for (const r of rides) (ridesOf.get(r.key) ?? ridesOf.set(r.key, []).get(r.key)!).push(r);
  for (const list of ridesOf.values()) list.sort((a, b) => a.start - b.start);

  const videoSeconds = spec.meta.durationMs / 1000;
  if (tl.duration() > videoSeconds + 0.001) warnings.push(`The gsap timeline runs for ${tl.duration().toFixed(2)} s, but the video ends at ${videoSeconds} s: what comes after is cut off.`);

  return {
    warnings,
    seek(seconds, into) {
      const at = Math.max(0, Math.min(tl.duration(), seconds));
      tl.time(at, true);
      for (const [key, proxy] of proxies) {
        const bag = (into[key] ??= {});
        for (const name of Object.keys(proxy)) if (name !== "_gsap") bag[name] = proxy[name];
      }
      // An element is where its latest ride puts it; before its first ride, where its own values do.
      for (const [key, list] of ridesOf) {
        const bag = (into[key] ??= {});
        const own = proxies.get(key);
        const r = list.filter((ride) => seconds >= ride.start - 1e-6).pop();
        if (!r) {
          bag.x = own?.x ?? list[0].rest.x;
          bag.y = own?.y ?? list[0].rest.y;
          if (list.some((ride) => ride.rotates)) bag.rotate = own?.rotate ?? list[0].rest.rotate;
          continue;
        }
        if (r.rotates) bag.rotate = r.proxy.mr;
        // The riding point stays on the path however the element is turned or scaled about its origin.
        const turn = (Number(bag.rotate ?? 0) * Math.PI) / 180;
        const vx = (r.alignX - r.originX) * Number(bag.scale ?? 1) * Number(bag.scaleX ?? 1);
        const vy = (r.alignY - r.originY) * Number(bag.scale ?? 1) * Number(bag.scaleY ?? 1);
        bag.x = r.proxy.mx + r.lineX - r.originX - (vx * Math.cos(turn) - vy * Math.sin(turn));
        bag.y = r.proxy.my + r.lineY - r.originY - (vx * Math.sin(turn) + vy * Math.cos(turn));
      }
    },
    signature: () => onNodes.map((a) => a.progress().toFixed(4)).join(","),
    dispose: undo,
  };
}
