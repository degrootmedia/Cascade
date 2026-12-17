/**
 * Refresh from Storyboard (Feature #21), segment-aware.
 *
 * A saved animatic is the editor's cut: it never follows the storyboard's
 * order, new shots or deletions on its own (only each clip's media follows
 * its shot, in `reconcileTimelineShotMedia`). Refresh brings the cut back in
 * line, as one previewed step:
 *
 * - **Groups.** A shot's segments on the storyboard track (the first video
 *   track) move together, with their gaps, trims and the dissolves between
 *   them. Segments cut between two shots (0200A | 0300A | 0200B) hold as one
 *   block, in the editor's order, placed where its earliest shot is. A loose
 *   clip rides with the clip before it. Clips on other tracks follow the
 *   segment they belong to (same shot, or linked); audio beds never move.
 * - **New** shots get one segment that follows the Frame Output, at their
 *   storyboard place and length (the same clip the first seed makes).
 * - **Gone** shots (deleted, disabled, folded into a sequence, replaced by a
 *   re-import) are listed with their segment count: removed (the cut closes
 *   up) or kept as loose clips, per row.
 * - **A pinned take whose file is missing** is listed: keep it (it shows as
 *   missing and holds its length), follow the Frame Output, or remove it.
 * - Renumbered shots need nothing: labels follow the shot id. Storyboard
 *   lengths are noted, never applied: timing is the editor's.
 *
 * Pure. Nothing is ever dropped by accident: a clip that can't move without
 * landing on another stays where it is and is listed, and if the result
 * would lose a clip the refresh changes nothing.
 */
import type { Production, ProductionShot } from "./ipc.js";
import type { ProductionTimeline, TimelineClip, TimelineTransition } from "./ipc/timeline.js";
import {
  clipDurationSec,
  normalizeTimeline,
  reconcileTimelineShotMedia,
  seedClipForItem,
  seedLengthSec,
  shotSegmentLetters,
} from "./ipc/timeline.js";
import { applyShotSequences, type SequenceTimelineItem } from "./ipc/shot-sequence.js";
import { mediaEntryForId, mediaEntryForPath, mediaPathForId } from "./media-registry.js";
import { segmentTakeLabel, takeForClip } from "./animatic-takes.js";

export type RefreshChoice = "remove" | "keep" | "follow";

export interface RefreshChange {
  /** Stable per row ("gone:shot:<id>", "missing:<clipId>", …): choices key on it. */
  id: string;
  kind: "moved" | "added" | "gone" | "missing" | "dissolve" | "stuck";
  text: string;
  /** Rows the user decides: the choice in effect, and the ones offered. */
  choice?: RefreshChoice;
  options?: { value: RefreshChoice; label: string }[];
}

export interface StoryboardRefresh {
  /** Why nothing can be refreshed (a locked storyboard track). */
  blocked?: string;
  changes: RefreshChange[];
  /** Said, not done (lengths left as cut). */
  notes: string[];
  /** Nothing to list: the cut already matches the storyboard. */
  upToDate: boolean;
  /** The refreshed cut: the SAME object when nothing changes. */
  timeline: ProductionTimeline;
}

const EPS = 1e-6;

type RefreshOptions = NonNullable<RefreshChange["options"]>;
const GONE_OPTIONS: RefreshOptions = [
  { value: "remove", label: "Remove" },
  { value: "keep", label: "Keep as loose clip" },
];
const MISSING_OPTIONS: RefreshOptions = [
  { value: "keep", label: "Keep (shows as missing)" },
  { value: "follow", label: "Follow Frame Output" },
  { value: "remove", label: "Remove" },
];

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const secs = (s: number): string => `${s.toFixed(1)} s`;

/** The storyboard item a picture clip stands for: a shot or a shot sequence. */
function keyOf(c: TimelineClip): string | undefined {
  if (c.sourceKind === "audio") return undefined;
  if (c.sequenceId) return `seq:${c.sequenceId}`;
  if (c.shotId) return `shot:${c.shotId}`;
  return undefined;
}
const itemKey = (it: SequenceTimelineItem): string => (it.kind === "sequence" ? `seq:${it.sequenceId}` : `shot:${it.id}`);
const idOf = (key: string): string => key.slice(key.indexOf(":") + 1);

