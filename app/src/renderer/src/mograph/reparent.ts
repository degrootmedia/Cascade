/**
 * A change of parent asked for in the editor (the timeline drop, the parent picker, a removed parent's ×), as the
 * edit and what to tell the artist. Pure: the workspace stops playback, asks the stage where everything is
 * (`frames`, see StageApi.parentFrames) and applies the result as one step of undo.
 */
import { orphanMoves, removeElements, setParent, type ParentSlot } from "../../../shared/mograph/elements.js";
import type { Keep, KeepNotes } from "../../../shared/mograph/parenting.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";

/** Put `id` inside `parent` (null: the top level), or remove objects, their children staying. */
export type Reparent = { id: string; parent: string | null; slot?: ParentSlot } | { remove: string[] };

/** What moves to another parent with the change, for the stage to say where. */
export const movesOf = (spec: MographSpec, change: Reparent): Array<{ id: string; to: string | null }> =>
  "remove" in change ? orphanMoves(spec, change.remove) : (spec.elements.find((e) => e.id === change.id)?.parent ?? null) === change.parent ? [] : [{ id: change.id, to: change.parent }];

const quoted = (spec: MographSpec, id: string): string => `"${spec.elements.find((e) => e.id === id)?.name ?? id}"`;
const listed = (names: string[]): string => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * What could not be kept exactly as it was, in sentences: about "it" (`who` null: the object the change was about)
 * or about the objects named, for each thing that applies to some of them.
 */
function notesSaid(noted: Array<[string, KeepNotes]>, who: ((ids: string[]) => string) | null): string[] {
  const out: string[] = [];
  const say = (flag: keyof KeepNotes, one: string, named: (names: string, many: boolean) => string): void => {
    const ids = noted.filter(([, n]) => n[flag]).map(([id]) => id);
    if (ids.length) out.push(who ? named(who(ids), ids.length > 1) : one);
  };
  say("inexact", "It could not be kept exactly as it looked: the change of parent stretches or mirrors it in a way it cannot follow.", (names, many) =>
    many ? `${names} could not be kept exactly as they looked: the change of parent stretches or mirrors them in a way they cannot follow.` : `${names} could not be kept exactly as it looked: the change of parent stretches or mirrors it in a way it cannot follow.`
  );
  say("added", "Keyframes were added to keep it on its path.", (names, many) => `Keyframes were added to keep ${names} on ${many ? "their paths" : "its path"}.`);
  say("between", "Between keyframes it may move a little differently than before.", (names) => `Between keyframes ${names} may move a little differently than before.`);
  say("gsap", "Its GSAP motion was left as it was, so check where it goes.", (names, many) => `The GSAP motion of ${names} was left as it was, so check where ${many ? "they go" : "it goes"}.`);
  return out;
}

/**
 * The spec after the change, or why it cannot be made, and a line for the artist when there is something to say:
 * where a removed parent's children went, and whatever could not be kept exactly as it was on screen.
 * `frames`: null when the stage could not be asked (the preview was not ready).
 */
export function reparentEdit(spec: MographSpec, change: Reparent, frames: Record<string, Keep | null> | null): { spec: MographSpec; error: string | null; notice: string | null } {
  const kept = (id: string): Keep | null => frames?.[id] ?? null;
  const unkept = (ids: string[]): string =>
    `${listed(ids.map((id) => quoted(spec, id)))} could not be kept where ${ids.length === 1 ? "it was" : "they were"} on screen: ${frames === null ? "the preview was not ready" : "a parent is scaled to 0 at the playhead"}.`;
  if ("remove" in change) {
    const moves = orphanMoves(spec, change.remove);
    const noted: Array<[string, KeepNotes]> = [];
    const next = removeElements(spec, change.remove, new Map(moves.map((m) => [m.id, kept(m.id)])), (id, notes) => noted.push([id, notes]));
    if (!moves.length) return { spec: next, error: null, notice: null };
    const byPlace = new Map<string | null, string[]>();
    for (const m of moves) byPlace.set(m.to, [...(byPlace.get(m.to) ?? []), m.id]);
    const where = [...byPlace].map(([to, ids]) => `${listed(ids.map((id) => quoted(spec, id)))} ${ids.length === 1 ? "is" : "are"} now ${to === null ? "at the top level" : `inside ${quoted(spec, to)}`}`);
    const lost = moves.filter((m) => !kept(m.id)).map((m) => m.id);
    // (In the order they were named.)
    noted.sort(([a], [b]) => moves.findIndex((m) => m.id === a) - moves.findIndex((m) => m.id === b));
    const parts = [...(lost.length ? [unkept(lost)] : []), ...notesSaid(noted, (ids) => listed(ids.map((id) => quoted(spec, id))))];
    return { spec: next, error: null, notice: [`${where.join("; ")}.`, ...parts].join(" ") };
  }
  const el = spec.elements.find((e) => e.id === change.id);
  const moved = !!el && (el.parent ?? null) !== change.parent;
  const r = setParent(spec, change.id, change.parent, { keep: kept(change.id), slot: change.slot });
  if (r.error) return { spec, error: r.error, notice: null };
  if (!moved) return { spec: r.spec, error: null, notice: null };
  const parts = [...(kept(change.id) ? [] : [unkept([change.id])]), ...(r.notes ? notesSaid([[change.id, r.notes]], null) : [])];
  return { spec: r.spec, error: null, notice: parts.length ? `${quoted(spec, change.id)} is now ${change.parent === null ? "at the top level" : `inside ${quoted(spec, change.parent)}`}. ${parts.join(" ")}` : null };
}
