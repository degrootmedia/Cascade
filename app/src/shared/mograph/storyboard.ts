/**
 * Storyboard: the shot list the user approves before the agent writes a spec.
 * It belongs to the project (MographProject.storyboard), never to the spec.
 * Shots reach the spec only as timeline folders: one per shot, named by the
 * shot's id, with the shot's in/out. Pure, shared by main and the renderer.
 * The render check against an approved board is in storyboard-check.ts.
 */
import type { DisplayItem } from "../ipc.js";
import { planGsap, tweenTargets } from "./gsap-block.js";
import { formatTime } from "./playback.js";
import { LIMITS, own, starterSpec, type MographElement, type MographSpec } from "./spec.js";

export const STORYBOARD_LIMITS = {
  maxShots: 24,
  minShotMs: 300,
  maxHookMs: 1000,
  minHoldMs: 800,
  maxHoldMs: 1200,
  maxRead: 140,
  maxVisual: 300,
  maxSay: 400,
  maxStyle: 400,
  maxNote: 300,
  maxRevisions: 20,
  windowToleranceMs: 500,
  maxProposalsPerRequest: 3,
} as const;

/** A shot's id. It is also the name of the shot's folder in the timeline. */
export const SHOT_ID_RE = /^[a-z][a-z0-9-]{0,23}$/;

/** The spoken pace a voice line is measured by (the skill says the same). */
const WORDS_PER_SECOND = 2.5;

export interface StoryboardShot {
  id: string;
  /** Ms from the start of the video. Shots follow each other from 0, with no gap and no overlap. */
  startMs: number;
  endMs: number;
  /** The one thing the viewer takes from the shot, on one line. */
  read: string;
  /** What is on screen. */
  visual?: string;
  /** What the voice says over it. */
  say?: string;
}

export interface StoryboardDraft {
  shots: StoryboardShot[];
  /** By when the hook is on screen: inside the first shot and the first second. */
  hookMs: number;
  /** How long the final frame is held still at the end. */
  holdMs: number;
  /** The look in numbers, in one paragraph: hex colours, type sizes, durations in ms, ease names. */
  style?: string;
  note?: string;
}

export interface StoryboardRevision extends StoryboardDraft {
  rev: number;
  at: string;
  by: "agent" | "artist";
}

export type StoryboardStatus = "proposed" | "approved" | "changed";

export interface MographStoryboard {
  status: StoryboardStatus;
  /** Oldest first, at most maxRevisions, never empty. The last one is the current one. */
  revisions: StoryboardRevision[];
  /** A copy of the revision the user approved last. */
  approved?: StoryboardRevision;
  /**
   * A copy of the approved revision the spec was last written to by a write
   * that passed the board checks: what a change is measured against. Only such
   * a write sets it. A write building to a board drops it until one passes, and
   * so does going back to a version from before the build; then the board is
   * built again whole. The artist's edits since keep it.
   */
  built?: StoryboardRevision;
  /** The id of the version that write saved (going back to an older one is going back to before the build). */
  builtVersion?: string;
}

/** One shot's difference between two boards. Times are [startMs, endMs]. */
export type ShotChange =
  | { id: string; kind: "new"; now: [number, number] }
  | { id: string; kind: "removed"; was: [number, number] }
  | { id: string; kind: "changed"; moved: boolean; retimed: boolean; reworded: boolean; was: [number, number]; now: [number, number] };

/** The answer to the Approve button: the board as saved, and the message the app sent to the agent for the user. */
export interface StoryboardApproval {
  storyboard: MographStoryboard;
  sent: string;
}

/** What the Mograph tools need from the project's storyboard (main supplies it; tests may leave it out). */
export interface StoryboardToolHost {
  get(): MographStoryboard | null;
  needs(): boolean;
  /** The skills read with read_skill in the project's conversation, every request so far (skillsReadIn of its transcript). */
  skillsRead(): ReadonlySet<string>;
  propose(d: StoryboardDraft): MographStoryboard;
  /** A write that builds the video to an approved board is about to be saved: until one passes the board checks, the video is built to no board. */
  building?(): void;
  /** A write passed the board checks of `board`: the video is built to the approved board, if that asks the same of the video. */
  built?(board: StoryboardDraft): void;
}

