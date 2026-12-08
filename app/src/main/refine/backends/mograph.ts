/**
 * The refinement loop's Mograph Suite backend: a video's spec, refined on a copy. The loop's folder keeps the working
 * copy (working.json), each checkpoint (c<N>.json), the frame times fixed at the start (frames.json) and each capture's
 * frames (c<N>/<nn>.png|jpg). The video's own spec is written only by `accept`; while a loop holds the video (open to
 * release) it counts as busy, so no request and no artist save can change it underneath.
 *
 * Units, found by code: the approved storyboard's shots (each the folder named by its id), else the spec's folders,
 * else its top-level objects. A revision is the video's own agent and tools on the working copy
 * (mograph/session.ts refineSend), with the shots that passed as the request's scope. Captures are frames at times fixed
 * when the loop starts, rendered as the recorder renders them; the checks are the render and board checks by code, plus
 * what the loop must never change (length, frame rate, size, voiceover, narration, the shots that passed).
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ProductionBrand } from "../../../shared/look.js";
import type { LayoutFinding } from "../../../shared/mograph/check.js";
import { describeChanges } from "../../../shared/mograph/diff.js";
import { planGsap, tweenTargets } from "../../../shared/mograph/gsap-block.js";
import { LOTTIE_PREFIX } from "../../../shared/mograph/library.js";
import { outputSize } from "../../../shared/mograph/output.js";
import { blockOf, liveSpans } from "../../../shared/mograph/span.js";
import { own, validateSpec, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import { approvedDraft, shotPrints, type StoryboardDraft } from "../../../shared/mograph/storyboard.js";
import { boardFindings } from "../../../shared/mograph/storyboard-check.js";
import type { MographAsset } from "../../../shared/mograph/types.js";
import { frameStats, isBlankFrame } from "../../../shared/refine/pixels.js";
import type { CheckResult, Checkpoint, Evidence, EvidencePicture, JudgeRubric, RefineEvent, RefineLoop, WorkUnit } from "../../../shared/refine/types.js";
import { brandState } from "../../mograph/brand.js";
import { captureFrames, frameCount, renderCheck } from "../../mograph/render.js";
import type { RefineSendRequest } from "../../mograph/session.js";
import type { StageDriver } from "../../mograph/stage-window.js";
import * as store from "../../mograph/store.js";
import type { BackendSession, RefineBackend, ReviseOutcome } from "../backend.js";

export interface MographRefineDeps {
  /** The hidden stage window, one user at a time (stage-window.ts). */
  withStage<T>(fn: (stage: StageDriver) => Promise<T>): Promise<T>;
  /** A frame's pixels, RGBA. */
  decodePng(png: Buffer): { width: number; height: number; rgba: ArrayLike<number> };
  /** How a frame is kept for the judge and the panel (smaller, JPEG). Absent: the PNG as it is. */
  picture?(png: Buffer): { bytes: Buffer; ext: string };
  /** A video's assets, with their sizes. */
  assets(videoId: string): MographAsset[];
  /** The video's sessions (mograph/session.ts): the hold, the revision on the working copy, the accepted result. */
  sessions: {
    hold(videoId: string): () => void;
    refineSend(videoId: string, req: RefineSendRequest): Promise<ReviseOutcome>;
    commitRefined(videoId: string, spec: MographSpec, label: string): unknown;
  };
  brand?(productionId: string): ProductionBrand | null;
  /** The model the video's agent runs on (the judge's default), or null with no provider set. */
  builderModel(): string | null;
  log?(line: string): void;
}

/** What a capture of the working copy records for the checks (kept small: it is saved in the loop's document). */
interface MographFacts {
  /** The spec the capture is of, relative to the loop's folder. */
  specFile: string;
  meta: { durationMs: number; fps: number; width: number; height: number; outWidth: number; outHeight: number };
  voiceover: string;
  narration: string;
  specErrors: string[];
  missing: string[];
  /** The renderer's own complaints (a spec it rejects, a file it could not load). */
  stage: string[];
  /** Render and board findings by check id, with their units ("*": none). */
  findings: Array<{ id: string; unit: string; text: string }>;
  /** Frame times (ms) that came out blank, with their unit. */
  blank: Array<{ t: number; unit: string }>;
  /** Texts outside the title-safe area, by element. */
  unsafe: Array<{ id: string; unit: string; t: number }>;
  /** Per unit: image and video objects showing real files, and those showing generated pictures. */
  pixels: Record<string, { real: string[]; generated: string[] }>;
  /** What is in no unit (objects under every shot, the background, post): unchanged when approved units must be. */
  shared: string;
  times: number[];
}

const WORKING = "working.json";
const FRAMES = "frames.json";
/** Frames per capture, at most: two sets of them go to the judge in one call. */
const MAX_FRAMES = 16;
/** Folders this close in time cut from one to the other. */
const CUT_MS = 500;
/** Title-safe margin, as a share of each side. */
const SAFE = 0.05;
const NO_UNIT = "*";

