/**
 * Stable take numbers (T1 = the oldest take of a list). Tiles used to count
 * from the newest take, so every new take renumbered the rest; a number that
 * names a take in the animatic ("Shot 0300B · T7") must not move. Each video
 * take list (a video node's takes, a tween block's takes, the legacy lists)
 * numbers its own takes. A number is given once and kept: a new take gets the
 * list's highest number + 1, and takes that never had one (made before
 * numbers existed) are numbered oldest first. Versions kept under a take
 * share its place and its number.
 */
import type { GraphGenItem, ProductionShot } from "./ipc.js";

const validNo = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** Give every take of a newest-first list without a number the next one,
 *  oldest first (by `at` when every such take has a readable date, else by
 *  list position). Mutates the items; returns whether anything changed. */
export function numberTakeList(list: GraphGenItem[] | undefined): boolean {
  if (!list?.length) return false;
  let max = 0;
  const todo: { item: GraphGenItem; pos: number; at: number }[] = [];
  list.forEach((item, pos) => {
    if (!item || typeof item !== "object") return;
    if (validNo(item.takeNo)) max = Math.max(max, item.takeNo);
    else {
      if (item.takeNo !== undefined) delete item.takeNo;
      todo.push({ item, pos, at: Date.parse(item.at) });
    }
  });
  if (!todo.length) return false;
  const byDate = todo.every((t) => Number.isFinite(t.at));
  // Newest-first list: a higher position is older.
  todo.sort((a, b) => (byDate && a.at !== b.at ? a.at - b.at : b.pos - a.pos));
  for (const t of todo) t.item.takeNo = ++max;
  return true;
}

/** Number every video take list a shot (or a sequence's graph) holds. */
export function numberShotTakes(shot: ProductionShot): boolean {
  let changed = false;
  for (const node of shot.graphVideoNodes ?? []) changed = numberTakeList(node.gens) || changed;
  for (const block of shot.graphTweenBlocks ?? []) changed = numberTakeList(block.gens) || changed;
  changed = numberTakeList(shot.graphVideoGens) || changed;
  changed = numberTakeList(shot.graphEditVideoGens) || changed;
  return changed;
}

/** "T7" for a numbered take; for one not numbered yet (a renderer copy
 *  between a new take and its save), its place counted from the oldest. */
export function takeNumberLabel(list: readonly { takeNo?: number }[], index: number): string {
  const n = list[index]?.takeNo;
  return `T${validNo(n) ? n : list.length - index}`;
}
