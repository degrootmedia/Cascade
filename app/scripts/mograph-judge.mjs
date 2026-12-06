/**
 * The judge of a Mograph video built from a storyboard. Pure checks over the
 * spec and the storyboard draft it was built to, each one line of the report:
 *
 *   { id, level: "FAIL" | "WARN", name, pass, detail }
 *
 * The spec checks (judgeSpec):
 *   folders     FAIL  every shot has a folder (named by its id, or "Shot N") with an object in it, and 80 % or
 *                     more of the objects that belong to one shot are filed in a shot folder
 *   timings     FAIL  each shot folder starts within 250 ms of its shot and ends 250 ms early to 400 ms late; the
 *                     last one ends at the end of the video, which is as long as the board
 *   hook        FAIL  an entrance or a move (not ambient, not a cut, not an exit) has landed by 1000 ms, on
 *                     something on screen
 *   hold        FAIL  the end minus the last motion (keyframes, gsap tweens as the app resolves them, clips,
 *                     objects appearing or leaving, cuts at their instant) is 0.8 to 1.2 s
 *   eases       FAIL  80 % or more of entrances out-eased, 80 % or more of exits in-eased, and the median exit
 *                     shorter than the median entrance (cuts, wiggles and covers between shots not graded)
 * Ambient, and left out of hook, hold and eases: particles, looping Lottie, objects named for grain, flicker,
 * dust, lens effects and the like (or inside one), tweens that repeat, and tracks that turn back three or more
 * times at 1.5 a second or faster (flicker).
 *   style       WARN  the board's style has three or more hex colours and a duration
 *   palette     WARN  the spec uses the board's colours
 *   avoid-*     WARN  linear motion that stops before the cut; more than one bounce or elastic; glow, flare or
 *                     glitch in ids, names, html or css; more than two particle layers
 * The live-run checks (liveChecks) read what scripts/mograph-live-metro.mjs measured; each is left out when
 * its measurement is.
 *
 * GSAP timing is the app's own: resolveGsap/planGsap from src/shared/mograph, bundled with esbuild at run time
 * (loadMographLib); the tests pass the TypeScript modules themselves.
 *
 *   node scripts/mograph-judge.mjs <project.json | spec.json> [--board <storyboard.json>] [--json]
 *
 * The board is --board (a draft or a whole storyboard), else the project's approved (or built, or current)
 * storyboard, else the "Shot N: m:ss-m:ss" lines of the project's first message. Exit 1 on any failed FAIL.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const JUDGE_LIMITS = {
  startToleranceMs: 250,
  endEarlyMs: 250,
  endLateMs: 400,
  hookMs: 1000,
  minHoldMs: 800,
  maxHoldMs: 1200,
  /** Below this an object is not seen (the app's render check uses the same). */
  visible: 0.05,
  filedShare: 0.8,
  easedShare: 0.8,
  /** How far past its shot an object may run and still belong to it (the app's window tolerance). */
  shotSlackMs: 500,
  /** The board against the brief. */
  briefToleranceMs: 100,
};

/** The skills the app makes the agent read before it proposes a storyboard (BOARD_SKILLS in src/shared/mograph/storyboard.ts). */
export const BOARD_SKILLS = ["motion:motion-graphics", "motion:motion-design"];

// ---- the app's own code ------------------------------------------------------

const LIB_ENTRY = [
  'export { planGsap, resolveGsap, tweenTargets, parseCustomEase } from "./gsap-block.ts";',
  'export { liveSpans } from "./span.ts";',
  'export { offElements, splitUnits } from "./spec.ts";',
].join("\n");
let libPromise;

