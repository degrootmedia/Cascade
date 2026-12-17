/**
 * Several takes of one shot in the animatic: the shared rules for clips that
 * play a take of their own (`TimelineClip.pinned`) instead of following the
 * shot's Frame Output. Pure; used by main (delete guard, export) and the
 * renderer (pickers, labels) alike.
 */
import type { Production, ProductionShot } from "./ipc.js";
import { isGenjutsuMode, isVideoEditFamilyMode } from "./ipc.js";
import type { ClipTake, ProductionTimeline, TimelineClip } from "./ipc/timeline.js";
import { clipEndSec, insertTakeAfter, shotSegmentLetters } from "./ipc/timeline.js";
import { mediaEntryForPath, mediaPathForId } from "./media-registry.js";
import { videoNodesFor } from "./graph/materialize.js";
import { resolveShotDisplay } from "./selected-output.js";
import { takeNumberLabel } from "./take-numbers.js";

/** One video take of a shot, as the take picker lists it. */
export interface ShotTake {
  path: string;
  mediaId?: string;
  nodeId: string;
  /** "Video #1", "Edit video #2", "Genjutsu #1". */
  nodeLabel: string;
  /** "T7": the take's stable number in its node (T1 = oldest). */
  label: string;
  model: string;
  at: string;
  prompt: string;
  /** Tagged as a select (the "approved" take). */
  select: boolean;
  /** The take the storyboard shows (the shot's Frame Output). */
  frameOutput: boolean;
}

function nodeLabelFor(node: { id: string; mode?: Parameters<typeof isVideoEditFamilyMode>[0] }): string {
  const n = /(\d+)$/.exec(node.id);
  const ordinal = n ? ` #${Number(n[1]) + 1}` : "";
  if (isGenjutsuMode(node.mode)) return `Genjutsu${ordinal}`;
  return `${isVideoEditFamilyMode(node.mode) ? "Edit video" : "Video"}${ordinal}`;
}

/** Every video take of a shot, across its video nodes: selects first, then
 *  newest first. Media ids come from the take, else the registry. */
export function shotTakes(shot: ProductionShot, media?: Production["media"]): ShotTake[] {
  const display = resolveShotDisplay(shot);
  const out: (ShotTake & { order: number })[] = [];
  let order = 0;
  for (const node of videoNodesFor(shot)) {
    const gens = node.gens ?? [];
    gens.forEach((g, i) => {
      if (!g?.path) return;
      const mediaId = g.mediaId ?? mediaEntryForPath(media, g.path)?.id;
      out.push({
        path: g.path,
        ...(mediaId ? { mediaId } : {}),
        nodeId: node.id,
        nodeLabel: nodeLabelFor(node),
        label: takeNumberLabel(gens, i),
        model: g.model ?? "",
        at: g.at ?? "",
        prompt: g.prompt ?? "",
        select: !!g.select,
        frameOutput: display.media === "clip" && display.path === g.path,
        order: order++,
      });
    });
  }
  const time = (s: string) => {
    const v = Date.parse(s);
    return Number.isFinite(v) ? v : -Infinity;
  };
  out.sort((a, b) => Number(b.select) - Number(a.select) || time(b.at) - time(a.at) || a.order - b.order);
  return out.map(({ order: _order, ...take }) => take);
}

/** The take a clip plays, when it is one of its shot's video takes. */
export function takeForClip(
  shot: ProductionShot,
  p: Pick<Production, "media">,
  clip: Pick<TimelineClip, "srcRel" | "mediaId">
): ShotTake | undefined {
  const at = clipMediaPath(p, clip);
  return shotTakes(shot, p.media).find((x) => x.path === at || x.path === clip.srcRel);
}

/** A take as the timeline ops take it. */
export function clipTakeOf(take: Pick<ShotTake, "path" | "mediaId">, durationSec?: number): ClipTake {
  return {
    srcRel: take.path,
    ...(take.mediaId ? { mediaId: take.mediaId } : {}),
    kind: "video",
    ...(durationSec !== undefined && durationSec > 0 ? { durationSec } : {}),
  };
}

/** Which segments of a shot play each file: path → segment letters (""
 *  for a shot's only segment), for the picker's "in cut" marks. */
export function takesInCut(
  t: ProductionTimeline,
  p: Pick<Production, "media">,
  shotId: string
): Map<string, string[]> {
  const letters = shotSegmentLetters(t);
  const out = new Map<string, string[]>();
  const clips = t.clips
    .filter((c) => c.shotId === shotId && c.sourceKind !== "audio")
    .sort((a, b) => a.timelineStartSec - b.timelineStartSec || a.id.localeCompare(b.id));
  for (const c of clips) {
    const at = clipMediaPath(p, c);
    if (!at) continue;
    out.set(at, [...(out.get(at) ?? []), letters.get(c.id) ?? ""]);
  }
  return out;
}

