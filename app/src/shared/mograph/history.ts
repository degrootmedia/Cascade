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
  /** What could be redone before that open edit began: given back if it is taken back (dropEdit). */
  openFuture?: T[];
}

export const MAX_UNDO = 200;

export const startHistory = <T,>(present: T): History<T> => ({ past: [], present, future: [], openKey: null });

/** Record an edit. With the same `key` as the last edit, it replaces that edit's result instead of adding a step. */
export function pushEdit<T>(h: History<T>, next: T, key: string | null = null): History<T> {
  if (next === h.present) return h;
  if (key !== null && key === h.openKey) return { ...h, present: next, future: [] };
  const opened: History<T> = { past: [...h.past, h.present].slice(-MAX_UNDO), present: next, future: [], openKey: key };
  return key !== null && h.future.length ? { ...opened, openFuture: h.future } : opened;
}

/** End the current drag: the next edit starts a new undo step even with the same key. */
export const sealEdit = <T,>(h: History<T>): History<T> => (h.openKey === null ? h : { past: h.past, present: h.present, future: h.future, openKey: null });

/**
 * Take back the edit still open under `key` (typing cancelled with Escape), as if it had never been made: no undo step
 * is left behind, and what could be redone before it can be redone again. Anything else (another key, or the edit
 * already sealed) is left alone.
 */
export function dropEdit<T>(h: History<T>, key: string): History<T> {
  if (h.openKey !== key || h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: h.openFuture ?? [], openKey: null };
}

/**
 * Cancel an editing session: drop its open step, then `restore` what it changed. When that is still not back (the step
 * was sealed meanwhile: the spec was replaced while typing), putting it back is an undo step of its own.
 */
export function cancelEdit<T>(h: History<T>, key: string, restore: (present: T) => T): History<T> {
  const dropped = dropEdit(h, key);
  const back = restore(dropped.present);
  return back === dropped.present ? dropped : sealEdit(pushEdit(dropped, back));
}

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], openKey: null };
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), openKey: null };
}
