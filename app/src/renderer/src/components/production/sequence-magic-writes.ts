/**
 * Magic Sequence Prompt writes, per sequence, kept outside the canvas.
 *
 * A write outlives the canvas that asked for it (its result still lands
 * through the workspace's graph update), so the canvas can't own its state:
 * closed and reopened mid-write, it must still say "Writing…", must not start
 * a second write (the later one would win), and must still show a failure
 * with the length it asked for. Keyed by `sequenceMagicWriteKey`.
 */
import { useSyncExternalStore } from "react";

export interface SequenceMagicWrite {
  writing: boolean;
  /** The last write's failure (cleared when a write starts or succeeds). */
  error: string | null;
  /** The length the write in flight asked for, or the one that failed; null
   *  once a write succeeds (the sequence records its length then). */
  targetSec: number | null;
}

const IDLE: SequenceMagicWrite = { writing: false, error: null, targetSec: null };
const writes = new Map<string, SequenceMagicWrite>();
const listeners = new Set<() => void>();

function put(key: string, next: SequenceMagicWrite): void {
  if (next.writing || next.error !== null || next.targetSec !== null) writes.set(key, next);
  else writes.delete(key);
  for (const l of [...listeners]) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function sequenceMagicWriteKey(productionId: string, sequenceId: string): string {
  return `${productionId}:${sequenceId}`;
}

/** The sequence's write state now (a stable object until it changes). */
export function sequenceMagicWrite(key: string): SequenceMagicWrite {
  return writes.get(key) ?? IDLE;
}

/** The sequence's write state, re-rendering when it changes. */
export function useSequenceMagicWrite(key: string): SequenceMagicWrite {
  const read = () => sequenceMagicWrite(key);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Run one write for a sequence, unless one is already running for it (then
 * nothing happens). `write` asks for the prompt and lands it; a throw keeps
 * the length asked for and the failure, in `describe`'s words.
 */
export async function runSequenceMagicWrite(
  key: string,
  targetSec: number,
  write: () => Promise<void>,
  describe: (e: unknown) => string,
): Promise<void> {
  if (sequenceMagicWrite(key).writing) return;
  put(key, { writing: true, error: null, targetSec });
  try {
    await write();
    put(key, IDLE);
  } catch (e) {
    put(key, { writing: false, error: describe(e), targetSec });
  }
}

/** Forget every write (a test's fresh start). */
export function clearSequenceMagicWrites(): void {
  writes.clear();
  for (const l of [...listeners]) l();
}
