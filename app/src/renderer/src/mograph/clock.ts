/**
 * The playhead's position, outside React state: it changes on every animation
 * frame, and only the few things that draw it (the playhead line, the time
 * readout, the stage) should update that often.
 */
export interface Clock {
  get(): number;
  set(ms: number): void;
  subscribe(fn: (ms: number) => void): () => void;
}

export function createClock(): Clock {
  let t = 0;
  const subs = new Set<(ms: number) => void>();
  return {
    get: () => t,
    set(ms) {
      if (ms === t) return;
      t = ms;
      for (const fn of subs) fn(ms);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}
