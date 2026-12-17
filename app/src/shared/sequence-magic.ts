/**
 * Magic Sequence Prompt — the pure rules (no graph mutation; type-only imports,
 * so `shared/ipc/shot-sequence.ts` can use it without an import cycle).
 *
 * A shot sequence's prompt node has two modes (`SequenceGraphData.mode`):
 * Scene References (the per-scene timeline, the default) and Magic Sequence
 * Prompt (one written prompt for the whole sequence, its scenes separated by
 * timecodes, plus general references). This module holds what both the
 * renderer and main agree on: the length a person types, the timecode lines a
 * Magic prompt is held to, the longest clip a video model publishes, and the
 * sanitizer that keeps the mode fields through a save and a reopen. The toggle
 * itself (park one mode's prompt, put the other back) is in
 * `shared/graph/sequence-mode.ts`.
 */
import type { SequenceGraphData, SequenceMagicInfo, SequencePromptMode, SequencePromptSlot, SequenceRun } from "./ipc/graph.js";
import type { VideoModelOptions } from "./ipc/media.js";

/** The mode a sequence's prompt node is in (absent or unknown = Scene References). */
export function sequencePromptMode(data: SequenceGraphData | null | undefined): SequencePromptMode {
  return data?.mode === "magic" ? "magic" : "scenes";
}

/** Shortest and longest Magic Sequence Prompt length, in seconds. */
export const SEQUENCE_LENGTH_MIN_SEC = 1;
export const SEQUENCE_LENGTH_MAX_SEC = 600;

/** A typed length, read: whole seconds, or why it can't be read. */
export type SequenceLengthParse = { ok: true; sec: number } | { ok: false; error: string };

const SEC_UNIT = "(?:s|secs?|seconds?)";
const MIN_UNIT = "(?:m|mins?|minutes?)";

/**
 * Read a sequence length as a person types it: `45`, `45s`, `45 seconds`,
 * `1:30`, `2m`, `2 min`, `1m30s`, `1 min 30 sec`, `1m30`. Whole seconds only
 * (a decimal is refused, never rounded), from 1 second to 10:00.
 */