/** resolveGsap, planGsap, tweenTargets, parseCustomEase, liveSpans, offElements and splitUnits from app/src/shared/mograph. */
export function loadMographLib() {
  libPromise ??= (async () => {
    const { buildSync } = createRequire(import.meta.url)("esbuild");
    const built = buildSync({
      stdin: { contents: LIB_ENTRY, resolveDir: path.join(appDir, "src/shared/mograph"), sourcefile: "mograph-judge-lib.ts", loader: "ts" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      target: "node20",
      logLevel: "silent",
    });
    const code = built.outputFiles[0].text;
    // A file, not a data: URL, so the same import works under vitest.
    const file = path.join(os.tmpdir(), `cascade-mograph-judge-${createHash("sha256").update(code).digest("hex").slice(0, 16)}.mjs`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, code);
    return import(pathToFileURL(file).href);
  })();
  return libPromise;
}

// ---- small helpers -------------------------------------------------------------

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const own = (table, key) => (table && typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
const same = (a, b) => (typeof a === "string" && typeof b === "string" ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b);
const sec = (ms) => `${Math.round(ms) / 1000} s`;
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)} %` : "n/a");
export function median(values) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return undefined;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
const list = (items, max = 8) => (items.length > max ? `${items.slice(0, max).join(", ")} and ${items.length - max} more` : items.join(", "));
const check = (id, level, name, pass, detail) => ({ id, level, name, pass: !!pass, detail });

/** The length of a board: where its last shot ends. */
export const boardLength = (board) => (board?.shots?.length ? board.shots[board.shots.length - 1].endMs : 0);

/** The shots of a brief written as "Shot N: m:ss-m:ss", as a board (ids shot-1, shot-2, ...), or null. */
export function boardFromBrief(text) {
  const re = /shot\s+(\d+)\s*[:.\-–—]\s*(\d+):(\d{1,2}(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+):(\d{1,2}(?:\.\d+)?)/gi;
  const shots = [];
  for (const m of String(text ?? "").matchAll(re)) {
    const ms = (min, s) => Math.round((Number(min) * 60 + Number(s)) * 1000);
    shots.push({ id: `shot-${m[1]}`, startMs: ms(m[2], m[3]), endMs: ms(m[4], m[5]), read: `Shot ${m[1]}` });
  }
  return shots.length ? { shots, hookMs: JUDGE_LIMITS.hookMs, holdMs: 1000 } : null;
}

/** The draft to judge against from a storyboard: the approved revision, else the built one, else the current one. A draft is returned as it is. */
export function boardOf(storyboard) {
  if (!storyboard) return null;
  if (Array.isArray(storyboard.shots)) return storyboard;
  return storyboard.approved ?? storyboard.built ?? storyboard.revisions?.[storyboard.revisions.length - 1] ?? null;
}

// ---- eases -------------------------------------------------------------------

const TRACK_EASE = /^(inOut|in|out)(Quad|Cubic|Quart|Quint|Sine|Expo|Circ|Back|Elastic|Bounce)$/;
const GSAP_EASE = /^(power[0-4]|quad|cubic|quart|quint|strong|sine|expo|circ|back|elastic|bounce)(?:\.(in|out|inOut))?(?:\(.*\))?$/i;

/** The y of a curve given as points (0,0, then three points per cubic segment), at time x. */
function curveY(points, x) {
  const pts = [];
  for (let i = 0; i + 7 < points.length; i += 6) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = points.slice(i, i + 8);
    for (let k = 0; k <= 64; k++) {
      const t = k / 64;
      const u = 1 - t;
      pts.push([u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
    }
  }
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    if (x >= ax && x <= bx) return bx === ax ? by : ay + ((by - ay) * (x - ax)) / (bx - ax);
  }
  return x <= 0 ? 0 : 1;
}

/**
 * out, in, inOut or linear from how fast a curve starts and ends: its slope over the first and the last tenth of
 * the time (1 is a straight line). Fast then slow is out, slow then fast is in, slow at both ends inOut.
 */
export function curveClass(points) {
  const start = curveY(points, 0.1) / 0.1;
  const end = (1 - curveY(points, 0.9)) / 0.1;
  const kind = (s) => (s > 1.1 ? "F" : s < 0.9 ? "S" : "N");
  const key = kind(start) + kind(end);
  if (["FS", "FN", "NS"].includes(key)) return "out";
  if (["SF", "SN", "NF"].includes(key)) return "in";
  if (key === "SS") return "inOut";
  return key === "NN" ? "linear" : "other";
}

/**
 * The class of an ease: "out", "in", "inOut", "linear", "skip" (a cut, steps or flicker: hold, steps, irregular),
 * "wiggle" (emphasis, one of the spec's own CustomWiggles) or "other". Track names (outCubic), GSAP names
 * (power2.out; a bare "power2" is GSAP's .out), Bezier objects by their control points, a spring as out, and
 * the spec's own gsap.eases curves by their data. A missing ease is linear on a track (the app's default);
 * planGsap has already given a tween its default.
 */
export function easeClass(ease, ownEases = {}, lib) {
  if (ease === undefined || ease === null) return "linear";
  if (typeof ease === "object") {
    if (ease.type === "bezier") return curveClass([0, 0, ease.x1, ease.y1, ease.x2, ease.y2, 1, 1]);
    if (ease.type === "spring") return "out";
    return "skip";
  }
  const s = String(ease).trim();
  const mine = own(ownEases, s);
  if (mine) {
    if ("wiggle" in mine) return "wiggle";
    const read = lib?.parseCustomEase ? lib.parseCustomEase(mine.custom) : { error: "no parser" };
    return "points" in read ? curveClass(read.points) : "other";
  }
  if (s === "linear" || s === "none" || /^power0\b/i.test(s)) return "linear";
  if (/^steps\(/i.test(s)) return "skip";
  const track = TRACK_EASE.exec(s);
  if (track) return track[1];
  const gsap = GSAP_EASE.exec(s);
  if (gsap) return gsap[2] ?? "out";
  return "other";
}

// ---- what moves ----------------------------------------------------------------

/** Ambient by what it is: particles, a looping Lottie, grain, flicker, dust, lens effects (or inside one). */
const AMBIENT_RE = /grain|noise|flicker|dust|speck|scratch|vignette|jitter|leak|flare|lens[\s_-]*fx|haze|fog|smoke|ember/i;
/** A cover between shots (a dip to black, a flash, a wipe): it comes in to hide a cut, so its eases are not graded. */
const TRANSITION_RE = /\bdip|\bflash(?![a-z])|\bwipe|transition|blackout|fade[\s_-]*(?:to|out|in)\b/i;
const opacityOf = (vars) => num(vars?.opacity) ?? num(vars?.autoAlpha);
const offset = (v) => (typeof v === "number" ? v !== 0 : typeof v === "string" ? !/^[+-]?=?0*(\.0+)?(%|px)?$/.test(v.trim()) : false);
const zeroDraw = (v) => v === 0 || (typeof v === "string" && /^0+(\.0+)?%?$|^0+(\.0+)?% 0+(\.0+)?%$/.test(v.trim()));

/**
 * Flicker, not a move: keyframes that turn back three or more times, at 1.5 turns a second or faster. (A camera
 * that cuts back for each shot turns back too, but once every shot.)
 */
function flickers(keyframes) {
  let reversals = 0;
  let dir = 0;
  for (let i = 1; i < keyframes.length; i++) {
    const d = Math.sign(keyframes[i].value - keyframes[i - 1].value);
    if (!d) continue;
    if (dir && d !== dir) reversals++;
    dir = d;
  }
  const seconds = (keyframes[keyframes.length - 1]?.t - keyframes[0]?.t) / 1000;
  return reversals >= 3 && reversals / Math.max(seconds, 1e-3) >= 1.5;
}

/**
 * Everything the judge reads off a spec once: the objects' blocks, who is ambient, every motion (a keyframe
 * pair that changes a value, or a gsap tween per target) and when each object is on screen.
 */
export function analyse(spec, lib, opts = {}) {
  const D = spec.meta.durationMs;
  const frame = 1000 / (spec.meta.fps || 30);
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  const spans = lib.liveSpans(spec);
  const off = lib.offElements(spec);
  const ownEases = spec.gsap?.eases ?? {};
  const planned = spec.gsap?.tweens?.length ? lib.planGsap(spec.gsap, spec.elements) : [];

  const chain = (el) => {
    const out = [];
    const seen = new Set([el.id]);
    for (let p = el.parent ? byId.get(el.parent) : undefined; p && !seen.has(p.id); p = p.parent ? byId.get(p.parent) : undefined) {
      seen.add(p.id);
      out.push(p);
    }
    return out;
  };
  /** The folder an object is in: that of the outermost object it is inside (as the app's timeline has it). */
  const folderOf = (el) => (chain(el).at(-1) ?? el).folder;
  const ambientEl = new Map();
  const isAmbient = (el) => {
    if (!ambientEl.has(el.id)) {
      const self = el.type === "particles" || (el.type === "lottie" && el.loop === true) || AMBIENT_RE.test(`${el.id} ${el.name ?? ""}`);
      ambientEl.set(el.id, self || chain(el).some((p) => p.type === "particles" || AMBIENT_RE.test(`${p.id} ${p.name ?? ""}`)));
    }
    return ambientEl.get(el.id);
  };

  const motions = [];
  spec.tracks.forEach((tr, ti) => {
    const el = byId.get(tr.target);
    if (!el || off.has(el.id)) return;
    const flicker = tr.keyframes.every((k) => num(k.value) !== undefined) && flickers(tr.keyframes);
    // The last unit of a staggered text lands this much after the first.
    const lag = tr.stagger && el.type === "text" ? Math.max(0, lib.splitUnits(el.text ?? "", el.split).length - 1) * tr.stagger : 0;
    tr.keyframes.forEach((k, i) => {
      const prev = tr.keyframes[i - 1];
      if (!prev || same(prev.value, k.value)) return;
      const a = num(prev.value);
      const b = num(k.value);
      const opacity = tr.property === "opacity" && !tr.part && a !== undefined && b !== undefined;
      const kind = opacity && a <= JUDGE_LIMITS.visible && b >= 0.5 ? "entrance" : opacity && a >= 0.5 && b <= JUDGE_LIMITS.visible ? "exit" : "move";
      motions.push({ el: el.id, prop: tr.part ? `${tr.part}.${tr.property}` : tr.property, source: "track", ref: `tracks[${ti}]`, startMs: prev.t, endMs: k.t + lag, landMs: k.t, durMs: k.t - prev.t, ease: k.ease ?? "linear", cls: easeClass(k.ease, ownEases, lib), kind, ambient: isAmbient(el) || flicker, cover: TRANSITION_RE.test(`${el.id} ${el.name ?? ""}`) });
    });
  });
  planned.forEach((p, i) => {
    const tw = p.tween;
    const from = tw.from;
    const to = tw.to;
    const fo = opacityOf(from);
    const tOp = opacityOf(to);
    const moved = from && !to && (offset(from.x) || offset(from.y) || offset(from.xPercent) || offset(from.yPercent) || (num(from.scale) !== undefined && num(from.scale) <= 0.5) || zeroDraw(from.drawSVG));
    const entrance = (fo !== undefined && fo <= JUDGE_LIMITS.visible && (tOp === undefined || tOp >= 0.5)) || moved || (p.kind === "split" && from && !to);
    const exit = !entrance && ((tOp !== undefined && tOp <= JUDGE_LIMITS.visible && (fo === undefined || fo >= 0.5)) || (to && num(to.scale) !== undefined && num(to.scale) <= JUDGE_LIMITS.visible));
    const loop = (tw.repeat ?? 0) !== 0;
    const keys = [...new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])];
    for (const id of lib.tweenTargets(tw)) {
      const el = byId.get(id);
      if (!el || off.has(id)) continue;
      motions.push({ el: id, prop: p.kind === "flip" ? "layout" : keys.join("+"), source: "gsap", ref: `gsap.tweens[${i}]`, startMs: p.timing.start * 1000, endMs: p.timing.end * 1000, landMs: (p.timing.start + p.timing.duration) * 1000, durMs: p.timing.duration * 1000, ease: p.ease, cls: easeClass(p.ease, ownEases, lib), kind: entrance ? "entrance" : exit ? "exit" : "move", ambient: isAmbient(el) || loop, cover: TRANSITION_RE.test(`${el.id} ${el.name ?? ""}`) });
    }
  });

  // ---- when each object is on screen: its block, its opacity (keyframes, then gsap) and its groups' ----
  const opacityTracks = new Map(spec.tracks.filter((t) => t.property === "opacity" && !t.part).map((t) => [t.target, t.keyframes]));
  const opacityTweens = new Map();
  for (const p of [...planned].sort((a, b) => a.timing.start - b.timing.start)) {
    if (p.tween.part || !["state", "split"].includes(p.kind) || (opacityOf(p.tween.from) === undefined && opacityOf(p.tween.to) === undefined)) continue;
    for (const id of lib.tweenTargets(p.tween)) opacityTweens.set(id, [...(opacityTweens.get(id) ?? []), p]);
  }
  const trackAt = (kfs, t, base) => {
    if (!kfs?.length) return base;
    if (t <= kfs[0].t) return num(kfs[0].value) ?? base;
    for (let i = 1; i < kfs.length; i++) {
      const a = kfs[i - 1];
      const b = kfs[i];
      if (t >= b.t) continue;
      const va = num(a.value) ?? base;
      const vb = num(b.value) ?? base;
      return typeof b.ease === "object" && b.ease?.type === "hold" ? va : va + ((vb - va) * (t - a.t)) / Math.max(1e-9, b.t - a.t);
    }
    return num(kfs[kfs.length - 1].value) ?? base;
  };
  const ownOpacity = (el, t) => {
    let v = trackAt(opacityTracks.get(el.id), t, num(el.props?.opacity) ?? 1);
    for (const p of opacityTweens.get(el.id) ?? []) {
      const a = opacityOf(p.tween.from);
      const b = opacityOf(p.tween.to);
      const begin = a ?? v;
      const end = b ?? v;
      if (t < p.timing.start * 1000) {
        if (a !== undefined && p.heldFromStart.some((k) => k === "opacity" || k === "autoAlpha")) v = a;
      } else if (t >= p.timing.end * 1000) v = p.tween.yoyo && ((p.tween.repeat ?? 0) + 1) % 2 === 0 ? begin : end;
      else v = Math.max(begin, end);
    }
    return v;
  };
  const shownAt = (el, t) => {
    let o = ownOpacity(el, t);
    for (const p of chain(el)) if (p.type === "group") o *= ownOpacity(p, t);
    return o > JUDGE_LIMITS.visible;
  };
  const step = Math.max(5, Math.min(frame, D / 2000));
  const presenceCache = new Map();
  /** From the first to the last instant the object is on screen (sampled), or null if never. */
  const presence = (el) => {
    if (!presenceCache.has(el.id)) {
      const s = spans.get(el.id);
      let first = null;
      let last = null;
      if (s && s.to > s.from && !off.has(el.id)) {
        for (let t = s.from; t < s.to; t += step) {
          if (!shownAt(el, t)) continue;
          first ??= t;
          last = t;
        }
      }
      presenceCache.set(el.id, first === null ? null : { from: first, to: Math.min(s.to, last + step) });
    }
    return presenceCache.get(el.id);
  };
  /** From the start of its first motion to the end of its last, its groups' included (ambient motion left out). */
  const activity = (el) => {
    const ids = new Set([el.id, ...chain(el).map((p) => p.id)]);
    const mine = motions.filter((m) => ids.has(m.el) && !m.ambient && m.cls !== "skip");
    return mine.length ? { from: Math.min(...mine.map((m) => m.startMs)), to: Math.max(...mine.map((m) => m.endMs)) } : null;
  };
  const clipMs = opts.clipMs ?? (() => undefined);
  return { D, frame, byId, spans, off, motions, planned, ownEases, folderOf, isAmbient, presence, activity, clipMs };
}

/**
 * The time an object is about, given the board's shots: when it is on screen, if that lies inside one shot;
 * else when it moves, if that does (an object covered by the next shot stays "on screen" to the end); else
 * whichever is known.
 */
function aboutTime(a, board) {
  const slack = JUDGE_LIMITS.shotSlackMs;
  const fits = (t) => !!t && board.shots.some((s) => t.from >= s.startMs - slack && t.to <= s.endMs + slack);
  return (el) => {
    const p = a.presence(el);
    const bounded = p && !(p.from <= slack && p.to >= a.D - slack) ? p : null;
    if (fits(bounded)) return { span: bounded, oneShot: true };
    const moves = a.activity(el);
    if (fits(moves)) return { span: moves, oneShot: true };
    return { span: bounded ?? moves ?? p, oneShot: false };
  };
}

// ---- the spec checks -----------------------------------------------------------

/** The folder a shot is filed in: one named by its id, else one named "Shot N" (N its place on the board). */
function shotFolders(spec, board, a) {
  const names = new Set([...Object.keys(spec.folders ?? {}), ...spec.elements.map((e) => a.folderOf(e)).filter(Boolean)]);
  return board.shots.map((shot, i) => {
    if (names.has(shot.id)) return { shot, folder: shot.id, by: "id" };
    const n = new RegExp(`\\bshot[\\s_-]*0*${i + 1}(?!\\d)`, "i");
    const named = [...names].find((f) => n.test(f));
    return { shot, folder: named, by: named ? "Shot N" : undefined };
  });
}

/** When a shot's folder is on screen: its own in/out, else from its first object on to its last. */
function folderSpan(spec, folder, a, about) {
  const trim = own(spec.folders ?? {}, folder);
  if (trim && (trim.in !== undefined || trim.out !== undefined)) return { from: trim.in ?? 0, to: Math.min(trim.out ?? a.D, a.D), by: "the folder's in/out" };
  const spans = spec.elements.filter((e) => a.folderOf(e) === folder && !a.off.has(e.id)).map((e) => about(e).span).filter(Boolean);
  if (!spans.length) return null;
  return { from: Math.min(...spans.map((s) => s.from)), to: Math.min(a.D, Math.max(...spans.map((s) => s.to))), by: "its objects" };
}

/** The spec checks against `board` (a storyboard draft). `lib`: loadMographLib() or the TypeScript modules. */
export function judgeSpec(spec, board, lib, opts = {}) {
  const a = analyse(spec, lib, opts);
  const { D, frame } = a;
  const checks = [];
  const hasBoard = !!board?.shots?.length;

  // folders
  const found = hasBoard ? shotFolders(spec, board, a) : [];
  const shotNames = new Set(found.map((f) => f.folder).filter(Boolean));
  const about = hasBoard ? aboutTime(a, board) : () => ({ span: null, oneShot: false });
  if (!hasBoard) checks.push(check("folders", "FAIL", "A folder per shot", false, "No storyboard to judge against."));
  else {
    const counts = new Map();
    for (const el of spec.elements) if (!a.off.has(el.id)) counts.set(a.folderOf(el), (counts.get(a.folderOf(el)) ?? 0) + 1);
    const missing = found.filter((f) => !f.folder || !counts.get(f.folder)).map((f) => `${f.shot.id}${f.folder ? ` (folder "${f.folder}" is empty)` : ""}`);
    // Objects that belong to one shot: what they are about lies inside one shot's window.
    const candidates = spec.elements.filter((el) => !a.off.has(el.id) && !a.isAmbient(el) && el.type !== "camera" && el.type !== "light" && (shotNames.has(a.folderOf(el)) || about(el).oneShot));
    const unfiled = candidates.filter((el) => !shotNames.has(a.folderOf(el))).map((el) => el.id);
    const share = candidates.length ? (candidates.length - unfiled.length) / candidates.length : 1;
    const names = found.map((f) => (f.folder ? `${f.shot.id} → "${f.folder}"${f.by === "id" ? "" : " (by name)"}` : `${f.shot.id} → none`));
    checks.push(check("folders", "FAIL", "A folder per shot, with the shot's objects in it", !missing.length && share >= JUDGE_LIMITS.filedShare, `${names.join("; ")}.${missing.length ? ` No folder with an object: ${missing.join(", ")}.` : ""} Filed: ${candidates.length - unfiled.length} of ${candidates.length} objects that belong to one shot (${pct(candidates.length - unfiled.length, candidates.length)}, at least 80 % needed)${unfiled.length ? `; unfiled: ${list(unfiled)}` : ""}.`));
  }

  // timings
  if (!hasBoard) checks.push(check("timings", "FAIL", "Shot timings match the storyboard", false, "No storyboard to judge against."));
  else {
    const problems = [];
    const lines = [];
    const length = boardLength(board);
    if (Math.abs(D - length) > frame + 0.5) problems.push(`the video is ${sec(D)}, the board ${sec(length)}`);
    found.forEach((f, i) => {
      const last = i === found.length - 1;
      const span = f.folder ? folderSpan(spec, f.folder, a, about) : null;
      if (!span) {
        problems.push(`${f.shot.id}: ${f.folder ? "nothing in its folder is on screen" : "no folder to time"}`);
        return;
      }
      const ds = span.from - f.shot.startMs;
      const de = span.to - f.shot.endMs;
      lines.push(`${f.shot.id} ${Math.round(span.from)}-${Math.round(span.to)} (board ${f.shot.startMs}-${f.shot.endMs}, by ${span.by})`);
      const off = (ms) => `${Math.round(Math.abs(ms))} ms ${ms < 0 ? "early" : "late"}`;
      if (Math.abs(ds) > JUDGE_LIMITS.startToleranceMs) problems.push(`${f.shot.id} starts ${off(ds)}`);
      if (last ? span.to < D - frame - 0.5 : de < -JUDGE_LIMITS.endEarlyMs || de > JUDGE_LIMITS.endLateMs) problems.push(last ? `${f.shot.id}, the last shot, ends at ${Math.round(span.to)}, not at the end (${D})` : `${f.shot.id} ends ${off(de)}`);
    });
    checks.push(check("timings", "FAIL", "Shot timings match the storyboard (start ±250 ms, end -250/+400 ms, the last at the end)", !problems.length, `${problems.length ? `${problems.join("; ")}. ` : ""}${lines.join("; ")}`));
  }

  // hook
  const live = (m) => {
    const s = a.spans.get(m.el);
    return s && m.startMs < s.to && m.endMs > s.from;
  };
  const onScreen = (m, t) => {
    const p = a.presence(a.byId.get(m.el));
    return !!p && t >= p.from - 0.5 && t <= p.to + 0.5;
  };
  const hooks = a.motions
    .filter((m) => !m.ambient && !m.cover && m.kind !== "exit" && m.cls !== "skip" && m.durMs >= frame / 2 && live(m) && m.landMs <= JUDGE_LIMITS.hookMs + 0.5 && onScreen(m, m.landMs))
    .sort((x, y) => x.landMs - y.landMs);
  const firstHook = hooks[0];
  checks.push(check("hook", "FAIL", "Something lands by 1 s (an entrance or a move, not ambient)", !!firstHook, firstHook ? `${firstHook.el} ${firstHook.prop} (${firstHook.kind}, ${firstHook.ref}) lands at ${Math.round(firstHook.landMs)} ms${hasBoard ? `; the board's hook is by ${board.hookMs} ms` : ""}.` : `Nothing that is not ambient lands by ${JUDGE_LIMITS.hookMs} ms.`));

  // hold
  const events = [];
  for (const m of a.motions) {
    if (m.ambient || !live(m)) continue;
    events.push({ at: Math.min(m.endMs, a.spans.get(m.el).to), what: `${m.el} ${m.prop} (${m.ref})` });
  }
  for (const el of spec.elements) {
    if (a.off.has(el.id) || a.isAmbient(el) || ["group", "camera", "light"].includes(el.type)) continue;
    const s = a.spans.get(el.id);
    if (!s || s.to - s.from <= 0.5) continue;
    if (s.from > 0.5) events.push({ at: s.from, what: `${el.id} appears` });
    if (s.to < D - 0.5) events.push({ at: s.to, what: `${el.id} leaves` });
    if (el.type === "video" || el.type === "lottie") {
      const start = el.start ?? 0;
      const file = a.clipMs(el.src ?? "");
      const stops = file === undefined ? s.to : Math.min(s.to, start + (file - (el.trim ?? 0)) / (el.speed ?? 1));
      if (stops > s.from) events.push({ at: stops, what: `${el.id} (${el.type}) plays` });
    }
  }
  const lastMove = events.sort((x, y) => y.at - x.at)[0];
  const hold = D - (lastMove?.at ?? 0);
  const holdOk = hold >= JUDGE_LIMITS.minHoldMs - 0.5 && hold <= JUDGE_LIMITS.maxHoldMs + frame + 0.5;
  checks.push(check("hold", "FAIL", "The final frame holds 0.8 to 1.2 s", holdOk, `${sec(hold)} still at the end${lastMove ? `; the last motion is ${lastMove.what}, to ${Math.round(lastMove.at)} ms` : ""}${hasBoard ? `; the board's hold is ${sec(board.holdMs)}` : ""}.`));

  // eases
  const graded = a.motions.filter((m) => !m.ambient && !m.cover && !["skip", "wiggle"].includes(m.cls));
  const entrances = graded.filter((m) => m.kind === "entrance");
  const exits = graded.filter((m) => m.kind === "exit");
  const outs = entrances.filter((m) => m.cls === "out").length;
  const ins = exits.filter((m) => m.cls === "in").length;
  const medIn = median(entrances.map((m) => m.durMs));
  const medOut = median(exits.map((m) => m.durMs));
  const tally = (ms) => Object.entries(ms.reduce((t, m) => ({ ...t, [m.cls]: (t[m.cls] ?? 0) + 1 }), {})).map(([k, v]) => `${v} ${k}`).join(", ");
  const easeProblems = [];
  if (entrances.length && outs / entrances.length < JUDGE_LIMITS.easedShare) easeProblems.push(`entrances out-eased ${outs}/${entrances.length}`);
  if (exits.length && ins / exits.length < JUDGE_LIMITS.easedShare) easeProblems.push(`exits in-eased ${ins}/${exits.length}`);
  if (exits.length && entrances.length && !(medOut < medIn)) easeProblems.push(`median exit ${Math.round(medOut)} ms is not shorter than the median entrance ${Math.round(medIn)} ms`);
  if (!entrances.length) easeProblems.push("no entrance found");
  checks.push(check("eases", "FAIL", "Asymmetric eases: entrances ease out, exits ease in and are shorter", !easeProblems.length, `${easeProblems.length ? `${easeProblems.join("; ")}. ` : ""}Entrances ${entrances.length} (${tally(entrances) || "none"}), median ${medIn === undefined ? "n/a" : `${Math.round(medIn)} ms`}; exits ${exits.length} (${tally(exits) || "none: hard cuts"}), median ${medOut === undefined ? "n/a" : `${Math.round(medOut)} ms`}.`));

  // style as numbers
  const style = String(board?.style ?? "");
  const hexes = [...new Set((style.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) ?? []).map((h) => h.toLowerCase()))];
  const durations = style.match(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g) ?? [];
  checks.push(check("style", "WARN", "The board's style is in numbers (3+ hex colours and a duration)", hexes.length >= 3 && durations.length >= 1, style ? `${hexes.length} hex colours (${hexes.join(" ") || "none"}), durations: ${durations.join(", ") || "none"}.` : "The board has no style."));
  if (hexes.length) {
    const text = JSON.stringify(spec).toLowerCase();
    const used = hexes.filter((h) => text.includes(h));
    checks.push(check("palette", "WARN", "The spec uses the board's colours", used.length >= Math.min(2, hexes.length), `${used.length} of ${hexes.length} used: ${used.join(" ") || "none"}.`));
  }

  // avoid-list
  const linear = a.motions.filter((m) => {
    if (m.ambient || m.cls !== "linear" || m.prop === "chars" || m.durMs <= 2 * frame || !live(m)) return false;
    const cut = a.presence(a.byId.get(m.el))?.to ?? a.spans.get(m.el).to;
    return Math.min(m.endMs, a.spans.get(m.el).to) < cut - frame - 0.5;
  });
  checks.push(check("avoid-linear", "WARN", "No linear motion that stops before the cut", !linear.length, linear.length ? `${linear.length}: ${list(linear.map((m) => `${m.el} ${m.prop} ${Math.round(m.startMs)}-${Math.round(m.endMs)} ms (${m.ref})`), 6)}.` : "None."));
  // One per keyframe pair or tween (a tween on several targets bounces once).
  const springy = [...new Map(a.motions.filter((m) => typeof m.ease === "string" && !own(a.ownEases, m.ease) && /bounce|elastic/i.test(m.ease)).map((m) => [`${m.ref}@${m.startMs}`, m])).values()];
  checks.push(check("avoid-bounce", "WARN", "At most one bounce or elastic", springy.length <= 1, `${springy.length}${springy.length ? `: ${list(springy.map((m) => `${m.el} ${m.ease}`))}` : ""}.`));
  const glow = spec.elements.filter((e) => /glow|flare|glitch/i.test([e.id, e.name, e.html, e.css].filter(Boolean).join(" "))).map((e) => e.id);
  checks.push(check("avoid-glow", "WARN", "No glow, flare or glitch", !glow.length, glow.length ? `In ${list(glow)}.` : "None."));
  const particles = spec.elements.filter((e) => e.type === "particles" && !a.off.has(e.id));
  checks.push(check("avoid-particles", "WARN", "At most two particle layers", particles.length <= 2, `${particles.length}${particles.length ? `: ${particles.map((e) => `${e.id} (${e.preset ?? "?"})`).join(", ")}` : ""}.`));
  return checks;
}

// ---- the live run's checks -----------------------------------------------------

/** What is wrong with `draft` against the brief's shots: count, contiguity, boundaries (±100 ms), total, hook, hold. */
export function boardProblems(draft, expected) {
  const p = [];
  if (!draft?.shots?.length) return ["no shots"];
  if (draft.shots.length !== expected.shots.length) p.push(`${draft.shots.length} shots, the brief has ${expected.shots.length}`);
  draft.shots.forEach((s, i) => {
    if (s.startMs !== (i ? draft.shots[i - 1].endMs : 0)) p.push(`${s.id} starts at ${s.startMs}, not where the shot before ends`);
    const want = expected.shots[i];
    if (want && (Math.abs(s.startMs - want.startMs) > JUDGE_LIMITS.briefToleranceMs || Math.abs(s.endMs - want.endMs) > JUDGE_LIMITS.briefToleranceMs)) p.push(`${s.id} ${s.startMs}-${s.endMs}, the brief's shot ${i + 1} ${want.startMs}-${want.endMs}`);
  });
  if (boardLength(draft) !== boardLength(expected)) p.push(`total ${boardLength(draft)} ms, the brief ${boardLength(expected)} ms`);
  if (!(draft.hookMs <= JUDGE_LIMITS.hookMs)) p.push(`hook by ${draft.hookMs} ms`);
  if (!(draft.holdMs >= JUDGE_LIMITS.minHoldMs && draft.holdMs <= JUDGE_LIMITS.maxHoldMs)) p.push(`hold ${draft.holdMs} ms`);
  return p;
}

