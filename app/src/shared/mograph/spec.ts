/**
 * The Mograph timeline spec: the one JSON document the agent writes, the
 * editor edits and the renderer plays. Plain data only: no functions, no
 * script. What moves is a track of keyframes or a tween of the optional `gsap`
 * block (gsap-block.ts); everything else is static description.
 *
 * Versioned: `version` is bumped only for a change an older reader would
 * misread, and `loadSpec` migrates older documents forward (MIGRATIONS).
 * Additions that an older reader can ignore do not bump it.
 *
 * This file is pure (no DOM, no Electron, no animation library) so main, the
 * renderer, the stage page and tests all share it.
 */

import { describeGsap, validateGsap, type GsapBlock } from "./gsap-block.js";
import { ICON_NAMES } from "./icons.js";
import { LOTTIE_PREFIX, LOTTIE_STARTERS, PARTICLE_PRESETS } from "./library.js";
import { PARTICLE_DIRECTIONS, PARTICLE_LIMITS } from "./particles.js";
import { postErrors, type PostBlock } from "./post.js";
import { MAX_SIDE, MIN_SIDE, outputSize, resolutionError } from "./output.js";

export const MOGRAPH_SPEC_VERSION = 1;

export type MographKind = "2d" | "3d" | "explainer";
export type ApproachId = "recreate-html" | "screenshots" | "capture" | "pictures" | "three" | "explainer";
export const APPROACH_IDS: ApproachId[] = ["recreate-html", "screenshots", "capture", "pictures", "three", "explainer"];
/** Each approach as Mograph Suite's header names it. */
export const APPROACH_WORDS: Record<ApproachId, string> = {
  "recreate-html": "Interface mock-up",
  screenshots: "Demo from screenshots",
  capture: "Demo from a capture",
  pictures: "Animated pictures",
  three: "3D scene",
  explainer: "Explainer",
};

export type ElementType = "text" | "shape" | "image" | "video" | "lottie" | "particles" | "html" | "group" | "cursor" | "highlight" | "icon" | "mesh" | "model" | "light" | "camera";

export type EaseSpec =
  | string
  | { type: "bezier"; x1: number; y1: number; x2: number; y2: number }
  | { type: "spring"; mass?: number; stiffness?: number; damping?: number; velocity?: number }
  | { type: "steps"; steps: number; from?: "start" | "end" }
  | { type: "irregular"; steps: number; randomness?: number; seed?: number }
  | { type: "hold" };

export type PropValue = number | string;

/** What a track or a folder of the timeline can be marked with, and how the editor draws it. It is never in the picture. */
export const COLOR_TAGS = { red: "#e5534b", orange: "#f0883e", yellow: "#e3c341", green: "#57ab5a", teal: "#2fb5ad", blue: "#4c8dff", purple: "#a371f7", pink: "#e275ad" } as const;
export type ColorTag = keyof typeof COLOR_TAGS;

export interface Keyframe {
  /** Milliseconds from the start of the video. */
  t: number;
  value: PropValue;
  /** How the value moves from the previous keyframe to this one. */
  ease?: EaseSpec;
}

export interface MographTrack {
  /** Element id. */
  target: string;
  /** `html` elements only: the `data-part` name of a node inside the markup. */
  part?: string;
  property: string;
  keyframes: Keyframe[];
  /** Split `text` only: each unit (word, char, line) starts this many ms after the previous one. */
  stagger?: number;
}

/** When something is on screen, in ms: hidden before `in` and from `out` on. Absent: from the start, to the end. See span.ts. */
export interface Trim {
  in?: number;
  out?: number;
}

/** (`in` and `out`: not for a video clip or a Lottie animation, which have `start` and `length`, and not for a camera.) */
export interface MographElement extends Trim {
  id: string;
  type: ElementType;
  /** Label shown in the editor. */
  name?: string;
  /**
   * Id of the element this one moves, turns and scales with, and is hidden and trimmed with: in 2D any element but a
   * particle layer (x, y then count from its top-left corner before it turns), in 3D a mesh or a model. Only a `group`
   * parent also passes on its opacity, blur and clip. See parenting.ts.
   */
  parent?: string;
  /** Turned off: not drawn, not heard and not recorded, and neither is anything inside it. */
  hidden?: boolean;
  /** Folder of the timeline the editor lists it under. Only tidiness: it changes nothing in the picture. */
  folder?: string;
  /** Color of its track in the editor. Only tidiness, like `folder`. */
  colorTag?: ColorTag;
  /** Transform origin for rotate/scale. */
  origin?: string;
  /** Values that hold for the whole video unless a track animates them. */
  props?: Record<string, PropValue>;
  // text
  text?: string;
  fontFamily?: string;
  fontWeight?: number;
  italic?: boolean;
  align?: "left" | "center" | "right";
  lineHeight?: number;
  split?: "none" | "words" | "chars" | "lines";
  // shape
  shape?: "rect" | "ellipse" | "path";
  d?: string;
  // image, video, model, lottie ("lottie:<starter>" or a project file)
  src?: string;
  // video and lottie (all in ms; see clip.ts): shown from `start` for `length`; a video begins `trim` into its file
  start?: number;
  length?: number;
  trim?: number;
  /** How fast the clip, a Lottie animation, a model's own animation or a particle layer runs (1 = as made). */
  speed?: number;
  // lottie: start again when it ends; one color for every fill and stroke
  loop?: boolean;
  tint?: string;
  // particles: which preset, how many (1 = the preset's own count), their colors, where they head, and the seed of their random numbers
  preset?: string;
  density?: number;
  colors?: string[];
  direction?: string;
  seed?: number;
  /** Loudness of the clip's own sound, 0 to 1. Absent: silent. */
  volume?: number;
  // html
  html?: string;
  css?: string;
  // group
  clip?: boolean;
  // cursor
  style?: "arrow" | "pointer" | "dot";
  // highlight
  mode?: "outline" | "spotlight" | "fill";
  // icon
  icon?: string;
  // mesh
  geometry?: "box" | "sphere" | "plane" | "cylinder" | "cone" | "torus";
  /** mesh: what the shape needs (1 to 3 numbers). particles: smallest and largest particle, in pixels. */
  size?: number[];
  // model: which of the file's own animations plays (absent: the first; "none": it stands still)
  animation?: string;
  // light
  light?: "ambient" | "directional" | "point" | "spot";
}

