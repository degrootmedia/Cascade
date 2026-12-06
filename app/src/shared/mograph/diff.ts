/**
 * What differs between two versions of a video, in a few plain lines, for the
 * version compare panel. "from" is the older version, "to" the one it is
 * compared with (normally the current spec).
 */
import { outputSize } from "./output.js";
import type { MographElement, MographSpec, MographTrack } from "./spec.js";

const seconds = (ms: number): string => `${Math.round(ms / 10) / 100} s`;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const trackKey = (t: MographTrack): string => `${t.target}.${t.part ? `${t.part}.` : ""}${t.property}${t.stagger !== undefined ? " (staggered)" : ""}`;
const list = (items: string[], max = 6): string => (items.length > max ? `${items.slice(0, max).join(", ")} and ${items.length - max} more` : items.join(", "));

/** The differences, most important first. Empty when the two are the same video. */
export function describeChanges(from: MographSpec, to: MographSpec): string[] {
  const out: string[] = [];
  if (from.meta.title !== to.meta.title) out.push(`Title: "${from.meta.title}" became "${to.meta.title}".`);
  if (from.meta.durationMs !== to.meta.durationMs) out.push(`Length: ${seconds(from.meta.durationMs)} became ${seconds(to.meta.durationMs)}.`);
  if (from.meta.width !== to.meta.width || from.meta.height !== to.meta.height) out.push(`Size: ${from.meta.width} × ${from.meta.height} became ${to.meta.width} × ${to.meta.height}.`);
  else {
    const [a, b] = [outputSize(from), outputSize(to)];
    if (a.width !== b.width || a.height !== b.height) out.push(`Resolution: ${a.width} × ${a.height} became ${b.width} × ${b.height}.`);
  }
  if (from.meta.fps !== to.meta.fps) out.push(`Frame rate: ${from.meta.fps} became ${to.meta.fps} fps.`);
  if (from.meta.background !== to.meta.background) out.push(`Background: ${from.meta.background} became ${to.meta.background}.`);
  if (from.approach.id !== to.approach.id) out.push(`Approach: ${from.approach.id} became ${to.approach.id}.`);

  const a = new Map<string, MographElement>(from.elements.map((e) => [e.id, e]));
  const b = new Map<string, MographElement>(to.elements.map((e) => [e.id, e]));
  const added = to.elements.filter((e) => !a.has(e.id)).map((e) => `${e.id} (${e.type})`);
  const removed = from.elements.filter((e) => !b.has(e.id)).map((e) => `${e.id} (${e.type})`);
  const changed = to.elements
    .filter((e) => a.has(e.id) && !same(a.get(e.id), e))
    .map((e) => {
      const old = a.get(e.id)!;
      const props = [...new Set([...Object.keys(old.props ?? {}), ...Object.keys(e.props ?? {})])].filter((k) => !same(old.props?.[k], e.props?.[k]));
      const other = (Object.keys({ ...old, ...e }) as Array<keyof MographElement>).filter((k) => k !== "props" && !same(old[k], e[k]));
      return `${e.id} (${[...other, ...props].join(", ")})`;
    });
  if (added.length) out.push(`Added: ${list(added)}.`);
  if (removed.length) out.push(`Removed: ${list(removed)}.`);
  if (changed.length) out.push(`Changed: ${list(changed)}.`);

  const order = (elements: MographElement[]): string[] => elements.map((e) => e.id).filter((id) => a.has(id) && b.has(id));
  if (!same(order(from.elements), order(to.elements))) out.push("Layer order changed.");
  if (!same(from.folders ?? {}, to.folders ?? {})) out.push("Folder colors or times changed.");

  const ta = new Map(from.tracks.map((t) => [trackKey(t), t]));
  const tb = new Map(to.tracks.map((t) => [trackKey(t), t]));
  const animAdded = [...tb.keys()].filter((k) => !ta.has(k));
  const animRemoved = [...ta.keys()].filter((k) => !tb.has(k));
  const retimed: string[] = [];
  const reshaped: string[] = [];
  for (const [k, t] of tb) {
    const old = ta.get(k);
    if (!old || same(old, t)) continue;
    // Same values and eases, different times: a retime. Anything else: the motion itself changed.
    const strip = (x: MographTrack): unknown => x.keyframes.map((f) => [f.value, f.ease ?? null]);
    if (same(strip(old), strip(t)) && old.stagger === t.stagger) retimed.push(k);
    else reshaped.push(k);
  }
  if (animAdded.length) out.push(`Animation added: ${list(animAdded)}.`);
  if (animRemoved.length) out.push(`Animation removed: ${list(animRemoved)}.`);
  if (retimed.length) out.push(`Retimed: ${list(retimed)}.`);
  if (reshaped.length) out.push(`Motion changed: ${list(reshaped)}.`);

  if (!same(from.narration ?? [], to.narration ?? [])) out.push("Narration text changed.");
  return out;
}
