/**
 * The generation log's store: one file per production in app data
 * (`<dir>/<productionId>.json`), one row per job a provider accepted.
 *
 * Why it is not on the shot: a job's save copies its own in-memory copy of the
 * shot over the disk copy (`applyJobShotChanges`), so two jobs on one shot
 * dropped each other's receipts; and anything in the document rides undo and
 * whole-document saves. Rows here are written by nobody but this store.
 *
 * Rules (each one was a way to lose a paid result, see tasks/lessons.md, "A
 * receipt for paid work"):
 * - Only "no such file" means there are no rows. Any other read error, and a
 *   file that does not parse, throws `GenerationLogUnreadableError`. Callers
 *   ask for the rows before they send a job, so nothing is paid for while the
 *   log cannot be kept.
 * - The rows are read once and then live in memory. Every change writes the
 *   whole file through a temp file. A write that fails keeps the change in
 *   memory and is tried again with the next change.
 * - A row is never removed while it is `rendering`. Rows that ended are kept
 *   as history up to `ENDED_ROW_CAP`, oldest dropped first.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { GenerationRow, GenerationRowState, PendingImageGen, PendingImageTarget, PendingVideoTarget } from "../shared/ipc.js";

/** The log of a production could not be read: sending a job now would leave
 *  no way to fetch it later, so the caller refuses before anything is paid. */
export class GenerationLogUnreadableError extends Error {
  constructor(file: string, cause: unknown) {
    super(
      `Cascade could not read its list of generations for this project (${file}: ${cause instanceof Error ? cause.message : String(cause)}). ` +
      "Nothing was sent, so nothing was charged. Move or fix that file, then try again."
    );
    this.name = "GenerationLogUnreadableError";
  }
}

/** How many ended rows one production keeps. */
export const ENDED_ROW_CAP = 1000;

/** A row to add: the store gives it its id, and `at` when none is given. */
export type NewGenerationRow =
  | (Omit<Extract<GenerationRow, { media: "image" }>, "id" | "state" | "at"> & { state?: GenerationRowState; at?: string })
  | (Omit<Extract<GenerationRow, { media: "video" }>, "id" | "state" | "at"> & { state?: GenerationRowState; at?: string });

/** What may change on a row after it is written. Who asked, what was sent and
 *  the job's id never do. */
export type GenerationRowPatch = Partial<Pick<GenerationRow, "state" | "endedAt" | "path" | "note" | "billed" | "checkedAt" | "checks" | "arrived">> & {
  /** Fields to take off the row (a note that no longer holds). */
  clear?: Array<"note" | "arrived" | "path">;
  /** Hashes a later check worked out for a receipt that had none. */
  refHashes?: string[];
};

/** Who an ended row is tracked for again (`GenerationLog.reopen`). */
export interface GenerationRowReopen {
  /** The shot its result belongs to now. */
  shotId: string;
  /** The node its result lands on now (must fit the row's media). Absent:
   *  the row keeps no target and lands by the default routing. */
  target?: PendingImageTarget | PendingVideoTarget;
  /** A picture row: the surface it is asked from now. */
  surface?: PendingImageGen["surface"];
}

export interface GenerationLog {
  /** Every row of a production, oldest first (copies). Throws
   *  `GenerationLogUnreadableError`. */
  rows(productionId: string): GenerationRow[];
  get(productionId: string, rowId: string): GenerationRow | undefined;
  /** The row of a provider job id, if this production has one. */
  byJobId(productionId: string, jobId: string): GenerationRow | undefined;
  /** Add a row. A job id this production already has a row for gets that row
   *  back unchanged: one job, one row. */
  add(productionId: string, row: NewGenerationRow): GenerationRow;
  patch(productionId: string, rowId: string, patch: GenerationRowPatch): GenerationRow | undefined;
  /** Track an ended row again (`stopped` or `failed`) for a new asker: back
   *  to `rendering`, with the shot and the node its result lands on replaced
   *  and what its ending left (`endedAt`, `note`, `path`, `arrived`) taken
   *  off. The job's id, model, prompt and billed settings stay, and so does
   *  `billed`. This is the one case in which "who asked" changes: the user
   *  adds a job found in the provider's list that this log had given up on
   *  ("Find lost generations"). Undefined, and nothing changed, when the row
   *  is gone, still rendering, or landed. */
  reopen(productionId: string, rowId: string, to: GenerationRowReopen): GenerationRow | undefined;
  /** Productions that have a file here (for the collector after a restart). */
  productionIds(): string[];
  /** Told after every change, with the production's rows. */
  subscribe(listener: (productionId: string, rows: GenerationRow[]) => void): () => void;
}

export interface GenerationLogDeps {
  dir: string;
  now?: () => string;
  newId?: () => string;
  /** Told when a write failed (the change is kept in memory). */
  onWriteError?: (file: string, error: unknown) => void;
}

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