/**
 * The checks of a live run, from what the run measured (each field optional; a check whose field is absent is
 * left out). See scripts/mograph-live-metro.mjs for the shapes.
 */
export function liveChecks(x) {
  const out = [];
  if (x.source) {
    const { before = {}, after = {} } = x.source;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]);
    out.push(check("source-untouched", "FAIL", "The source project is untouched (sha256 of its JSON and files)", Object.keys(before).length > 0 && !changed.length, changed.length ? `Changed, added or gone: ${list(changed)}.` : `${Object.keys(before).length} files, equal before and after.`));
  }
  if (x.references) {
    const { assets = [], want = [] } = x.references;
    const missing = want.filter((w) => !assets.some((asset) => asset.name === w.name && asset.width === w.width && asset.height === w.height));
    out.push(check("references", "FAIL", "The references are in the new project", want.length > 0 && !missing.length, missing.length ? `Missing or another size: ${missing.map((w) => w.name).join(", ")}; the project has ${assets.map((asset) => `${asset.name} ${asset.width}x${asset.height}`).join(", ") || "nothing"}.` : want.map((w) => `${w.name} ${w.width}x${w.height}`).join(", ")));
  }
  if (x.brief) out.push(check("brief-sent", "FAIL", "The brief reached the project word for word", x.brief.sent === x.brief.text, x.brief.sent === x.brief.text ? `${x.brief.text.length} characters.` : `Sent ${String(x.brief.sent ?? "nothing").length} characters, the brief has ${x.brief.text.length}.`));
  if (x.preApproval) {
    const bad = x.preApproval.filter((s) => !s.specSame || s.agentVersions || s.gated.some((g) => !g.refused));
    const refusals = x.preApproval.reduce((n, s) => n + s.gated.filter((g) => g.refused).length, 0);
    out.push(check("no-spec-before-approval", "FAIL", "No spec before approval", x.preApproval.length > 0 && !bad.length, `${x.preApproval.map((s) => `${s.phase}: spec ${s.specSame ? "as created" : "CHANGED"}, ${s.agentVersions} agent versions, ${s.gated.length} gated calls${s.gated.some((g) => !g.refused) ? " (NOT all refused)" : ""}`).join("; ")}. ${refusals} refusal${refusals === 1 ? "" : "s"}.`));
  }
  if (x.boards && x.brief?.text) {
    const expected = boardFromBrief(x.brief.text);
    const problems = expected ? x.boards.flatMap((b) => boardProblems(b.draft, expected).map((p) => `${b.label}: ${p}`)) : ["the brief has no Shot N: m:ss-m:ss lines"];
    out.push(check("board-matches-brief", "FAIL", "The storyboard matches the brief (shots, boundaries ±100 ms, total)", x.boards.length > 0 && !problems.length, problems.length ? problems.join("; ") : `${x.boards.map((b) => b.label).join(", ")}: ${expected.shots.length} shots, ${boardLength(expected)} ms.`));
  }
  if (x.changes) {
    const c = x.changes;
    if (c.mode === "reorder") out.push(check("reorder", "FAIL", "Reordering in the panel asks no model and comes back", c.changedOrder && c.restored && c.newRequests === 0 && !c.costsGrew, `order changed: ${c.changedOrder}, restored: ${c.restored}, model requests: ${c.newRequests}, costs grew: ${c.costsGrew}.`));
    else out.push(check("changes", "FAIL", "Request changes brings a new revision, still with no spec", c.newRev > c.oldRev && c.specSame && !c.agentVersions, `revision ${c.oldRev} → ${c.newRev}, spec ${c.specSame ? "as created" : "CHANGED"}, ${c.agentVersions} agent versions.`));
  }
  if (x.approval) {
    const ap = x.approval;
    out.push(check("spec-after-approval", "FAIL", "The spec is written after approval, as long as the storyboard", ap.agentVersionsAfter > 0 && ap.durationMs === ap.boardMs, `${ap.agentVersionsAfter} agent versions after ${ap.at}; video ${ap.durationMs} ms, board ${ap.boardMs} ms.`));
  }
  if (x.readSkills) {
    // Each read: { name, file, phase, ok (a result that is no error), beforeBoard (before the first storyboard that was saved) }.
    // A bare name is the motion skill, as read_skill reads it (boardSkillsGate in src/shared/mograph/storyboard.ts).
    const label = (name) => {
      const n = String(name ?? "").trim().replace(/\.md$/i, "");
      return n.includes(":") ? n : `motion:${n}`;
    };
    const before = new Set(x.readSkills.filter((r) => r.ok && r.beforeBoard && !r.file).map((r) => label(r.name)));
    const missing = BOARD_SKILLS.filter((s) => !before.has(s));
    const reads = x.readSkills.length ? x.readSkills.map((r) => `${r.name}${r.file ? ` ${r.file}` : ""} (${r.phase}${r.ok ? "" : ", failed"}${r.beforeBoard ? ", before the board" : ""})`).join(", ") : "No read_skill call.";
    out.push(check("read-motion-skill", "FAIL", `The agent read ${BOARD_SKILLS.join(" and ")} before its first storyboard was saved`, !missing.length, `${missing.length ? `Not read before the first saved storyboard: ${missing.join(", ")}. ` : ""}${reads}`));
  }
  if (x.render) {
    const ok = /Render check passed/.test(x.render.lastWrite ?? "") && x.render.issuesLeft === 0;
    out.push(check("render-check", "FAIL", "The last write passed the render check, no issues left", ok, `${x.render.lastWrite ? (x.render.lastWrite.match(/Render check (passed|found \d+ problems?)/)?.[0] ?? "no render check line") : "no saved write"}; issues left: ${x.render.issuesLeft ?? "n/a"}.`));
  }
  if (x.errors) {
    const all = [...(x.errors.console ?? []), ...(x.errors.mainLog ?? []), ...(x.errors.stage ?? [])];
    out.push(check("no-errors", "FAIL", "No console errors (every window), no main.log errors or [mograph-stage] lines", !all.length, all.length ? `${all.length}: ${list(all.map((l) => l.slice(0, 160)), 5)}` : "None."));
  }
  if (x.requestLines) {
    const cut = x.requestLines.filter((l) => !l.includes("all whole"));
    out.push(check("brief-whole", "FAIL", 'Every request to the model kept the user\'s messages whole ("all whole")', x.requestLines.length > 0 && !cut.length, x.requestLines.length ? `${x.requestLines.length} requests, ${cut.length} not whole${cut.length ? `: ${cut[0].slice(0, 200)}` : ""}.` : "No request line for this project in main.log."));
  }
  if (x.pixels?.hook) {
    const h = x.pixels.hook;
    out.push(check("hook-pixels", "FAIL", "The 1 s still differs from the first frame (> 2 % of pixels) and has > 1000 colours", h.share > 0.02 && h.colors > 1000, `${(h.share * 100).toFixed(1)} % of pixels changed, ${h.colors} colours at 1 s.`));
  }
  if (x.pixels?.hold) {
    const h = x.pixels.hold;
    out.push(check("hold-pixels", "FAIL", `The stills at ${h.from} and ${h.to} ms differ in < 3 % of pixels`, h.share < 0.03, `${(h.share * 100).toFixed(2)} % of pixels changed.`));
  }
  if (x.retakes) {
    const differ = x.retakes.filter((r) => !r.same);
    out.push(check("stills-repeat", "FAIL", "A still taken again, in another order, is the same byte for byte", x.retakes.length > 0 && !differ.length, x.retakes.map((r) => `${r.t} ms ${r.same ? "same" : "DIFFERENT"}`).join(", ")));
  }
  return out;
}

