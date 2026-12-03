/**
 * The editor's playhead: where it is, whether it is running, and the section
 * it loops. Pure arithmetic, so the looping rules are tested without a browser;
 * the editor calls `advance` once per animation frame.
 */
export interface LoopRegion {
  startMs: number;
  endMs: number;
}

export interface PlayState {
  timeMs: number;
  playing: boolean;
}

/** A usable loop section: ordered, inside the video, at least one frame long. Otherwise null. */
export function normalizeLoop(a: number, b: number, durationMs: number, frameMs: number): LoopRegion | null {
  const startMs = Math.max(0, Math.min(durationMs, Math.min(a, b)));
  const endMs = Math.max(0, Math.min(durationMs, Math.max(a, b)));
  return endMs - startMs >= frameMs ? { startMs, endMs } : null;
}

/**
 * Move the playhead forward by `dtMs`.
 *  - With a loop section and looping on: wraps inside the section.
 *  - With looping on and no section: wraps at the end of the video.
 *  - Otherwise: stops on the last frame.
 */
export function advance(state: PlayState, dtMs: number, durationMs: number, loop: boolean, region: LoopRegion | null): PlayState {
  if (!state.playing || dtMs <= 0) return state;
  const lo = loop && region ? region.startMs : 0;
  const hi = loop && region ? region.endMs : durationMs;
  let t = state.timeMs + dtMs;
  // Starting outside the section: jump to its start.
  if (state.timeMs < lo || state.timeMs > hi) t = lo;
  if (t < hi) return { timeMs: t, playing: true };
  if (!loop) return { timeMs: hi, playing: false };
  const span = hi - lo;
  return span > 0 ? { timeMs: lo + ((t - lo) % span), playing: true } : { timeMs: lo, playing: false };
}

/** "0:02.40" for a time in ms. */
export function formatTime(ms: number): string {
  const total = Math.max(0, ms);
  const m = Math.floor(total / 60000);
  const s = (total % 60000) / 1000;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}
