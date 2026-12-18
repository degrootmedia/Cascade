/**
 * Image Suite's jobs, from the moment one is sent until its picture is in History.
 *
 * History is the suite's session document (`suite.ts`), and this module is the only thing that puts a job's entry in
 * it, whichever page asked and whether or not that page, or Cascade, is still open when the job ends:
 * - `run` is one job's own life. The provider's receipt is saved as a `pending` entry the moment the provider accepts
 *   (and its id goes on the queue's job, `onAccepted`), so from then on the picture can be fetched without sending
 *   or paying again. The job then ends in one of three ways, each of which is an entry: its picture (the file is
 *   written and the entry names it), still rendering (its wait ran out or the picture would not download: the
 *   receipt stays), or failed (the entry stays in History with the reason: Try again, Delete).
 * - `recheck` asks the provider about one `pending` entry and lands its picture. "Fetch result", "Fetch generations",
 *   the restart resume and the collector all go through it, so there is one landing and one bill. An entry whose own
 *   job is still inside its provider call is left to that call: fetched a second time it would be saved twice and
 *   billed twice.
 * - `startCollector` asks about `pending` entries without a click, in every production, from the moment Cascade
 *   starts. (Before 2026-12-17 a picture whose wait ran out stayed "still rendering" until someone pressed Fetch.)
 *
 * Nothing here sends a job a provider already holds: `run` answers a request whose entry is in History or still
 * rendering with that entry, which is what makes a replayed request (the queue's Retry, a second click) safe. A job
 * is called failed only on the provider's word, or when it was never accepted: a picture that was made but could not
 * be saved here keeps its receipt (and is not billed again when it is fetched), and a receipt that could not be
 * written is made again from the provider's id on the queue's job (`entryOfJob`).
 */
import * as fs from "node:fs";
import type { GenParams, JobRecord, PendingImageGen, Production, ProductionEvent, ReceiptSink, SuiteEntry, SuiteGenerateRequest } from "../shared/ipc.js";
import { generationProviderName, imageAspectRatio, newSuiteEntryId, sanitizeGenParams, suiteEntryState, suiteSourceParentId, SUITE_ENTRY_ID } from "../shared/ipc.js";
import { refTagNames } from "../shared/prompt-grammar.js";
import { suggestSuiteRefName } from "../shared/ref-names.js";
import { COLLECT_FOR_MS, collectEveryMs } from "./generations.js";
import { assetPath } from "./pipeline.js";
import { GenerationFailedError } from "./providers/job-outcome.js";
import { assertSuiteSessionWritable, imageExtFor, loadSuiteSession, suiteDirRel, suiteProductionIds, uniqueSuiteRel, unlinkSuiteFile, upsertSuiteEntry } from "./suite.js";

/** A job's entry while it has no picture: who asked, for what, with which settings. */
export type SuiteEntryBase = Omit<SuiteEntry, "outputPath" | "pending" | "error">;

export interface SuiteJob {
  productionId: string;
  entry: SuiteEntryBase;
  /** Send the job and wait for its picture. `onReceipt` is the provider's receipt sink (`ReceiptSink`). Resolves to
   *  the picture and the name its file is given. Anything it throws before the provider accepts is a failed job. */
  make(onReceipt: ReceiptSink<PendingImageGen>): Promise<{ buf: Buffer; name: string }>;
}

export interface SuiteGenerationsDeps {
  loadProduction(productionId: string): Production | null;
  /** The provider that made a job (by its model id). */
  provider(model: string | undefined): { recheckPendingImage(rec: PendingImageGen): Promise<Buffer | null> };
  /** The provider accepted a job: its id goes on the queue job that is running (called inside the provider's
   *  callback, so in that job's context). */
  onAccepted?(jobId: string, model: string): void;
  /** Put a fetched picture's cost in Expenses (its own job never reached its recorder). Its failure never undoes a
   *  landing. */
  bill(productionId: string, entry: SuiteEntry, receipt: PendingImageGen): Promise<void>;
  /** A job's picture is in History (`jobId`: the provider's id of it, when known). */
  onLanded?(productionId: string, entry: SuiteEntry, jobId?: string): void;
  emit(productionId: string, text: string, level?: ProductionEvent["level"]): void;
  /** Main's log: what could not be saved, with the reason. */
  log?(line: string): void;
  now?(): number;
}