/** The shots an approved change leaves alone, and their prints at the start of the request. */
export interface StoryboardScope {
  shots: string[];
  prints: Map<string, string>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
/** "10.2 s" for a length in ms. */
const seconds = (ms: number): string => `${Math.round(ms / 10) / 100} s`;
const span = ([from, to]: [number, number]): string => `${formatTime(from)}–${formatTime(to)}`;
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
/** Text on one line: white space with a line break in it becomes one space. */
const oneLine = (s: string): string => s.replace(/\s*[\r\n]+\s*/g, " ").trim();
const lengthOf = (s: StoryboardShot): number => s.endMs - s.startMs;

const BOARD_SHAPE = '{ "shots": [ { "id", "startMs", "endMs", "read", "visual"?, "say"? } ], "hookMs", "holdMs", "style"?, "note"? }';

/**
 * Check a board the agent proposes. Every error is one line a model can act
 * on. Warnings (two reads in a shot, a voice line too long for its shot) do
 * not refuse it. `draft` is the board as kept: known fields only, optional
 * text trimmed and on one line, empty optional text left out.
 */
export function validateStoryboard(raw: unknown): { draft: StoryboardDraft | null; errors: string[]; warnings: string[] } {
  const L = STORYBOARD_LIMITS;
  const errors: string[] = [];
  let problems = 0;
  const err = (m: string): void => {
    problems++;
    if (errors.length < LIMITS.maxErrors) errors.push(m);
  };
  if (!isObj(raw)) return { draft: null, errors: [`The storyboard must be an object: ${BOARD_SHAPE}.`], warnings: [] };

  const shots: StoryboardShot[] = [];
  if (!Array.isArray(raw.shots) || raw.shots.length < 1 || raw.shots.length > L.maxShots) err(`shots must be a list of 1 to ${L.maxShots} shots: ${BOARD_SHAPE}.`);
  else {
    const seen = new Set<string>();
    let prevEnd: number | null = 0;
    let prevName = "";
    raw.shots.forEach((s: unknown, i: number) => {
      const at = `shots[${i}]`;
      const before = problems;
      if (!isObj(s)) {
        err(`${at} must be an object { "id", "startMs", "endMs", "read", "visual"?, "say"? }.`);
        prevEnd = null;
        return;
      }
      const id = s.id;
      if (typeof id !== "string" || !SHOT_ID_RE.test(id)) err(`${at}.id must be a lower-case id of 1 to 24 characters (a-z, 0-9 and -, starting with a letter), such as "intro". It becomes the shot's folder in the timeline.`);
      else if (seen.has(id)) err(`${at}.id "${id}" is used twice. Give each shot its own id.`);
      else seen.add(id);
      const name = typeof id === "string" ? id : `shot ${i + 1}`;

      const { startMs, endMs } = s;
      for (const [k, v] of [["startMs", startMs], ["endMs", endMs]] as const) if (!isWhole(v) || v < 0) err(`${at}.${k} must be a whole number of ms from the start of the video.`);
      if (isWhole(startMs) && isWhole(endMs) && startMs >= 0 && endMs >= 0) {
        if (i === 0 && startMs !== 0) err(`shots[0].startMs must be 0: the first shot starts the video.`);
        else if (i > 0 && prevEnd !== null && startMs !== prevEnd) err(`${at}.startMs must be ${prevEnd}, where shots[${i - 1}] ("${prevName}") ends: shots follow each other with no gap and no overlap.`);
        if (endMs - startMs < L.minShotMs) err(`${at} ("${name}") lasts ${endMs - startMs} ms; a shot lasts at least ${L.minShotMs} ms.`);
        prevEnd = endMs;
      } else prevEnd = null;
      prevName = name;

      const read = typeof s.read === "string" ? s.read.trim() : "";
      if (!read) err(`${at}.read must be the one thing the viewer takes from the shot, in 1 to ${L.maxRead} characters on one line.`);
      else if (/[\r\n]/.test(read)) err(`${at}.read must be one line: the one thing the viewer takes from the shot. Put the rest in "visual" or "say".`);
      else if (read.length > L.maxRead) err(`${at}.read has ${read.length} characters; keep it to ${L.maxRead}: the one thing the viewer takes from the shot.`);

      const text = (k: "visual" | "say", max: number): string | undefined => {
        const v = s[k];
        if (v === undefined || v === null) return undefined;
        if (typeof v !== "string" || oneLine(v).length > max) {
          err(`${at}.${k} must be text of at most ${max} characters.`);
          return undefined;
        }
        return oneLine(v) || undefined;
      };
      const visual = text("visual", L.maxVisual);
      const say = text("say", L.maxSay);
      if (problems === before) shots.push({ id: id as string, startMs: startMs as number, endMs: endMs as number, read, ...(visual ? { visual } : {}), ...(say ? { say } : {}) });
    });
  }
  const shotsOk = problems === 0;

  const { hookMs, holdMs } = raw;
  const hookOk = isWhole(hookMs) && hookMs >= 0 && hookMs <= L.maxHookMs;
  if (!hookOk) err(`hookMs must be a whole number of ms from 0 to ${L.maxHookMs}: the hook is on screen within the first second.`);
  const holdOk = isWhole(holdMs) && holdMs >= L.minHoldMs && holdMs <= L.maxHoldMs;
  if (!holdOk) err(`holdMs must be a whole number of ms from ${L.minHoldMs} to ${L.maxHoldMs}: the final frame is held still for ${L.minHoldMs / 1000} to ${L.maxHoldMs / 1000} s.`);
  if (shotsOk && shots.length) {
    const first = shots[0];
    const last = shots[shots.length - 1];
    if (hookOk && hookMs >= first.endMs) err(`hookMs (${hookMs}) must be before the first shot ("${first.id}") ends at ${first.endMs} ms: the hook belongs to the first shot.`);
    if (holdOk && holdMs > lengthOf(last)) err(`holdMs (${holdMs}) is longer than the last shot ("${last.id}", ${lengthOf(last)} ms). Make the last shot longer or the hold shorter.`);
    if (last.endMs > LIMITS.maxDurationMs) err(`The storyboard lasts ${formatTime(last.endMs)}; a video lasts at most ${formatTime(LIMITS.maxDurationMs)}.`);
  }

  const paragraph = (k: "style" | "note", max: number, what: string): string | undefined => {
    const v = raw[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || oneLine(v).length > max) {
      err(`${k} must be ${what}`);
      return undefined;
    }
    return oneLine(v) || undefined;
  };
  const style = paragraph("style", L.maxStyle, `one paragraph of at most ${L.maxStyle} characters: the look in numbers (hex colours, type sizes, durations in ms, ease names).`);
  const note = paragraph("note", L.maxNote, `text of at most ${L.maxNote} characters.`);

  if (problems) return { draft: null, errors, warnings: [] };
  const draft: StoryboardDraft = { shots, hookMs: hookMs as number, holdMs: holdMs as number, ...(style ? { style } : {}), ...(note ? { note } : {}) };
  return { draft, errors: [], warnings: storyboardWarnings(draft) };
}

/** What is allowed but probably wrong: two reads in one shot, a voice line longer than its shot. */
export function storyboardWarnings(d: StoryboardDraft): string[] {
  const out: string[] = [];
  d.shots.forEach((s, i) => {
    if (/[.!?]["')\]]*\s+\S/.test(s.read)) out.push(`shots[${i}].read ("${s.id}") looks like more than one sentence. A shot has one read: cut it down, or split the shot in two.`);
    if (s.say) {
      const words = s.say.split(/\s+/).filter(Boolean).length;
      const needs = (words / WORDS_PER_SECOND) * 1000;
      if (needs > lengthOf(s)) out.push(`shots[${i}].say ("${s.id}") has ${words} words: about ${seconds(needs)} at ${WORDS_PER_SECOND} words a second, but the shot lasts ${seconds(lengthOf(s))}. Make the shot longer or the line shorter.`);
    }
  });
  return out;
}

function loadRevision(raw: unknown): StoryboardRevision | null {
  if (!isObj(raw)) return null;
  if (!isWhole(raw.rev) || raw.rev < 1 || typeof raw.at !== "string" || (raw.by !== "agent" && raw.by !== "artist")) return null;
  const { draft } = validateStoryboard(raw);
  return draft ? { ...draft, rev: raw.rev, at: raw.at, by: raw.by } : null;
}

/**
 * A board as saved in the project file, or null when there is none worth
 * keeping. Revisions that are not valid are dropped and only the newest
 * maxRevisions are kept. It never claims an approval it cannot show: without
 * a valid approved copy the board waits for approval, and it is "approved"
 * only while the current revision says what the approved copy says.
 */
export function loadStoryboard(raw: unknown): MographStoryboard | null {
  if (!isObj(raw) || !Array.isArray(raw.revisions)) return null;
  const byRev = new Map<number, StoryboardRevision>();
  for (const r of raw.revisions) {
    const ok = loadRevision(r);
    if (ok) byRev.set(ok.rev, ok);
  }
  const revisions = [...byRev.values()].sort((a, b) => a.rev - b.rev).slice(-STORYBOARD_LIMITS.maxRevisions);
  if (!revisions.length) return null;
  const approved = loadRevision(raw.approved) ?? undefined;
  const built = approved ? (loadRevision(raw.built) ?? undefined) : undefined;
  const builtVersion = built && typeof raw.builtVersion === "string" ? raw.builtVersion : undefined;
  const current = revisions[revisions.length - 1];
  const status: StoryboardStatus = !approved ? "proposed" : raw.status === "approved" && sameDraft(current, approved) ? "approved" : "changed";
  return { status, revisions, ...(approved ? { approved } : {}), ...(built ? { built } : {}), ...(builtVersion ? { builtVersion } : {}) };
}

/** The revision the user sees: the newest. */
export const currentRevision = (b: MographStoryboard): StoryboardRevision => b.revisions[b.revisions.length - 1];

/** How long the video is by the board: where the last shot ends. */
export const storyboardLength = (d: StoryboardDraft): number => (d.shots.length ? d.shots[d.shots.length - 1].endMs : 0);

/** What a board asks of the video: everything but the note, which is for the user. */
const videoKey = (d: StoryboardDraft): string => JSON.stringify([d.shots.map((s) => [s.id, s.startMs, s.endMs, s.read, s.visual ?? "", s.say ?? ""]), d.hookMs, d.holdMs, d.style ?? ""]);

/** Whether two boards say the same thing (whatever their revision numbers, times or authors). */
export const sameDraft = (a: StoryboardDraft, b: StoryboardDraft): boolean => videoKey(a) === videoKey(b) && (a.note ?? "") === (b.note ?? "");

/** Whether two boards ask the same of the video: they differ at most in their note. */
export const sameVideo = (a: StoryboardDraft, b: StoryboardDraft): boolean => videoKey(a) === videoKey(b);

/** Whether the video was built to the approved board (a note added since does not count). */
export const builtToApproved = (b: MographStoryboard): boolean => !!b.approved && !!b.built && sameVideo(b.built, b.approved);

/** A revision as a plain draft: no revision number, time or author. */
export function toDraft({ shots, hookMs, holdMs, style, note }: StoryboardDraft): StoryboardDraft {
  return { shots: shots.map((s) => ({ ...s })), hookMs, holdMs, ...(style ? { style } : {}), ...(note ? { note } : {}) };
}

/** The board the video must follow: the approved one, while nothing waits for approval. Otherwise null. */
export function approvedDraft(b: MographStoryboard | null | undefined): StoryboardDraft | null {
  return b && b.status === "approved" && b.approved && sameDraft(currentRevision(b), b.approved) ? toDraft(b.approved) : null;
}

/**
 * The approved board a request still has to build the video to, or null. Once
 * a write has followed it, the board is a record: the artist's own timing in
 * the timeline stands, and the board checks no longer run.
 */
export function boardToBuild(b: MographStoryboard | null | undefined): StoryboardRevision | null {
  return b && approvedDraft(b) && !builtToApproved(b) ? b.approved! : null;
}

/** The shots an approved change leaves as they are: none when the video is built to no board (it is built whole). */
export function approvalScope(b: MographStoryboard | null | undefined): string[] | undefined {
  return b?.built ? unaffectedShots(b.built, currentRevision(b)) : undefined;
}

/**
 * Put the shots in a new order (every id once, or it throws). Each keeps its
 * length; they are re-timed one after another from 0. A hook that no longer
 * fits in the new first shot moves inside it, and a hold longer than the new
 * last shot becomes its length when that is still a valid hold. Each of
 * these is said in a warning.
 */
export function reorderShots(d: StoryboardDraft, order: readonly string[]): { draft: StoryboardDraft; warnings: string[] } {
  const byId = new Map(d.shots.map((s) => [s.id, s]));
  if (order.length !== d.shots.length || new Set(order).size !== order.length || order.some((id) => !byId.has(id))) throw new Error("The new order must name every shot once.");
  let t = 0;
  const shots = order.map((id) => {
    const s = byId.get(id)!;
    const moved = { ...s, startMs: t, endMs: t + lengthOf(s) };
    t = moved.endMs;
    return moved;
  });
  const warnings: string[] = [];
  let { hookMs, holdMs } = d;
  const first = shots[0];
  const last = shots[shots.length - 1];
  if (first && first.id !== d.shots[0].id) {
    if (hookMs >= first.endMs) {
      hookMs = first.endMs - 1;
      warnings.push(`"${first.id}" now opens the video: the hook moves to ${formatTime(hookMs)}, inside it.`);
    } else warnings.push(`"${first.id}" now opens the video: the hook (by ${formatTime(hookMs)}) must be in it.`);
  }
  if (last && holdMs > lengthOf(last)) {
    if (lengthOf(last) >= STORYBOARD_LIMITS.minHoldMs) {
      holdMs = lengthOf(last);
      warnings.push(`"${last.id}" now ends the video: the final hold becomes ${seconds(holdMs)}, its whole length.`);
    } else warnings.push(`"${last.id}" now ends the video, but it lasts ${seconds(lengthOf(last))} and the final hold needs at least ${seconds(STORYBOARD_LIMITS.minHoldMs)}. Put a longer shot last.`);
  }
  return { draft: { ...d, shots, hookMs, holdMs }, warnings };
}

/**
 * What changed shot by shot, in the new board's order, then the removed shots.
 * A shot that starts at another time has moved, one with another length is
 * retimed, and one whose read, visual or say changed is reworded. With no
 * `from`, every shot is new.
 */
export function diffStoryboards(from: StoryboardDraft | undefined, to: StoryboardDraft): ShotChange[] {
  const was = new Map((from?.shots ?? []).map((s) => [s.id, s]));
  const kept = new Set(to.shots.map((s) => s.id));
  const out: ShotChange[] = [];
  for (const s of to.shots) {
    const old = was.get(s.id);
    if (!old) {
      out.push({ id: s.id, kind: "new", now: [s.startMs, s.endMs] });
      continue;
    }
    const moved = old.startMs !== s.startMs;
    const retimed = lengthOf(old) !== lengthOf(s);
    const reworded = old.read !== s.read || (old.visual ?? "") !== (s.visual ?? "") || (old.say ?? "") !== (s.say ?? "");
    if (moved || retimed || reworded) out.push({ id: s.id, kind: "changed", moved, retimed, reworded, was: [old.startMs, old.endMs], now: [s.startMs, s.endMs] });
  }
  for (const s of from?.shots ?? []) if (!kept.has(s.id)) out.push({ id: s.id, kind: "removed", was: [s.startMs, s.endMs] });
  return out;
}

/**
 * What a change does, one line each (no leading "- "): the shots that changed,
 * then a new hook, final hold or style. Used in the approval message, the
 * project state and the panel.
 */
export function storyboardChangeLines(from: StoryboardDraft | undefined, to: StoryboardDraft): string[] {
  const read = new Map(to.shots.map((s) => [s.id, s.read]));
  const lines = diffStoryboards(from, to).map((c) => {
    if (c.kind === "new") return `${c.id}: new, ${span(c.now)}: "${read.get(c.id)}"`;
    if (c.kind === "removed") return `${c.id}: removed (was ${span(c.was)}): delete its folder and objects`;
    const longer = c.now[1] - c.now[0] > c.was[1] - c.was[0];
    const what = [c.moved && "moved", c.retimed && (longer ? "longer" : "shorter"), c.reworded && "reworded"].filter(Boolean).join(", ");
    return `${c.id}: ${what}${c.moved || c.retimed ? `, was ${span(c.was)}, now ${span(c.now)}` : ""}${c.reworded ? `: "${read.get(c.id)}"` : ""}`;
  });
  if (!from || !to.shots.length) return lines;
  // A shot that keeps its times but starts or stops ending the video: its folder's out, or the final hold, moves to it.
  const ended = lastShot(from);
  const ends = lastShot(to);
  const listed = new Set(diffStoryboards(from, to).map((c) => c.id));
  if (ended && ends && ended.id !== ends.id) {
    const was = to.shots.find((s) => s.id === ended.id);
    if (was && !listed.has(was.id)) lines.push(`${was.id}: no longer the last shot: its folder ends at ${formatTime(was.endMs)} ("out": ${was.endMs})`);
    if (from.shots.some((s) => s.id === ends.id) && !listed.has(ends.id)) lines.push(`${ends.id}: now the last shot: its folder runs to the end, and nothing in it moves after ${formatTime(ends.endMs - to.holdMs)} (the final hold of ${seconds(to.holdMs)})`);
  }
  if (from.hookMs !== to.hookMs) lines.push(`the hook: now by ${formatTime(to.hookMs)} (was ${formatTime(from.hookMs)}), in "${to.shots[0].id}"`);
  if (from.holdMs !== to.holdMs) lines.push(`the final hold: now ${seconds(to.holdMs)} (was ${seconds(from.holdMs)}), at the end of "${to.shots[to.shots.length - 1].id}"`);
  if ((from.style ?? "") !== (to.style ?? "")) lines.push(to.style ? `the style: now "${to.style}" (it applies to every shot)` : "the style: removed");
  return lines;
}

const lastShot = (d: StoryboardDraft): StoryboardShot | undefined => d.shots[d.shots.length - 1];

/** "4 shots, 10.2 s, the hook by 0.6 s, a final hold of 1 s": a board's size in a few words. */
export function storyboardSummary(d: StoryboardDraft): string {
  return `${count(d.shots.length, "shot")}, ${seconds(storyboardLength(d))}, the hook by ${seconds(d.hookMs)}, a final hold of ${seconds(d.holdMs)}`;
}

/**
 * The message the app sends for the user when they press Approve (worked out
 * before the board is saved as approved). It starts with "Storyboard
 * approved." when the video is built to no board (a first approval, a build
 * whose write failed its checks, or a version from before the build gone back
 * to) and "Storyboard change approved." for a change, which lists only what
 * differs from the board the video was built to.
 */
export function approvalMessage(b: MographStoryboard): string {
  const cur = currentRevision(b);
  if (!b.built) {
    const folders = cur.shots.length > 1 ? ": one folder per shot named by its id, with the shot's in/out" : "";
    return `Storyboard approved. Revision ${cur.rev}: ${storyboardSummary(cur)}. Build the video from it in one write${folders}.`;
  }
  const lines = storyboardChangeLines(b.built, cur);
  if (!lines.length) return `Storyboard change approved. Revision ${cur.rev} says the same as approved revision ${b.built.rev}. Leave the video as it is.`;
  return [`Storyboard change approved. Revision ${cur.rev} changes approved revision ${b.built.rev}. Change only these shots and leave the others as they are:`, ...lines.map((l) => `- ${l}`)].join("\n");
}

/** What the Storyboard tab sends when the user asks for changes in words. */
export const storyboardChangeRequest = (text: string): string => `Change the storyboard: ${text.trim()}`;

/** The board's details for the project state: the style, the note, then one line per shot. */
function boardLines(d: StoryboardDraft): string[] {
  return [
    ...(d.style ? [`- style: ${d.style}`] : []),
    ...(d.note ? [`- note: ${d.note}`] : []),
    ...d.shots.map((s) => `- ${s.id} ${span([s.startMs, s.endMs])}: read "${s.read}"${s.visual ? `; visual: ${s.visual}` : ""}${s.say ? `; say: "${s.say}"` : ""}`),
  ];
}

/**
 * The storyboard's part of the project state the app adds to each request.
 * The first line always starts with "Storyboard: "; the details that follow
 * each start with "- ".
 */
export function describeStoryboard(b: MographStoryboard | null, needs: boolean): string[] {
  if (!b) {
    return [
      needs
        ? "Storyboard: none yet. Before any spec or picture, propose one with mograph_propose_storyboard (read references/storyboard.md). The spec tools and mograph_generate_images are refused until the user approves it."
        : "Storyboard: none (this video was made before storyboards). Small changes need none. For a new video or new shots, propose one.",
    ];
  }
  const cur = currentRevision(b);
  if (b.status === "approved" && builtToApproved(b)) {
    return [`Storyboard: revision ${cur.rev} approved; the video was built to it. Keep each shot's objects in its folder. For new shots, another order or other timing, propose a new revision.`, ...boardLines(cur)];
  }
  if (b.status === "approved") {
    const folders = cur.shots.length > 1 ? "one folder per shot named by its id, with the shot's in/out; " : "";
    const todo = b.built ? storyboardChangeLines(b.built, cur).map((l) => `- change: ${l}`) : [];
    return [`Storyboard: revision ${cur.rev} approved. Build to it: ${folders}the video lasts ${seconds(storyboardLength(cur))}; the hook is on screen by ${seconds(cur.hookMs)}; hold the last ${seconds(cur.holdMs)} still.`, ...todo, ...boardLines(cur)];
  }
  const head = `Storyboard: revision ${cur.rev} waits for the user's approval in the Storyboard tab.`;
  const size = `- ${storyboardSummary(cur)}.`;
  if (b.status === "changed" && b.approved) {
    return [
      `${head} It changes approved revision ${b.approved.rev}. Spec tools and pictures are refused until the user approves it or discards the change. If the user asks for other changes, propose a new revision and keep the ids of shots that stay.`,
      ...storyboardChangeLines(b.approved, cur).map((l) => `- change: ${l}`),
      size,
      ...boardLines(cur),
    ];
  }
  return [`${head} Spec tools and pictures are refused until then. If the user asks for changes, propose a new revision and keep the ids of shots that stay.`, size, ...boardLines(cur)];
}

/** Why the spec tools and pictures are refused right now, or null when they are not. */
export function storyboardGate(b: MographStoryboard | null, needs: boolean): string | null {
  if (b && b.status !== "approved") return `Storyboard revision ${currentRevision(b).rev} waits for the user's approval in the Storyboard tab. Nothing can be written until they approve it${b.status === "changed" ? " or discard the change" : ""}.`;
  if (!b && needs) return "No storyboard yet. Propose one with mograph_propose_storyboard and wait for the user's approval before any spec or picture.";
  return null;
}

/** The skills a storyboard is planned from: mograph_propose_storyboard refuses until both are read in the project's conversation. */
export const BOARD_SKILLS = ["motion:motion-graphics", "motion:motion-design"] as const;

/**
 * Why a proposal is refused now: a skill it is planned from has not been read (`read`: skillsReadIn of the
 * project's transcript). A bare name counts as the motion skill, as read_skill reads it: the Mograph agent's
 * skills folder has no other skill of that name. Null once both are read.
 */
export function boardSkillsGate(read: ReadonlySet<string>): string | null {
  const isRead = (label: string): boolean => read.has(label) || read.has(label.slice(label.indexOf(":") + 1));
  const missing = BOARD_SKILLS.filter((s) => !isRead(s));
  if (!missing.length) return null;
  const done = BOARD_SKILLS.filter(isRead);
  const code = (labels: readonly string[]): string => labels.map((s) => `\`${s}\``).join(" and ");
  return `read ${code(missing)} with read_skill first${done.length ? ` (${code(done)} is read)` : ""}; the board's style, timing and avoid-list come from them.`;
}

/** A skill's name as read_skill resolves it (findSkill in main/skills.ts): spaces around it and ".md" dropped, "ns:name" split at its first colon, characters outside a-z, 0-9, _ and - read as "-". */
function skillName(raw: string): string {
  const clean = raw.trim().replace(/\.md$/i, "");
  const part = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, "-");
  const at = clean.indexOf(":");
  return at < 0 ? part(clean) : `${part(clean.slice(0, at))}:${part(clean.slice(at + 1))}`;
}

/**
 * The skills a transcript has read: every read_skill call that came back without an error, by the name it was
 * given (see skillName). A reference file (`file`) is not the skill's instructions, and a call with no result
 * (still running, or cut off when the app closed) has read nothing. The transcript is the project's saved chat,
 * which keeps every request and is never compacted, so this holds across requests and restarts.
 */
export function skillsReadIn(display: readonly DisplayItem[]): Set<string> {
  const read = new Set<string>();
  for (const d of display) {
    if (d.kind !== "tool" || d.name !== "read_skill" || d.result === undefined || d.isError) continue;
    let args: unknown;
    try {
      args = JSON.parse(d.args);
    } catch {
      continue;
    }
    if (!args || typeof args !== "object") continue;
    const { name, file } = args as { name?: unknown; file?: unknown };
    if (typeof name === "string" && name.trim() && !(typeof file === "string" && file.trim())) read.add(skillName(name));
  }
  return read;
}

const STARTER = starterSpec();
const STARTER_TYPES = new Map(STARTER.elements.map((e) => [e.id, e.type]));

/**
 * Whether a spec is still the starter title card: its approach, and no object
 * the starter does not have. The editor never changes the approach, so what
 * tells a video the artist built by hand is what is in it; the starter moved,
 * retimed, reworded or trimmed is still the starter.
 */
function isStarter(spec: { approach?: { reason?: string }; elements?: ReadonlyArray<{ id: string; type: string }>; gsap?: { tweens?: readonly unknown[] } }): boolean {
  return spec.approach?.reason === STARTER.approach.reason && (spec.elements ?? []).every((e) => STARTER_TYPES.get(e.id) === e.type) && !spec.gsap?.tweens?.length;
}

/**
 * A project needs a storyboard before the agent writes anything when it has
 * none, the agent never made a video for it (no agent version), and its spec
 * is still the starter title card. A video the artist built (objects of their
 * own, or another approach) does not; going back to the starter does.
 */
export function needsStoryboard(p: { storyboard?: MographStoryboard | null; versions: ReadonlyArray<{ source: string }>; spec: Parameters<typeof isStarter>[0] }): boolean {
  return !p.storyboard && !p.versions.some((v) => v.source === "agent") && isStarter(p.spec);
}

/** For the page (data-storyboard) and the panel. */
export function storyboardState(b: MographStoryboard | null, needs: boolean): "needed" | "proposed" | "changed" | "approved" | "none" {
  return b ? b.status : needs ? "needed" : "none";
}

/** The panel's status line. `working`: a request runs, so an approved board the video is not built to is being built. */
export function storyboardStatusLabel(b: MographStoryboard, working = false): string {
  const n = currentRevision(b).rev;
  if (b.status === "approved") return `Approved (revision ${n})${builtToApproved(b) ? "" : working ? " · being built" : " · not built yet"}`;
  return b.status === "changed" ? `Revision ${n} · changed since approval` : `Revision ${n} · waiting for your approval`;
}

/** JSON with every object's keys in order, so the same content always gives the same text. */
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
  return JSON.stringify(v) ?? "null";
}

/**
 * A fingerprint of each shot's part of the spec: its folder entry, the objects
 * in its folder (and what is inside them), their tracks and the gsap tweens
 * that animate them, each with the ease, curve and times it plays with (from
 * gsap.defaults, gsap.eases and gsap.labels). Objects are taken by id and
 * tracks by content, so the order the spec lists them in does not matter.
 * Unfiled objects are in no shot's print.
 */
export function shotPrints(spec: MographSpec, ids: readonly string[]): Map<string, string> {
  const byId = new Map(spec.elements.map((e) => [e.id, e]));
  // An object inside another is in no folder itself: it is in that of the outermost object it is inside.
  const folderOf = (el: MographElement): string | undefined => {
    const seen = new Set([el.id]);
    let top = el;
    while (top.parent && byId.has(top.parent) && !seen.has(top.parent)) {
      seen.add(top.parent);
      top = byId.get(top.parent)!;
    }
    return top.folder;
  };
  const filed = new Map(spec.elements.map((e) => [e.id, folderOf(e)]));
  const planned = spec.gsap?.tweens.length ? planGsap(spec.gsap, spec.elements) : [];
  const curves = spec.gsap?.eases ?? {};
  const out = new Map<string, string>();
  for (const id of ids) {
    const members = spec.elements.filter((e) => filed.get(e.id) === id).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const mine = new Set(members.map((e) => e.id));
    const tracks = spec.tracks
      .filter((t) => mine.has(t.target))
      .map(stableJson)
      .sort();
    const tweens = planned.filter((p) => tweenTargets(p.tween).some((t) => mine.has(t))).map((p) => stableJson({ tween: p.tween, ease: p.ease, curve: own(curves, p.ease) ?? null, timing: p.timing }));
    out.set(id, `{"folder":${stableJson(own(spec.folders ?? {}, id) ?? null)},"elements":${stableJson(members)},"tracks":[${tracks.join(",")}],"tweens":[${tweens.join(",")}]}`);
  }
  return out;
}

/**
 * The shots an approved change leaves alone: in both boards, at the same
 * times, with the same words. A new hook also touches the first shot, a new
 * final hold the last, another last shot both the old last shot (its folder
 * now ends) and the new one (the hold is now in it), and a new style every shot.
 */
export function unaffectedShots(from: StoryboardDraft, to: StoryboardDraft): string[] {
  if ((from.style ?? "") !== (to.style ?? "")) return [];
  const touched = new Set(diffStoryboards(from, to).map((c) => c.id));
  if (to.shots.length && from.hookMs !== to.hookMs) touched.add(to.shots[0].id);
  if (to.shots.length && from.holdMs !== to.holdMs) touched.add(to.shots[to.shots.length - 1].id);
  const ended = lastShot(from);
  const ends = lastShot(to);
  if (ended && ends && ended.id !== ends.id) touched.add(ended.id).add(ends.id);
  return to.shots.map((s) => s.id).filter((id) => !touched.has(id));
}

/** What a request built on an approved change must leave as it was: the untouched shots and their prints in `spec` (the spec at the request's start). */
export function storyboardScope(spec: MographSpec, from: StoryboardDraft, to: StoryboardDraft): StoryboardScope {
  const shots = unaffectedShots(from, to);
  return { shots, prints: shotPrints(spec, shots) };
}