export interface MographSpec {
  version: number;
  kind: MographKind;
  /** Which way of making the video the agent chose, and why. */
  approach: { id: ApproachId; reason: string };
  meta: {
    title: string;
    /** The layout: every position and size in the spec is in these pixels. */
    width: number;
    height: number;
    /** Short side of the recorded video, in pixels. Absent: recorded at the layout's own size. See output.ts. */
    resolution?: number;
    fps: number;
    durationMs: number;
    background: string;
  };
  /** Draw order: later elements are in front. */
  elements: MographElement[];
  tracks: MographTrack[];
  /** By name (a folder itself is only a name its elements share): how the editor marks a folder, and when what is in it is on screen. */
  folders?: Record<string, { colorTag?: ColorTag } & Trim>;
  /** Voiceover script, by start time. */
  narration?: Array<{ t: number; text: string }>;
  /** Set by the app when a voiceover has been generated; the agent never writes it. */
  voiceover?: { file: string; text: string; voiceId: string; durationMs: number };
  /** Sequenced motion on one GSAP timeline (gsap-block.ts). Absent: tracks only. */
  gsap?: GsapBlock;
  /** What is done to the picture of the 3D scene after it is drawn (post.ts). Absent: nothing. */
  post?: PostBlock;
}

// ---- property catalog ------------------------------------------------------

type PropKind = "number" | "color";
const N: PropKind = "number";
const C: PropKind = "color";

const BOX = { x: N, y: N, scale: N, scaleX: N, scaleY: N, rotate: N, opacity: N, blur: N } as const;

/** Every property an element type accepts, in `props` and as a track. */
export const ELEMENT_PROPS: Record<ElementType, Record<string, PropKind>> = {
  text: { ...BOX, width: N, fontSize: N, letterSpacing: N, color: C, chars: N },
  shape: { ...BOX, width: N, height: N, radius: N, fill: C, stroke: C, strokeWidth: N, draw: N },
  image: { ...BOX, width: N, height: N, radius: N },
  video: { ...BOX, width: N, height: N, radius: N },
  lottie: { ...BOX, width: N, height: N },
  particles: { x: N, y: N, width: N, height: N, opacity: N },
  html: { ...BOX, width: N, height: N },
  group: { ...BOX, width: N, height: N },
  cursor: { x: N, y: N, scale: N, rotate: N, opacity: N, press: N },
  highlight: { x: N, y: N, width: N, height: N, scale: N, rotate: N, opacity: N, radius: N, stroke: C, strokeWidth: N, fill: C, dim: N },
  icon: { ...BOX, width: N, height: N, color: C, strokeWidth: N, draw: N },
  mesh: { x: N, y: N, z: N, rotX: N, rotY: N, rotZ: N, scale: N, scaleX: N, scaleY: N, scaleZ: N, color: C, opacity: N, metalness: N, roughness: N, glow: N },
  model: { x: N, y: N, z: N, rotX: N, rotY: N, rotZ: N, scale: N, scaleX: N, scaleY: N, scaleZ: N, opacity: N },
  light: { x: N, y: N, z: N, intensity: N, color: C },
  camera: { x: N, y: N, z: N, targetX: N, targetY: N, targetZ: N, fov: N },
};

/** Properties a named part inside an `html` element accepts. */
export const PART_PROPS: Record<string, PropKind> = { x: N, y: N, scale: N, scaleX: N, scaleY: N, rotate: N, opacity: N, width: N, height: N, color: C, fill: C };

/** Properties a staggered track may animate on each unit of a split text. */
/** Properties that are set once, in `props`, and cannot be animated: a particle layer's box is what its particles are made for. */
export const FIXED_PROPS: Partial<Record<ElementType, string[]>> = { particles: ["width", "height"] };

export const UNIT_PROPS: Record<string, PropKind> = { x: N, y: N, scale: N, rotate: N, opacity: N, blur: N, color: C };

/** The value a property has when neither `props` nor a track sets it. */
export const PROP_DEFAULTS: Record<string, PropValue> = {
  x: 0, y: 0, z: 0, scale: 1, scaleX: 1, scaleY: 1, scaleZ: 1, rotate: 0, rotX: 0, rotY: 0, rotZ: 0, opacity: 1, blur: 0,
  radius: 0, strokeWidth: 0, draw: 1, press: 0, dim: 0.6, fontSize: 48, letterSpacing: 0, chars: -1,
  color: "#ffffff", fill: "transparent", stroke: "transparent",
  intensity: 1, metalness: 0, roughness: 0.6, fov: 50, targetX: 0, targetY: 0, targetZ: 0,
};

export const THREE_TYPES: ElementType[] = ["mesh", "model", "light", "camera"];
export const is3dElement = (e: { type: ElementType }): boolean => THREE_TYPES.includes(e.type);

/**
 * Why `parent` cannot hold `child`, or null. In 2D any element but a particle layer can be a parent; in 3D a mesh or
 * a model. The two worlds are drawn apart, so neither holds the other. (Loops: parentLoops.)
 */
export function parentKindError(child: MographElement, parent: MographElement): string | null {
  if (parent.type === "particles") return `Element "${child.id}" has parent "${parent.id}", a particle layer, which cannot be a parent.`;
  if (is3dElement(child)) return parent.type === "mesh" || parent.type === "model" ? null : `Element "${child.id}" has parent "${parent.id}", which must be a mesh or model.`;
  if (is3dElement(parent)) return `Element "${child.id}" has parent "${parent.id}", a 3D element; a 2D element's parent must be another 2D element (not a particle layer).`;
  return null;
}

