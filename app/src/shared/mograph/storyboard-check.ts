/**
 * The render check against an approved storyboard. A spec is built to its
 * board when every shot has a folder named by its id at the shot's times, the
 * video is as long as the board, nothing moves in the final hold (and it is
 * no longer than a hold can be) and something of the first shot is on screen
 * by the hook. Each problem is one line a model
 * can act on; the tools add them to the render check's issues, so they drive
 * the fix passes. Pure: the times come from the spec (keyframes, the gsap
 * block as the stage resolves it, clips and the timeline's blocks), not from
 * the stage.
 */
import { clipTiming, isClip, isShown } from "./clip.js";
import { planGsap, tweenTargets, type PlannedTween } from "./gsap-block.js";
import { LIBRARY, LOTTIE_PREFIX } from "./library.js";
import { formatTime } from "./playback.js";
import { blockOf, liveSpans } from "./span.js";
import { is3dElement, offElements, own, splitUnits, type MographElement, type MographSpec, type PropValue } from "./spec.js";
import { STORYBOARD_LIMITS, storyboardLength, type StoryboardDraft } from "./storyboard.js";
import { compileTimeline, snapshotAt, unitKey } from "./timeline.js";

/** Below this an object is not seen (the render check's own threshold). */
const VISIBLE = 0.05;
/** Keyframe and gsap times are rounded: half a ms is not a move. */
const SLACK_MS = 0.5;

const span = (from: number, to: number): string => `${formatTime(from)}–${formatTime(to)}`;
const seconds = (ms: number): string => `${Math.round(ms / 10) / 100} s`;
/** What draws nothing of its own, or drifts all the time (particles). */
const NOT_SEEN = new Set(["group", "camera", "light", "particles"]);

/** A number, or undefined for anything else. */
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** A color that paints nothing. */
const clear = (c: unknown): boolean => typeof c !== "string" || /^(transparent|none)?$/i.test(c.trim()) || /^#([0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(c.trim()) || /,\s*0(\.0*)?\s*\)$/.test(c);
/** How much of a line a drawSVG value shows, 0 to 1: "40%" is the first 40 %, "20% 80%" the part between. */
function drawPart(v: unknown): number | undefined {
  if (v === 0) return 0;
  if (typeof v !== "string") return undefined;
  const ends = v.trim().split(/\s+/).map((s) => (s.endsWith("%") ? parseFloat(s) / 100 : NaN));
  if (ends.some((n) => !Number.isFinite(n))) return undefined;
  return ends.length === 1 ? ends[0] : Math.abs(ends[1] - ends[0]);
}

/** What the check knows of a project's files: how long a video or Lottie file runs, and a 3D model's animations. */
export interface BoardCheckOptions {
  /** The names of the animations in a model file, when known. */
  animations?: (src: string) => string[] | undefined;
  /** Shots an approved change leaves as they are: not checked against the board (their folders, and the hook or the hold when the first or last shot is one). */
  skip?: readonly string[];
}

/** Two keyframe values that look the same (colors in any case). */
const same = (a: PropValue, b: PropValue): boolean => (typeof a === "string" && typeof b === "string" ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b);

/** The folder an object is in: an object inside another is in that of the outermost one it is inside (as the timeline's blocks are). */
function folderOf(el: MographElement, byId: ReadonlyMap<string, MographElement>): string | undefined {
  const seen = new Set([el.id]);
  let top = el;
  while (top.parent && byId.has(top.parent) && !seen.has(top.parent)) {
    seen.add(top.parent);
    top = byId.get(top.parent)!;
  }
  return top.folder;
}

/** How long one run of a clip's file is, when that is known. Built-in animations know their own. */
function fileLength(el: MographElement, clipMs?: (src: string) => number | undefined): number | undefined {
  const src = el.src ?? "";
  if (src.startsWith(LOTTIE_PREFIX)) return LIBRARY.lottie.find((e) => `${LOTTIE_PREFIX}${e.id}` === src)?.ms;
  return clipMs?.(src);
}

interface Move {
  at: number;
  what: string;
  /** A 3D model playing its own animation: it has no end of its own. */
  model?: string;
}

