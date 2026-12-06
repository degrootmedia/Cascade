/**
 * The `gsap` block of a spec: sequenced motion, written the way GSAP's own
 * timeline is. The stage page turns it into ONE paused `gsap.timeline()` and
 * sets its time from the video's time (stage/gsap-timeline.ts); nothing ever
 * plays by the clock.
 *
 * Inside the block the vocabulary and the units are GSAP's: seconds, ease
 * names like "power2.out", the position parameter ("<", ">", "+=0.5", a
 * label). The rest of the spec stays in milliseconds. The properties a tween
 * animates are the spec's own (x, y, rotate, opacity, ...), so one catalog
 * covers tracks and tweens.
 *
 * A tween is one of four kinds:
 *   state  - properties of elements (or of a part of an html element)
 *   split  - the characters, words or lines of a text (SplitText)
 *   draw   - drawSVG or morphSVG on a path
 *   flip   - a layout change inside an html element (Flip)
 *
 * Pure (no GSAP here): the validator, the editor and the stage share the
 * timing this file works out, so they cannot disagree about when a tween runs.
 */
import { ELEMENT_PROPS, FIXED_PROPS, ID_RE, NAMED_EASES, PART_PROPS, PATH_RE, UNIT_PROPS, is3dElement, own, valueError, type MographElement, type PropValue } from "./spec.js";
import { wiggleSpacing } from "./wiggle-timing.js";

export interface GsapStagger {
  /** Seconds between one target and the next. */
  each?: number;
  /** Seconds from the first target's start to the last one's. */
  amount?: number;
  from?: "start" | "center" | "end" | "edges";
}

export interface GsapMotionPath {
  /** SVG path data in stage pixels, or the id of a `shape` element with `shape: "path"`. */
  path: string;
  autoRotate?: boolean | number;
  /** Which point of the element rides the path, as fractions of its size. Default [0.5, 0.5]: its middle. */
  alignOrigin?: [number, number];
  start?: number;
  end?: number;
}

export interface GsapMorph {
  /** SVG path data of the shape to turn into. */
  shape: string;
  type?: "linear" | "rotational";
  map?: "size" | "position" | "complexity";
  shapeIndex?: number;
  smooth?: number;
  curveMode?: boolean;
}

export type GsapVars = Record<string, PropValue | GsapMotionPath | GsapMorph>;

export interface GsapFlip {
  /** `data-part` names of the nodes that change place or size. */
  parts: string[];
  /** Class added to the root of the element's markup: the layout after the change is the one its CSS gives with this class. */
  className: string;
  absolute?: boolean;
  scale?: boolean;
}

export interface GsapTween {
  /** Element id, or several (animated one after another with `stagger`). */
  target: string | string[];
  /** `html` elements only: the `data-part` name of a node inside the markup. */
  part?: string;
  /** `text` elements only: animate each character, word or line (SplitText). */
  split?: "chars" | "words" | "lines";
  /** With `split`: each unit is clipped to its own box, for reveals from below. */
  mask?: boolean;
  from?: GsapVars;
  to?: GsapVars;
  flip?: GsapFlip;
  /** Seconds. */
  duration?: number;
  ease?: string;
  stagger?: number | GsapStagger;
  /** GSAP's position parameter: seconds from the start, or "<", ">", "+=0.5", "-=0.2", "<0.2", "label", "label+=1". */
  position?: number | string;
  repeat?: number;
  yoyo?: boolean;
}

/** CustomWiggle's types, without "random": that one is different on every render. */
export const WIGGLE_TYPES = ["easeOut", "easeInOut", "anticipate", "uniform"] as const;

/**
 * An ease of the spec's own, defined once in `gsap.eases` and used by its name.
 *   custom - a CustomEase curve: four numbers of a CSS Bezier, or path data in M and C from 0,0 to 1,1
 *   wiggle - a CustomWiggle: it swings to the `to` values and back to where it started
 */
export type GsapEaseDef = { custom: string } | { wiggle: { wiggles?: number; type?: (typeof WIGGLE_TYPES)[number]; amplitudeEase?: string; timingEase?: string } };

export interface GsapBlock {
  /** Named instants, in seconds, for use as positions. */
  labels?: Record<string, number>;
  defaults?: { duration?: number; ease?: string };
  /** Eases of the spec's own, by name. The names mean something in this spec only: nothing is registered with GSAP. */
  eases?: Record<string, GsapEaseDef>;
  tweens: GsapTween[];
}

/** GSAP's own defaults, used when neither the tween nor `defaults` says. */
export const GSAP_DEFAULTS = { duration: 0.5, ease: "power1.out" };

export const GSAP_LIMITS = {
  maxTweens: 400, maxTargets: 60, maxDuration: 600, maxStagger: 60, maxRepeat: 200, maxFlipParts: 60,
  maxEases: 20, maxEaseSegments: 64, maxEaseData: 4000, maxWiggles: 30, minFramesPerWiggle: 4,
};

/** The eases GSAP documents as built in. ("linear" is not one of them: it is "none".) */
const EASE_RE = /^(none|(power[1-4]|sine|expo|circ|bounce)(\.(in|out|inOut))?|back(\.(in|out|inOut))?(\(\s*\d+(\.\d+)?\s*\))?|elastic(\.(in|out|inOut))?(\(\s*\d+(\.\d+)?\s*(,\s*\d+(\.\d+)?\s*)?\))?|steps\(\s*\d{1,3}\s*\))$/;
export const isGsapEase = (v: unknown): boolean => typeof v === "string" && EASE_RE.test(v);
const EASE_HELP = '"none", "power1" to "power4", "sine", "expo", "circ", "back", "elastic", "bounce" (each with .in, .out or .inOut, for example "power2.out", "back.out(1.7)"), or "steps(12)"';

// ---- eases of the spec's own -------------------------------------------------

/** A name in `gsap.eases`: no dots or brackets, so it can never read as "x.out" or "x(1.7)". */
const EASE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** Every name in GSAP's ease registry, with the plugins' (lower case: the registry has "Power2" and "power2"). */
const GSAP_EASE_NAMES = new Set(["none", "linear", "power0", "power1", "power2", "power3", "power4", "quad", "cubic", "quart", "quint", "strong", "sine", "expo", "circ", "back", "elastic", "bounce", "steps", "steppedease", "wiggle", "custom", "customease", "customwiggle", "custombounce", "slow", "rough", "exposcale"]);
const WIGGLE_KEYS = ["wiggles", "type", "amplitudeEase", "timingEase"];
/** CustomWiggle's count when none is given. */
const WIGGLES = 10;
/** How far a curve may overshoot, as for a track's Bezier handles. */
const CURVE_Y: [number, number] = [-3, 4];
/** The least time between two points of a curve. GSAP's lookup table has one entry per step of the smallest gap. */
const CURVE_STEP = 0.001;
const CURVE_FORMS = 'give four numbers "x1,y1,x2,y2" (a Bezier, as in CSS) or path data "M0,0 C x1,y1 x2,y2 1,1"';
const CURVE_SEGMENTS = "after M0,0 each segment is three points (six numbers: two handles, then where it ends)";

