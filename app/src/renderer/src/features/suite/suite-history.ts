/**
 * Image Suite's history, grouped by what each picture was made from: an Edit or Upscale of a suite picture sits under
 * that picture, and a Generate (or an edit of a reference or a frame, whose source is not in the suite) heads a group
 * of its own. One level only, so a chain of edits stays a flat list under the picture it started from. Groups are
 * newest first by their newest picture.
 *
 * The parent is worked out from each entry's own source (`suiteSourceParentId`), never from the stored `parentId`:
 * sessions written before 2026-12-08 filed every new picture under whichever one was selected, and they regroup here
 * without the file being rewritten.
 */
import { suiteSourceParentId } from "../../../../shared/ipc.js";
import type { SuiteEntry } from "./suite-types.js";

export interface SuiteHistoryGroup {
  root: SuiteEntry;
  /** Newest first. */
  variations: SuiteEntry[];
}

const earlier = (a: SuiteEntry, b: SuiteEntry): SuiteEntry => (b.createdAt < a.createdAt || (b.createdAt === a.createdAt && b.id < a.id) ? b : a);

/**
 * The picture an entry's group starts from: its first ancestor still in the history (itself when it has none). In a
 * loop of parents (a damaged history) the loop's earliest picture heads the group, whichever member the walk began at.
 */
function rootOf(e: SuiteEntry, byId: Map<string, SuiteEntry>, parentOf: Map<string, string | null>): SuiteEntry {
  const path = [e];
  const index = new Map([[e.id, 0]]);
  let at = e;
  for (let up = parentOf.get(at.id); up && byId.has(up); up = parentOf.get(at.id)) {
    const looped = index.get(up);
    if (looped !== undefined) return path.slice(looped).reduce(earlier);
    at = byId.get(up)!;
    index.set(at.id, path.length);
    path.push(at);
  }
  return at;
}

export function suiteHistoryGroups(entries: SuiteEntry[]): SuiteHistoryGroup[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const parentOf = new Map(entries.map((e) => [e.id, suiteSourceParentId(e, entries)]));
  const groups = new Map<string, SuiteHistoryGroup>();
  const newest = new Map<string, string>();
  const order = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const e of order) {
    const root = rootOf(e, byId, parentOf);
    if (!groups.has(root.id)) groups.set(root.id, { root, variations: [] });
    if (e.id !== root.id) groups.get(root.id)!.variations.push(e);
    if (!newest.has(root.id)) newest.set(root.id, e.createdAt);
  }
  return [...groups.values()].sort((a, b) => newest.get(b.root.id)!.localeCompare(newest.get(a.root.id)!));
}
