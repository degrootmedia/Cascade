/**
 * Undo history for the timeline editor: a plain stack of specs. A drag is many
 * small edits; edits that share a `key` and arrive without a break collapse
 * into one undo step, so one Ctrl+Z undoes one drag. Pure.
 */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** Key of the edit that produced `present`, while it can still be extended. */
  openKey: string | null;
}

export const MAX_UNDO = 200;

export const startHistory = <T,>(present: T): History<T> => ({ past: [], present, future: [], openKey: null });

/** Record an edit. With the same `key` as the last edit, it replaces that edit's result instead of adding a step. */
export function pushEdit<T>(h: History<T>, next: T, key: string | null = null): History<T> {
  if (next === h.present) return h;
  if (key !== null && key === h.openKey) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-MAX_UNDO), present: next, future: [], openKey: key };
}

/** End the current drag: the next edit starts a new undo step even with the same key. */
export const sealEdit = <T,>(h: History<T>): History<T> => (h.openKey === null ? h : { ...h, openKey: null });

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], openKey: null };
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), openKey: null };
}