/**
 * Read the data of a `custom` ease: four numbers ("x1,y1,x2,y2", or CSS's
 * "cubic-bezier(...)"), or path data in M and C. Gives the points of the
 * curve from 0,0 to 1,1, three per segment after the first, or what is wrong
 * in words that follow "gsap.eases.<name>.custom: ".
 *
 * The validator and the stage both read the data here, so GSAP is only ever
 * given what customEaseData() writes from these points.
 */
export function parseCustomEase(data: unknown): { points: number[] } | { error: string } {
  if (typeof data !== "string" || !data.trim()) return { error: `${CURVE_FORMS}.` };
  if (data.length > GSAP_LIMITS.maxEaseData) return { error: `at most ${GSAP_LIMITS.maxEaseData} characters.` };
  const css = /^\s*cubic-bezier\(([^()]*)\)\s*$/.exec(data);
  const tokens: string[] = [];
  let apart = true;
  for (const [all, letter, num, gap] of (css ? css[1] : data).matchAll(/([MC])|(-?(?:\d+(?:\.\d*)?|\.\d+))|([\s,]+)|[^]/g)) {
    if (gap) apart = true;
    else if (letter) {
      tokens.push(letter);
      apart = true;
    } else if (num) {
      if (!apart) return { error: 'numbers need a comma or a space between them ("0.5,-0.2", not "0.5-0.2").' };
      tokens.push(num);
      apart = false;
    } else return { error: `only M and C (absolute, upper case) are read, as GSAP's ease editor writes a curve; "${all}" is not. Write M0,0 C x1,y1 x2,y2 x,y ... ending at 1,1, or four numbers "x1,y1,x2,y2".` };
  }
  const points = tokens.filter((t) => t !== "M" && t !== "C").map(Number);

  if (css || points.length === tokens.length) {
    if (points.length !== 4 || points.length !== tokens.length) return { error: `${CURVE_FORMS}; got ${points.length} number${points.length === 1 ? "" : "s"}.` };
    const [x1, y1, x2, y2] = points;
    if (![x1, x2].every((x) => x >= 0 && x <= 1) || ![y1, y2].every((y) => y >= CURVE_Y[0] && y <= CURVE_Y[1])) return { error: `x1 and x2 are times, from 0 to 1; y1 and y2 from ${CURVE_Y[0]} to ${CURVE_Y[1]}.` };
    return { points: [0, 0, x1, y1, x2, y2, 1, 1] };
  }

  // Path data: M and its point, then C and the segments. A C may be written again between two segments.
  const shape = 'write path data as M0,0, then C and the segments: "M0,0 C x1,y1 x2,y2 x,y ..." (one M, at the start).';
  const isNumber = (t: string | undefined): boolean => t !== undefined && t !== "M" && t !== "C";
  if (tokens[0] !== "M" || !isNumber(tokens[1]) || !isNumber(tokens[2]) || tokens[3] !== "C") return { error: shape };
  let count = 0;
  for (const t of tokens.slice(4)) {
    if (t === "M") return { error: shape };
    if (t !== "C") count++;
    else if (count === 0 || count % 6 !== 0) return { error: `${CURVE_SEGMENTS}; a C may come only between two segments.` };
  }
  if (count === 0 || count % 6 !== 0) return { error: `${CURVE_SEGMENTS}; got ${count} number${count === 1 ? "" : "s"}.` };
  const segments = count / 6;
  if (segments > GSAP_LIMITS.maxEaseSegments) return { error: `at most ${GSAP_LIMITS.maxEaseSegments} segments; this has ${segments}.` };

  // GSAP would take another start or end and flip and rescale the curve to fit (CustomEase.js, _normalize).
  if (points[0] !== 0 || points[1] !== 0) return { error: "the curve must start at M0,0 (no time passed, nothing moved yet)." };
  if (points[points.length - 2] !== 1 || points[points.length - 1] !== 1) return { error: 'the curve must end at 1,1, so the tween lands on its "to" values. For motion that comes back, use a "wiggle", or "repeat": 1 with "yoyo".' };
  // Points that go back in time GSAP drops without a word: the curve would not be the one written.
  for (let k = 1; k <= segments; k++) {
    const [x0, x3] = [points[6 * k - 6], points[6 * k]];
    if (x3 - x0 < CURVE_STEP - 1e-9) return { error: `the end of segment ${k} (x ${x3}) must lie later in time than the one before (x ${x0}), by at least ${CURVE_STEP}: time only moves forward.` };
  }
  // Handles between the ends in time keep the whole segment moving forward in time.
  for (let k = 1; k <= segments; k++) {
    const [x0, a, b, x3] = [points[6 * k - 6], points[6 * k - 4], points[6 * k - 2], points[6 * k]];
    if ([a, b].some((x) => x < x0 || x > x3)) return { error: `the handles of segment ${k} (x ${a}, ${b}) must lie between its ends in time (${x0} to ${x3}); GSAP drops what goes back in time.` };
  }
  const y = points.find((v, i) => i % 2 === 1 && (v < CURVE_Y[0] || v > CURVE_Y[1]));
  if (y !== undefined) return { error: `y must be from ${CURVE_Y[0]} to ${CURVE_Y[1]} (overshoot); got ${y}.` };
  return { points };
}

/**
 * The points of a curve as the data CustomEase is given: M, C and plain
 * numbers only. GSAP 3.15 reads any other path command through a regular
 * expression that keeps its place between calls, so the same data mixing C
 * with another command is read differently every second time.
 */
export function customEaseData(points: number[]): string {
  const pairs: string[] = [];
  for (let i = 2; i < points.length; i += 2) pairs.push(`${points[i]},${points[i + 1]}`);
  return `M${points[0]},${points[1]} C${pairs.join(" ")}`;
}