export interface SuiteGenerations {
  /** One job, start to end. Resolves to its entry: with its picture, or still `pending` (its wait ran out, or its
   *  picture could not be saved here yet). A request whose picture is in History, or whose job the provider still
   *  has, is not sent: it resolves to that entry. Rejects when the job failed (the failed entry is in History by
   *  then), or is being made right now. */
  run(job: SuiteJob): Promise<SuiteEntry>;
  /** Why a request with this entry id would not be sent, or null: its picture is in History, the provider still has
   *  its job, or it is being made right now. For saying so before a job is queued (the queue's Retry). */
  refusal(productionId: string, entryId: string): string | null;
  /**
   * The History entry of a queue job of Image Suite, or null (not one of the suite's, or a job the provider never
   * accepted that has no entry). For a job the provider accepted (it carries the provider's id) whose entry is not
   * in History (its receipt could not be written), the entry is made again from what the job kept: its request and
   * that id. Its picture is then fetched like any other instead of the job being sent, and paid for, a second
   * time. (An entry the user deleted takes its queue rows with it, so a job found without one never had its receipt
   * saved.) Sends nothing. `hasStyle`: whether the production still has a Design style.
   */
  entryOfJob(job: SuiteQueueJob, hasStyle?: (styleId: string) => boolean): SuiteEntry | null;
  /** Ask the provider about one pending entry and land its picture. Resolves to the entry as it is afterwards:
   *  landed, still pending, or failed (the provider said so). Rejects when the check itself went wrong (the receipt
   *  stays). */
  recheck(productionId: string, entryId: string): Promise<SuiteEntry>;
  /** An entry's own job is still inside its provider call. */
  isWaiting(productionId: string, entryId: string): boolean;
  /** The entry as it is now is not in History yet (History's file could not be written); it is held in memory. */
  isUnsaved(productionId: string, entryId: string): boolean;
  /** The user deleted an entry: nothing held for it is written back. Returns what was held (its file is the
   *  caller's to remove). */
  forget(productionId: string, entryId: string): SuiteEntry | undefined;
  /** One pass over every production's pending entries (what the timer runs). */
  collect(): Promise<void>;
  /** Start asking about pending entries without a click. Returns its stop. */
  startCollector(opts?: { everyMs?: number }): () => void;
}

export const SUITE_ALREADY_MADE = "This picture is already in History. Nothing was sent.";
export const SUITE_STILL_RENDERING = "The provider accepted this job and is still rendering it. It comes into History by itself; nothing was sent again, to avoid paying twice.";
export const SUITE_BEING_MADE = "This picture is being made right now. Nothing was sent again.";

/** The provider accepted a job and its receipt could not be written to History. The job ends with this error (it
 *  is not a failure of the job: its picture is fetched later), so that its queue row keeps the provider's id. */
export class SuiteReceiptUnsavedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SuiteReceiptUnsavedError";
  }
}

/** An error's own words (no "Error: " in front). */
const errorWords = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^(?:[A-Za-z]*Error:\s*)+/, "");

/** What this module reads of a queue job (the job ledger's `JobRecord`). */
export type SuiteQueueJob = Pick<JobRecord, "productionId" | "channel" | "settings" | "taskId" | "model" | "startedAt">;

/** The request a queue job of Image Suite was started with (the queue keeps a job's IPC arguments). */
function suiteJobRequest(job: Pick<JobRecord, "channel" | "settings">): SuiteGenerateRequest | undefined {
  if (job.channel !== "suite:generate" || !Array.isArray(job.settings)) return undefined;
  const first = job.settings[0] as unknown;
  return first && typeof first === "object" ? (first as SuiteGenerateRequest) : undefined;
}