export function parseSequenceLength(raw: string): SequenceLengthParse {
  const text = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return { ok: false, error: "Enter a length, like 45 or 1:30." };
  if (/^\d*\.\d+/.test(text) || /\d\.\d/.test(text)) return { ok: false, error: "Use whole seconds, like 45 or 1:30." };
  let sec: number | null = null;
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^(\\d+) ?${SEC_UNIT}?$`).exec(text))) sec = Number(m[1]);
  else if ((m = /^(\d+):(\d+)$/.exec(text))) {
    if (m[2].length !== 2) return { ok: false, error: "Write minutes and seconds as m:ss, like 1:30." };
    if (Number(m[2]) > 59) return { ok: false, error: "The seconds after the colon go up to 59 (1:30, not 1:75)." };
    sec = Number(m[1]) * 60 + Number(m[2]);
  } else if ((m = new RegExp(`^(\\d+) ?${MIN_UNIT}$`).exec(text))) sec = Number(m[1]) * 60;
  else if ((m = new RegExp(`^(\\d+) ?${MIN_UNIT} ?(\\d+) ?${SEC_UNIT}?$`).exec(text))) {
    if (Number(m[2]) > 59) return { ok: false, error: "The seconds go up to 59 (1m30s, not 1m75s)." };
    sec = Number(m[1]) * 60 + Number(m[2]);
  }
  if (sec === null || !Number.isFinite(sec)) return { ok: false, error: "Enter a length like 45, 45s, 1:30 or 2m." };
  if (sec < SEQUENCE_LENGTH_MIN_SEC) return { ok: false, error: "The sequence has to be at least 1 second." };
  if (sec > SEQUENCE_LENGTH_MAX_SEC) return { ok: false, error: `The longest sequence is ${formatSequenceLength(SEQUENCE_LENGTH_MAX_SEC)}.` };
  return { ok: true, sec };
}

/** Seconds as `m:ss` (the form the prompt's timecodes use). */
export function formatSequenceLength(sec: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

/** One timed scene of a Magic Sequence Prompt. */
export interface SequenceBeat {
  startSec: number;
  endSec: number;
  /** The scene's text: the rest of its timecode line plus the lines under it. */
  text: string;
}

// A beat line: optional list/emphasis marks, then `m:ss – m:ss` (brackets or
// parentheses optional; -, – or — or "to"), then the scene's text.
const TC = String.raw`(\d{1,2}):([0-5]\d)`;
const BEAT_RE = new RegExp(String.raw`^[\s>*_#-]*[\[(]?\s*${TC}\s*(?:-|–|—|to)\s*${TC}\s*[\])]?[*_]*\s*[:.\-–—]?\s*(.*)$`, "i");

/** The timed scenes of a prompt, in the order written. Text before the first
 *  timecode belongs to no scene. */
export function parseSequenceBeats(text: string): SequenceBeat[] {
  const beats: SequenceBeat[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = BEAT_RE.exec(line);
    if (m) {
      beats.push({ startSec: Number(m[1]) * 60 + Number(m[2]), endSec: Number(m[3]) * 60 + Number(m[4]), text: m[5].trim() });
    } else if (beats.length && line.trim()) {
      const last = beats[beats.length - 1];
      last.text = last.text ? `${last.text}\n${line.trim()}` : line.trim();
    }
  }
  return beats;
}

/** How a prompt's timecodes hold up against the sequence length. */
export interface SequenceTimecodeCheck {
  ok: boolean;
  beats: SequenceBeat[];
  /** Where the last scene ends (null with no timecodes). */
  endSec: number | null;
  /** Plain-language problems, in reading order (empty when ok). */
  issues: string[];
}

const range = (b: SequenceBeat) => `${formatSequenceLength(b.startSec)}–${formatSequenceLength(b.endSec)}`;

/**
 * Hold a prompt to the Magic timing rule: scenes start at 0:00, run in order
 * with no gap and no overlap, and the last one ends exactly at the sequence's
 * length. With no length set (`targetSec` undefined) only the order is checked.
 * The writer re-asks the model with these issues; the node shows them live so
 * a hand edit that breaks the timing is visible.
 */
export function checkSequenceTimecodes(text: string, targetSec: number | undefined): SequenceTimecodeCheck {
  const beats = parseSequenceBeats(text);
  if (!beats.length) {
    return { ok: false, beats, endSec: null, issues: ["No timecodes yet: each scene should start with a range like [0:00–0:05]."] };
  }
  const issues: string[] = [];
  if (beats[0].startSec !== 0) issues.push(`The first scene starts at ${formatSequenceLength(beats[0].startSec)}, not 0:00.`);
  beats.forEach((b, i) => {
    if (b.endSec <= b.startSec) issues.push(`${range(b)} ends before it starts.`);
    if (i === 0) return;
    const prevEnd = beats[i - 1].endSec;
    if (b.startSec > prevEnd) issues.push(`Gap between ${formatSequenceLength(prevEnd)} and ${formatSequenceLength(b.startSec)}.`);
    else if (b.startSec < prevEnd) issues.push(`${range(b)} overlaps the scene before it (which ends at ${formatSequenceLength(prevEnd)}).`);
  });
  const endSec = beats[beats.length - 1].endSec;
  if (targetSec !== undefined && endSec !== targetSec) {
    issues.push(`The timecodes end at ${formatSequenceLength(endSec)}; the sequence is ${formatSequenceLength(targetSec)}.`);
  }
  return { ok: issues.length === 0, beats, endSec, issues };
}

/** The longest clip a video model publishes (its closed list's largest, or its
 *  open range's maximum), or null when it publishes no maximum. */
export function modelMaxDurationSec(opts: VideoModelOptions | null | undefined): number | null {
  if (opts?.durations?.length) return Math.max(...opts.durations);
  const max = opts?.durationRange?.max;
  return typeof max === "number" && Number.isFinite(max) && max > 0 ? max : null;
}

/** One line for a sequence take's history tile: the mode it was made in, the
 *  length a Magic prompt was written for, and the references uploaded, in
 *  upload order ("Magic Sequence Prompt · 0:45 · Mara, Dock"). */
export function sequenceRunCaption(run: SequenceRun): string {
  const parts = [run.mode === "magic" ? "Magic Sequence Prompt" : "Scene References"];
  if (run.mode === "magic" && typeof run.targetSec === "number") parts.push(formatSequenceLength(run.targetSec));
  parts.push(run.references.length ? run.references.join(", ") : "no references");
  return parts.join(" · ");
}

/** One general reference of a Magic Sequence Prompt, as the node lists it. */
export interface MagicReferenceLabel {
  id: string;
  name: string;
  /** What the prompt sent calls it: "reference image 2", "reference audio 1",
   *  or why it doesn't upload. */
  label: string;
  uploads: boolean;
}

/**
 * The words each of a Magic prompt's references goes out under, in upload
 * order (its chips' order). Mirrors the provider's `citePrompt` numbering:
 * pictures and clips count together as "reference image N", sounds count on
 * their own as "reference audio N", and a style reference is prompt text
 * only (never uploaded, never numbered). Nothing else uploads in Magic mode,
 * so the numbers start at 1.
 */
export function magicReferenceLabels(refs: readonly { id: string; name: string; media?: "video" | "audio"; styleOnly?: boolean }[]): MagicReferenceLabel[] {
  let images = 0;
  let sounds = 0;
  return refs.map((r) => {
    if (r.styleOnly) return { id: r.id, name: r.name, label: "style, sent as words only", uploads: false };
    const label = r.media === "audio" ? `reference audio ${++sounds}` : `reference image ${++images}`;
    return { id: r.id, name: r.name, label, uploads: true };
  });
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s.length > 0) : []);

/** A parked prompt's wires by place: "" is an empty place (a removed chip's,
 *  kept so the chips after it keep their places); empty places after the
 *  last wire are dropped. */
function wirePlaces(v: unknown): string[] {
  const out = Array.isArray(v) ? v.map((s) => (typeof s === "string" ? s : "")) : [];
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

function slot(raw: unknown, keepRefId?: (id: string) => boolean): SequencePromptSlot | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.prompt !== "string" || !Array.isArray(r.wires)) return undefined;
  const refIds = strings(r.refIds).filter((id) => !keepRefId || keepRefId(id));
  return { prompt: r.prompt, wires: wirePlaces(r.wires), ...(refIds.length ? { refIds } : {}) };
}