/** How the editor and a model read an ease name: an ease of the spec's own says what it is. */
function easeWords(block: GsapBlock, ease: string): string {
  const def = own(block.eases ?? {}, ease);
  if (!def) return ease;
  if (!("wiggle" in def)) return `${ease} (own curve)`;
  const n = def.wiggle.wiggles ?? WIGGLES;
  return `${ease} (a wiggle, ${n} swing${n === 1 ? "" : "s"}, back to the start)`;
}

/** Check `gsap.eases`. Names only: what uses them is checked with the tweens. */
function validateEases(raw: unknown, err: (m: string) => void): void {
  if (!isObj(raw)) return err('gsap.eases must be an object of names and curves, for example { "settle": { "custom": "0.2,0.8,0.3,1" }, "shake": { "wiggle": { "wiggles": 6 } } }.');
  const names = Object.keys(raw);
  if (names.length > GSAP_LIMITS.maxEases) return err(`gsap.eases has ${names.length} curves; the limit is ${GSAP_LIMITS.maxEases}.`);
  // Read here, not when the file loads: spec.ts and this file import each other.
  const trackEases = new Set<string>(NAMED_EASES.map((n) => n.toLowerCase()));
  for (const [name, def] of Object.entries(raw)) {
    const at = `gsap.eases.${name}`;
    const taken = GSAP_EASE_NAMES.has(name.toLowerCase()) ? "a GSAP" : trackEases.has(name.toLowerCase()) ? "a track" : "";
    if (!EASE_NAME_RE.test(name)) err(`gsap.eases: "${name}" is not an ease name (letters, digits, _ and -, starting with a letter, at most 40 characters; no dots or brackets).`);
    else if (taken) err(`gsap.eases: "${name}" is ${taken} ease name; give your curve a name of its own, for example "${name}Soft".`);
    else if (isObj(def) && "bounce" in def) err(`${at}.bounce: CustomBounce is not available. Use "bounce.out", or draw the bounce as a "custom" curve.`);
    else if (isObj(def) && Object.keys(def).length === 1 && "custom" in def) {
      const read = parseCustomEase(def.custom);
      if ("error" in read) err(`${at}.custom: ${read.error}`);
    } else if (!(isObj(def) && Object.keys(def).length === 1 && isObj(def.wiggle))) {
      err(`${at} must be { "custom": "x1,y1,x2,y2" or path data "M0,0 C..." } or { "wiggle": { "wiggles": 6, "type": "easeOut" } }.`);
    } else {
      const w = def.wiggle;
      const stray = Object.keys(w).filter((k) => !WIGGLE_KEYS.includes(k));
      if (stray.length) err(`${at}.wiggle takes wiggles, type, amplitudeEase and timingEase, not ${stray.join(", ")}.`);
      if (w.wiggles !== undefined && !(isNum(w.wiggles) && Number.isInteger(w.wiggles) && w.wiggles >= 1 && w.wiggles <= GSAP_LIMITS.maxWiggles)) err(`${at}.wiggle.wiggles must be a whole number from 1 to ${GSAP_LIMITS.maxWiggles}.`);
      // "random" would give a different wiggle on every render.
      if (w.type !== undefined && !(WIGGLE_TYPES as readonly unknown[]).includes(w.type)) err(`${at}.wiggle.type must be easeOut, easeInOut, anticipate or uniform${w.type === "random" ? " (random is not allowed: every render must be the same)" : ""}.`);
      for (const k of ["amplitudeEase", "timingEase"] as const) if (w[k] !== undefined && !isGsapEase(w[k])) err(`${at}.wiggle.${k} must be a GSAP ease name like "power2.in"; your own eases cannot be used here.`);
    }
  }
}

export type TweenKind = "flip" | "split" | "draw" | "state";
const DRAW_KEYS = ["drawSVG", "morphSVG"];

export function tweenKind(tw: GsapTween): TweenKind {
  if (tw.flip) return "flip";
  if (tw.split) return "split";
  return [tw.from, tw.to].some((v) => v && DRAW_KEYS.some((k) => k in v)) ? "draw" : "state";
}

export const tweenTargets = (tw: GsapTween): string[] => (Array.isArray(tw.target) ? tw.target : [tw.target]);

/** How many things a tween animates one after another: the units of a split text, or its targets. */
export function tweenUnits(tw: GsapTween, byId: ReadonlyMap<string, MographElement>): number {
  // A layout change is spread over the parts that move.
  if (tw.flip) return Array.isArray(tw.flip.parts) ? tw.flip.parts.length : 1;
  if (!tw.split) return tweenTargets(tw).length;
  const text = byId.get(tweenTargets(tw)[0])?.text ?? "";
  // Letters as a reader sees them, which is how SplitText cuts them: an emoji made of several code points is one.
  if (tw.split === "chars") return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].filter((s) => /\S/.test(s.segment)).length;
  // Lines are known for certain only once the text is laid out; the line breaks written in it are the best count there is here.
  return tw.split === "words" ? text.split(/\s+/).filter(Boolean).length : text.split("\n").length;
}

/** Seconds from the first unit's start to the last unit's start (never less than GSAP makes it). */
function staggerSpread(stagger: GsapTween["stagger"], units: number): number {
  if (stagger === undefined || units <= 1) return 0;
  if (typeof stagger === "number") return stagger * (units - 1);
  return stagger.amount ?? (stagger.each ?? 0) * (units - 1);
}

export interface TweenTiming {
  /** Seconds from the start of the video. */
  start: number;
  /** One run of one unit. */
  duration: number;
  /** When the last repeat of the whole sequence (every unit) ends. */
  end: number;
  units: number;
}

const REL = /^([+-])=(\d*\.?\d+)$/;
const ANCHOR = /^([<>])(?:(?:([+-])=)?(-?\d*\.?\d+))?$/;
const LABEL = /^([A-Za-z_][A-Za-z0-9_-]*)(?:([+-])=(\d*\.?\d+))?$/;
const round = (s: number): number => Math.round(s * 1e6) / 1e6;

/**
 * When every tween runs. GSAP's position parameter, resolved here so the
 * editor can draw a tween where the stage plays it: the stage is given these
 * start times as plain numbers.
 */