/** Add a take of `shot` to the animatic as a new pinned segment, right after
 *  the shot's last segment ("Add to animatic"). A shot with no segment in the
 *  cut gets one at the end of the first unlocked video track, as long as the
 *  take (or the shot's storyboard length when the take's length is unknown). */
export function addTakeToAnimatic(
  t: ProductionTimeline,
  shot: Pick<ProductionShot, "id" | "durationSec">,
  take: ClipTake,
  newId: (prefix: string) => string,
  opts: { ripple?: "all" | "track" } = {}
): { timeline: ProductionTimeline; clipId: string } | null {
  const videoTracks = new Set(t.tracks.filter((x) => x.kind === "video" && !x.locked).map((x) => x.id));
  const anchor = t.clips
    .filter((c) => c.shotId === shot.id && c.sourceKind !== "audio" && videoTracks.has(c.trackId))
    .sort((a, b) => clipEndSec(b) - clipEndSec(a) || a.id.localeCompare(b.id))[0];
  if (anchor) return insertTakeAfter(t, anchor.id, take, newId, opts);
  const track = t.tracks.find((x) => videoTracks.has(x.id));
  if (!track) return null;
  const len = take.durationSec ?? (shot.durationSec && shot.durationSec > 0 ? shot.durationSec : 3);
  const start = t.clips.filter((c) => c.trackId === track.id).reduce((m, c) => Math.max(m, clipEndSec(c)), 0);
  const clip: TimelineClip = {
    id: newId("clp"),
    trackId: track.id,
    sourceKind: take.kind,
    srcRel: take.srcRel,
    ...(take.mediaId ? { mediaId: take.mediaId } : {}),
    ...(take.kind === "video" ? { sourceInSec: 0, sourceOutSec: len } : { holdSec: len }),
    timelineStartSec: start,
    shotId: shot.id,
    pinned: true,
  };
  return { timeline: { ...t, clips: [...t.clips, clip] }, clipId: clip.id };
}

/** The words a segment's strip and tooltip use: "Shot 0300B · T7". */
export function segmentTakeLabel(
  shot: Pick<ProductionShot, "number">,
  clip: Pick<TimelineClip, "id">,
  letters: ReadonlyMap<string, string>,
  take: Pick<ShotTake, "label"> | undefined
): string {
  return `${segmentLabel(shot, clip, letters)}${take ? ` · ${take.label}` : ""}`;
}

/** The file a clip plays: its take's registry path when the id still
 *  resolves (the file may have moved), else its stored path. */
export function clipMediaPath(p: Pick<Production, "media">, clip: Pick<TimelineClip, "srcRel" | "mediaId">): string | undefined {
  return mediaPathForId(p.media, clip.mediaId) ?? clip.srcRel;
}

/** "Shot 0100" for a shot's only segment, "Shot 0100B" when the shot has
 *  several segments in the cut. */
export function segmentLabel(
  shot: Pick<ProductionShot, "number">,
  clip: Pick<TimelineClip, "id">,
  letters: ReadonlyMap<string, string>
): string {
  return `Shot ${shot.number}${letters.get(clip.id) ?? ""}`;
}

/** Pinned animatic segments of `shot` that play one of `rels` (a take plus
 *  the versions kept under it, which a deletion removes with it), as
 *  "Shot 0100B" labels in timeline order. */
export function pinnedSegmentLabels(
  p: Pick<Production, "media"> & { timeline?: ProductionTimeline },
  shot: Pick<ProductionShot, "id" | "number">,
  rels: readonly string[]
): string[] {
  const t = p.timeline;
  if (!t?.clips?.length || !rels.length) return [];
  const wanted = new Set(rels);
  const hits = t.clips
    .filter((c) => c.pinned && c.shotId === shot.id && c.sourceKind !== "audio")
    .filter((c) => {
      const at = clipMediaPath(p, c);
      return (!!at && wanted.has(at)) || (!!c.srcRel && wanted.has(c.srcRel));
    })
    .sort((a, b) => a.timelineStartSec - b.timelineStartSec || a.id.localeCompare(b.id));
  if (!hits.length) return [];
  const letters = shotSegmentLetters(t);
  return [...new Set(hits.map((c) => segmentLabel(shot, c, letters)))];
}

/** Why a take can't be deleted because the animatic plays it on purpose
 *  (a pinned segment), phrased for `generationInUseMessage` — or null. */
export function animaticTakeUse(
  p: Pick<Production, "media"> & { timeline?: ProductionTimeline },
  shot: Pick<ProductionShot, "id" | "number">,
  rels: readonly string[]
): string | null {
  const labels = pinnedSegmentLabels(p, shot, rels);
  if (!labels.length) return null;
  return labels.length === 1
    ? `a pinned animatic segment (${labels[0]})`
    : `pinned animatic segments (${labels.join(", ")})`;
}
