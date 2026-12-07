/**
 * Image Suite's history, grouped: a picture made fresh starts a group, and every picture made from it afterwards (its
 * variations: each new one starts from the one shown when it was made) sits under it. One level only, so a long run of
 * tries stays a flat list under the picture it started from. Groups are newest first by their newest picture.
 */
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
function rootOf(e: SuiteEntry, byId: Map<string, SuiteEntry>): SuiteEntry {
  const path = [e];
  const index = new Map([[e.id, 0]]);
  let at = e;
  while (at.parentId && byId.has(at.parentId)) {
    const looped = index.get(at.parentId);
    if (looped !== undefined) return path.slice(looped).reduce(earlier);
    at = byId.get(at.parentId)!;
    index.set(at.id, path.length);
    path.push(at);
  }
  return at;
}

export function suiteHistoryGroups(entries: SuiteEntry[]): SuiteHistoryGroup[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const groups = new Map<string, SuiteHistoryGroup>();
  const newest = new Map<string, string>();
  const order = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const e of order) {
    const root = rootOf(e, byId);
    if (!groups.has(root.id)) groups.set(root.id, { root, variations: [] });
    if (e.id !== root.id) groups.get(root.id)!.variations.push(e);
    if (!newest.has(root.id)) newest.set(root.id, e.createdAt);
  }
  return [...groups.values()].sort((a, b) => newest.get(b.root.id)!.localeCompare(newest.get(a.root.id)!));
}