/**
 * Every loop of parents, once, each starting from its member that comes first in `elements`. Elements that only sit
 * below a loop are not in it. (Something that is its own parent is said on its own.)
 */
export function parentLoops(elements: MographElement[]): string[][] {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const order = new Map(elements.map((e, i) => [e.id, i]));
  const seen = new Set<string>();
  const loops: string[][] = [];
  for (const el of elements) {
    const path: string[] = [];
    for (let p: MographElement | undefined = el; p && !seen.has(p.id); p = p.parent !== undefined ? byId.get(p.parent) : undefined) {
      const at = path.indexOf(p.id);
      if (at >= 0) {
        const loop = path.slice(at);
        if (loop.length > 1) {
          const first = loop.reduce((best, id, i) => (order.get(id)! < order.get(loop[best])! ? i : best), 0);
          loops.push([...loop.slice(first), ...loop.slice(0, first)]);
        }
        break;
      }
      path.push(p.id);
    }
    for (const id of path) seen.add(id);
  }
  return loops;
}

export const NAMED_EASES = [
  "linear",
  "inQuad", "outQuad", "inOutQuad", "inCubic", "outCubic", "inOutCubic", "inQuart", "outQuart", "inOutQuart",
  "inQuint", "outQuint", "inOutQuint", "inSine", "outSine", "inOutSine", "inExpo", "outExpo", "inOutExpo",
  "inCirc", "outCirc", "inOutCirc", "inBack", "outBack", "inOutBack", "inElastic", "outElastic", "inOutElastic",
  "inBounce", "outBounce", "inOutBounce",
] as const;

export const ORIGINS = ["center", "top left", "top", "top right", "left", "right", "bottom left", "bottom", "bottom right"];

export const LIMITS = {
  minSize: MIN_SIDE, maxSize: MAX_SIDE, minFps: 1, maxFps: 60, minDurationMs: 100, maxDurationMs: 600_000,
  maxElements: 300, maxTracks: 1200, maxKeyframes: 240, maxText: 4000, maxHtml: 60_000, maxCss: 40_000, maxPath: 8000, maxErrors: 25,
  minSpeed: 0.25, maxSpeed: 4, maxTrimMs: 3_600_000, maxFolder: 60,
};

// ---- validation ------------------------------------------------------------