/** The History entry a queue job of Image Suite is for: the id its request carries. */
export function suiteJobEntryId(job: Pick<JobRecord, "channel" | "settings">): string | undefined {
  const id = (suiteJobRequest(job) as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && id ? id : undefined;
}

/** The entry id a request names when it is one a page may choose, else a fresh one. */
export function suiteRequestEntryId(req: Pick<SuiteGenerateRequest, "id"> | null | undefined): string {
  return typeof req?.id === "string" && SUITE_ENTRY_ID.test(req.id) ? req.id : newSuiteEntryId();
}

/**
 * A request's entry before it has a picture, made only from what the request says (nothing here can fail), so a job
 * that goes wrong at any later point still has an entry to be shown as. `entries`: History as it is, for the image
 * an Edit or Upscale is made from. `hasStyle`: whether the production still has that Design style.
 */
export function suiteEntryBase(
  req: SuiteGenerateRequest | null | undefined,
  opts: { id: string; createdAt: string; entries: readonly SuiteEntry[]; hasStyle?: (styleId: string) => boolean }
): SuiteEntryBase {
  const kind: SuiteEntry["kind"] = req?.kind === "edit" ? "edit" : req?.kind === "upscale" ? "upscale" : "generate";
  const text = typeof req?.prompt === "string" ? req.prompt.trim() : "";
  const resolution = typeof req?.resolution === "string" && req.resolution.trim() ? req.resolution.trim() : "1k";
  const aspectRatio = imageAspectRatio(req?.aspectRatio) ?? "16:9";
  const sourced = kind !== "generate";
  const sourceRefId = sourced && typeof req?.sourceRefId === "string" && req.sourceRefId ? req.sourceRefId : undefined;
  const sourcePath = sourced && !sourceRefId && typeof req?.sourcePath === "string" && req.sourcePath ? req.sourcePath : undefined;
  const styleId = kind === "generate" && typeof req?.styleId === "string" && req.styleId && (opts.hasStyle?.(req.styleId) ?? true) ? req.styleId : undefined;
  const params = sanitizeGenParams(req?.params);
  return {
    id: opts.id,
    // The suite image this one is made from (an Edit's or Upscale's source), never what happened to be selected.
    parentId: suiteSourceParentId({ id: opts.id, kind, ...(sourcePath ? { sourcePath } : {}) }, [...opts.entries]),
    kind,
    createdAt: opts.createdAt,
    model: typeof req?.model === "string" ? req.model : "",
    resolution,
    ...(aspectRatio !== "16:9" ? { aspectRatio } : {}),
    prompt: text,
    promptRefs: refTagNames(text),
    ...(sourceRefId ? { sourceRefId } : {}),
    ...(sourcePath ? { sourcePath } : {}),
    refIds: Array.isArray(req?.refIds) ? req.refIds.filter((r): r is string => typeof r === "string") : [],
    ...(styleId ? { styleId } : {}),
    ...(params ? { params: params as GenParams } : {}),
    ...(typeof req?.quotedCredits === "number" && Number.isFinite(req.quotedCredits) ? { quotedCredits: req.quotedCredits } : {}),
  };
}

/** Whether the collector should ask about a receipt now: as often as for any late result (`collectEveryMs`), for
 *  as long (`COLLECT_FOR_MS`). After that the entry stays and Fetch still works. */
export function suiteCollectDue(receipt: PendingImageGen, lastCheckedMs: number | undefined, nowMs: number): boolean {
  const sent = Date.parse(receipt.at);
  const age = Number.isFinite(sent) ? nowMs - sent : 0;
  if (age > COLLECT_FOR_MS) return false;
  if (lastCheckedMs === undefined) return true;
  return nowMs - lastCheckedMs >= collectEveryMs(age);
}

export function createSuiteGenerations(deps: SuiteGenerationsDeps): SuiteGenerations {
  const now = deps.now ?? (() => Date.now());
  const key = (productionId: string, entryId: string): string => `${productionId}\n${entryId}`;
  /** Entries whose own job is still inside its provider call. */
  const waiting = new Set<string>();
  const inFlight = new Map<string, Promise<SuiteEntry>>();
  /** When each pending entry was last asked about (this run of Cascade: after a restart every one is due). */
  const checked = new Map<string, number>();

  /**
   * Entries as they are, where History's file could not be written with them (the disk is full, the file is locked
   * or cannot be read): a receipt the provider gave, a picture whose file is saved, a failure. Until History can be
   * written (tried at every ask) the entry here is the entry: its receipt is still fetched, its picture counts as
   * made, and nothing is sent a second time. In memory only. Across a restart the queue's job is the receipt's
   * second copy (`entryOfJob`); a picture landed by its own job whose History never took it is fetched once more
   * after a restart (a second file and cost entry, no second charge at the provider), and the log says so.
   */
  const unsaved = new Map<string, { productionId: string; entry: SuiteEntry }>();
  const flushUnsaved = (): void => {
    for (const [k, u] of unsaved) {
      try {
        upsertSuiteEntry(u.productionId, u.entry);
        unsaved.delete(k);
      } catch {
        /* still not writable: tried again at the next ask */
      }
    }
  };

  const find = (productionId: string, entryId: string): SuiteEntry | undefined =>
    unsaved.get(key(productionId, entryId))?.entry ?? loadSuiteSession(productionId).entries.find((e) => e.id === entryId);

  /** A production's entries as they are: History's, with the ones it could not be written with in their place. */
  const entriesOf = (productionId: string): SuiteEntry[] => {
    const held = [...unsaved.values()].filter((u) => u.productionId === productionId).map((u) => u.entry);
    if (!held.length) return loadSuiteSession(productionId).entries;
    const ids = new Set(held.map((e) => e.id));
    return [...loadSuiteSession(productionId).entries.filter((e) => !ids.has(e.id)), ...held];
  };

  /** Save an entry; a failure is logged and told, and is the caller's to act on. */
  const save = (productionId: string, entry: SuiteEntry, what: string): void => {
    try {
      upsertSuiteEntry(productionId, entry);
      unsaved.delete(key(productionId, entry.id)); // History has it as it is now
    } catch (e) {
      deps.log?.(`image suite: could not save ${what} of ${entry.id} (${productionId}): ${errorWords(e)}`);
      throw e;
    }
  };

  /** Save an entry, or keep it here until History can be written. Returns why it could not be saved, or null. */
  const saveOrHold = (productionId: string, entry: SuiteEntry, what: string): string | null => {
    try {
      save(productionId, entry, what);
      return null;
    } catch (e) {
      unsaved.set(key(productionId, entry.id), { productionId, entry });
      return errorWords(e);
    }
  };

  /** Write a picture into the production's suite folder; its production-relative path. */
  const writePicture = (productionId: string, buf: Buffer, name: string): string => {
    const p = deps.loadProduction(productionId);
    if (!p) throw new Error("Production not found.");
    const dir = suiteDirRel(p.assets.outDir);
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    const rel = uniqueSuiteRel(dir, name, imageExtFor(buf), (r) => fs.existsSync(assetPath(p, r)));
    fs.writeFileSync(assetPath(p, rel), buf);
    return rel;
  };

  const verb = (entry: Pick<SuiteEntry, "kind">): string => (entry.kind === "edit" ? "edit" : entry.kind === "upscale" ? "upscale" : "generation");

  async function recheckOnce(productionId: string, entryId: string): Promise<SuiteEntry> {
    const p = deps.loadProduction(productionId);
    if (!p) throw new Error("Production not found.");
    flushUnsaved();
    const entry = find(productionId, entryId);
    if (!entry) throw new Error("That suite entry wasn't found.");
    if (!entry.pending) return entry;
    // Its own job is still waiting for it and will land it: a second fetch of the same result would land it twice.
    if (waiting.has(key(productionId, entryId))) return entry;
    const receipt = entry.pending;
    checked.set(key(productionId, entryId), now());
    let got: Buffer | null;
    try {
      got = await deps.provider(receipt.model || entry.model || undefined).recheckPendingImage(receipt);
    } catch (e) {
      // Only a job the provider reports FAILED/CANCELLED is dead. Any other error (network, the CLI, a download that
      // failed) keeps the receipt: the entry stays pending and the error reaches whoever asked.
      if (!(e instanceof GenerationFailedError)) throw e;
      // Deleted while the provider was asked: the user does not want it, failed or not.
      const still = find(productionId, entryId);
      if (!still) return entry;
      if (!still.pending) return still;
      const { pending: _spent, paid: _paid, ...rest } = still;
      const dead: SuiteEntry = { ...rest, error: e.message };
      saveOrHold(productionId, dead, "the failure");
      deps.emit(productionId, `Image Suite ${verb(entry)}: ${e.message}`, "error");
      return dead;
    }
    if (!got) return entry; // still rendering (or still unfetchable): asked again later
    // What happened to the entry while the provider was asked: deleted (the user does not want it), or landed.
    const current = find(productionId, entryId);
    if (!current) return entry;
    if (!current.pending) return current;
    const rel = writePicture(productionId, got, suggestSuiteRefName(entry.prompt) || "Suite");
    const { pending: _landed, error: _waitNote, paid: alreadyPaid, ...rest } = current;
    const done: SuiteEntry = { ...rest, outputPath: rel };
    try {
      save(productionId, done, `the fetched picture (${rel})`);
    } catch (e) {
      // History cannot be written: the receipt stays as it is (fetching costs nothing and can be done again) and
      // the file just written goes, so that no fetch after this one, or after a restart, makes a second file or
      // records the cost a second time.
      unlinkSuiteFile(p.meta.folder, rel);
      throw new Error(`The picture is ready, but Image Suite's history could not be written (${errorWords(e)}). It stays with the provider and is fetched again when the history can be written.`);
    }
    checked.delete(key(productionId, entryId));
    // The job's own call never reached its recorder (its wait ran out), so the fetch is billed, once: the entry no
    // longer holds a receipt, so no later fetch can bill it again. (`paid`: its own call did record it.)
    try {
      if (!alreadyPaid) await deps.bill(productionId, done, receipt);
    } catch {
      /* the picture is in; its cost entry is best-effort */
    }
    try {
      deps.onLanded?.(productionId, done, receipt.historyId);
    } catch {
      /* a listener must not undo a landing */
    }
    deps.emit(productionId, `Image Suite ${verb(entry)}: the picture that was still rendering is in → ${rel}.`, "done");
    return done;
  }

  const service: SuiteGenerations = {
    async run(job) {
      const { productionId } = job;
      const id = job.entry.id;
      const k = key(productionId, id);
      // Asked before anything is sent: a History that cannot be kept could never hold this job's receipt.
      assertSuiteSessionWritable(productionId);
      if (waiting.has(k)) throw new Error(SUITE_BEING_MADE);
      // The same request a second time (the queue's Retry and Try again both pressed, a click repeated before the
      // first was shown as queued): its picture is in History, or the provider has its job. Nothing is sent; the
      // entry is the answer, so the second job ends like the first instead of staying on the queue as a failure.
      flushUnsaved();
      const existing = find(productionId, id);
      if (existing && suiteEntryState(existing) !== "failed") return existing;
      waiting.add(k);
      const base: SuiteEntry = { ...job.entry, outputPath: "" };
      /** The provider's receipt, from the moment it accepted the job. Its own call hands it back (null) when it has
       *  the picture or the provider called the job failed; `accepted` stays, for when the picture then cannot be
       *  saved here. */
      let accepted: PendingImageGen | null = null;
      /** The receipt while the provider's call still counts on a later fetch (its wait ran out, no download yet). */
      let live: PendingImageGen | null = null;
      /** The provider itself called the job failed or cancelled: nothing is left to fetch. */
      let dead = false;
      const onReceipt: ReceiptSink<PendingImageGen> = (rec, outcome) => {
        live = rec;
        if (!rec) {
          if (outcome?.failed) dead = true;
          return;
        }
        accepted = rec;
        if (rec.historyId) {
          try {
            deps.onAccepted?.(rec.historyId, rec.model);
          } catch {
            /* the queue's own record; the receipt below is what fetches the picture */
          }
        }
        // Never thrown from here: the provider's call would end with the job accepted and unrecorded. A receipt
        // History cannot take is held (`unsaved`) and the queue's job holds the provider's id.
        saveOrHold(productionId, { ...base, pending: rec }, "the receipt");
      };
      /** The provider has (or had) the job and its picture is not saved here: keep the receipt, so the picture is
       *  fetched instead of the job being sent, and paid for, again. When not even the receipt can be written, the
       *  job ends as an error that says so: its queue row then stays (failed, with the provider's id) as the
       *  receipt's copy on disk, where a job that ended well would be forgotten at the next start. */
      const keep = (receipt: PendingImageGen, note: string, paid: boolean): SuiteEntry => {
        const entry: SuiteEntry = { ...base, pending: receipt, error: note, ...(paid ? { paid: true as const } : {}) };
        const unwritten = saveOrHold(productionId, entry, "the receipt");
        if (unwritten) {
          throw new SuiteReceiptUnsavedError(
            `The provider accepted this job, but Image Suite's history could not be written (${unwritten}). Nothing is sent again: its picture is fetched once the history can be written. ${note}`.trim()
          );
        }
        return entry;
      };
      try {
        let made: { buf: Buffer; name: string };
        try {
          made = await job.make(onReceipt);
        } catch (e) {
          const message = errorWords(e);
          const receipt = (live ?? accepted) as PendingImageGen | null;
          // Failed for good only on the provider's own word, or when it never accepted the job. Anything else after
          // it accepted (its wait ran out, the picture would not download, the call broke off) leaves a job that
          // may finish: the receipt is how its picture is fetched, so this is not a failure.
          if (receipt && !dead && !(e instanceof GenerationFailedError)) {
            const entry = keep(receipt, message, false);
            deps.emit(productionId, `Image Suite ${verb(entry)}: still rendering at ${generationProviderName(receipt.model || entry.model)} after the wait. It comes into History by itself when it is ready.`, "info");
            return entry;
          }
          // It stays in History, with why (Try again, Delete). The error still reaches whoever asked.
          saveOrHold(productionId, { ...base, error: message || "The generation failed." }, "the failure");
          throw e;
        }
        let rel: string;
        try {
          rel = writePicture(productionId, made.buf, made.name);
        } catch (e) {
          // The picture is made and paid for (the provider's call recorded its cost), and only saving it failed (the
          // production's folder is away, the disk is full). With a receipt it is fetched again when the folder is
          // back, at no cost; called failed here, Try again would have paid for it a second time.
          const receipt = accepted as PendingImageGen | null;
          const why = `The image was made, but could not be saved (${errorWords(e)}).`;
          if (!receipt) {
            saveOrHold(productionId, { ...base, error: why }, "the failure");
            throw new Error(why);
          }
          const entry = keep(receipt, `${why} Cascade fetches it again when it can; it is not paid for twice.`, true);
          deps.emit(productionId, `Image Suite ${verb(entry)}: ${entry.error}`, "error");
          return entry;
        }
        const entry: SuiteEntry = { ...base, outputPath: rel };
        // The file is written. When History cannot take the entry it is held and written at the next ask; until
        // then it counts as made.
        const unwritten = saveOrHold(productionId, entry, `the picture (${rel})`);
        if (unwritten) {
          deps.emit(productionId, `Image Suite: the picture is saved as ${rel}, but History could not be written (${unwritten}). Cascade will try again; the file is in the production's folder.`, "error");
        }
        deps.emit(productionId, `Suite ${verb(entry)} → ${rel}.`, "done");
        try {
          deps.onLanded?.(productionId, entry);
        } catch {
          /* a listener must not undo a landing */
        }
        return entry;
      } finally {
        waiting.delete(k);
      }
    },

    refusal(productionId, entryId) {
      const k = key(productionId, entryId);
      if (waiting.has(k)) return SUITE_BEING_MADE;
      const existing = find(productionId, entryId);
      if (!existing) return null;
      const state = suiteEntryState(existing);
      return state === "done" ? SUITE_ALREADY_MADE : state === "rendering" ? SUITE_STILL_RENDERING : null;
    },

    entryOfJob(job, hasStyle) {
      if (job.channel !== "suite:generate") return null;
      const { productionId } = job;
      const id = suiteJobEntryId(job);
      const entries = entriesOf(productionId);
      const found = entries.find((e) => (job.taskId && e.pending?.historyId === job.taskId) || (id && e.id === id));
      // A failure older than this job is not this job's: the entry failed, was tried again, the provider accepted
      // the new try (this job carries its id), and the receipt never reached History. Taken for the job's outcome,
      // the entry would offer Try again for a job the provider has.
      const stale = !!found && !!job.taskId && suiteEntryState(found) === "failed" && Date.parse(found.createdAt) < Date.parse(job.startedAt);
      if (found && !stale) return found;
      if (!job.taskId) return null;
      // Accepted by the provider, and no entry of its own: its receipt was never written. Made again from the job's
      // own record.
      const req = suiteJobRequest(job);
      const base = suiteEntryBase(req, { id: found?.id ?? suiteRequestEntryId(req), createdAt: job.startedAt, entries, ...(hasStyle ? { hasStyle } : {}) });
      const restored: SuiteEntry = {
        ...base,
        outputPath: "",
        pending: {
          historyId: job.taskId,
          prompt: base.prompt,
          model: job.model || base.model,
          resolution: base.resolution,
          ...(base.aspectRatio ? { aspectRatio: base.aspectRatio } : {}),
          ...(base.params ? { params: { ...base.params } } : {}),
          at: job.startedAt,
        },
      };
      save(productionId, restored, "the receipt (from the queue's job)");
      return restored;
    },

    recheck(productionId, entryId) {
      const k = key(productionId, entryId);
      const running = inFlight.get(k);
      if (running) return running;
      const run = recheckOnce(productionId, entryId).finally(() => {
        inFlight.delete(k);
      });
      inFlight.set(k, run);
      return run;
    },

    isWaiting(productionId, entryId) {
      return waiting.has(key(productionId, entryId));
    },

    isUnsaved(productionId, entryId) {
      return unsaved.has(key(productionId, entryId));
    },

    forget(productionId, entryId) {
      const k = key(productionId, entryId);
      const held = unsaved.get(k)?.entry;
      unsaved.delete(k);
      checked.delete(k);
      return held;
    },

    async collect() {
      flushUnsaved();
      // One check at a time per provider; providers side by side.
      const byProvider = new Map<string, Array<{ productionId: string; entry: SuiteEntry }>>();
      const live = new Set<string>();
      for (const productionId of new Set([...suiteProductionIds(), ...[...unsaved.values()].map((u) => u.productionId)])) {
        for (const entry of entriesOf(productionId)) {
          if (!entry.pending) continue;
          const k = key(productionId, entry.id);
          live.add(k);
          if (waiting.has(k) || !suiteCollectDue(entry.pending, checked.get(k), now())) continue;
          const provider = generationProviderName(entry.pending.model || entry.model);
          byProvider.set(provider, [...(byProvider.get(provider) ?? []), { productionId, entry }]);
        }
      }
      for (const k of checked.keys()) if (!live.has(k)) checked.delete(k);
      await Promise.all(
        [...byProvider.values()].map(async (list) => {
          list.sort((a, b) => (a.entry.pending?.at ?? "").localeCompare(b.entry.pending?.at ?? ""));
          for (const { productionId, entry } of list) {
            // Asked now, whatever comes of it: a production that is away, or a check that fails, waits its turn.
            checked.set(key(productionId, entry.id), now());
            try {
              await service.recheck(productionId, entry.id);
            } catch {
              // The next pass asks again; a click on Fetch shows what went wrong.
            }
          }
        })
      );
    },

    startCollector(opts = {}) {
      let busy = false;
      const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void service.collect().finally(() => {
          busy = false;
        });
      }, opts.everyMs ?? 10 * 1000);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
  return service;
}