export function createGenerationLog(deps: GenerationLogDeps): GenerationLog {
  const now = deps.now ?? (() => new Date().toISOString());
  const newId = deps.newId ?? (() => randomUUID());
  const cache = new Map<string, GenerationRow[]>();
  const listeners = new Set<(productionId: string, rows: GenerationRow[]) => void>();

  const fileFor = (productionId: string): string =>
    path.join(deps.dir, `${SAFE_ID.test(productionId) ? productionId : encodeURIComponent(productionId)}.json`);

  const load = (productionId: string): GenerationRow[] => {
    const cached = cache.get(productionId);
    if (cached) return cached;
    const file = fileFor(productionId);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw new GenerationLogUnreadableError(file, e);
      const empty: GenerationRow[] = [];
      cache.set(productionId, empty);
      return empty;
    }
    let rows: unknown;
    try {
      rows = (JSON.parse(text) as { rows?: unknown }).rows;
    } catch (e) {
      throw new GenerationLogUnreadableError(file, e);
    }
    if (!Array.isArray(rows)) throw new GenerationLogUnreadableError(file, "it holds no list of rows");
    const valid = (rows as GenerationRow[]).filter(
      (r) => r && typeof r.id === "string" && typeof r.shotId === "string" && (r.media === "image" || r.media === "video") &&
        typeof r.state === "string" && r.receipt && typeof r.receipt === "object"
    );
    cache.set(productionId, valid);
    return valid;
  };

  const write = (productionId: string): void => {
    const file = fileFor(productionId);
    try {
      fs.mkdirSync(deps.dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, rows: cache.get(productionId) ?? [] }), "utf8");
      fs.renameSync(tmp, file);
    } catch (e) {
      // The rows stay in memory and go out with the next change.
      deps.onWriteError?.(file, e);
    }
  };

  const copy = (row: GenerationRow): GenerationRow => structuredClone(row);

  const changed = (productionId: string): void => {
    const rows = cache.get(productionId) ?? [];
    const ended = rows.filter((r) => r.state !== "rendering");
    if (ended.length > ENDED_ROW_CAP) {
      const drop = new Set(
        [...ended]
          .sort((a, b) => (a.endedAt ?? a.at).localeCompare(b.endedAt ?? b.at))
          .slice(0, ended.length - ENDED_ROW_CAP)
          .map((r) => r.id)
      );
      cache.set(productionId, rows.filter((r) => !drop.has(r.id)));
    }
    write(productionId);
    const out = (cache.get(productionId) ?? []).map(copy);
    for (const l of listeners) {
      try { l(productionId, out); } catch { /* a listener must not break the log */ }
    }
  };

  return {
    rows(productionId) {
      return load(productionId).map(copy);
    },
    get(productionId, rowId) {
      const row = load(productionId).find((r) => r.id === rowId);
      return row ? copy(row) : undefined;
    },
    byJobId(productionId, jobId) {
      if (!jobId) return undefined;
      const row = load(productionId).find((r) => r.receipt.historyId === jobId);
      return row ? copy(row) : undefined;
    },
    add(productionId, input) {
      const rows = load(productionId);
      const jobId = input.receipt.historyId;
      const existing = jobId ? rows.find((r) => r.receipt.historyId === jobId) : undefined;
      if (existing) return copy(existing);
      const row = {
        ...structuredClone(input),
        id: newId(),
        state: input.state ?? "rendering",
        at: input.at ?? now(),
      } as GenerationRow;
      if (row.state !== "rendering" && !row.endedAt) row.endedAt = now();
      rows.push(row);
      changed(productionId);
      return copy(row);
    },
    patch(productionId, rowId, patch) {
      const row = load(productionId).find((r) => r.id === rowId);
      if (!row) return undefined;
      const { clear, refHashes, ...fields } = patch;
      Object.assign(row, structuredClone(fields));
      for (const key of clear ?? []) delete row[key];
      if (refHashes?.length) row.receipt.refHashes = [...refHashes];
      if (row.state !== "rendering" && !row.endedAt) row.endedAt = now();
      changed(productionId);
      return copy(row);
    },
    reopen(productionId, rowId, to) {
      const row = load(productionId).find((r) => r.id === rowId);
      if (!row || (row.state !== "stopped" && row.state !== "failed")) return undefined;
      row.state = "rendering";
      row.shotId = to.shotId;
      delete row.endedAt;
      delete row.note;
      delete row.path;
      delete row.arrived;
      const receipt = row.receipt as { target?: PendingImageTarget | PendingVideoTarget };
      if (to.target) receipt.target = structuredClone(to.target);
      else delete receipt.target;
      if (row.media === "image" && to.surface) row.receipt.surface = to.surface;
      changed(productionId);
      return copy(row);
    },
    productionIds() {
      let names: string[];
      try {
        names = fs.readdirSync(deps.dir);
      } catch {
        names = [];
      }
      const ids = new Set(cache.keys());
      for (const name of names) {
        if (name.endsWith(".json")) ids.add(decodeURIComponent(name.slice(0, -".json".length)));
      }
      return [...ids];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