export function resolveGsap(block: GsapBlock, byId: ReadonlyMap<string, MographElement>): { timings: TweenTiming[]; errors: string[]; end: number } {
  const timings: TweenTiming[] = [];
  const errors: string[] = [];
  const labels = block.labels ?? {};
  let prevStart = 0;
  let prevEnd = 0;
  let end = 0;
  block.tweens.forEach((tw, i) => {
    const duration = tw.duration ?? block.defaults?.duration ?? GSAP_DEFAULTS.duration;
    const units = tweenUnits(tw, byId);
    const p = tw.position;
    let start: number | null = null;
    if (p === undefined) start = end;
    else if (typeof p === "number") start = p;
    else {
      const rel = REL.exec(p);
      const anchor = ANCHOR.exec(p);
      const label = LABEL.exec(p);
      if (rel) start = end + (rel[1] === "-" ? -1 : 1) * Number(rel[2]);
      else if (anchor) start = (anchor[1] === "<" ? prevStart : prevEnd) + (anchor[3] === undefined ? 0 : (anchor[2] === "-" ? -1 : 1) * Number(anchor[3]));
      else if (label && own(labels, label[1]) !== undefined) start = labels[label[1]] + (label[3] === undefined ? 0 : (label[2] === "-" ? -1 : 1) * Number(label[3]));
      else if (label) errors.push(`gsap.tweens[${i}].position "${p}": there is no label "${label[1]}" in gsap.labels.`);
      else errors.push(`gsap.tweens[${i}].position "${p}" is not a position: use seconds from the start (1.5), "<" (with the tween before), ">" (after it), "<0.2", "+=0.5", "-=0.2", or a label.`);
    }
    if (start !== null && start < 0) {
      errors.push(`gsap.tweens[${i}].position "${String(p)}" puts the tween ${round(-start)} s before the start of the video.`);
      start = null;
    }
    const at = round(start ?? end);
    // As GSAP does it: a staggered tween is one sequence (the last unit starts `spread` after the first), and `repeat` plays that whole sequence again.
    const t: TweenTiming = { start: at, duration, end: round(at + (duration + staggerSpread(tw.stagger, units)) * ((tw.repeat ?? 0) + 1)), units };
    timings.push(t);
    prevStart = t.start;
    prevEnd = t.end;
    end = Math.max(end, t.end);
  });
  return { timings, errors, end };
}

/** What a tween writes to: one key per target and property. Two tweens with a key in common animate the same thing. */
export function tweenKeys(tw: GsapTween): string[] {
  const kind = tweenKind(tw);
  if (kind === "flip") return [];
  const props = new Set<string>();
  for (const vars of [tw.from, tw.to]) {
    for (const [k, v] of Object.entries(vars ?? {})) {
      if (k !== "motionPath") props.add(k);
      else for (const p of ["x", "y", ...((v as GsapMotionPath).autoRotate !== undefined && (v as GsapMotionPath).autoRotate !== false ? ["rotate"] : [])]) props.add(p);
    }
  }
  const where = (id: string): string => (kind === "split" ? `${id}@split` : kind === "draw" ? `${id}::${tw.part ?? ""}#draw` : tw.part ? `${id}::${tw.part}` : id);
  return tweenTargets(tw).flatMap((id) => [...props].map((p) => `${where(id)}|${p}`));
}

export interface PlannedTween {
  tween: GsapTween;
  kind: TweenKind;
  timing: TweenTiming;
  ease: string;
  /**
   * The properties whose `from` values show before the tween starts: those
   * this tween is the first to animate, on every one of its targets (an
   * entrance stays hidden until it begins). A property an earlier tween has
   * animated waits its turn, so this one does not undo what came before.
   */
  heldFromStart: string[];
}

/** Everything the stage needs to build the timeline: each tween with its kind, its time and its ease. */
export function planGsap(block: GsapBlock, elements: MographElement[]): PlannedTween[] {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const { timings } = resolveGsap(block, byId);
  const first = new Map<string, number>();
  const order = block.tweens.map((_, i) => i).sort((a, b) => timings[a].start - timings[b].start || a - b);
  for (const i of order) for (const key of tweenKeys(block.tweens[i])) if (!first.has(key)) first.set(key, i);
  return block.tweens.map((tween, i) => ({
    tween,
    kind: tweenKind(tween),
    timing: timings[i],
    ease: tween.ease ?? block.defaults?.ease ?? GSAP_DEFAULTS.ease,
    heldFromStart: Object.keys(tween.from ?? {}).filter((prop) => {
      const keys = tweenKeys(tween).filter((key) => key.endsWith(`|${prop}`));
      return keys.length > 0 && keys.every((key) => first.get(key) === i);
    }),
  }));
}

/** One line for a log or a model: how much the block animates and until when. */
export function describeGsap(block: GsapBlock, elements: MographElement[]): string {
  const { end } = resolveGsap(block, new Map(elements.map((e) => [e.id, e])));
  const mine = Object.entries(block.eases ?? {}).map(([name, def]) => `${name} (${"wiggle" in def ? "wiggle" : "curve"})`);
  return `gsap: ${block.tweens.length} tween${block.tweens.length === 1 ? "" : "s"}, the last ends at ${Math.round(end * 1000)} ms${mine.length ? `; own eases: ${mine.join(", ")}` : ""}`;
}

export interface GsapStep {
  /** Short: what moves and how. */
  label: string;
  /** The same in a sentence, with its times and ease. */
  what: string;
  startMs: number;
  endMs: number;
}

/** The tweens of a block as the editor's timeline shows them: one row each, in the order written. */
export function gsapSteps(block: GsapBlock, elements: MographElement[]): GsapStep[] {
  const sec = (s: number): string => `${Math.round(s * 100) / 100}`;
  return planGsap(block, elements).map(({ tween: tw, kind, timing, ease }) => {
    const names = `${tweenTargets(tw).join(", ")}${tw.part ? ` › ${tw.part}` : ""}`;
    const does =
      kind === "flip"
        ? "layout change"
        : kind === "split"
          ? `each ${tw.split === "chars" ? "letter" : tw.split === "words" ? "word" : "line"}`
          : kind === "draw"
            ? tw.to && "morphSVG" in tw.to
              ? "changes shape"
              : "draws on"
            : Object.keys({ ...tw.from, ...tw.to })
                .map((k) => (k === "motionPath" ? "follows a path" : k))
                .join(", ");
    return {
      label: `${names} · ${does}`,
      what: `${names}: ${does}, ${sec(timing.start)} to ${sec(timing.end)} s, ease ${easeWords(block, ease)}${timing.units > 1 ? `, ${timing.units} one after another` : ""}`,
      startMs: timing.start * 1000,
      endMs: timing.end * 1000,
    };
  });
}

