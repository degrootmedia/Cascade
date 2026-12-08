/**
 * The render check behind the fix-pass loop. The stage measures every element
 * at a handful of instants; `analyzeLayout` turns those measurements into
 * plain-language problems a model can act on without seeing a picture (a
 * vision model also gets the screenshots). Pure: the measuring happens in the
 * stage page, the judging here.
 */
import { resolveGsap } from "./gsap-block.js";
import type { MographSpec } from "./spec.js";

export interface MeasuredElement {
  id: string;
  /** Box on the stage after every transform, in stage pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Own opacity times that of every group it is in (0 when it, or anything it is inside, is off or outside its time). */
  opacity: number;
}

export interface MeasureSample {
  t: number;
  elements: MeasuredElement[];
  /** A cheap fingerprint of every animated value at this instant. */
  stateHash: string;
}

/** What kind of problem a finding is: code that acts on a report routes by this, never by the words. */
export type LayoutCode = "stage-error" | "stage-warning" | "never-visible" | "off-frame" | "text-cut" | "text-overlap" | "no-motion";

/** One problem of a report by its code, with the elements it is about and its words (the same words as in `issues`). */
export interface LayoutFinding {
  code: LayoutCode;
  /** The elements it names (none for the whole video). */
  ids: string[];
  text: string;
}

export interface RenderReport {
  /** Problems that should be fixed. */
  issues: string[];
  /** Instants that were measured, in ms. */
  times: number[];
  /** The same problems by code, in the same order (the refinement loop reads these). Absent where none were worked out. */
  findings?: LayoutFinding[];
}

const MAX_SAMPLES = 60;

/**
 * Instants to measure. Evenly spread (about two a second, first and last frame
 * always), plus every keyframe time: a keyframe is where something arrives, so
 * an element that is on screen only briefly (one scene of several, a flash of a
 * highlight) is caught at one of them instead of being reported "never visible".
 */
export function sampleTimes(spec: MographSpec): number[] {
  const d = spec.meta.durationMs;
  const even = Math.max(7, Math.min(25, Math.ceil(d / 500) + 1));
  const times = new Set<number>();
  for (let i = 0; i < even; i++) times.add(Math.round((d * i) / (even - 1)));
  for (const track of spec.tracks) for (const k of track.keyframes) times.add(Math.round(Math.max(0, Math.min(d, k.t))));
  // The middle of every video clip, for the same reason: it is only on screen while it plays.
  for (const el of spec.elements) if (el.type === "video" || el.type === "lottie") times.add(Math.round(((el.start ?? 0) + Math.min(d, (el.start ?? 0) + (el.length ?? d))) / 2));
  // Where each gsap tween starts, ends and is halfway: the same reason again.
  if (spec.gsap) for (const t of resolveGsap(spec.gsap, new Map(spec.elements.map((e) => [e.id, e]))).timings) for (const s of [t.start, (t.start + t.end) / 2, t.end]) times.add(Math.round(Math.max(0, Math.min(d, s * 1000))));
  const sorted = [...times].sort((a, b) => a - b);
  if (sorted.length <= MAX_SAMPLES) return sorted;
  // Too many: keep an even spread of them, still with both ends.
  return Array.from({ length: MAX_SAMPLES }, (_, i) => sorted[Math.round((i * (sorted.length - 1)) / (MAX_SAMPLES - 1))]);
}

/** Instants worth showing a vision model: early, middle, late, end. */
export function screenshotTimes(spec: MographSpec): number[] {
  const d = spec.meta.durationMs;
  return [0.2, 0.5, 0.8, 1].map((f) => Math.round(d * f));
}

const VISIBLE = 0.05;
const area = (e: MeasuredElement): number => Math.max(0, e.w) * Math.max(0, e.h);

function overlap(a: MeasuredElement, b: MeasuredElement): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function analyzeLayout(spec: MographSpec, samples: MeasureSample[], loadErrors: string[] = []): RenderReport {
  const issues: string[] = [];
  const findings: LayoutFinding[] = [];
  const add = (code: LayoutCode, ids: string[], text: string): void => {
    issues.push(text);
    findings.push({ code, ids, text });
  };
  for (const text of loadErrors) add("stage-warning", [], text);
  const { width: W, height: H } = spec.meta;
  const types = new Map(spec.elements.map((e) => [e.id, e.type]));
  const seen = new Map<string, MeasuredElement[]>();
  for (const s of samples) for (const e of s.elements) (seen.get(e.id) ?? seen.set(e.id, []).get(e.id)!).push(e);

  for (const [id, list] of seen) {
    const type = types.get(id);
    if (type === "group") continue;
    const shown = list.filter((e) => e.opacity > VISIBLE && area(e) > 1);
    if (shown.length === 0) {
      const why = list.every((e) => e.opacity <= VISIBLE) ? "its opacity stays at 0" : "it has no size";
      add("never-visible", [id], `"${id}" is never visible: ${why} at every checked instant.`);
      continue;
    }
    const onStage = shown.filter((e) => e.x < W && e.y < H && e.x + e.w > 0 && e.y + e.h > 0);
    if (onStage.length === 0) {
      const e = shown[0];
      add("off-frame", [id], `"${id}" is outside the ${W}x${H} frame whenever it is visible (for example at x=${Math.round(e.x)}, y=${Math.round(e.y)}).`);
      continue;
    }
    if (type === "text") {
      const cut = onStage.filter((e) => e.x < -2 || e.y < -2 || e.x + e.w > W + 2 || e.y + e.h > H + 2);
      if (cut.length > onStage.length / 2) {
        const e = cut[0];
        const edges = [e.x < -2 && "left", e.y < -2 && "top", e.x + e.w > W + 2 && "right", e.y + e.h > H + 2 && "bottom"].filter(Boolean).join(" and ");
        add("text-cut", [id], `Text "${id}" is cut off at the ${edges} edge (it spans x ${Math.round(e.x)} to ${Math.round(e.x + e.w)}, y ${Math.round(e.y)} to ${Math.round(e.y + e.h)} in a ${W}x${H} frame). Move it, shrink fontSize, or give it a width so it wraps.`);
      }
    }
  }

  // Two texts on top of each other at the same instant read as a mistake.
  const reported = new Set<string>();
  for (const s of samples) {
    const texts = s.elements.filter((e) => types.get(e.id) === "text" && e.opacity > 0.5 && area(e) > 1);
    for (let i = 0; i < texts.length; i++)
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i];
        const b = texts[j];
        const key = `${a.id}|${b.id}`;
        // (Also a text attached to another text: overlapping words are hard to read whoever moves them.)
        if (reported.has(key)) continue;
        if (overlap(a, b) > 0.3 * Math.min(area(a), area(b))) {
          reported.add(key);
          add("text-overlap", [a.id, b.id], `Text "${a.id}" and text "${b.id}" overlap at ${s.t} ms. Separate them in space or in time.`);
        }
      }
  }

  if (samples.length > 1 && samples.every((s) => s.stateHash === samples[0].stateHash)) add("no-motion", [], "Nothing moves: every checked instant looks the same. Add tracks, or check that keyframe times and values differ.");
  return { issues, times: samples.map((s) => s.t), findings };
}

/** The report as the text a tool returns to the model. */
export function formatReport(report: RenderReport): string {
  if (report.issues.length === 0) return `Render check passed at ${report.times.length} instants (${report.times.join(", ")} ms): every element is visible inside the frame and the animation moves.`;
  return `Render check found ${report.issues.length} problem${report.issues.length === 1 ? "" : "s"}:\n${report.issues.map((m, i) => `${i + 1}. ${m}`).join("\n")}`;
}