/**
 * The mode fields of a stored `graphSequence` (everything but the segments),
 * well-formed: an unknown mode, a fractional or out-of-range length and a
 * malformed parked prompt are dropped. Whoever rebuilds `graphSequence`
 * (normalization, removing member shots, editing the timeline) spreads this
 * so a mode, its length and the parked prompt are never lost.
 */
export function sequenceModeFields(data: SequenceGraphData | null | undefined, keepRefId?: (id: string) => boolean): Omit<SequenceGraphData, "segments"> {
  if (!data || typeof data !== "object") return {};
  const out: Omit<SequenceGraphData, "segments"> = {};
  if (data.mode === "magic" || data.mode === "scenes") out.mode = data.mode;
  const rawMagic = data.magic as Record<string, unknown> | undefined;
  if (rawMagic && typeof rawMagic === "object") {
    const magic: SequenceMagicInfo = {};
    const t = rawMagic.targetSec;
    if (typeof t === "number" && Number.isInteger(t) && t >= SEQUENCE_LENGTH_MIN_SEC && t <= SEQUENCE_LENGTH_MAX_SEC) magic.targetSec = t;
    if (typeof rawMagic.writtenAt === "string") magic.writtenAt = rawMagic.writtenAt;
    if (Object.keys(magic).length) out.magic = magic;
  }
  const rawParked = data.parked as Record<string, unknown> | undefined;
  if (rawParked && typeof rawParked === "object") {
    const scenes = slot(rawParked.scenes, keepRefId);
    const magic = slot(rawParked.magic);
    if (scenes || magic) out.parked = { ...(scenes ? { scenes } : {}), ...(magic ? { magic } : {}) };
  }
  return out;
}