// ---- validation ------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const TWEEN_KEYS = ["target", "part", "split", "mask", "from", "to", "flip", "duration", "ease", "stagger", "position", "repeat", "yoyo"];
/** What a model used to GSAP's DOM vocabulary writes, and what it is called here. */
const RENAMED: Record<string, string> = { rotation: "rotate", autoAlpha: "opacity", alpha: "opacity", backgroundColor: "fill" };
const PART_NEEDS_BOTH = ["width", "height", "color", "fill"];
const DRAW_RE = /^\d+(\.\d+)?%( \d+(\.\d+)?%)?$/;
const CLASS_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/;

/**
 * Path data GSAP reads as path data. Two letters in a row (other than after a
 * closing Z) are not path data, and GSAP would take such a string for a CSS
 * selector and fail on it.
 */
const isPathData = (v: unknown): v is string => typeof v === "string" && PATH_RE.test(v) && v.length <= 8000 && /^\s*[Mm]/.test(v) && !/[A-Ya-y][A-Za-z]/.test(v);

const hasPart = (el: MographElement, part: string): boolean => new RegExp(`data-part\\s*=\\s*["']${part}["']`).test(el.html ?? "");

export interface GsapContext {
  byId: ReadonlyMap<string, MographElement>;
  /** The spec's tracks as written (they may still be invalid). */
  tracks: unknown;
  durationMs: number;
  /** Frames per second, for what must last some frames to be seen; 0 when it is not known. */
  fps: number;
}

/**
 * Check a `gsap` block. Like the rest of the validator, every message names
 * the JSON path and what would be accepted: the reader is a model.
 */