const sec = (ms: number): string => `${(Math.round(ms / 10) / 100).toFixed(2)} s`;
const sha1 = (s: string): string => createHash("sha1").update(s).digest("hex").slice(0, 16);
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** JSON with keys in order: the same object always gives the same text. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** An infrastructure failure, marked by kind for the loop (never classified by its words). */
const failure = (kind: "renderer" | "checkpoint", e: unknown): Error => Object.assign(new Error(e instanceof Error ? e.message : String(e)), { refineFailure: kind });

/** The page is asked to open the loop's setup for a video, filled in (the Mograph agent's tool; nothing starts). */
export function openSetupEvent(video: { id: string; title: string; productionId: string }, o: { brief: string; maxPasses?: number }): RefineEvent {
  return {
    type: "open-setup",
    setup: { productionId: video.productionId, backend: "mograph", subject: { id: video.id, label: video.title }, brief: o.brief, ...(o.maxPasses ? { limits: { maxPasses: o.maxPasses } } : {}) },
  };
}

// ---- units ----------------------------------------------------------------------------------------------------------

/** The outermost object an object is inside (itself when it is in none). */
function topOf(el: MographElement, byId: ReadonlyMap<string, MographElement>): MographElement {
  const seen = new Set([el.id]);
  let top = el;
  while (top.parent && byId.has(top.parent) && !seen.has(top.parent)) {
    seen.add(top.parent);
    top = byId.get(top.parent)!;
  }
  return top;
}

const isWhole = (units: readonly WorkUnit[]): boolean => units.length === 1 && units[0].kind !== "element";

/** Which unit each object belongs to (absent: none, it is shared). */
function unitOfElements(spec: MographSpec, units: readonly WorkUnit[]): Map<string, string> {
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const ids = new Set(units.map((u) => u.id));
  const out = new Map<string, string>();
  // One shot (or no object at all): the unit is the whole video, whatever is filed where.
  const whole = isWhole(units) ? units[0].id : null;
  for (const el of spec.elements) {
    const top = topOf(el, byId);
    const unit = whole ?? (units[0]?.kind === "element" ? top.id : top.folder);
    if (unit !== undefined && ids.has(unit)) out.set(el.id, unit);
  }
  return out;
}

