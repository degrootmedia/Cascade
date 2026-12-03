/**
 * Rename `from` over `to`, riding out the moment Windows refuses it: antivirus
 * or the search indexer briefly opens a file that was just written, and a rename
 * onto or away from it fails until it lets go. Gives up (throws) after about a second.
 */
import * as fs from "node:fs";

const LOCKED = new Set(["EPERM", "EACCES", "EBUSY"]);

export function replaceFile(from: string, to: string, rename: (from: string, to: string) => void = fs.renameSync): void {
  for (let waitMs = 5; ; waitMs *= 2) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (!LOCKED.has((e as NodeJS.ErrnoException).code ?? "") || waitMs > 640) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}