// ---- report --------------------------------------------------------------------

export const failed = (checks) => checks.filter((c) => !c.pass && c.level === "FAIL");
export const verdict = (c) => (c.pass ? "PASS" : c.level);

/** One line per check, for a terminal. */
export const formatChecks = (checks) => checks.map((c) => `${verdict(c).padEnd(4)}  ${c.id.padEnd(24)} ${c.detail}`).join("\n");

/** The checks as a Markdown table. */
export function markdownTable(checks) {
  const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return ["| Result | Check | What | Detail |", "| --- | --- | --- | --- |", ...checks.map((c) => `| ${verdict(c)} | ${c.id} | ${cell(c.name)} | ${cell(c.detail)} |`)].join("\n");
}

/** Judge a stored project (or a bare spec with a board): the board used, where it came from, and the checks. */
export function judgeProject(project, lib, { board, clipMs } = {}) {
  const spec = project.spec ?? project;
  let used = board ? boardOf(board) : null;
  let from = used ? "given" : "";
  if (!used && project.storyboard) {
    used = boardOf(project.storyboard);
    from = project.storyboard.approved ? "the approved storyboard" : project.storyboard.built ? "the built storyboard" : "the current storyboard revision";
  }
  if (!used) {
    const brief = (project.display ?? []).find((d) => d.kind === "user")?.text;
    used = boardFromBrief(brief);
    from = used ? "the Shot N lines of the first message" : "none";
  }
  return { board: used, boardFrom: from, checks: judgeSpec(spec, used, lib, { clipMs }) };
}

// ---- CLI -----------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--board");
  const boardFile = at >= 0 ? args[at + 1] : undefined;
  const file = args.find((x, i) => !x.startsWith("--") && args[i - 1] !== "--board");
  if (!file) {
    console.error("Usage: node scripts/mograph-judge.mjs <project.json | spec.json> [--board <storyboard.json>] [--json]");
    process.exit(2);
  }
  const project = JSON.parse(fs.readFileSync(file, "utf8"));
  const board = boardFile ? JSON.parse(fs.readFileSync(boardFile, "utf8")) : undefined;
  const lib = await loadMographLib();
  const result = judgeProject(project, lib, { board });
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${project.title ?? project.meta?.title ?? file}: judged against ${result.boardFrom}${result.board ? ` (${result.board.shots.length} shots, ${boardLength(result.board)} ms)` : ""}\n`);
    console.log(formatChecks(result.checks));
  }
  process.exit(failed(result.checks).length ? 1 : 0);
}