/** The units of a spec: the board's shots (each a folder), else its folders, else its top-level objects. */
export function findUnits(spec: MographSpec, board: StoryboardDraft | null): WorkUnit[] {
  const D = spec.meta.durationMs;
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const spans = liveSpans(spec);
  const filed = new Map<string, MographElement[]>();
  for (const el of spec.elements) {
    const f = topOf(el, byId).folder;
    if (f !== undefined) filed.set(f, [...(filed.get(f) ?? []), el]);
  }
  let units: WorkUnit[];
  if (board && board.shots.length > 1 && board.shots.every((s) => filed.has(s.id))) {
    units = board.shots.map((s, i) => ({ id: s.id, label: clip(`Shot ${i + 1}: ${s.read}`, 90), kind: "shot", dependsOn: [], window: { inMs: s.startMs, outMs: s.endMs } }));
  } else if (board && board.shots.length === 1) {
    const s = board.shots[0];
    units = [{ id: s.id, label: clip(`Shot 1: ${s.read}`, 90), kind: "shot", dependsOn: [], window: { inMs: 0, outMs: D } }];
  } else if (filed.size > 1) {
    units = [...filed.entries()]
      .map(([name, members]): WorkUnit => {
        const live = members.map((m) => spans.get(m.id)!).filter((s) => s.to > s.from);
        const block = blockOf(own(spec.folders ?? {}, name), D);
        const window = live.length ? { inMs: Math.min(...live.map((s) => s.from)), outMs: Math.max(...live.map((s) => s.to)) } : { inMs: block.from, outMs: block.to };
        return { id: name, label: `Folder ${name}`, kind: "folder", dependsOn: [], window };
      })
      .sort((a, b) => a.window!.inMs - b.window!.inMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } else {
    const tops = spec.elements.filter((e) => !e.parent || !byId.has(e.parent));
    units = tops.length
      ? tops.map((e) => {
          const s = spans.get(e.id)!;
          return { id: e.id, label: clip(`${e.name ?? e.id} (${e.type})`, 90), kind: "element", dependsOn: [], window: { inMs: s.from, outMs: s.to } };
        })
      : [{ id: "video", label: "The whole video", kind: "folder", dependsOn: [], window: { inMs: 0, outMs: D } }];
  }
  // Dependencies point from a later unit to an earlier one, so they never form a circle.
  const order = new Map(units.map((u, i) => [u.id, i]));
  const why = new Map<string, Map<string, string>>(units.map((u) => [u.id, new Map()]));
  const link = (later: string, earlier: string, reason: string): void => {
    if (later === earlier) return;
    const [a, b] = order.get(later)! > order.get(earlier)! ? [later, earlier] : [earlier, later];
    if (!why.get(a)!.has(b)) why.get(a)!.set(b, reason);
  };
  units.forEach((u, i) => {
    if (i === 0 || u.kind === "element") return;
    const prev = units[i - 1];
    if (u.kind === "shot" || Math.abs(u.window!.inMs - prev.window!.outMs) <= CUT_MS) link(u.id, prev.id, "cut");
  });
  if (spec.gsap?.tweens.length && units.length > 1) {
    const unitOf = unitOfElements(spec, units);
    for (const p of planGsap(spec.gsap, spec.elements)) {
      const touched = [...new Set(tweenTargets(p.tween).flatMap((t) => (unitOf.has(t) ? [unitOf.get(t)!] : [])))].sort((a, b) => order.get(a)! - order.get(b)!);
      for (const u of touched.slice(1)) link(u, touched[0], "tween");
    }
  }
  return units.map((u) => {
    const deps = why.get(u.id)!;
    return deps.size ? { ...u, dependsOn: [...deps.keys()], why: Object.fromEntries(deps) } : u;
  });
}

/** A fingerprint per unit, and one of what is in no unit. */
function printsOf(spec: MographSpec, units: readonly WorkUnit[]): { prints: Record<string, string>; shared: string } {
  const prints: Record<string, string> = {};
  if (isWhole(units)) {
    prints[units[0].id] = sha1(stableJson(spec));
    return { prints, shared: "" };
  }
  const unitOf = unitOfElements(spec, units);
  const folders = units.filter((u) => u.kind !== "element").map((u) => u.id);
  if (folders.length) for (const [id, print] of shotPrints(spec, folders)) prints[id] = sha1(print);
  const planned = spec.gsap?.tweens.length ? planGsap(spec.gsap, spec.elements) : [];
  const partOf = (members: ReadonlySet<string>): string =>
    stableJson({
      elements: spec.elements.filter((e) => members.has(e.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      tracks: spec.tracks.filter((t) => members.has(t.target)).map(stableJson).sort(),
      tweens: planned.filter((p) => tweenTargets(p.tween).some((t) => members.has(t))).map((p) => stableJson({ tween: p.tween, ease: p.ease, timing: p.timing })),
    });
  for (const u of units) {
    if (u.kind !== "element") continue;
    prints[u.id] = sha1(partOf(new Set(spec.elements.filter((e) => unitOf.get(e.id) === u.id).map((e) => e.id))));
  }
  const unitIds = new Set(units.map((u) => u.id));
  const loose = new Set(spec.elements.filter((e) => !unitOf.has(e.id)).map((e) => e.id));
  const otherFolders = Object.fromEntries(Object.entries(spec.folders ?? {}).filter(([k]) => !unitIds.has(k)));
  const shared = sha1(`${partOf(loose)}|${stableJson({ background: spec.meta.background, post: spec.post ?? null, folders: otherFolders, defaults: spec.gsap?.defaults ?? null })}`);
  return { prints, shared };
}

/** The frame the video shows at `t` ms (as the recorder snaps it), and the first whole ms inside a frame. */
const frameIndex = (spec: MographSpec, t: number): number => Math.min(frameCount(spec) - 1, Math.max(0, Math.floor((t * spec.meta.fps) / 1000 + 1e-6)));
const frameMs = (spec: MographSpec, i: number): number => Math.ceil((i * 1000) / spec.meta.fps);
/** Where the hook is looked for: the board's hook, else the first second. */
const hookAt = (spec: MographSpec, board: StoryboardDraft | null): number => board?.hookMs ?? Math.min(1000, spec.meta.durationMs / 2);

/**
 * The frame times a loop captures at, every pass (whole ms, one per frame): the hook, the last frame, then each unit's
 * middle, early and late, up to MAX_FRAMES.
 */
export function frameTimes(spec: MographSpec, units: readonly WorkUnit[], board: StoryboardDraft | null): number[] {
  const want: number[] = [hookAt(spec, board), spec.meta.durationMs];
  for (const f of [0.5, 0.1, 0.9]) for (const u of units) if (u.window) want.push(u.window.inMs + (u.window.outMs - u.window.inMs) * f);
  const frames: number[] = [];
  for (const t of want) {
    const i = frameIndex(spec, t);
    if (frames.length < MAX_FRAMES && !frames.includes(i)) frames.push(i);
  }
  return frames.sort((a, b) => a - b).map((i) => frameMs(spec, i));
}

const unitAt = (units: readonly WorkUnit[], t: number): WorkUnit | undefined => units.find((u) => u.window && t >= u.window.inMs && t < u.window.outMs) ?? units.find((u) => u.window && t >= u.window.inMs && t <= u.window.outMs);

/** The frames every capture of a loop takes: when, what each is called, and the unit each shows. Fixed at the start. */
interface FramePlan {
  times: number[];
  labels: string[];
  units: Array<string | null>;
}

function planFrames(spec: MographSpec, units: readonly WorkUnit[], board: StoryboardDraft | null): FramePlan {
  const times = frameTimes(spec, units, board);
  const hook = frameIndex(spec, hookAt(spec, board));
  const last = frameCount(spec) - 1;
  const of = times.map((t) => unitAt(units, t));
  return {
    times,
    labels: times.map((t, i) => `${sec(t)}${of[i] ? ` · ${of[i]!.label}` : ""}${frameIndex(spec, t) === hook ? " (hook)" : frameIndex(spec, t) === last ? " (last frame)" : ""}`),
    units: of.map((u) => u?.id ?? null),
  };
}

// ---- checks -----------------------------------------------------------------------------------------------------------

const RENDER_WORDS: Record<string, { label: string; fix: string }> = {
  "never-visible": { label: "Every object is seen", fix: "Make the object visible while its shot is on screen (opacity, in/out, its folder's times), or remove it." },
  "off-frame": { label: "Objects are inside the frame", fix: "Move the object inside the frame while it is visible." },
  "text-cut": { label: "No text is cut off", fix: "Move or shrink the text, or give it a width so it wraps inside the frame." },
  "text-overlap": { label: "Texts do not overlap", fix: "Separate the two texts in space or in time." },
  "no-motion": { label: "Something moves", fix: "Add motion: tracks or tweens whose values change over time." },
};
const BOARD_WORDS: Record<string, string> = {
  "board-no-folder": "Each shot has its folder",
  "board-window": "Each shot's folder runs at the shot's times",
  "board-length": "The video is as long as the storyboard",
  "board-hold-moves": "The final hold is still",
  "board-hold-still": "The video does not stand still too long",
  "board-hook": "The hook is on screen in time",
};

const factsOf = (e: Evidence): MographFacts => e.facts as unknown as MographFacts;

/**
 * The render and board findings of a candidate as checks, one per code and unit: one the starting point had too is
 * soft (reported, given to the judge); a new one is hard (the candidate is never promoted with it).
 */
function findingChecks(ev: MographFacts, original: MographFacts, hasBoard: boolean): CheckResult[] {
  const had = new Set(original.findings.map((f) => `${f.id}|${f.unit}`));
  const groups = new Map<string, MographFacts["findings"]>();
  for (const f of ev.findings) groups.set(`${f.id}|${f.unit}`, [...(groups.get(`${f.id}|${f.unit}`) ?? []), f]);
  const out: CheckResult[] = [];
  for (const [key, list] of groups) {
    const { id, unit } = list[0];
    const board = id.startsWith("board-");
    const words = board ? { label: BOARD_WORDS[id] ?? id, fix: list[0].text } : (RENDER_WORDS[id.slice("render-".length)] ?? { label: id, fix: list[0].text });
    const old = had.has(key);
    out.push({
      id,
      label: words.label,
      ...(unit !== NO_UNIT ? { unitId: unit } : {}),
      pass: false,
      level: old ? "soft" : "hard",
      evidence: clip(`${list.map((f) => f.text).join(" ")}${old ? " (The starting point had this too.)" : ""}`, 500),
      fix: words.fix,
    });
  }
  if (!ev.findings.some((f) => f.id.startsWith("render-"))) out.push({ id: "render-check", label: "The render check passes", pass: true, level: "hard", evidence: "No layout problem at any measured instant." });
  if (hasBoard && !ev.findings.some((f) => f.id.startsWith("board-"))) out.push({ id: "board-check", label: "The video follows the approved storyboard", pass: true, level: "hard", evidence: "Shots, times, hook and final hold as approved." });
  return out;
}

function mographChecks(o: { evidence: Evidence; original: Evidence; best: Evidence; units: WorkUnit[]; mustNotTouch: string[]; hasBoard: boolean }): CheckResult[] {
  const ev = factsOf(o.evidence);
  const orig = factsOf(o.original);
  const label = (id: string): string => o.units.find((u) => u.id === id)?.label ?? id;
  const checks: CheckResult[] = [];
  const same = (id: string, what: string, a: string, b: string, fix: string): void => {
    checks.push({ id, label: `${what} unchanged`, pass: a === b, level: "hard", evidence: a === b ? `${what}: ${a}.` : `${what} changed from ${b} to ${a}.`, expected: b, actual: a, ...(a === b ? {} : { fix }) });
  };
  checks.push({ id: "spec-valid", label: "The spec is valid", pass: !ev.specErrors.length, level: "hard", evidence: ev.specErrors.length ? clip(ev.specErrors.join(" "), 500) : "The spec validates.", ...(ev.specErrors.length ? { fix: "Make the spec valid again: fix each error listed." } : {}) });
  checks.push({ id: "assets-exist", label: "Every file the video uses is in its assets", pass: !ev.missing.length, level: "hard", evidence: ev.missing.length ? `Missing: ${ev.missing.join(", ")}.` : "Every file is there.", ...(ev.missing.length ? { fix: "Use only files that are in the video's assets." } : {}) });
  const newStage = ev.stage.filter((s) => !orig.stage.includes(s));
  checks.push({ id: "stage-load", label: "The renderer loads the video", pass: !ev.stage.length, level: newStage.length ? "hard" : "soft", evidence: ev.stage.length ? clip(ev.stage.join(" "), 500) : "Loaded with no error or warning.", ...(ev.stage.length ? { fix: "Fix what the renderer reports, so every object and file loads." } : {}) });
  same("duration", "Length", sec(ev.meta.durationMs), sec(orig.meta.durationMs), "Set meta.durationMs back to what it was.");
  same("fps", "Frame rate", `${ev.meta.fps} fps`, `${orig.meta.fps} fps`, "Set meta.fps back to what it was.");
  same("size", "Size", `${ev.meta.width} × ${ev.meta.height} (recorded ${ev.meta.outWidth} × ${ev.meta.outHeight})`, `${orig.meta.width} × ${orig.meta.height} (recorded ${orig.meta.outWidth} × ${orig.meta.outHeight})`, "Set the size and resolution back to what they were.");
  same("voiceover", "Voiceover", ev.voiceover, orig.voiceover, "Leave the voiceover as it was.");
  same("narration", "Narration", ev.narration, orig.narration, "Put the narration back as it was.");
  checks.push(...findingChecks(ev, orig, o.hasBoard));

  // Frames: a blank one the starting point did not have is new.
  const wasBlank = new Set(orig.blank.map((b) => b.t));
  const blankBy = new Map<string, MographFacts["blank"]>();
  for (const b of ev.blank) blankBy.set(b.unit, [...(blankBy.get(b.unit) ?? []), b]);
  for (const [unit, list] of blankBy) {
    const fresh = list.filter((b) => !wasBlank.has(b.t));
    checks.push({
      id: "blank-frame",
      label: "No blank frames",
      ...(unit !== NO_UNIT ? { unitId: unit } : {}),
      pass: false,
      level: fresh.length ? "hard" : "soft",
      evidence: `Nothing is drawn at ${list.map((b) => sec(b.t)).join(", ")}${fresh.length ? "" : " (the starting point too)"}.`,
      fix: "Make sure something of the shot is on screen at those times.",
    });
  }
  if (!ev.blank.length) checks.push({ id: "blank-frame", label: "No blank frames", pass: true, level: "hard", evidence: `None of the ${ev.times.length} frames is blank.` });

  // Title-safe: a guideline, reported to the judge and the reviser, never a block.
  const unsafeBy = new Map<string, MographFacts["unsafe"]>();
  for (const u of ev.unsafe) unsafeBy.set(u.unit, [...(unsafeBy.get(u.unit) ?? []), u]);
  for (const [unit, list] of unsafeBy) {
    const ids = [...new Set(list.map((u) => u.id))];
    checks.push({ id: "title-safe", label: "Text inside the title-safe area", ...(unit !== NO_UNIT ? { unitId: unit } : {}), pass: false, level: "soft", evidence: `${ids.map((id) => `"${id}"`).join(", ")} reach${ids.length === 1 ? "es" : ""} into the outer ${SAFE * 100}% of the frame (at ${sec(list[0].t)}).`, fix: `Keep text at least ${SAFE * 100}% of the frame's width and height away from its edges.` });
  }
  if (!ev.unsafe.length) checks.push({ id: "title-safe", label: "Text inside the title-safe area", pass: true, level: "soft", evidence: "Every text is inside the title-safe area." });

  // Real software stays real: a captured screenshot is never swapped for a generated look-alike.
  for (const [unit, was] of Object.entries(orig.pixels)) {
    if (!was.real.length) continue;
    const now = ev.pixels[unit] ?? { real: [], generated: [] };
    const switched = was.real.filter((id) => now.generated.includes(id));
    const dropped = now.real.length < was.real.length && now.generated.length > was.generated.length;
    const pass = !switched.length && !dropped;
    checks.push({
      id: "real-pixels",
      label: "Real screenshots are kept",
      unitId: unit,
      pass,
      level: "hard",
      evidence: pass ? `${now.real.length} real picture${now.real.length === 1 ? "" : "s"} in ${label(unit)}.` : switched.length ? `${switched.join(", ")} now show${switched.length === 1 ? "s" : ""} a generated picture instead of a real one.` : `Real pictures went from ${was.real.length} to ${now.real.length} while generated ones went from ${was.generated.length} to ${now.generated.length}.`,
      ...(pass ? {} : { fix: "Put the real screenshots back: never replace a captured screenshot or recording with a generated picture." }),
    });
  }

  // What passed stays exactly as it is.
  const best = factsOf(o.best);
  for (const id of o.mustNotTouch) {
    const pass = o.evidence.fingerprints[id] === o.best.fingerprints[id];
    checks.push({ id: "approved-unchanged", label: "Approved shots unchanged", unitId: id, pass, level: "hard", evidence: pass ? `${label(id)} is exactly as it was.` : `${label(id)} passed and was changed.`, ...(pass ? {} : { fix: `Put ${label(id)} back exactly as it was.` }) });
  }
  if (o.mustNotTouch.length) {
    const pass = ev.shared === best.shared;
    checks.push({ id: "outside-units", label: "What runs under every shot unchanged", pass, level: "hard", evidence: pass ? "The background and the objects in no shot are as they were." : "The background, the post effects or an object in no shot changed: that changes the shots that passed too.", ...(pass ? {} : { fix: "Change only the objects inside the shots being corrected." }) });
  }
  return checks;
}

// ---- the backend --------------------------------------------------------------------------------------------------

const RUBRIC: JudgeRubric = {
  categories: [
    { id: "brief", label: "Matches the brief", weight: 3, about: "Does the video do what each line of the brief asks?" },
    { id: "composition", label: "Composition", weight: 1.5, about: "Each frame's layout: balance, hierarchy, framing, nothing crowded or cut off." },
    { id: "readability", label: "Readability", weight: 1.5, about: "Text is large enough, contrasts with what is behind it, and stays long enough to read." },
    { id: "motion", label: "Motion and timing", weight: 1.5, about: "From the sequence of frames: pacing, how shots follow each other, nothing frozen where it should move." },
    { id: "hook", label: "Hook and final hold", weight: 1, about: "The hook frame catches the eye at once; the last frame is a clean picture to hold on." },
    { id: "brand", label: "Brand consistency", weight: 1, about: "Colours, type and look consistent through the video and with the production's brand." },
  ],
  rules: [
    "The pictures are frames of the video at fixed times, each labelled with its time and shot: judge motion and timing from how consecutive frames differ, never from one frame alone.",
    "Name the shot (unit) each defect is in; a defect that spans several shots names none.",
    "A screenshot of real software is better than a generated look-alike: never ask for one to be replaced by a generated picture.",
  ],
};

export function createMographRefineBackend(deps: MographRefineDeps): RefineBackend {
  const projectOf = (loop: RefineLoop): store.MographProject | null => {
    try {
      return store.loadProject(loop.subject.id);
    } catch {
      return null;
    }
  };

  async function open(loop: RefineLoop, loopDir: string): Promise<BackendSession> {
    const videoId = loop.subject.id;
    const p = store.loadProject(videoId);
    // A loop starts from an approved board (or none): the tools refuse to write while a change waits for approval.
    if (!loop.candidates.length && p.storyboard && p.storyboard.status !== "approved") throw new Error(`The storyboard of "${p.title}" has a change that waits for your approval: approve it or discard the change first.`);
    const release = deps.sessions.hold(videoId);
    let draft: MographSpec | null = null;
    let plan: FramePlan | null = null;
    let units: WorkUnit[] = loop.units;
    const at = (file: string): string => path.join(loopDir, file);
    const readSpec = (abs: string): MographSpec => JSON.parse(fs.readFileSync(abs, "utf8")) as MographSpec;
    try {
      fs.mkdirSync(loopDir, { recursive: true });
      if (fs.existsSync(at(WORKING))) draft = readSpec(at(WORKING));
      if (fs.existsSync(at(FRAMES))) plan = JSON.parse(fs.readFileSync(at(FRAMES), "utf8")) as FramePlan;
    } catch (e) {
      release();
      throw failure("checkpoint", e);
    }

    const setDraft = (spec: MographSpec): void => {
      draft = structuredClone(spec);
      fs.writeFileSync(at(WORKING), JSON.stringify(draft));
    };
    const current = (): MographSpec => {
      if (!draft) throw failure("checkpoint", "The loop's working copy is missing.");
      return draft;
    };
    const fromCheckpoint = (dir: string, cp: Checkpoint): MographSpec => readSpec(path.join(dir, cp.files[0] ?? `${cp.dir}.json`));
    const board = (): StoryboardDraft | null => approvedDraft(store.loadProject(videoId).storyboard);

    async function capture(id: string, signal: AbortSignal): Promise<Evidence> {
      signal.throwIfAborted();
      const spec = current();
      const assets = deps.assets(videoId);
      // The first capture (the starting point's) fixes the frames for the whole loop.
      if (!plan) {
        plan = planFrames(spec, units, board());
        fs.writeFileSync(at(FRAMES), JSON.stringify(plan));
      }
      const frames = plan;
      const frameAt = frames.times;
      let shot: { findings: LayoutFinding[]; samples: Awaited<ReturnType<StageDriver["measure"]>>; pngs: Buffer[] };
      try {
        shot = await deps.withStage(async (s) => {
          signal.throwIfAborted();
          const r = await renderCheck(s, spec, store.assetBaseFor(videoId), false);
          const findings = r.report.findings ?? [];
          if (findings.some((f) => f.code === "stage-error" || f.code === "stage-warning")) return { findings, samples: [], pngs: [] };
          const samples = await s.measure(frameAt);
          signal.throwIfAborted();
          return { findings, samples, pngs: await captureFrames(s, spec, store.assetBaseFor(videoId), frameAt, signal) };
        });
      } catch (e) {
        if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : e;
        throw failure("renderer", e);
      }
      signal.throwIfAborted();

      const unitOf = unitOfElements(spec, units);
      const unitIds = new Set(units.map((u) => u.id));
      const unitsOf = (ids: readonly string[]): string[] => {
        const found = [...new Set(ids.flatMap((i) => (unitOf.has(i) ? [unitOf.get(i)!] : unitIds.has(i) ? [i] : [])))];
        return found.length ? found : [NO_UNIT];
      };
      const findings: MographFacts["findings"] = [];
      const stage: string[] = [];
      for (const f of shot.findings) {
        if (f.code === "stage-error" || f.code === "stage-warning") stage.push(clip(f.text, 300));
        else for (const unit of unitsOf(f.ids)) findings.push({ id: `render-${f.code}`, unit, text: clip(f.text, 300) });
      }
      const b = board();
      if (b) {
        const file = (src: string): MographAsset | undefined => assets.find((a) => a.rel === src);
        for (const f of boardFindings(spec, b, (src) => file(src)?.durationMs, { animations: (src) => file(src)?.animations })) for (const unit of unitsOf(f.ids)) findings.push({ id: f.code, unit, text: clip(f.text, 300) });
      }

      // The frames: kept for the judge and the panel, and measured.
      const pictures: EvidencePicture[] = [];
      const blank: MographFacts["blank"] = [];
      try {
        fs.mkdirSync(at(id), { recursive: true });
        shot.pngs.forEach((png, i) => {
          const unit = frames.units[i];
          const px = deps.decodePng(png);
          if (isBlankFrame(frameStats(px.rgba, px.width, px.height))) blank.push({ t: frameAt[i], unit: unit ?? NO_UNIT });
          const kept = deps.picture?.(png) ?? { bytes: png, ext: "png" };
          const file = `${id}/${String(i).padStart(2, "0")}.${kept.ext}`;
          fs.writeFileSync(at(file), kept.bytes);
          pictures.push({ file, label: frames.labels[i], ...(unit ? { unitId: unit } : {}) });
        });
      } catch (e) {
        if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : e;
        throw failure("renderer", e);
      }

      // Texts in the outer margin of the frame, where a screen may crop them.
      const { width: W, height: H } = spec.meta;
      const texts = new Set(spec.elements.filter((e) => e.type === "text").map((e) => e.id));
      const unsafe: MographFacts["unsafe"] = [];
      for (const sample of shot.samples)
        for (const m of sample.elements) {
          if (!texts.has(m.id) || m.opacity <= 0.5 || m.w <= 1 || m.h <= 1 || unsafe.some((u) => u.id === m.id)) continue;
          if (m.x < W * SAFE || m.y < H * SAFE || m.x + m.w > W * (1 - SAFE) || m.y + m.h > H * (1 - SAFE)) unsafe.push({ id: m.id, unit: unitOf.get(m.id) ?? NO_UNIT, t: sample.t });
        }

      // Image and video objects: a real file (a screenshot, a recording) or a picture the art generator made.
      const generated = new Set(assets.filter((a) => a.prompt).map((a) => a.rel));
      const pixels: MographFacts["pixels"] = {};
      for (const el of spec.elements) {
        if ((el.type !== "image" && el.type !== "video") || !el.src || el.src.startsWith("data:")) continue;
        const unit = unitOf.get(el.id) ?? NO_UNIT;
        const into = (pixels[unit] ??= { real: [], generated: [] });
        (generated.has(el.src) ? into.generated : into.real).push(el.id);
      }

      const have = new Set(assets.map((a) => a.rel));
      const missing = [...new Set(spec.elements.flatMap((el) => ((el.type === "image" || el.type === "video" || el.type === "model" || el.type === "lottie") && el.src && !el.src.startsWith("data:") && !el.src.startsWith(LOTTIE_PREFIX) && !have.has(el.src) ? [el.src] : [])))];
      const checked = validateSpec(spec);
      const out = outputSize(spec);
      const { prints, shared } = printsOf(spec, units);
      const specFile = fs.existsSync(at(`${id}.json`)) ? `${id}.json` : `${id}/spec.json`;
      if (specFile !== `${id}.json`) fs.writeFileSync(at(specFile), JSON.stringify(spec));
      const facts: MographFacts = {
        specFile,
        meta: { durationMs: spec.meta.durationMs, fps: spec.meta.fps, width: spec.meta.width, height: spec.meta.height, outWidth: out.width, outHeight: out.height },
        voiceover: spec.voiceover ? `${spec.voiceover.file}, ${sec(spec.voiceover.durationMs)} (${sha1(stableJson(spec.voiceover))})` : "none",
        narration: spec.narration?.length ? `${spec.narration.length} lines (${sha1(stableJson(spec.narration))})` : "none",
        specErrors: checked.ok ? [] : checked.errors.slice(0, 8).map((e) => clip(e, 200)),
        missing,
        stage,
        findings: findings.slice(0, 60),
        blank,
        unsafe,
        pixels,
        shared,
        times: frameAt,
      };
      return { pictures, fingerprints: prints, fingerprint: sha1(stableJson(spec)), facts: facts as unknown as Record<string, unknown> };
    }

    let released = false;
    return {
      async begin(o) {
        o.signal.throwIfAborted();
        try {
          setDraft(o.from ? fromCheckpoint(o.from.dir, o.from.checkpoint) : store.loadProject(videoId).spec);
          fs.writeFileSync(at("c0.json"), JSON.stringify(draft));
        } catch (e) {
          throw failure("checkpoint", e);
        }
        return { dir: "c0", files: ["c0.json"], note: `rev ${store.loadProject(videoId).rev}` };
      },
      async attach(o) {
        o.signal.throwIfAborted();
        if (o.current) {
          try {
            setDraft(fromCheckpoint(loopDir, o.current));
          } catch (e) {
            throw failure("checkpoint", e);
          }
        }
        current();
      },
      async units(signal) {
        signal.throwIfAborted();
        units = findUnits(current(), board());
        return units;
      },
      async checkpoint(id, signal) {
        signal.throwIfAborted();
        try {
          fs.writeFileSync(at(`${id}.json`), JSON.stringify(current()));
        } catch (e) {
          throw failure("checkpoint", e);
        }
        return { dir: id, files: [`${id}.json`] };
      },
      async restore(cp, signal) {
        signal.throwIfAborted();
        try {
          setDraft(fromCheckpoint(loopDir, cp));
        } catch (e) {
          throw failure("checkpoint", e);
        }
      },
      capture,
      async check(o) {
        o.signal.throwIfAborted();
        return mographChecks({ ...o, hasBoard: !!board() });
      },
      async revise(r) {
        r.signal.throwIfAborted();
        const folders = new Set(units.filter((u) => u.kind !== "element").map((u) => u.id));
        return deps.sessions.refineSend(videoId, {
          message: r.message,
          ...(r.pictures?.length ? { pictures: r.pictures } : {}),
          draft: { get: () => structuredClone(current()), set: (spec) => setDraft(spec) },
          // The scope (the shots a write must leave alone) is by folder: objects are checked by the loop itself.
          keep: r.mustNotTouch.filter((id) => folders.has(id)),
          wrap: r.wrap,
          onUsage: r.onUsage,
          progress: r.progress,
          signal: r.signal,
        });
      },
      changes(from, to) {
        try {
          return describeChanges(readSpec(at(factsOf(from).specFile)), readSpec(at(factsOf(to).specFile)));
        } catch {
          return [];
        }
      },
      async survived(signal) {
        signal.throwIfAborted();
        const best = loop.candidates.find((c) => c.id === loop.bestId)?.checkpoint;
        if (!draft || !best) return false;
        try {
          return stableJson(draft) !== stableJson(fromCheckpoint(loopDir, best));
        } catch {
          return false;
        }
      },
      async accept(cp, how, signal) {
        signal.throwIfAborted();
        let spec: MographSpec;
        try {
          spec = fromCheckpoint(loopDir, cp);
        } catch (e) {
          throw failure("checkpoint", e);
        }
        const p = store.loadProject(videoId);
        // The voiceover belongs to the app: the video's own, whatever the copy says.
        if (p.spec.voiceover) spec.voiceover = p.spec.voiceover;
        else delete spec.voiceover;
        if (how === "replace") {
          spec.meta = { ...spec.meta, title: p.title };
          deps.sessions.commitRefined(videoId, spec, `Refinement loop (${cp.dir})`);
          return { target: `"${p.title}", as a new version (Revert goes back)` };
        }
        const made = store.createProject(p.productionId, `${p.title} (refined)`);
        for (const sub of ["assets", "thumbs"]) {
          const from = path.join(store.projectDir(videoId), sub);
          if (fs.existsSync(from)) fs.cpSync(from, path.join(store.projectDir(made.id), sub), { recursive: true });
        }
        const fresh = store.loadProject(made.id);
        if (p.storyboard) fresh.storyboard = structuredClone(p.storyboard);
        if (p.brandOff) fresh.brandOff = true;
        spec.meta = { ...spec.meta, title: fresh.title };
        fresh.spec = spec;
        store.pushVersion(fresh, spec, "agent", `From the refinement loop of "${p.title}"`);
        fresh.rev += 1;
        store.saveProject(fresh);
        return { target: `a new video "${fresh.title}" beside "${p.title}"` };
      },
      release() {
        if (released) return;
        released = true;
        release();
      },
    };
  }

  return {
    kind: "mograph",
    rubric: () => RUBRIC,
    subjectWords(loop) {
      const p = projectOf(loop);
      return p ? `a ${Math.round(p.spec.meta.durationMs / 100) / 10}-second Mograph Suite video ("${p.title}"), shown as frames at fixed times` : `a Mograph Suite video ("${loop.subject.label}")`;
    },
    judgeContext(loop) {
      const p = projectOf(loop);
      if (!p) return undefined;
      const lines: string[] = [];
      const b = approvedDraft(p.storyboard);
      if (b) {
        lines.push(`The approved storyboard: the hook on screen by ${sec(b.hookMs)}, the last ${sec(b.holdMs)} held still.`);
        b.shots.forEach((s, i) => lines.push(`Shot ${i + 1} (${s.id}, ${sec(s.startMs)} to ${sec(s.endMs)}): ${s.read}${s.visual ? ` On screen: ${s.visual}` : ""}`));
        if (b.style) lines.push(`Style: ${b.style}`);
      }
      lines.push(...brandState(deps.brand?.(p.productionId) ?? null, !p.brandOff));
      return lines.length ? lines.join("\n") : undefined;
    },
    reviseRules: () => [
      "A unit is a shot or a folder of the spec (the folder named by its id), or an object with that id: change only the units the request lists, and what is inside them.",
      "Keep the length, frame rate, size, voiceover and narration exactly as they are.",
      "Never replace a captured screenshot or screen recording with a generated picture.",
      "Your changes go to the loop's working copy: do not propose a storyboard and do not export.",
      "Read the spec with mograph_get_spec first, and make small changes with mograph_patch_spec.",
    ],
    builderModel: () => deps.builderModel(),
    replaceWords(loop) {
      const p = projectOf(loop);
      return `the video "${p?.title ?? loop.subject.label}"`;
    },
    open,
  };
}
