/**
 * The rows of the timeline: which objects and folders are listed, in what
 * order, and what a closed one shows in its single row.
 */
import type { KeyframeRef } from "./ops.js";
import type { MographElement, MographSpec, MographTrack } from "./spec.js";

export type TimelineRow =
  | { kind: "folder"; name: string; members: MographElement[]; open: boolean }
  | { kind: "object"; el: MographElement; tracks: Array<{ t: MographTrack; i: number }>; open: boolean };

/** What the editor remembers as closed. */
export const folderKey = (name: string): string => `folder:${name}`;
export const objectKey = (id: string): string => `object:${id}`;

export const foldersOf = (spec: MographSpec): string[] => [...new Set(spec.elements.flatMap((e) => (e.folder ? [e.folder] : [])))];

/** Objects in drawing order (back to front). A folder stands where its first object is, with all its objects under it. */
export function timelineRows(spec: MographSpec, closed: ReadonlySet<string>): TimelineRow[] {
  const out: TimelineRow[] = [];
  const object = (el: MographElement): void => {
    out.push({ kind: "object", el, tracks: spec.tracks.map((t, i) => ({ t, i })).filter(({ t }) => t.target === el.id), open: !closed.has(objectKey(el.id)) });
  };
  const listed = new Set<string>();
  for (const el of spec.elements) {
    if (!el.folder) object(el);
    else if (!listed.has(el.folder)) {
      listed.add(el.folder);
      const members = spec.elements.filter((e) => e.folder === el.folder);
      const open = !closed.has(folderKey(el.folder));
      out.push({ kind: "folder", name: el.folder, members, open });
      if (open) members.forEach(object);
    }
  }
  return out;
}

/** Every instant at which these objects have a keyframe, with the keyframes at it. */
export function moments(spec: MographSpec, ids: string[]): Array<{ t: number; refs: KeyframeRef[] }> {
  const at = new Map<number, { t: number; refs: KeyframeRef[] }>();
  spec.tracks.forEach((tr, track) => {
    if (!ids.includes(tr.target)) return;
    tr.keyframes.forEach((k, index) => {
      const key = Math.round(k.t);
      (at.get(key) ?? at.set(key, { t: k.t, refs: [] }).get(key)!).refs.push({ track, index });
    });
  });
  return [...at.values()].sort((a, b) => a.t - b.t);
}