/**
 * Everything that still changes in the final hold, (D - holdMs, D], where it
 * can be seen: keyframes that change a value (the last unit of a staggered
 * track included), gsap tweens, clips still playing their file, and objects
 * appearing or disappearing. Particles drift all the time and a looping
 * Lottie animation is made to repeat: neither is a move. Neither is anything
 * turned off, or a change while its object is not on screen.
 */
function holdMoves(spec: MographSpec, holdMs: number, clipMs?: (src: string) => number | undefined, animations?: BoardCheckOptions["animations"]): Move[] {
  const D = spec.meta.durationMs;
  const from = D - holdMs;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const spans = liveSpans(spec);
  const off = offElements(spec);
  const moves: Move[] = [];
  const counted = (el: MographElement | undefined): el is MographElement => !!el && el.type !== "particles" && !off.has(el.id);
  /** The part of the hold the object is on screen in. */
  const window = (id: string): [number, number] => {
    const s = spans.get(id)!;
    return [Math.max(from, s.from), Math.min(D, s.to)];
  };
  /** Whether a change from `a` to `b` is seen in the hold (a change in no time, a jump, counts). */
  const seenIn = (id: string, a: number, b: number): boolean => {
    const [lo, hi] = window(id);
    return hi > lo && b > lo + SLACK_MS && a < hi - SLACK_MS;
  };

  for (const tr of spec.tracks) {
    const el = byId.get(tr.target);
    if (!counted(el)) continue;
    // The last unit of a staggered text runs this much later than the first.
    const lag = tr.stagger ? Math.max(0, splitUnits(el.text ?? "", el.split).length - 1) * tr.stagger : 0;
    let end = -1;
    tr.keyframes.forEach((k, i) => {
      const prev = tr.keyframes[i - 1];
      if (prev && !same(prev.value, k.value) && seenIn(el.id, prev.t, k.t + lag)) end = Math.max(end, Math.min(k.t + lag, window(el.id)[1]));
    });
    if (end >= 0) moves.push({ at: end, what: `${el.id}${tr.part ? `'s ${tr.part}` : ""} ${tr.property} until ${formatTime(end)}` });
  }

  if (spec.gsap?.tweens.length) {
    planGsap(spec.gsap, spec.elements).forEach((p: PlannedTween) => {
      const a = p.timing.start * 1000;
      const b = p.timing.end * 1000;
      const keys = p.kind === "flip" ? ["layout"] : [...new Set([...Object.keys(p.tween.from ?? {}), ...Object.keys(p.tween.to ?? {})])];
      for (const id of tweenTargets(p.tween)) {
        const el = byId.get(id);
        if (!counted(el) || !seenIn(id, a, b)) continue;
        const end = Math.min(b, window(id)[1]);
        moves.push({ at: end, what: `${id} (gsap ${keys.join(", ")}) until ${formatTime(end)}` });
      }
    });
  }

  for (const el of spec.elements) {
    if (!counted(el) || !isClip(el) || (el.type === "lottie" && el.loop === true)) continue;
    const [lo, hi] = window(el.id);
    if (hi - lo <= SLACK_MS) continue;
    const { start, trim, speed } = clipTiming(el, D);
    // Past the end of its file a clip holds its last frame: it has stopped moving.
    const file = fileLength(el, clipMs);
    const stops = file === undefined ? hi : Math.min(hi, start + (file - trim) / speed);
    if (stops > lo + SLACK_MS) moves.push({ at: stops, what: `${el.id} (${el.type}) plays until ${formatTime(stops)}` });
  }

  // A 3D model plays its own animation over and over, all the time it is shown, unless it stands still.
  for (const el of spec.elements) {
    if (!counted(el) || el.type !== "model" || el.animation === "none" || el.speed === 0 || animations?.(el.src ?? "")?.length === 0) continue;
    const [lo, hi] = window(el.id);
    if (hi - lo > SLACK_MS) moves.push({ at: hi, what: `${el.id} (3D model) plays its animation until ${formatTime(hi)}`, model: el.id });
  }

  for (const el of spec.elements) {
    if (!counted(el) || el.type === "group" || el.type === "camera") continue;
    const s = spans.get(el.id)!;
    if (s.to - s.from <= SLACK_MS) continue;
    if (s.from > from + SLACK_MS && s.from < D - SLACK_MS) moves.push({ at: s.from, what: `${el.id} appears at ${formatTime(s.from)}` });
    if (s.to > from + SLACK_MS && s.to < D - SLACK_MS) moves.push({ at: s.to, what: `${el.id} disappears at ${formatTime(s.to)}` });
  }
  return moves;
}

/**
 * Whether anything of the first shot is on screen at `ms`: on in its block,
 * and not hidden by its own opacity, a staggered fade of its units, a scale of
 * 0, a line not drawn yet, no letters typed yet, a place outside the frame, a
 * gsap entrance that has not started, or a group it is inside. When the first
 * shot has objects of its own that can be seen, only those are its hook;
 * otherwise (one shot, none filed yet, or only a camera, a light, a group or
 * particles filed there) whatever is not in another shot's folder counts.
 */
function hookSeen(spec: MographSpec, draft: StoryboardDraft, ms: number): boolean {
  const D = spec.meta.durationMs;
  const { width: W, height: H } = spec.meta;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const first = draft.shots[0].id;
  const others = new Set(draft.shots.slice(1).map((s) => s.id));
  const off = offElements(spec);
  // Only what can be seen makes the first shot's objects its own (a camera or a particle layer filed there does not).
  const ownHook = draft.shots.length > 1 && spec.elements.some((e) => !NOT_SEEN.has(e.type) && !off.has(e.id) && folderOf(e, byId) === first);
  const spans = liveSpans(spec);
  const state = snapshotAt(compileTimeline(spec), ms);
  const tweens = spec.gsap?.tweens.length ? planGsap(spec.gsap, spec.elements).sort((a, b) => a.timing.start - b.timing.start) : [];
  const at = (el: MographElement, prop: string, fallback: number): number => num(state[el.id]?.[prop]) ?? fallback;

  /**
   * A value at `ms`: `own` (from the keyframes), then each gsap tween on it in
   * the order they play. Before a tween its `from` shows only if it is the
   * first to animate the value; after it the value is where the last run ends
   * (a yoyo with an even number of runs ends where it began); during it,
   * `during` picks between its ends (leniently: a fade under way counts).
   */
  const viaGsap = (el: MographElement, keys: readonly string[], own: number, during: (a: number, b: number) => number = Math.max, read: (v: unknown) => number | undefined = num, kinds: readonly string[] = ["state", "split"]): number => {
    let v = own;
    for (const p of tweens) {
      if (!kinds.includes(p.kind) || p.tween.part || !tweenTargets(p.tween).includes(el.id)) continue;
      for (const key of keys) {
        const a = read(p.tween.from?.[key]);
        const b = read(p.tween.to?.[key]);
        if (a === undefined && b === undefined) continue;
        const begin = a ?? v;
        const end = b ?? v;
        if (ms < p.timing.start * 1000 - SLACK_MS) {
          if (a !== undefined && p.heldFromStart.includes(key)) v = a;
        } else if (ms >= p.timing.end * 1000) v = p.tween.yoyo && ((p.tween.repeat ?? 0) + 1) % 2 === 0 ? begin : end;
        else v = during(begin, end);
      }
    }
    return v;
  };
  const opacity = (el: MographElement): number => {
    let v = at(el, "opacity", 1);
    const units = Array.from({ length: el.type === "text" ? splitUnits(el.text ?? "", el.split).length : 0 }, (_, i) => state[unitKey(el.id, i)]?.opacity).filter((u) => u !== undefined);
    if (units.length) v *= Math.max(...units.map(Number));
    return viaGsap(el, ["opacity", "autoAlpha"], v);
  };
  /** The smaller of its two scales. */
  const scale = (el: MographElement): number => {
    const s = viaGsap(el, ["scale"], at(el, "scale", 1));
    return Math.min(Math.abs(s * viaGsap(el, ["scaleX"], at(el, "scaleX", 1))), Math.abs(s * viaGsap(el, ["scaleY"], at(el, "scaleY", 1))));
  };
  /** A line (an icon, or a shape with no fill) shows only what is drawn of it; a filled shape shows its fill. */
  const drawn = (el: MographElement): boolean => {
    if (el.type !== "icon" && (el.type !== "shape" || !clear(state[el.id]?.fill ?? el.props?.fill))) return true;
    return viaGsap(el, ["drawSVG"], at(el, "draw", 1), Math.max, drawPart, ["draw"]) > VISIBLE;
  };
  /** A text typed on shows nothing before its first letter. */
  const typed = (el: MographElement): boolean => {
    const chars = at(el, "chars", -1);
    return el.type !== "text" || chars < 0 || chars >= 1;
  };
  /** Somewhere in the frame. Only an object at the top level of a 2D picture is placed in frame pixels; one of unknown size is placed by its corner. */
  const inFrame = (el: MographElement): boolean => {
    if (el.parent || is3dElement(el)) return true;
    // During a move, where it is headed: a slide under way counts as seen.
    const x = viaGsap(el, ["x"], at(el, "x", 0), (_a, b) => b, num, ["state"]);
    const y = viaGsap(el, ["y"], at(el, "y", 0), (_a, b) => b, num, ["state"]);
    const w = at(el, "width", 0);
    const lines = (el.text ?? "").split("\n").length;
    const h = el.type === "text" ? at(el, "fontSize", 48) * 1.3 * Math.max(lines, w > 0 ? Math.ceil(((el.text ?? "").length * at(el, "fontSize", 48) * 0.6) / w) : 1) : at(el, "height", 0);
    const across = (p: number, size: number, frame: number): boolean => (size > 0 ? p + size > 0 && p < frame : p > -frame && p < frame);
    return across(x, w, W) && across(y, h, H);
  };
  /** Shown by itself and by what it is inside: any object passes its scale on, only a group its opacity. */
  const shown = (el: MographElement): boolean => {
    let o = opacity(el);
    let s = scale(el);
    const seen = new Set([el.id]);
    for (let p = el.parent ? byId.get(el.parent) : undefined; p && !seen.has(p.id); p = p.parent ? byId.get(p.parent) : undefined) {
      seen.add(p.id);
      s *= scale(p);
      if (p.type === "group") o *= opacity(p);
    }
    return o > VISIBLE && s > VISIBLE && drawn(el) && typed(el) && inFrame(el);
  };

  return spec.elements.some((el) => {
    if (NOT_SEEN.has(el.type) || off.has(el.id)) return false;
    const folder = folderOf(el, byId);
    if (ownHook ? folder !== first : folder !== undefined && others.has(folder)) return false;
    const s = spans.get(el.id)!;
    return s.to > s.from && isShown(s.from, s.to, ms, D) && shown(el);
  });
}

/** What kind of board problem a finding is: code that acts on it routes by this, never by the words. */
export type BoardCode = "board-no-folder" | "board-window" | "board-length" | "board-hold-moves" | "board-hold-still" | "board-hook";

/** One board problem by its code, with the shots it is about and its words (the same words boardIssues gives). */
export interface BoardFinding {
  code: BoardCode;
  /** The shots it is about (the first shot for the hook, the last for the length and the hold). */
  ids: string[];
  text: string;
}

/**
 * What in `spec` does not follow the approved board `draft`, one line each.
 * `clipMs` gives the length of a project's video or Lottie file, when known,
 * so a clip that has reached its last frame is not taken for a move.
 *   a. Boards of two or more shots: a folder named by each shot's id, with its objects in it.
 *   b. Each such folder's in/out within windowToleranceMs of its shot's.
 *   c. The video as long as the board (to a frame).
 *   d. Nothing moves in the final hold, and the video does not stand still
 *      for longer than a hold can be (maxHoldMs, to a frame).
 *   e. Something of the first shot on screen at hookMs.
 * `opts.skip`: shots an approved change leaves as they are, not checked.
 */
export function boardIssues(spec: MographSpec, draft: StoryboardDraft, clipMs?: (src: string) => number | undefined, opts: BoardCheckOptions = {}): string[] {
  return boardFindings(spec, draft, clipMs, opts).map((f) => f.text);
}

/** boardIssues by code: the same problems, in the same order, each with its code and its shots. */
export function boardFindings(spec: MographSpec, draft: StoryboardDraft, clipMs?: (src: string) => number | undefined, opts: BoardCheckOptions = {}): BoardFinding[] {
  if (!draft.shots.length) return [];
  const issues: BoardFinding[] = [];
  const firstShot = draft.shots[0].id;
  const lastShot = draft.shots[draft.shots.length - 1].id;
  const D = spec.meta.durationMs;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const tol = STORYBOARD_LIMITS.windowToleranceMs;
  const skip = new Set(opts.skip ?? []);
  const frame = 1000 / spec.meta.fps + SLACK_MS;

  if (draft.shots.length > 1) {
    const filed = new Map<string, number>();
    for (const el of spec.elements) {
      const f = folderOf(el, byId);
      if (f !== undefined) filed.set(f, (filed.get(f) ?? 0) + 1);
    }
    draft.shots.forEach((shot, i) => {
      if (skip.has(shot.id)) return;
      if (!filed.get(shot.id)) {
        issues.push({ code: "board-no-folder", ids: [shot.id], text: `Shot ${shot.id} (${span(shot.startMs, shot.endMs)}) has no folder named ${shot.id} with its objects in it. Set "folder": "${shot.id}" on the shot's objects (what runs under every shot stays unfiled).` });
        return;
      }
      const trim = own(spec.folders ?? {}, shot.id);
      const block = blockOf(trim, D);
      // The last shot's folder may run to the end, however long the video is: the length is checked on its own.
      const to = i === draft.shots.length - 1 && trim?.out === undefined ? shot.endMs : block.to;
      if (Math.abs(block.from - shot.startMs) > tol || Math.abs(to - shot.endMs) > tol) {
        issues.push({ code: "board-window", ids: [shot.id], text: `Folder ${shot.id} runs ${span(block.from, to)}; its shot is ${span(shot.startMs, shot.endMs)}. Set folders["${shot.id}"] to "in": ${shot.startMs}, "out": ${shot.endMs}.` });
      }
    });
  }

  // The last shot as it was, left alone by an approved change: the length and the hold are as they were.
  if (!skip.has(lastShot)) {
    const length = storyboardLength(draft);
    const lengthOk = Math.abs(D - length) <= frame;
    if (!lengthOk) issues.push({ code: "board-length", ids: [lastShot], text: `The video is ${formatTime(D)}; the approved storyboard is ${formatTime(length)}. Set meta.durationMs to ${length}.` });

    const moves = holdMoves(spec, draft.holdMs, clipMs, opts.animations).sort((a, b) => a.at - b.at);
    if (moves.length) {
      const shown = moves.slice(0, 5).map((m) => m.what);
      if (moves.length > 5) shown.push(`and ${moves.length - 5} more`);
      const stop = D - draft.holdMs;
      // A model's animation runs as long as the model is shown: the ways to stop it are said.
      const models = moves.flatMap((m) => (m.model ? [m.model] : []));
      const them = models.length === 1 ? "it" : "them";
      const still = models.length ? ` A 3D model plays its own animation all the time it is on screen: set "animation": "none" on ${models.join(" and ")} and move ${them} with tracks; or, if ${them === "it" ? "it is" : "they are"} not in the last frame, end ${them} by ${formatTime(stop)} ("out": ${Math.round(stop)}).` : "";
      issues.push({ code: "board-hold-moves", ids: [lastShot], text: `Something still moves in the final hold: ${shown.join("; ")}. The storyboard holds the last ${seconds(draft.holdMs)} still: end every move by ${formatTime(stop)}.${still}` });
    } else if (lengthOk) {
      // Still from the end of the last move anywhere in the video (a wrong length is said on its own).
      const last = Math.max(0, ...holdMoves(spec, D, clipMs, opts.animations).map((m) => m.at));
      if (D - last > STORYBOARD_LIMITS.maxHoldMs + frame) issues.push({ code: "board-hold-still", ids: [lastShot], text: `The video stands still for the last ${seconds(D - last)} (from ${formatTime(last)}); the storyboard holds the last ${seconds(draft.holdMs)}, at most ${seconds(STORYBOARD_LIMITS.maxHoldMs)}. Keep something of the last shot moving gently until ${formatTime(D - draft.holdMs)} (a slow push or a settle), then hold.` });
    }
  }

  if (!skip.has(firstShot) && !hookSeen(spec, draft, draft.hookMs)) issues.push({ code: "board-hook", ids: [firstShot], text: `Nothing of the first shot ("${firstShot}") is on screen at ${formatTime(draft.hookMs)}, where the storyboard puts the hook. Bring something of it in by then.` });
  return issues;
}