/** "shot-0300-…" in a file name: how a deleted shot is still named. */
function numberFromFiles(clips: readonly TimelineClip[]): string | undefined {
  for (const c of clips) {
    const m = /(?:^|\/)shot-([^-/]+)-[^/]*$/.exec(c.srcRel ?? "");
    if (m) return m[1];
  }
  return undefined;
}

/** Why a key is no longer on the storyboard, in words, plus the short tag a
 *  kept loose clip's name carries. */
function goneWhy(key: string, p: Production, shotById: ReadonlyMap<string, ProductionShot>): { words: string; tag: string } {
  const id = idOf(key);
  if (key.startsWith("seq:")) {
    const seq = p.shotSequences?.find((s) => s.id === id);
    if (!seq) return { words: "was removed", tag: "removed" };
    if (seq.enabled === false) return { words: "is turned off", tag: "off" };
    return { words: "is no longer on the storyboard", tag: "off the storyboard" };
  }
  const shot = shotById.get(id);
  if (shot?.disabled) return { words: "is disabled", tag: "disabled" };
  if (shot) {
    const seq = p.shotSequences?.find((s) => s.shotIds?.includes(id));
    return seq
      ? { words: `is now part of sequence "${seq.name}"`, tag: "in a sequence" }
      : { words: "is no longer on the storyboard", tag: "off the storyboard" };
  }
  if (p.outdatedShots?.some((s) => s.id === id)) return { words: "was replaced by a script re-import", tag: "replaced" };
  return { words: "was deleted", tag: "deleted" };
}

/** The registry says the clip's file is gone. */
function fileMissing(p: Pick<Production, "media">, c: TimelineClip): boolean {
  const e = mediaEntryForId(p.media, c.mediaId) ?? mediaEntryForPath(p.media, c.srcRel);
  return e?.state === "missing" || e?.state === "deleted";
}

/** Indices of one longest rising run of `seq` (the blocks that stay put, so
 *  only the rest are reported as moved). */