export const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/deg]+\)|transparent)$/;
const FONT_RE = /^[A-Za-z0-9 ,'"_-]{1,200}$/;
export const PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9\s,.eE+-]+$/;
const ASSET_RE = /^assets\/[A-Za-z0-9 _.()-]+\.(png|jpe?g|webp|gif|svg)$/i;
const VIDEO_RE = /^assets\/[A-Za-z0-9 _.()-]+\.mp4$/i;
const MODEL_RE = /^assets\/[A-Za-z0-9 _.()-]+\.glb$/i;
/** A Lottie animation of the project. The double extension keeps it apart from the notes the app stores beside other files (`clip.mp4.json`). */
export const LOTTIE_FILE_RE = /^assets\/[A-Za-z0-9 _.()-]+\.lottie\.json$/i;
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A catalog entry by name. Names every object has ("constructor", "toString") are not entries. */
export const own = <T>(table: Record<string, T>, key: unknown): T | undefined => (typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** What makes markup or a stylesheet unsafe or untimed. Returns the reason, or null. */
export function unsafeMarkupReason(html: string): string | null {
  if (/<\s*(script|iframe|object|embed|link|meta|base|form|style|audio|video)\b/i.test(html)) return "contains a tag that is not allowed (script, style, iframe, object, embed, link, meta, base, form, audio, video)";
  if (/\son[a-z]+\s*=/i.test(html)) return "contains an event handler attribute (on...=)";
  if (/javascript\s*:/i.test(html)) return "contains a javascript: URL";
  if (/(src|href|srcset|xlink:href)\s*=\s*["']?\s*(https?:)?\/\//i.test(html)) return "loads something from the network; use assets/ files or inline data";
  // Inline style attributes follow the stylesheet rules too.
  return unsafeCssReason(html, true);
}

export function unsafeCssReason(css: string, inline = false): string | null {
  if (/@import|@font-face|@keyframes/i.test(css)) return "uses @import, @font-face or @keyframes";
  if (/\b(animation|transition)(-[a-z-]+)?\s*:/i.test(css)) return "uses CSS animation or transition; all motion must be tracks";
  if (/url\(\s*["']?\s*(?!data:image\/)/i.test(css)) return "uses url() for something other than an inline data:image";
  if (/expression\s*\(|behavior\s*:|-moz-binding/i.test(css)) return "uses a scripting CSS feature";
  if (!inline && /<\/?\s*style/i.test(css)) return "contains a style tag";
  return null;
}

function easeError(e: unknown): string | null {
  if (e === undefined) return null;
  if (typeof e === "string") return (NAMED_EASES as readonly string[]).includes(e) ? null : `unknown ease "${e}"`;
  if (!isObj(e)) return "ease must be a name or an object with a type";
  const pos = (k: string, min: number, max: number, need = false): string | null => {
    const v = e[k];
    if (v === undefined) return need ? `${e.type} ease needs ${k}` : null;
    return isNum(v) && v >= min && v <= max ? null : `${e.type} ease ${k} must be a number from ${min} to ${max}`;
  };
  switch (e.type) {
    case "bezier":
      return pos("x1", 0, 1, true) ?? pos("y1", -3, 4, true) ?? pos("x2", 0, 1, true) ?? pos("y2", -3, 4, true);
    case "spring":
      return pos("mass", 0.05, 100) ?? pos("stiffness", 1, 2000) ?? pos("damping", 0.1, 500) ?? pos("velocity", -100, 100);
    case "steps":
      return pos("steps", 1, 120, true) ?? (e.from === undefined || e.from === "start" || e.from === "end" ? null : 'steps ease from must be "start" or "end"');
    case "irregular":
      return pos("steps", 1, 120, true) ?? pos("randomness", 0, 4) ?? pos("seed", 0, 4294967295);
    case "hold":
      return null;
    default:
      return `unknown ease type "${String(e.type)}" (use a name, or bezier, spring, steps, irregular, hold)`;
  }
}

/** Whether a text is a color the spec accepts (what the editor checks before applying a typed color). */
export const isColor = (v: unknown): boolean => typeof v === "string" && COLOR_RE.test(v.trim());

export function valueError(kind: PropKind, v: unknown): string | null {
  if (kind === "number") return isNum(v) ? null : `must be a number, got ${JSON.stringify(v)}`;
  return typeof v === "string" && COLOR_RE.test(v.trim()) ? null : `must be a color like "#1a2b3c" or "rgba(0,0,0,0.5)", got ${JSON.stringify(v)}`;
}

/** Units a split text breaks into. Shared by the validator, the timeline and the renderer. */
export function splitUnits(text: string, mode: MographElement["split"]): string[] {
  if (mode === "chars") return Array.from(text);
  if (mode === "lines") return text.split("\n");
  if (mode === "words") return text.split(/(\s+)/).filter((w) => w.length > 0 && !/^\s+$/.test(w));
  return [text];
}

export type ValidationResult = { ok: true; spec: MographSpec } | { ok: false; errors: string[] };

/**
 * Check a candidate spec. Every message names the JSON path and what would be
 * accepted, because the reader is usually a model that must fix it.
 */
export function validateSpec(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const err = (m: string) => {
    if (errors.length < LIMITS.maxErrors) errors.push(m);
  };
  if (!isObj(raw)) return { ok: false, errors: ["The spec must be a JSON object."] };
  if (raw.version !== MOGRAPH_SPEC_VERSION) err(`version must be ${MOGRAPH_SPEC_VERSION}.`);
  const kind = raw.kind ?? "2d";
  if (kind !== "2d" && kind !== "3d" && kind !== "explainer") err('kind must be "2d", "3d" or "explainer".');

  const approach = raw.approach;
  if (!isObj(approach) || !APPROACH_IDS.includes(approach.id as ApproachId)) err(`approach.id must be one of: ${APPROACH_IDS.join(", ")}.`);
  else if (typeof approach.reason !== "string" || approach.reason.trim().length < 8) err("approach.reason must say in a sentence why this approach fits the request.");

  const meta = raw.meta;
  let durationMs = 0;
  if (!isObj(meta)) err("meta is required: { title, width, height, fps, durationMs, background }.");
  else {
    if (typeof meta.title !== "string" || !meta.title.trim()) err("meta.title must be a non-empty string.");
    for (const k of ["width", "height"] as const) {
      const v = meta[k];
      if (!isNum(v) || !Number.isInteger(v) || v < LIMITS.minSize || v > LIMITS.maxSize || v % 2 !== 0) err(`meta.${k} must be an even whole number from ${LIMITS.minSize} to ${LIMITS.maxSize}.`);
    }
    if (meta.resolution !== undefined && isNum(meta.width) && isNum(meta.height)) {
      const why = resolutionError({ width: meta.width, height: meta.height }, meta.resolution);
      if (why) err(`meta.resolution ${why}.`);
    }
    if (!isNum(meta.fps) || !Number.isInteger(meta.fps) || meta.fps < LIMITS.minFps || meta.fps > LIMITS.maxFps) err(`meta.fps must be a whole number from ${LIMITS.minFps} to ${LIMITS.maxFps}.`);
    if (!isNum(meta.durationMs) || meta.durationMs < LIMITS.minDurationMs || meta.durationMs > LIMITS.maxDurationMs) err(`meta.durationMs must be from ${LIMITS.minDurationMs} to ${LIMITS.maxDurationMs}.`);
    else durationMs = meta.durationMs;
    if (valueError("color", meta.background)) err(`meta.background ${valueError("color", meta.background)}.`);
  }
  const trimErrors = (x: Record<string, unknown>, at: string): void => {
    if (x.in !== undefined && !(isNum(x.in) && x.in >= 0 && x.in < Math.max(1, durationMs))) err(`${at}.in must be when it appears, in ms, inside the video.`);
    // (It may be after the end: the video was longer once.)
    if (x.out !== undefined && !(isNum(x.out) && x.out > (isNum(x.in) ? x.in : 0))) err(`${at}.out must be when it disappears, in ms, after it appears.`);
  };

  const byId = new Map<string, MographElement>();
  // Every id written in elements, also on an entry that is wrong in itself (that one says so on its own).
  const written = new Set<string>();
  const elements = raw.elements;
  if (!Array.isArray(elements)) err("elements must be an array.");
  else if (elements.length === 0) err("A video needs at least one object (elements is empty).");
  else if (elements.length > LIMITS.maxElements) err(`elements has ${elements.length} entries; the limit is ${LIMITS.maxElements}.`);
  else {
    elements.forEach((el, i) => {
      const at = `elements[${i}]`;
      if (!isObj(el)) return err(`${at} must be an object.`);
      const id = el.id;
      if (typeof id === "string") written.add(id);
      if (typeof id !== "string" || !ID_RE.test(id)) return err(`${at}.id must start with a letter and use only letters, digits, _ and -.`);
      if (byId.has(id)) return err(`${at}.id "${id}" is used twice; ids must be unique.`);
      const type = el.type as ElementType;
      const catalog = own(ELEMENT_PROPS, type);
      if (!catalog) return err(`${at}.type "${String(el.type)}" is not an element type (${Object.keys(ELEMENT_PROPS).join(", ")}).`);
      byId.set(id, el as unknown as MographElement);
      if (el.origin !== undefined && !ORIGINS.includes(el.origin as string)) err(`${at}.origin must be one of: ${ORIGINS.join(", ")}.`);
      if (el.hidden !== undefined && typeof el.hidden !== "boolean") err(`${at}.hidden must be true (turned off) or false.`);
      if (el.folder !== undefined && (typeof el.folder !== "string" || !el.folder.trim() || el.folder.length > LIMITS.maxFolder)) err(`${at}.folder must be a folder name of 1 to ${LIMITS.maxFolder} characters.`);
      if (el.in !== undefined || el.out !== undefined) {
        if (type === "video" || type === "lottie") err(`${at}: a ${type} element has no in and out. It is shown from "start" for "length" ms.`);
        else if (type === "camera") err(`${at}: a camera has no in and out.`);
        else trimErrors(el, at);
      }
      if (el.colorTag !== undefined && !own(COLOR_TAGS, el.colorTag)) err(`${at}.colorTag must be one of: ${Object.keys(COLOR_TAGS).join(", ")}.`);
      // A value written beside "props" instead of inside it would be ignored
      // without a word, and the element would sit at its default. Name it.
      const misplaced = Object.keys(el).filter((k) => !!own(catalog, k));
      if (misplaced.length) err(`${at}: ${misplaced.join(", ")} must be inside "props", for example "props": { "${misplaced[0]}": ${JSON.stringify(el[misplaced[0]])} }.`);
      if (el.props !== undefined) {
        if (!isObj(el.props)) err(`${at}.props must be an object.`);
        else
          for (const [k, v] of Object.entries(el.props)) {
            const kind = own(catalog, k);
            if (!kind) err(`${at}.props.${k} is not a property of a ${type} element (${Object.keys(catalog).join(", ")}).`);
            else if (valueError(kind, v)) err(`${at}.props.${k} ${valueError(kind, v)}.`);
          }
      }
      const range = (key: string, min: number, max: number, what: string, need = false): void => {
        const v = el[key];
        if (v === undefined ? need : !isNum(v) || v < min || v > max) err(`${at}.${key} ${what}.`);
      };
      switch (type) {
        case "text":
          if (typeof el.text !== "string" || el.text.length === 0 || el.text.length > LIMITS.maxText) err(`${at}.text must be a string of 1 to ${LIMITS.maxText} characters.`);
          if (el.fontFamily !== undefined && (typeof el.fontFamily !== "string" || !FONT_RE.test(el.fontFamily))) err(`${at}.fontFamily must be a plain font list such as "Inter, Segoe UI, sans-serif".`);
          if (el.fontWeight !== undefined && (!isNum(el.fontWeight) || el.fontWeight < 100 || el.fontWeight > 900)) err(`${at}.fontWeight must be from 100 to 900.`);
          if (el.align !== undefined && !["left", "center", "right"].includes(el.align as string)) err(`${at}.align must be left, center or right.`);
          if (el.split !== undefined && !["none", "words", "chars", "lines"].includes(el.split as string)) err(`${at}.split must be none, words, chars or lines.`);
          if (el.lineHeight !== undefined && (!isNum(el.lineHeight) || el.lineHeight < 0.5 || el.lineHeight > 4)) err(`${at}.lineHeight must be from 0.5 to 4.`);
          break;
        case "shape":
          if (!["rect", "ellipse", "path"].includes(el.shape as string)) err(`${at}.shape must be rect, ellipse or path.`);
          if (el.shape === "path" && (typeof el.d !== "string" || !PATH_RE.test(el.d) || el.d.length > LIMITS.maxPath)) err(`${at}.d must be SVG path data (M, L, C, Q, A, Z commands and numbers).`);
          break;
        case "image":
          if (typeof el.src !== "string" || !(ASSET_RE.test(el.src) || DATA_IMAGE_RE.test(el.src))) err(`${at}.src must be an asset path of this video, like "assets/screenshot.png" (see the asset list); web URLs are not allowed.`);
          break;
        case "video": {
          if (typeof el.src !== "string" || !VIDEO_RE.test(el.src)) err(`${at}.src must be a video clip in this video's assets, like "assets/recording.mp4" (see the asset list).`);
          range("start", 0, Math.max(0, durationMs - 1), "must be when the clip begins, in ms, inside the video");
          range("length", 1, LIMITS.maxDurationMs, "must be how long the clip is shown, in ms", true);
          range("trim", 0, LIMITS.maxTrimMs, "must be how far into the file the clip begins, in ms");
          range("speed", LIMITS.minSpeed, LIMITS.maxSpeed, `must be from ${LIMITS.minSpeed} to ${LIMITS.maxSpeed}`);
          range("volume", 0, 1, "must be from 0 (silent) to 1");
          break;
        }
        case "lottie": {
          const starter = typeof el.src === "string" && el.src.startsWith(LOTTIE_PREFIX) ? el.src.slice(LOTTIE_PREFIX.length) : null;
          if (starter !== null ? !LOTTIE_STARTERS.includes(starter) : typeof el.src !== "string" || !LOTTIE_FILE_RE.test(el.src)) {
            err(`${at}.src must be a built-in animation (${LOTTIE_STARTERS.map((n) => `"${LOTTIE_PREFIX}${n}"`).join(", ")}) or a Lottie file in this video's assets, like "assets/confetti.lottie.json" (see the asset list); web URLs are not allowed.`);
          }
          range("start", 0, Math.max(0, durationMs - 1), "must be when the animation begins, in ms, inside the video");
          range("length", 1, LIMITS.maxDurationMs, "must be how long the animation is shown, in ms");
          range("trim", 0, LIMITS.maxTrimMs, "must be how far into the animation it begins, in ms");
          range("speed", LIMITS.minSpeed, LIMITS.maxSpeed, `must be from ${LIMITS.minSpeed} to ${LIMITS.maxSpeed}`);
          if (el.loop !== undefined && typeof el.loop !== "boolean") err(`${at}.loop must be true (start again when it ends) or false.`);
          if (el.tint !== undefined && valueError("color", el.tint)) err(`${at}.tint ${valueError("color", el.tint)}.`);
          break;
        }
        case "particles": {
          if (typeof el.preset !== "string" || !PARTICLE_PRESETS.includes(el.preset)) err(`${at}.preset must be one of: ${PARTICLE_PRESETS.join(", ")}.`);
          range("density", PARTICLE_LIMITS.minDensity, PARTICLE_LIMITS.maxDensity, `must be from ${PARTICLE_LIMITS.minDensity} to ${PARTICLE_LIMITS.maxDensity} (1 is the preset's own amount)`);
          range("speed", LIMITS.minSpeed, LIMITS.maxSpeed, `must be from ${LIMITS.minSpeed} to ${LIMITS.maxSpeed} (1 is the preset's own speed)`);
          range("seed", 0, PARTICLE_LIMITS.maxSeed, "must be a whole number, 0 or more");
          if (isNum(el.seed) && !Number.isInteger(el.seed)) err(`${at}.seed must be a whole number, 0 or more.`);
          if (el.direction !== undefined && !own(PARTICLE_DIRECTIONS, el.direction)) err(`${at}.direction must be one of: ${Object.keys(PARTICLE_DIRECTIONS).join(", ")}.`);
          if (el.colors !== undefined && !(Array.isArray(el.colors) && el.colors.length >= 1 && el.colors.length <= PARTICLE_LIMITS.maxColors && el.colors.every((c) => !valueError("color", c) && c !== "transparent"))) {
            err(`${at}.colors must be 1 to ${PARTICLE_LIMITS.maxColors} colors, for example ["#ff7a18", "#ffd27a"].`);
          }
          if (el.size !== undefined && !(Array.isArray(el.size) && el.size.length === 2 && el.size.every((n) => isNum(n) && n >= PARTICLE_LIMITS.minSize && n <= PARTICLE_LIMITS.maxSize) && el.size[0] <= el.size[1])) {
            err(`${at}.size must be the smallest and the largest particle in pixels, for example [1, 3] (${PARTICLE_LIMITS.minSize} to ${PARTICLE_LIMITS.maxSize}).`);
          }
          if (el.parent !== undefined) err(`${at}.parent: a particle layer has no parent; give it x, y, width and height for a region.`);
          break;
        }
        case "model":
          if (typeof el.src !== "string" || !MODEL_RE.test(el.src)) err(`${at}.src must be a 3D model in this video's assets, like "assets/robot.glb" (see the asset list).`);
          if (el.animation !== undefined && (typeof el.animation !== "string" || !el.animation || el.animation.length > 200)) err(`${at}.animation must be the name of one of the model's animations, or "none".`);
          range("speed", LIMITS.minSpeed, LIMITS.maxSpeed, `must be from ${LIMITS.minSpeed} to ${LIMITS.maxSpeed}`);
          break;
        case "html": {
          if (typeof el.html !== "string" || !el.html.trim() || el.html.length > LIMITS.maxHtml) err(`${at}.html must be markup of 1 to ${LIMITS.maxHtml} characters.`);
          else if (unsafeMarkupReason(el.html)) err(`${at}.html ${unsafeMarkupReason(el.html)}.`);
          if (el.css !== undefined) {
            if (typeof el.css !== "string" || el.css.length > LIMITS.maxCss) err(`${at}.css must be a stylesheet string up to ${LIMITS.maxCss} characters.`);
            else if (unsafeCssReason(el.css)) err(`${at}.css ${unsafeCssReason(el.css)}.`);
          }
          const p = isObj(el.props) ? el.props : {};
          if (!isNum(p.width) || !isNum(p.height)) err(`${at}.props needs width and height: an html element has a fixed box.`);
          break;
        }
        case "cursor":
          if (el.style !== undefined && !["arrow", "pointer", "dot"].includes(el.style as string)) err(`${at}.style must be arrow, pointer or dot.`);
          break;
        case "highlight":
          if (el.mode !== undefined && !["outline", "spotlight", "fill"].includes(el.mode as string)) err(`${at}.mode must be outline, spotlight or fill.`);
          break;
        case "icon":
          if (typeof el.icon !== "string" || !ICON_NAMES.includes(el.icon)) err(`${at}.icon must be a built-in icon name (${ICON_NAMES.join(", ")}).`);
          break;
        case "mesh":
          if (!["box", "sphere", "plane", "cylinder", "cone", "torus"].includes(el.geometry as string)) err(`${at}.geometry must be box, sphere, plane, cylinder, cone or torus.`);
          if (el.size !== undefined && !(Array.isArray(el.size) && el.size.length >= 1 && el.size.length <= 3 && el.size.every((n) => isNum(n) && n > 0 && n <= 1000))) err(`${at}.size must be 1 to 3 positive numbers.`);
          break;
        case "light":
          if (!["ambient", "directional", "point", "spot"].includes(el.light as string)) err(`${at}.light must be ambient, directional, point or spot.`);
          break;
        default:
          break;
      }
    });
    // Parents: must exist, be of a kind that can hold it, and not loop. A removed parent is said once, with its children.
    const orphans = new Map<string, string[]>();
    for (const el of byId.values()) {
      if (el.parent === undefined || el.type === "particles") continue;
      const parent = byId.get(el.parent);
      // A parent that is there but wrong in itself is not in byId: its own error says what to fix.
      if (!parent && written.has(el.parent)) continue;
      if (!parent) orphans.set(String(el.parent), [...(orphans.get(String(el.parent)) ?? []), el.id]);
      else if (parent === el) err(`Element "${el.id}" has itself as parent.`);
      else {
        const why = parentKindError(el, parent);
        if (why) err(why);
      }
    }
    for (const [id, children] of orphans) {
      err(`"${id}" is not an element id, but ${children.map((c) => `"${c}"`).join(", ")} ${children.length === 1 ? "has" : "have"} it as parent. To remove a parent, first move its children to its own parent (or remove their "parent" for the top level), with x, y in that frame; or remove them too.`);
    }
    for (const loop of parentLoops([...byId.values()])) {
      err(`Parents loop: ${[...loop, loop[0]].map((id) => `"${id}"`).join(", which is inside ").replace(", which is inside", " is inside")}. Change the "parent" of one of them.`);
    }
    const cameras = [...byId.values()].filter((e) => e.type === "camera").length;
    const has3d = [...byId.values()].some(is3dElement);
    if (cameras > 1) err("Only one camera element is allowed.");
    if (has3d && cameras === 0) err("A spec with mesh, model or light elements needs one camera element.");
    if (kind === "3d" && !has3d) err('kind "3d" needs mesh, light and camera elements.');
  }

  const tracks = raw.tracks;
  if (!Array.isArray(tracks)) err("tracks must be an array (it may be empty).");
  else if (tracks.length > LIMITS.maxTracks) err(`tracks has ${tracks.length} entries; the limit is ${LIMITS.maxTracks}.`);
  else {
    const seen = new Set<string>();
    tracks.forEach((tr, i) => {
      const at = `tracks[${i}]`;
      if (!isObj(tr)) return err(`${at} must be an object.`);
      const el = typeof tr.target === "string" ? byId.get(tr.target) : undefined;
      if (!el) return err(`${at}.target "${String(tr.target)}" is not an element id.`);
      if (tr.part !== undefined && (el.type !== "html" || typeof tr.part !== "string" || !ID_RE.test(tr.part))) return err(`${at}.part is only for html elements and must name a data-part.`);
      if (typeof tr.part === "string" && !new RegExp(`data-part\\s*=\\s*["']${tr.part}["']`).test(el.html ?? "")) return err(`${at}.part "${tr.part}" is not in element "${el.id}": add data-part="${tr.part}" to the node you want to move.`);
      const staggered = tr.stagger !== undefined;
      if (staggered && (el.type !== "text" || !el.split || el.split === "none")) return err(`${at}.stagger needs a text element with split set to words, chars or lines.`);
      if (staggered && (!isNum(tr.stagger) || (tr.stagger as number) < 0 || (tr.stagger as number) > 5000)) return err(`${at}.stagger must be from 0 to 5000 ms.`);
      const catalog = tr.part !== undefined ? PART_PROPS : staggered ? UNIT_PROPS : ELEMENT_PROPS[el.type];
      const property = tr.property as string;
      const propKind = own(catalog, property);
      if (!propKind) return err(`${at}.property "${String(property)}" cannot be animated on ${tr.part !== undefined ? "an html part" : staggered ? "split text units" : `a ${el.type} element`} (${Object.keys(catalog).join(", ")}).`);
      if (tr.part === undefined && !staggered && FIXED_PROPS[el.type]?.includes(property)) return err(`${at}.property "${property}" of a ${el.type} element is set once, in its props, and cannot be animated.`);
      const key = `${el.id}\u0000${tr.part ?? ""}\u0000${property}\u0000${staggered ? "s" : ""}`;
      if (seen.has(key)) return err(`${at} is a second track for ${el.id}.${property}; put all its keyframes in one track.`);
      seen.add(key);
      const kfs = tr.keyframes;
      if (!Array.isArray(kfs) || kfs.length === 0) return err(`${at}.keyframes must be a non-empty array.`);
      if (kfs.length > LIMITS.maxKeyframes) return err(`${at}.keyframes has ${kfs.length} entries; the limit is ${LIMITS.maxKeyframes}.`);
      let last = -1;
      kfs.forEach((kf, j) => {
        const kat = `${at}.keyframes[${j}]`;
        if (!isObj(kf)) return err(`${kat} must be an object { t, value, ease? }.`);
        if (!isNum(kf.t) || kf.t < 0) err(`${kat}.t must be a time in ms, 0 or more.`);
        else {
          if (kf.t <= last) err(`${kat}.t (${kf.t}) must be later than the keyframe before it (${last}).`);
          if (durationMs && kf.t > durationMs) err(`${kat}.t (${kf.t}) is past the end of the video (meta.durationMs ${durationMs}).`);
          last = kf.t;
        }
        if (valueError(propKind, kf.value)) err(`${kat}.value ${valueError(propKind, kf.value)}.`);
        const ee = easeError(kf.ease);
        if (ee) err(`${kat}.ease: ${ee}.`);
      });
      if (staggered && durationMs && isNum(tr.stagger)) {
        const units = splitUnits(el.text ?? "", el.split).length;
        const end = last + (units - 1) * tr.stagger;
        if (end > durationMs) err(`${at}: with stagger ${tr.stagger} ms over ${units} units the last unit ends at ${end} ms, past the end of the video (${durationMs}).`);
      }
    });
  }

  if (raw.folders !== undefined) {
    if (!isObj(raw.folders)) err('folders must be an object of folder names, for example { "Background": { "colorTag": "blue" } }.');
    else
      for (const [name, look] of Object.entries(raw.folders)) {
        if (!isObj(look) || (look.colorTag !== undefined && !own(COLOR_TAGS, look.colorTag))) err(`folders["${name}"] must be { "colorTag": one of ${Object.keys(COLOR_TAGS).join(", ")} }.`);
        else trimErrors(look, `folders["${name}"]`);
      }
  }

  if (raw.narration !== undefined) {
    if (!Array.isArray(raw.narration)) err("narration must be an array of { t, text }.");
    else
      raw.narration.forEach((n, i) => {
        if (!isObj(n) || !isNum(n.t) || n.t < 0 || typeof n.text !== "string" || !n.text.trim()) err(`narration[${i}] must be { t: ms, text: "..." }.`);
        else if (durationMs && n.t > durationMs) err(`narration[${i}].t (${n.t}) is past the end of the video.`);
      });
  }
  if (raw.gsap !== undefined) validateGsap(raw.gsap, { byId, tracks: raw.tracks, durationMs, fps: isObj(raw.meta) && isNum(raw.meta.fps) ? raw.meta.fps : 0 }, err);
  if (raw.post !== undefined) {
    postErrors(raw.post).forEach(err);
    if (![...byId.values()].some((e) => e.type === "mesh" || e.type === "model")) err("post changes the picture of the 3D scene, and this spec has no mesh or model element. Remove post, or build the scene in 3D.");
  }
  if (raw.voiceover !== undefined) {
    const v = raw.voiceover;
    if (!isObj(v) || typeof v.file !== "string" || !/^assets\/[A-Za-z0-9 _.()-]+\.(mp3|wav|m4a)$/i.test(v.file) || typeof v.text !== "string" || typeof v.voiceId !== "string" || !isNum(v.durationMs)) err("voiceover is written by the app; leave it out.");
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, spec: { ...(raw as unknown as MographSpec), kind: kind as MographKind } };
}

// ---- loading older documents -----------------------------------------------

type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;

/** `MIGRATIONS[n]` turns a version-n document into version n+1. Version 1 is the first, so none yet. */
export const MIGRATIONS: Record<number, Migration> = {};

export type LoadResult = { ok: true; spec: MographSpec; migratedFrom?: number } | { ok: false; errors: string[] };

/** Read a stored spec of any known version: migrate it forward, then validate. */
export function loadSpec(raw: unknown, migrations: Record<number, Migration> = MIGRATIONS, current = MOGRAPH_SPEC_VERSION): LoadResult {
  if (!isObj(raw)) return { ok: false, errors: ["The spec must be a JSON object."] };
  const from = isNum(raw.version) ? raw.version : NaN;
  if (!Number.isInteger(from) || from < 0) return { ok: false, errors: ["The spec has no version number."] };
  if (from > current) return { ok: false, errors: [`This spec was made by a newer Cascade (spec version ${from}; this app reads up to ${current}).`] };
  let doc = raw;
  for (let v = from; v < current; v++) {
    const step = migrations[v];
    if (!step) return { ok: false, errors: [`No upgrade path from spec version ${v}.`] };
    doc = { ...step(structuredClone(doc)), version: v + 1 };
  }
  const checked = current === MOGRAPH_SPEC_VERSION ? validateSpec(doc) : ({ ok: true, spec: doc as unknown as MographSpec } as ValidationResult);
  if (!checked.ok) return checked;
  return from === current ? { ok: true, spec: checked.spec } : { ok: true, spec: checked.spec, migratedFrom: from };
}

/** A blank project's spec: a title card, so a new project plays and exports at once. */
export function starterSpec(title = "Untitled"): MographSpec {
  return {
    version: MOGRAPH_SPEC_VERSION,
    kind: "2d",
    approach: { id: "explainer", reason: "Starter title card; replaced by the first generation." },
    meta: { title, width: 1280, height: 720, fps: 30, durationMs: 3000, background: "#0d1117" },
    elements: [
      { id: "title", type: "text", text: title, fontWeight: 700, align: "center", props: { x: 0, y: 310, width: 1280, fontSize: 64, color: "#f0f6fc", opacity: 0 } },
      { id: "rule", type: "shape", shape: "rect", origin: "left", props: { x: 490, y: 400, width: 300, height: 4, fill: "#a371f7", radius: 2, scaleX: 0 } },
    ],
    tracks: [
      { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 600, value: 1, ease: "outCubic" }] },
      { target: "title", property: "y", keyframes: [{ t: 0, value: 340 }, { t: 600, value: 310, ease: "outCubic" }] },
      { target: "rule", property: "scaleX", keyframes: [{ t: 300, value: 0 }, { t: 1100, value: 1, ease: { type: "spring", stiffness: 140, damping: 14 } }] },
    ],
  };
}

/** Defaults that differ by element type. Width and height 0 mean "natural size". */
export const TYPE_DEFAULTS: Partial<Record<ElementType, Record<string, PropValue>>> = {
  highlight: { stroke: "#ffd33d", strokeWidth: 3, radius: 6 },
  icon: { width: 64, height: 64, strokeWidth: 2 },
  camera: { z: 6 },
  mesh: { color: "#8b949e" },
  light: { color: "#ffffff" },
};

/** The value a property holds when no track is driving it. */
export function staticValue(el: MographElement, property: string): PropValue {
  return el.props?.[property] ?? TYPE_DEFAULTS[el.type]?.[property] ?? PROP_DEFAULTS[property] ?? 0;
}

/** Every element that is turned off, by itself or because it is inside one that is. */
export function offElements(spec: MographSpec): Set<string> {
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const off = new Set<string>();
  for (const el of spec.elements) for (let p: MographElement | undefined = el; p; p = p.parent ? byId.get(p.parent) : undefined) if (p.hidden) off.add(el.id);
  return off;
}

const trimNote = (t: Trim): string => (t.in === undefined && t.out === undefined ? "" : `, only shown from ${t.in ?? 0} to ${t.out === undefined ? "the end" : `${t.out} ms`}`);

/** One line per element and track: what a model or a log needs to see of a spec. */
export function describeSpec(spec: MographSpec): string {
  const m = spec.meta;
  const out = outputSize(spec);
  const recorded = out.scale === 1 ? "" : ` (recorded at ${out.width}x${out.height})`;
  const lines = [`"${m.title}" ${m.width}x${m.height}${recorded} @ ${m.fps} fps, ${m.durationMs} ms, ${spec.kind}, approach ${spec.approach.id}`];
  lines.push(`${spec.elements.length} elements: ${spec.elements.map((e) => `${e.id}(${e.type}${e.parent ? `, parent "${e.parent}"` : e.folder ? `, in "${e.folder}"` : ""}${e.hidden ? ", turned off" : ""}${trimNote(e)})`).join(", ")}`);
  const trimmed = Object.entries(spec.folders ?? {}).filter(([, f]) => trimNote(f));
  if (trimmed.length) lines.push(`folders: ${trimmed.map(([name, f]) => `"${name}"${trimNote(f)}`).join("; ")}`);
  lines.push(`${spec.tracks.length} tracks, ${spec.tracks.reduce((n, t) => n + t.keyframes.length, 0)} keyframes`);
  if (spec.gsap) lines.push(describeGsap(spec.gsap, spec.elements));
  if (spec.post) lines.push(`post-processing on the 3D scene: ${["bloom", "grain", "vignette", "grade"].filter((k) => k !== "bloom" || spec.post?.bloom !== false).join(", ")}`);
  return lines.join("\n");
}