export function validateGsap(raw: unknown, ctx: GsapContext, err: (m: string) => void): void {
  if (!isObj(raw)) return err('gsap must be an object: { "tweens": [ { "target", "to", "duration", "ease", "position" } ] }.');
  for (const k of Object.keys(raw)) if (!["labels", "defaults", "eases", "tweens"].includes(k)) err(`gsap.${k} is not part of the gsap block (labels, defaults, eases, tweens).`);
  const seconds = ctx.durationMs / 1000;
  const msHint = " The gsap block is in seconds, not milliseconds.";

  // Every name in gsap.eases is known to the tweens, also one whose curve is wrong: one mistake, one message.
  if (raw.eases !== undefined) validateEases(raw.eases, err);
  const eases: Record<string, unknown> = isObj(raw.eases) ? raw.eases : {};
  const ownEase = (v: unknown): boolean => typeof v === "string" && Object.prototype.hasOwnProperty.call(eases, v);
  const easeError = (v: unknown, at: string): string | null => {
    if (isGsapEase(v) || ownEase(v)) return null;
    const define = (name: string, def: string): string => `${at}: a curve is defined once in gsap.eases and used by name: "eases": { "${name}": ${def} }, then "ease": "${name}".`;
    if (typeof v === "string" && /^\s*(M\s*-?[\d.]|cubic-bezier\(|-?[\d.])/.test(v)) return define("myCurve", `{ "custom": ${JSON.stringify(v.length <= 80 ? v.trim() : "M0,0 C...")} }`);
    if (typeof v === "string" && /^CustomEase\b/.test(v)) return define("myCurve", '{ "custom": "M0,0 C..." }');
    if (typeof v === "string" && /^(CustomWiggle|wiggle)\b/i.test(v)) return define("shake", '{ "wiggle": { "wiggles": 6 } }');
    const names = Object.keys(eases);
    return `${at} "${String(v)}" is not a GSAP ease${names.length ? ` or a name in gsap.eases (${names.join(", ")})` : ""}. Use ${EASE_HELP}, or define it in gsap.eases.`;
  };
  /** The settings of a wiggle of the spec's own, or nothing for any other ease. */
  const wiggleOf = (v: unknown): Record<string, unknown> | undefined => {
    const def = ownEase(v) ? eases[v as string] : undefined;
    return isObj(def) && Object.keys(def).length === 1 && isObj(def.wiggle) ? def.wiggle : undefined;
  };

  if (raw.labels !== undefined) {
    if (!isObj(raw.labels)) err('gsap.labels must be an object of names and seconds, for example { "map": 2.5 }.');
    else
      for (const [name, t] of Object.entries(raw.labels)) {
        if (!LABEL.test(name) || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) err(`gsap.labels: "${name}" is not a label name (letters, digits, _ and -, starting with a letter).`);
        else if (!isNum(t) || t < 0 || t > seconds) err(`gsap.labels.${name} must be a time in seconds inside the video (0 to ${seconds}).${isNum(t) && t > seconds ? msHint : ""}`);
      }
  }
  if (raw.defaults !== undefined) {
    if (!isObj(raw.defaults)) err('gsap.defaults must be an object, for example { "duration": 0.6, "ease": "power2.out" }.');
    else {
      for (const k of Object.keys(raw.defaults)) if (k !== "duration" && k !== "ease") err(`gsap.defaults.${k} is not supported (duration, ease).`);
      const d = raw.defaults.duration;
      if (d !== undefined && (!isNum(d) || d <= 0 || d > GSAP_LIMITS.maxDuration)) err(`gsap.defaults.duration must be seconds above 0.`);
      const ease = raw.defaults.ease;
      const why = ease === undefined ? null : easeError(ease, "gsap.defaults.ease");
      if (why) err(why);
      else if (wiggleOf(ease)) err(`gsap.defaults.ease "${String(ease)}" is a wiggle, which comes back to where it started; name it on the tweens that shake, not in defaults.`);
    }
  }

  const tweens = raw.tweens;
  if (!Array.isArray(tweens) || tweens.length === 0) return err("gsap.tweens must be a non-empty array of tweens.");
  if (tweens.length > GSAP_LIMITS.maxTweens) return err(`gsap.tweens has ${tweens.length} entries; the limit is ${GSAP_LIMITS.maxTweens}.`);

  const tracks = (Array.isArray(ctx.tracks) ? ctx.tracks : []).filter(isObj);
  const tracked = (id: string, property: string, part?: string): boolean => tracks.some((t) => t.target === id && t.property === property && (t.part ?? "") === (part ?? "") && t.stagger === undefined);
  const flipped = new Set<string>();
  let sound = true;

  tweens.forEach((tw, i) => {
    const at = `gsap.tweens[${i}]`;
    const bad = (m: string): void => {
      sound = false;
      err(m);
    };
    if (!isObj(tw)) return bad(`${at} must be an object { target, to, duration, ease, position }.`);

    // Mistakes carried over from GSAP on a web page, each with what to do here.
    if ("scrollTrigger" in tw) return bad(`${at}.scrollTrigger: a video does not scroll, so there is no ScrollTrigger. Place the tween in time with "position".`);
    if ("delay" in tw) return bad(`${at}.delay: place the tween with "position" (seconds from the start, or "<", ">", "+=0.5") instead of a delay.`);
    for (const k of ["onComplete", "onStart", "onUpdate", "paused", "immediateRender", "overwrite"]) if (k in tw) return bad(`${at}.${k} is not supported: the app builds and drives the timeline itself.`);
    const stray = Object.keys(tw).filter((k) => !TWEEN_KEYS.includes(k));
    if (stray.length) return bad(`${at}: ${stray.join(", ")} must be inside "to" or "from", for example "to": { "${stray[0]}": ${JSON.stringify(tw[stray[0]])} }.`);

    const ids = Array.isArray(tw.target) ? tw.target : [tw.target];
    if (ids.length === 0 || ids.length > GSAP_LIMITS.maxTargets || ids.some((id) => typeof id !== "string")) return bad(`${at}.target must be an element id, or an array of 1 to ${GSAP_LIMITS.maxTargets} ids.`);
    if (new Set(ids).size !== ids.length) return bad(`${at}.target names an element twice.`);
    const els = ids.map((id) => ctx.byId.get(id as string));
    const missing = ids.find((_, n) => !els[n]);
    if (missing !== undefined) return bad(`${at}.target "${String(missing)}" is not an element id.`);
    const targets = els as MographElement[];
    const el = targets[0];

    const d = tw.duration;
    if (d !== undefined && (!isNum(d) || d <= 0 || d > GSAP_LIMITS.maxDuration)) bad(`${at}.duration must be seconds above 0.${isNum(d) && d > 60 ? msHint : ""}`);
    const why = tw.ease === undefined ? null : easeError(tw.ease, `${at}.ease`);
    if (why) bad(why);
    // A wiggle ends where it started, which no other ease does.
    const wiggle = wiggleOf(tw.ease);
    if (wiggle) {
      const name = String(tw.ease);
      if (tw.flip !== undefined) bad(`${at}: a flip cannot use the wiggle "${name}": the parts would end where they started, not in the new layout.`);
      else if (tw.from !== undefined) bad(`${at}.ease "${name}" is a wiggle: it swings to the "to" values and back to where it started, so it takes "to" only, not "from".`);
      const swings = wiggle.wiggles ?? WIGGLES;
      const time = d ?? (isObj(raw.defaults) ? raw.defaults.duration : undefined) ?? GSAP_DEFAULTS.duration;
      const frames = isNum(time) ? time * ctx.fps : 0;
      const least = GSAP_LIMITS.minFramesPerWiggle;
      // Where the swings fall: evenly, or bunched by "anticipate" or a timingEase (wiggle-timing.ts).
      const timing = { type: typeof wiggle.type === "string" ? wiggle.type : undefined, timingEase: isGsapEase(wiggle.timingEase) ? (wiggle.timingEase as string) : undefined };
      const spacing = (n: number): number => wiggleSpacing({ ...timing, wiggles: n });
      if (isNum(swings) && Number.isInteger(swings) && swings >= 1 && swings <= GSAP_LIMITS.maxWiggles && frames > 0 && spacing(swings) * frames < least - 1e-9) {
        const gap = spacing(swings);
        const even = Math.abs(gap * swings - 1) < 1e-9;
        const count = (n: number): string => `${n} wiggle${n === 1 ? "" : "s"}`;
        /** The most swings, up to `from`, that are `least` frames apart with this timing. */
        const most = (t: { type?: string; timingEase?: string }, from: number): number => {
          let n = from;
          while (n > 0 && wiggleSpacing({ ...t, wiggles: n }) * frames < least - 1e-9) n--;
          return n;
        };
        const back = gap <= 1e-9;
        const why = even ? "" : back ? ` (its timingEase "${timing.timingEase}" puts two swings at the same instant, or one before the one before it)` : ` (${timing.timingEase ? `its timingEase "${timing.timingEase}"` : '"anticipate"'} bunches them: the closest two are ${(gap * frames).toFixed(1)} frames apart)`;
        let fix: string;
        if (timing.timingEase !== undefined && (back || most(timing, swings - 1) === 0)) {
          // The timingEase is what refuses it, whatever the count: swings evenly spaced instead.
          const n = most({ timingEase: "none" }, swings);
          fix = `Use "timingEase": "none" instead (evenly spaced swings)${n === swings ? "" : n ? ` with at most ${count(n)}, or a longer duration` : " and a longer duration"}`;
        } else {
          const n = most(timing, swings - 1);
          fix = n ? `Use at most ${count(n)}, or a longer duration` : "Use a longer duration";
        }
        bad(`${at}: the wiggle "${name}" makes ${swings} swing${swings === 1 ? "" : "s"} in ${String(time)} s, fewer than ${least} frames each at ${ctx.fps} fps${why}, which shows as flicker. ${fix}.`);
      }
    }
    if (tw.repeat !== undefined && (!isNum(tw.repeat) || !Number.isInteger(tw.repeat) || tw.repeat < 0 || tw.repeat > GSAP_LIMITS.maxRepeat)) bad(`${at}.repeat must be a whole number from 0 to ${GSAP_LIMITS.maxRepeat}. A video has an end, so -1 (forever) is not allowed: give the number of repeats that fills the time.`);
    if (tw.yoyo !== undefined && typeof tw.yoyo !== "boolean") bad(`${at}.yoyo must be true or false.`);
    if (tw.position !== undefined && !(isNum(tw.position) ? tw.position >= 0 : typeof tw.position === "string" && (REL.test(tw.position) || ANCHOR.test(tw.position) || LABEL.test(tw.position)))) {
      bad(`${at}.position must be seconds from the start (1.5), "<", ">", "<0.2", "+=0.5", "-=0.2", or a label.`);
    }
    const st = tw.stagger;
    if (st !== undefined) {
      if (isNum(st) ? st < 0 || st > GSAP_LIMITS.maxStagger : !isObj(st)) bad(`${at}.stagger must be seconds between one target and the next (0.05), or { "each": 0.05, "from": "center" }.${isNum(st) && st > 10 ? msHint : ""}`);
      else if (isObj(st)) {
        if (Object.keys(st).some((k) => !["each", "amount", "from"].includes(k))) bad(`${at}.stagger takes each, amount and from only.`);
        if ((st.each === undefined) === (st.amount === undefined)) bad(`${at}.stagger needs "each" (seconds between targets) or "amount" (seconds for all of them), not both.`);
        for (const k of ["each", "amount"] as const) if (st[k] !== undefined && (!isNum(st[k]) || (st[k] as number) < 0 || (st[k] as number) > GSAP_LIMITS.maxStagger)) bad(`${at}.stagger.${k} must be seconds, 0 or more.`);
        // "random" would give a different order on every render.
        if (st.from !== undefined && !["start", "center", "end", "edges"].includes(st.from as string)) bad(`${at}.stagger.from must be start, center, end or edges${st.from === "random" ? " (random is not allowed: every render must be the same)" : ""}.`);
      }
      if (!tw.split && !tw.flip && ids.length < 2) bad(`${at}.stagger needs something to spread over: "split" on a text, or several ids in "target".`);
    }

    const vars: Array<["from" | "to", Record<string, unknown>]> = [];
    for (const k of ["from", "to"] as const) {
      if (tw[k] === undefined) continue;
      if (!isObj(tw[k]) || Object.keys(tw[k] as object).length === 0) bad(`${at}.${k} must be an object of properties and values, for example { "opacity": 0, "y": 40 }.`);
      else vars.push([k, tw[k] as Record<string, unknown>]);
    }
    const names = [...new Set(vars.flatMap(([, v]) => Object.keys(v)))];

    if (tw.flip !== undefined) {
      const f = tw.flip;
      if (vars.length || tw.split !== undefined || tw.part !== undefined) return bad(`${at}: a flip has no "from", "to", "split" or "part"; the layout change is the class in flip.className.`);
      if (ids.length !== 1 || el.type !== "html") return bad(`${at}.flip needs one html element as its target.`);
      if (!isObj(f) || !Array.isArray(f.parts) || f.parts.length === 0 || f.parts.length > GSAP_LIMITS.maxFlipParts || typeof f.className !== "string" || !CLASS_RE.test(f.className)) return bad(`${at}.flip must be { "parts": ["card1", "card2"], "className": "open" }: the data-part names that move, and the class that gives the new layout.`);
      for (const p of f.parts) if (typeof p !== "string" || !ID_RE.test(p) || !hasPart(el, p)) return bad(`${at}.flip.parts: "${String(p)}" is not a data-part in element "${el.id}".`);
      for (const k of ["absolute", "scale"] as const) if (f[k] !== undefined && typeof f[k] !== "boolean") bad(`${at}.flip.${k} must be true or false.`);
      if (flipped.has(el.id)) return bad(`${at}: element "${el.id}" already has a flip. One layout change per html element: the second would be measured against the first one's result.`);
      flipped.add(el.id);
      return;
    }
    if (vars.length === 0) return bad(`${at} needs "to" (where it goes), "from" (where it comes from), or both.`);

    if (tw.split !== undefined) {
      if (!["chars", "words", "lines"].includes(tw.split as string)) return bad(`${at}.split must be chars, words or lines.`);
      if (ids.length !== 1 || el.type !== "text") return bad(`${at}.split needs one text element as its target.`);
      if (tw.part !== undefined) return bad(`${at}: "part" is for html elements, "split" for text elements.`);
      if (el.split && el.split !== "none") return bad(`${at}: text "${el.id}" already has "split": "${el.split}" for stagger tracks. Take that field out to animate it with gsap, or use the stagger tracks.`);
      if (tracked(el.id, "chars")) return bad(`${at}: text "${el.id}" has a "chars" (typewriter) track, which cannot be combined with "split".`);
      if (tw.mask !== undefined && typeof tw.mask !== "boolean") bad(`${at}.mask must be true or false.`);
      for (const [side, v] of vars)
        for (const [k, value] of Object.entries(v)) {
          const kind = own(UNIT_PROPS, k);
          if (!kind) bad(`${at}.${side}.${k} cannot be animated on split text${own(RENAMED, k) ? ` (it is called "${RENAMED[k]}" here)` : ""}; the properties are ${Object.keys(UNIT_PROPS).join(", ")}.`);
          else if (valueError(kind, value)) bad(`${at}.${side}.${k} ${valueError(kind, value)}.`);
        }
      return;
    }
    if (tw.mask !== undefined) bad(`${at}.mask only works with "split".`);

    if (names.some((k) => DRAW_KEYS.includes(k))) {
      if (names.length !== 1) return bad(`${at}: ${names.find((k) => DRAW_KEYS.includes(k))} needs a tween of its own; put ${names.filter((k) => !DRAW_KEYS.includes(k)).join(", ")} in another tween.`);
      const key = names[0];
      const onPath = el.type === "shape" && el.shape === "path" && tw.part === undefined;
      const onPart = el.type === "html" && typeof tw.part === "string" && ID_RE.test(tw.part) && hasPart(el, tw.part);
      if (ids.length !== 1 || !(onPath || onPart)) return bad(`${at}.${key} needs one target that is a line: a shape element with "shape": "path", or an html element with "part" naming an SVG path in its markup.`);
      if (key === "drawSVG" && tracked(el.id, "draw")) return bad(`${at}: "${el.id}" has a "draw" track; use the track or drawSVG, not both.`);
      for (const [side, v] of vars) {
        const value = v[key];
        if (key === "drawSVG") {
          if (!(value === 0 || (typeof value === "string" && DRAW_RE.test(value)))) bad(`${at}.${side}.drawSVG is the part of the line that shows, in percent: "0%" (nothing), "100%" (all of it), or "20% 80%" (from and to). Got ${JSON.stringify(value)}.`);
        } else if (side === "from") bad(`${at}.from.morphSVG: put the shape to turn into in "to"; the line starts as its own "d".`);
        else {
          const m = isObj(value) ? value : { shape: value };
          if (!isPathData(m.shape)) bad(`${at}.to.morphSVG must be SVG path data starting with M (or { "shape": path data, "type": "rotational" }).`);
          if (m.type !== undefined && m.type !== "linear" && m.type !== "rotational") bad(`${at}.to.morphSVG.type must be linear or rotational.`);
          if (m.map !== undefined && !["size", "position", "complexity"].includes(m.map as string)) bad(`${at}.to.morphSVG.map must be size, position or complexity.`);
          for (const k of ["shapeIndex", "smooth"] as const) if (m[k] !== undefined && !isNum(m[k])) bad(`${at}.to.morphSVG.${k} must be a number.`);
          if (m.curveMode !== undefined && typeof m.curveMode !== "boolean") bad(`${at}.to.morphSVG.curveMode must be true or false.`);
        }
      }
      return;
    }

    // A state tween: properties of elements, or of one part of an html element.
    if (tw.part !== undefined) {
      if (ids.length !== 1 || el.type !== "html" || typeof tw.part !== "string" || !ID_RE.test(tw.part)) return bad(`${at}.part is only for one html element and must name a data-part.`);
      if (!hasPart(el, tw.part)) return bad(`${at}.part "${tw.part}" is not in element "${el.id}": add data-part="${tw.part}" to the node you want to move.`);
    }
    for (const target of targets) {
      const catalog = tw.part !== undefined ? PART_PROPS : ELEMENT_PROPS[target.type];
      const what = tw.part !== undefined ? "an html part" : `a ${target.type} element`;
      for (const [side, v] of vars) {
        for (const [k, value] of Object.entries(v)) {
          if (k === "motionPath") {
            const mp = value;
            if (side === "from") bad(`${at}.from.motionPath: put the path in "to".`);
            else if (tw.part !== undefined || is3dElement(target) || target.type === "particles") bad(`${at}.to.motionPath moves a whole 2D element; "${target.id}" is ${what}.`);
            else if (!isObj(mp) || typeof mp.path !== "string") bad(`${at}.to.motionPath must be { "path": SVG path data or the id of a path shape, "autoRotate": true }.`);
            else {
              const ref = ctx.byId.get(mp.path);
              if (!(ref ? ref.type === "shape" && ref.shape === "path" : isPathData(mp.path))) bad(`${at}.to.motionPath.path must be SVG path data in stage pixels (starting with M, then L, C, Q commands), or the id of a shape element with "shape": "path".`);
              else if (ref && !isPathData(ref.d)) bad(`${at}.to.motionPath.path: the "d" of "${ref.id}" is not path data that can be followed (it must start with M and have numbers between its commands).`);
              if (mp.autoRotate !== undefined && typeof mp.autoRotate !== "boolean" && !isNum(mp.autoRotate)) bad(`${at}.to.motionPath.autoRotate must be true, false, or degrees to add.`);
              const o = mp.alignOrigin;
              if (o !== undefined && !(Array.isArray(o) && o.length === 2 && o.every(isNum))) bad(`${at}.to.motionPath.alignOrigin must be two fractions of the element's size, for example [0.5, 0.5] for its middle.`);
              for (const k2 of ["start", "end"] as const) if (mp[k2] !== undefined && (!isNum(mp[k2]) || (mp[k2] as number) < 0 || (mp[k2] as number) > 1)) bad(`${at}.to.motionPath.${k2} must be from 0 to 1 (how far along the path).`);
              for (const p of ["x", "y", ...(mp.autoRotate !== undefined && mp.autoRotate !== false ? ["rotate"] : [])]) if (tracked(target.id, p)) bad(`${at}: "${target.id}" follows a path, which sets its ${p}; remove the ${p} track.`);
            }
            continue;
          }
          const kind = own(catalog, k);
          if (!kind) bad(`${at}.${side}.${k} cannot be animated on ${what}${own(RENAMED, k) && own(catalog, RENAMED[k]) ? ` (it is called "${RENAMED[k]}" here)` : ""}; its properties are ${Object.keys(catalog).join(", ")}.`);
          else if (tw.part === undefined && FIXED_PROPS[target.type]?.includes(k)) bad(`${at}.${side}.${k}: "${k}" of a ${target.type} element is set once, in its props, and cannot be animated.`);
          else if (valueError(kind, value)) bad(`${at}.${side}.${k} ${valueError(kind, value)}.`);
          else if (tracked(target.id, k, tw.part as string | undefined)) bad(`${at}: ${target.id}${tw.part ? ` > ${String(tw.part)}` : ""}.${k} is animated by a track as well. One property is animated by a track or by gsap, not both.`);
        }
      }
      if (tw.part !== undefined) for (const k of PART_NEEDS_BOTH) if (names.includes(k) && vars.length < 2) bad(`${at}: "${k}" of a part needs both "from" and "to" (the app cannot read where it starts).`);
    }
  });

  if (!sound) return;
  // A layout change is measured once, when the video loads. A part that something else also moves would be measured wherever it happened to be.
  (tweens as GsapTween[]).forEach((tw, i) => {
    if (!tw.flip) return;
    const [id] = tweenTargets(tw);
    for (const part of tw.flip.parts) {
      const other = (tweens as GsapTween[]).findIndex((o) => !o.flip && o.part === part && tweenTargets(o).includes(id));
      const why = `a part that a flip moves cannot have ${other >= 0 ? "another tween" : "a track"} of its own. Animate a node around it or inside it instead.`;
      if (other >= 0) err(`gsap.tweens[${other}]: "${id} > ${part}" is moved by the flip in gsap.tweens[${i}]; ${why}`);
      else if (tracks.some((t) => t.target === id && t.part === part)) err(`gsap.tweens[${i}].flip.parts: "${id} > ${part}" has a part track; ${why}`);
    }
  });
  const { timings, errors } = resolveGsap(raw as unknown as GsapBlock, ctx.byId);
  errors.forEach(err);
  // From the moment an element rides a path, the path says where it is (and which way it faces).
  (tweens as GsapTween[]).forEach((tw, i) => {
    const ride = tw.to?.motionPath as GsapMotionPath | undefined;
    if (!ride || tw.part !== undefined) return;
    const set = ["x", "y", ...(ride.autoRotate !== undefined && ride.autoRotate !== false ? ["rotate"] : [])];
    for (const id of tweenTargets(tw)) {
      (tweens as GsapTween[]).forEach((o, n) => {
        if (n === i || o.part !== undefined || tweenKind(o) !== "state" || !tweenTargets(o).includes(id) || timings[n].start < timings[i].start) return;
        const clash = set.find((p) => (o.from && p in o.from) || (o.to && p in o.to));
        if (clash) err(`gsap.tweens[${n}]: "${id}" rides a path from ${timings[i].start} s (gsap.tweens[${i}]), which sets its ${clash} from then on. Move it before the ride, or continue with another motionPath.`);
      });
    }
  });
  timings.forEach((t, i) => {
    const hint = t.start > seconds * 20 || t.duration > 60 ? msHint : "";
    if (t.start >= seconds) err(`gsap.tweens[${i}] starts at ${t.start} s, but the video is ${seconds} s long.${hint}`);
    else if (t.end > seconds + 1e-6) err(`gsap.tweens[${i}] ends at ${t.end} s, after the end of the video (${seconds} s). Shorten it, start it earlier, or make the video longer.${hint}`);
  });
}