function longestRising(seq: readonly number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = seq.map(() => -1);
  seq.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

interface Block {
  /** Storyboard-track clips, in cut order. */
  clips: TimelineClip[];
  /** The storyboard items it holds (more than one when they are cut together). */
  keys: string[];
  /** Where it goes: its earliest item's storyboard index (-1: the loose head). */
  sortKey: number;
  /** Its place in the cut today (new blocks come after every existing one). */
  order: number;
  /** A new storyboard item, seeded on layout. */
  added?: SequenceTimelineItem;
}

export function refreshFromStoryboard(
  t: ProductionTimeline,
  p: Production,
  choices: Readonly<Record<string, RefreshChoice>> = {},
  newId: (prefix: string) => string
): StoryboardRefresh {
  const unchanged = (extra: Partial<StoryboardRefresh>): StoryboardRefresh => ({
    changes: [], notes: [], upToDate: false, timeline: t, ...extra,
  });
  const sb = t.tracks.find((x) => x.kind === "video");
  if (!sb) return unchanged({ blocked: "The animatic has no video track to refresh." });
  if (sb.locked) return unchanged({ blocked: `${sb.name} is locked: unlock it to refresh the animatic from the storyboard.` });

  const shots = p.scenes.flatMap((sc) => sc.shots);
  const shotById = new Map(shots.map((s) => [s.id, s]));
  const items = applyShotSequences(shots, p.shotSequences ?? [], p.references);
  const sbIndex = new Map(items.map((it, i) => [itemKey(it), i]));
  const trackById = new Map(t.tracks.map((x) => [x.id, x]));
  const isPicture = (c: TimelineClip): boolean => trackById.get(c.trackId)?.kind === "video";
  const unlocked = (c: TimelineClip): boolean => !trackById.get(c.trackId)?.locked;
  const liveKey = (c: TimelineClip): string | undefined => {
    const k = keyOf(c);
    return k && sbIndex.has(k) ? k : undefined;
  };
  const byStart = (a: TimelineClip, b: TimelineClip): number => a.timelineStartSec - b.timelineStartSec || a.id.localeCompare(b.id);
  const letters = shotSegmentLetters(t);

  const shotNumbers = new Map<string, string>();
  for (const s of [...shots, ...(p.outdatedShots ?? [])]) shotNumbers.set(s.id, s.number);
  const nameOf = (key: string, clips: readonly TimelineClip[] = []): string => {
    const id = idOf(key);
    if (key.startsWith("seq:")) {
      const seqName = p.shotSequences?.find((s) => s.id === id)?.name;
      return seqName ? `Sequence "${seqName}"` : "A removed sequence";
    }
    const number = shotNumbers.get(id) ?? numberFromFiles(clips);
    return number ? `Shot ${number}` : "A deleted shot";
  };
  /** A segment as its strip names it ("Shot 0200A"). */
  const clipName = (c: TimelineClip): string => {
    const k = keyOf(c);
    if (k) return `${nameOf(k, [c])}${letters.get(c.id) ?? ""}`;
    return c.name ?? c.srcRel?.split("/").pop() ?? "a clip";
  };
  const blockName = (b: Block): string => {
    if (!b.keys.length) return "the opening clips";
    const names = [...b.keys].sort((x, y) => sbIndex.get(x)! - sbIndex.get(y)!).map((k) => nameOf(k));
    if (names.length === 1) return names[0];
    return names.every((n) => n.startsWith("Shot ")) ? `Shots ${names.map((n) => n.slice(5)).join(", ")}` : names.join(", ");
  };

  const remove = new Set<string>();
  const loose = new Map<string, string>(); // clip id → its new name
  const unpin = new Set<string>();

  // ---- shots that left the storyboard, and pinned takes whose file is gone
  const pictures = t.clips.filter(isPicture).sort(byStart);
  const goneRows: RefreshChange[] = [];
  const gone = new Map<string, TimelineClip[]>();
  for (const c of pictures) {
    const k = keyOf(c);
    if (!k || sbIndex.has(k) || !unlocked(c)) continue;
    gone.set(k, [...(gone.get(k) ?? []), c]);
  }
  for (const [key, clips] of gone) {
    const id = `gone:${key}`;
    const choice: RefreshChoice = choices[id] === "keep" ? "keep" : "remove";
    const label = nameOf(key, clips);
    const why = goneWhy(key, p, shotById);
    goneRows.push({ id, kind: "gone", text: `${label} ${why.words}: ${plural(clips.length, "segment")}`, choice, options: GONE_OPTIONS });
    for (const c of clips) {
      if (choice === "remove") remove.add(c.id);
      else {
        const letter = letters.get(c.id);
        loose.set(c.id, `${label} (${why.tag})${letter ? ` · ${letter}` : ""}`);
      }
    }
  }
  const missingRows: RefreshChange[] = [];
  for (const c of pictures) {
    const shot = c.pinned && c.shotId && liveKey(c) ? shotById.get(c.shotId) : undefined;
    if (!shot || !unlocked(c) || !fileMissing(p, c)) continue;
    const id = `missing:${c.id}`;
    // Remove only while the shot keeps another segment: removing its last
    // one would take the shot out of the cut (and the next refresh would
    // add it back as new).
    const canRemove = pictures.some((x) => x.id !== c.id && x.shotId === c.shotId && !remove.has(x.id));
    const options = canRemove ? MISSING_OPTIONS : MISSING_OPTIONS.filter((o) => o.value !== "remove");
    const picked = choices[id];
    const choice: RefreshChoice = picked === "follow" || (picked === "remove" && canRemove) ? picked : "keep";
    const text = `${segmentTakeLabel(shot, c, letters, takeForClip(shot, p, c))}: its take's file is missing`;
    missingRows.push({ id, kind: "missing", text, choice, options });
    if (choice === "remove") remove.add(c.id);
    else if (choice === "follow") unpin.add(c.id);
  }
  // Links: a picture only ever goes by its own row. A linked sound goes when
  // every picture it is linked to goes (a clip of a live shot linked to a
  // deleted one stays, and keeps its sound).
  const linkGroups = new Map<string, TimelineClip[]>();
  for (const c of t.clips) if (c.linkId) linkGroups.set(c.linkId, [...(linkGroups.get(c.linkId) ?? []), c]);
  for (const members of linkGroups.values()) {
    const pics = members.filter(isPicture);
    if (!pics.length || !pics.every((c) => remove.has(c.id))) continue;
    for (const c of members) if (!isPicture(c) && unlocked(c)) remove.add(c.id);
  }

  // ---- the storyboard track: gaps (a removed clip's own span closes up) ----
  const v1All = t.clips.filter((c) => c.trackId === sb.id).sort(byStart);
  const gapBefore = new Map<string, number>();
  const v1: TimelineClip[] = [];
  let prevEnd = 0;
  let carry = 0;
  for (const c of v1All) {
    const gap = Math.max(0, c.timelineStartSec - prevEnd);
    prevEnd = Math.max(prevEnd, c.timelineStartSec + clipDurationSec(c));
    if (remove.has(c.id)) {
      carry += gap;
      continue;
    }
    gapBefore.set(c.id, gap + carry);
    carry = 0;
    v1.push(c);
  }

  // ---- riders: clips on other tracks follow the storyboard-track clip they
  // belong to: the one they are linked to, else their shot's segment that
  // starts at or before them (a deleted shot kept loose included).
  const v1ByKey = new Map<string, TimelineClip[]>();
  for (const c of v1) {
    const k = keyOf(c);
    if (k) v1ByKey.set(k, [...(v1ByKey.get(k) ?? []), c]);
  }
  const ownerOf = (r: TimelineClip): TimelineClip | undefined => {
    const mate = r.linkId ? v1.find((x) => x.linkId === r.linkId) : undefined;
    if (mate) return mate;
    const k = isPicture(r) ? keyOf(r) : undefined;
    const own = k ? v1ByKey.get(k) : undefined;
    if (!own?.length) return undefined;
    return [...own].reverse().find((x) => x.timelineStartSec <= r.timelineStartSec + EPS) ?? own[0];
  };
  const riders = t.clips.filter((c) => c.trackId !== sb.id && !remove.has(c.id));
  const owners = new Map<string, TimelineClip>();
  /** How far a clip's riders start before it (a J-cut sound, an early overlay). */
  const lead = new Map<string, number>();
  for (const r of riders) {
    const o = ownerOf(r);
    if (!o) continue;
    owners.set(r.id, o);
    if (unlocked(r)) lead.set(o.id, Math.max(lead.get(o.id) ?? 0, o.timelineStartSec - r.timelineStartSec));
  }

  // ---- blocks: a shot's segments, merged where shots are cut together -----
  const lastAt = new Map<string, number>();
  v1.forEach((c, i) => {
    const k = liveKey(c);
    if (k) lastAt.set(k, i);
  });
  const blocks: Block[] = [];
  let cur: Block | undefined;
  let reach = -1;
  v1.forEach((c, i) => {
    const k = liveKey(c);
    if (!cur || (k && i > reach)) {
      cur = { clips: [], keys: [], sortKey: -1, order: blocks.length };
      blocks.push(cur);
    }
    cur.clips.push(c);
    if (k) {
      if (!cur.keys.includes(k)) cur.keys.push(k);
      reach = Math.max(reach, lastAt.get(k)!);
    }
  });
  for (const b of blocks) if (b.keys.length) b.sortKey = Math.min(...b.keys.map((k) => sbIndex.get(k)!));
  const present = new Set(t.clips.filter((c) => !remove.has(c.id)).map(keyOf).filter((k): k is string => !!k));
  const added: Block[] = [];
  items.forEach((it, i) => {
    const k = itemKey(it);
    if (!present.has(k)) added.push({ clips: [], keys: [k], sortKey: i, order: blocks.length + added.length, added: it });
  });
  const ordered = [...blocks, ...added].sort((a, b) => a.sortKey - b.sortKey || a.order - b.order);

  // ---- lay the storyboard track out in storyboard order --------------------
  const newStart = new Map<string, number>();
  const newClips: TimelineClip[] = [];
  let cursor = 0;
  for (const b of ordered) {
    if (b.added) {
      const it = b.added;
      const c = seedClipForItem(p, it, shotById.get(it.id), sb.id, cursor, newId("clp"));
      newClips.push(c);
      b.clips.push(c);
      cursor += seedLengthSec(it);
      continue;
    }
    for (const c of b.clips) {
      // Never so early that a rider would start before 0:00 (only possible at
      // the head; an unmoved clip already leaves its riders that room).
      let s = Math.max(cursor + (gapBefore.get(c.id) ?? 0), lead.get(c.id) ?? 0);
      if (Math.abs(s - c.timelineStartSec) < 1e-9) s = c.timelineStartSec;
      newStart.set(c.id, s);
      cursor = s + clipDurationSec(c);
    }
  }

  const placeRows: RefreshChange[] = [];
  const stay = longestRising(blocks.map((b) => ordered.indexOf(b)));
  ordered.forEach((b, i) => {
    const before = i > 0 ? ordered[i - 1] : undefined;
    const where = (verb: string): string => (before ? `${verb} after ${blockName(before)}` : `${verb} to the start`);
    if (b.added) {
      const key = b.keys[0];
      placeRows.push({
        id: `added:${key}`,
        kind: "added",
        text: `${nameOf(key)} is new: adds a ${secs(seedLengthSec(b.added))} segment ${before ? `after ${blockName(before)}` : "at the start"}`,
      });
      return;
    }
    if (stay.has(b.order) || !b.keys.length) return;
    const segments = b.clips.filter((c) => liveKey(c)).length;
    const text = b.keys.length === 1
      ? `${blockName(b)} ${where("moves")}${segments > 1 ? `: its ${segments} segments move together` : ""}`
      : `${blockName(b)} (cut together) ${where("move")}: their ${segments} segments keep your order`;
    placeRows.push({ id: `moved:${b.keys.join("+")}`, kind: "moved", text });
  });

  // ---- riders move with their owner, unless they can't --------------------
  const shift = new Map<string, number>();
  for (const r of riders) {
    const o = owners.get(r.id);
    const d = o ? (newStart.get(o.id) ?? o.timelineStartSec) - o.timelineStartSec : 0;
    if (Math.abs(d) > 1e-9) shift.set(r.id, d);
  }
  // A rider's own linked clips (a V2 picture's sound) go with it.
  for (const r of riders) {
    if (shift.has(r.id) || !r.linkId) continue;
    const mate = riders.find((x) => x.linkId === r.linkId && shift.has(x.id));
    if (mate) shift.set(r.id, shift.get(mate.id)!);
  }
  type StuckWhy = "locked" | "in the way" | "linked" | "before the start";
  const stuck = new Map<string, StuckWhy>();
  /** Keep a rider where it is, and with it every rider it is linked to. */
  const hold = (c: TimelineClip, why: StuckWhy): boolean => {
    if (!shift.has(c.id)) return false;
    shift.delete(c.id);
    stuck.set(c.id, why);
    if (c.linkId) for (const x of riders) if (x.linkId === c.linkId) hold(x, "linked");
    return true;
  };
  for (const r of riders) if (!unlocked(r)) hold(r, "locked");
  // Second-order riders (linked to a rider) were not given room at the head.
  for (const r of riders) if (r.timelineStartSec + (shift.get(r.id) ?? 0) < -EPS) hold(r, "before the start");
  // A rider that would land on another clip stays put (and so does whatever
  // it would have hit, if that was moving too). Each pass holds at least one
  // more clip, so this ends; with every rider back home there is no overlap.
  for (let clash = true; clash; ) {
    clash = false;
    for (const track of t.tracks) {
      if (track.id === sb.id) continue;
      const list = riders
        .filter((c) => c.trackId === track.id)
        .map((c) => ({ c, s: c.timelineStartSec + (shift.get(c.id) ?? 0) }))
        .sort((a, b) => a.s - b.s);
      let last: (typeof list)[number] | undefined;
      for (const e of list) {
        if (last && e.s < last.s + clipDurationSec(last.c) - EPS) {
          for (const x of [last, e]) if (hold(x.c, "in the way")) clash = true;
        }
        if (!last || e.s + clipDurationSec(e.c) > last.s + clipDurationSec(last.c)) last = e;
      }
    }
  }
  /** The shot a rider belongs to: its own, a linked picture's, or its owner's. */
  const shotKeyOf = (r: TimelineClip): string | undefined => {
    if (isPicture(r) && keyOf(r)) return keyOf(r);
    const linkedPicture = r.linkId ? t.clips.find((x) => x.linkId === r.linkId && isPicture(x) && keyOf(x)) : undefined;
    if (linkedPicture) return keyOf(linkedPicture);
    const o = owners.get(r.id);
    return o ? keyOf(o) : undefined;
  };
  const stuckRows: RefreshChange[] = [...stuck].map(([id, why]) => {
    const r = t.clips.find((c) => c.id === id)!;
    const track = trackById.get(r.trackId)!;
    const k = shotKeyOf(r);
    const whose = k ? `${nameOf(k, [r])}'s clip on ${track.name}` : `A clip on ${track.name}`;
    const reason = {
      locked: `${track.name} is locked`,
      "in the way": `another clip on ${track.name} is in the way`,
      linked: "it is linked to a clip that stays",
      "before the start": "it would start before the animatic does",
    }[why];
    return { id: `stuck:${id}`, kind: "stuck", text: `${whose} stays where it is: ${reason}` };
  });

  // ---- dissolves: kept while their two clips still meet --------------------
  const finalStart = (c: TimelineClip): number => newStart.get(c.id) ?? c.timelineStartSec + (shift.get(c.id) ?? 0);
  const byId = new Map(t.clips.map((c) => [c.id, c]));
  const transitions: TimelineTransition[] = [];
  const dissolveRows: RefreshChange[] = [];
  for (const tr of t.transitions ?? []) {
    const out = byId.get(tr.outgoingClipId);
    const inc = byId.get(tr.incomingClipId);
    if (!out || !inc || remove.has(out.id) || remove.has(inc.id)) continue;
    if (Math.abs(finalStart(inc) - (finalStart(out) + clipDurationSec(out))) <= EPS) {
      transitions.push(tr);
      continue;
    }
    dissolveRows.push({
      id: `dissolve:${tr.id}`,
      kind: "dissolve",
      text: `The dissolve from ${clipName(out)} into ${clipName(inc)} is dropped: they are no longer next to each other`,
    });
  }

  // ---- lengths: said, not done ---------------------------------------------
  const fps = Math.max(1, Math.round(p.assembly?.fps ?? 24));
  const lengths: string[] = [];
  for (const [k, list] of v1ByKey) {
    if (!sbIndex.has(k) || list.length !== 1 || list[0].pinned) continue;
    const want = seedLengthSec(items[sbIndex.get(k)!]);
    const have = clipDurationSec(list[0]);
    if (Math.abs(want - have) > 0.5 / fps) lengths.push(`${nameOf(k)} is ${secs(want)} on the storyboard, ${secs(have)} in the animatic`);
  }
  const notes = lengths.length
    ? [`Lengths are left as cut: ${lengths.slice(0, 4).join("; ")}${lengths.length > 4 ? `; and ${lengths.length - 4} more` : ""}.`]
    : [];

  const changes = [...placeRows, ...goneRows, ...missingRows, ...dissolveRows, ...stuckRows];
  const moves = [...newStart].some(([id, s]) => s !== byId.get(id)!.timelineStartSec) || shift.size > 0;
  if (!moves && !newClips.length && !remove.size && !loose.size && !unpin.size && !dissolveRows.length) {
    return { changes, notes, upToDate: changes.length === 0, timeline: t };
  }

  const clips: TimelineClip[] = [];
  for (const c of t.clips) {
    if (remove.has(c.id)) continue;
    let next: TimelineClip = c;
    const s = finalStart(c);
    if (s !== c.timelineStartSec) next = { ...next, timelineStartSec: s };
    const looseName = loose.get(c.id);
    if (looseName !== undefined) {
      const { shotId: _shot, sequenceId: _seq, memberShotIds: _members, pinned: _pin, ...rest } = next;
      const at = mediaPathForId(p.media, c.mediaId);
      next = { ...rest, name: looseName, ...(at && at !== c.srcRel ? { srcRel: at } : {}) };
    }
    if (unpin.has(c.id)) {
      const { pinned: _pin, ...rest } = next;
      next = rest;
    }
    clips.push(next);
  }
  clips.push(...newClips);
  const { transitions: _old, ...rest } = t;
  const normalized = normalizeTimeline({ ...rest, clips, ...(transitions.length ? { transitions } : {}) });
  if (!normalized || normalized.clips.length !== clips.length) {
    return unchanged({ blocked: "Refresh stopped: the result would have lost clips that overlap. Nothing was changed." });
  }
  return { changes, notes, upToDate: changes.length === 0, timeline: reconcileTimelineShotMedia(normalized, p) };
}
