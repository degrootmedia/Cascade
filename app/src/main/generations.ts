/**
 * Generations that outlive their wait.
 *
 * Every job a provider accepts gets a row in the generation log
 * (`generation-log.ts`) the moment the provider returns its id. This module is
 * the only writer of those rows and the only way a row's result reaches the
 * production:
 * - `imageSink` / `videoSink` make one job's receipt sink (what the provider
 *   calls at submit and when the job is spent);
 * - `check` asks the provider about one row and lands the result on the node
 *   that asked. The Fetch buttons, "Fetch generations", the restart resume and
 *   the collector all go through it, so there is one landing and one bill;
 * - `startCollector` asks about rows still rendering without a click.
 *
 * Landing is a short write on the production's own queue, on the freshest
 * document: load, record the take, save. It does not wait for jobs that are
 * still running on that shot, which is the point (a second job's wait must not
 * block fetching the first one's result). The commit of such a running job
 * keeps the landed take (`mergeJobTakes`).
 */
import * as fs from "node:fs";
import type {
  GenerationRow,
  GenerationSnapshot,
  GraphGenItem,
  JobReceipts,
  PendingImageGen,
  PendingVideoGen,
  PendingVideoTarget,
  Production,
  ProductionEvent,
  ProductionShot,
  ReceiptSink,
  TakeDraft,
} from "../shared/ipc.js";
import { CAMERA_GRID_COLS, CAMERA_GRID_ROWS, generationProviderName, generationRowNode, normalizeCameraGridData } from "../shared/ipc.js";
import { videoNodesFor } from "../shared/graph/materialize.js";
import type { GenerationLog } from "./generation-log.js";
import { GenerationFailedError } from "./providers/job-outcome.js";
import {
  assetPath,
  findTakeByJob,
  getEditNode,
  landPendingImage,
  landPendingVideo,
  mediaFiles,
  restoreTakeFile,
  takeAtPath,
  undoTrashDir,
  writeBoardFrame,
  writeShotVideo,
  type PendingImageTag,
} from "./pipeline.js";

/** What a check needs of a provider (every media provider has these). */
export interface GenerationRecheck {
  recheckPendingImage(rec: PendingImageGen): Promise<Buffer | null>;
  recheckPendingVideo(rec: PendingVideoGen): Promise<{ buf: Buffer; ext: string; draft?: TakeDraft; finalizesDraft?: string } | null>;
}

export interface GenerationServiceDeps {
  log: GenerationLog;
  loadProduction(productionId: string): Production | null;
  /** The production's queue for short writes (load, change, save; one at a time). */
  enqueueProduction<T>(productionId: string, fn: () => Promise<T>): Promise<T>;
  /** Save a production and tell every window. */
  saveJobResult(p: Production): void;
  /** The provider that made a row's job (by its model id). */
  provider(model: string): GenerationRecheck;
  /** The provider accepted a job: put its id on the queue job that is running
   *  (called inside the provider's callback, so in that job's context). */
  onAccepted?(jobId: string, model: string): void;
  /** Put a fetched result's cost in Expenses. Called once per row, after the
   *  row is marked billed. Its failure never undoes a landing. */
  bill(productionId: string, row: GenerationRow): Promise<void>;
  /** Hashes of what a shot's frame job uploads, for a receipt that kept none
   *  (so a fetch can tell an echoed input from the result). */
  imageRefHashes?(p: Production, shot: ProductionShot): string[];
  /** A row's result reached the production by a fetch. */
  onLanded?(productionId: string, row: GenerationRow): void;
  /** A clip's measured picture size (written on drafts and on finals). */
  videoSize?(p: Production, rel: string): Promise<{ width: number; height: number } | undefined>;
  emit(productionId: string, text: string, level?: ProductionEvent["level"]): void;
  now?(): number;
}

/** What one check of a row found. */
export type CheckState = "landed" | "rendering" | "failed" | "stopped";

/** Counts of a sweep over several rows. */
export interface FetchTally {
  /** Results that reached the production. */
  recovered: number;
  /** Still rendering at the provider. */
  rendering: number;
  /** The provider said the job failed; nothing to fetch. */
  dead: number;
  /** The check itself went wrong (network, a download); the row stays. */
  errors: number;
  /** The first error met, for the caller to show. */
  firstError?: unknown;
}

export interface CheckOptions {
  /** No "checking" and "still rendering" lines (the collector asks often). */
  quiet?: boolean;
}

/** A job to track that was not sent through one of this service's sinks
 *  (`GenerationService.track`): the receipt names the provider's job
 *  (`historyId`), its model and prompt, and the node its result lands on. */
export type TrackedJob =
  | { media: "image"; shotId: string; receipt: PendingImageGen; origin?: GenerationRow["origin"] }
  | { media: "video"; shotId: string; receipt: PendingVideoGen; origin?: GenerationRow["origin"] };

/** How long the collector keeps asking about a row. The row stays after
 *  that, and Fetch still works. */
export const COLLECT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** The collector's pause between two checks of one row: often while a result
 *  is likely near, then every minute, then every five. */
export function collectEveryMs(ageMs: number): number {
  if (ageMs < 10 * 60 * 1000) return 20 * 1000;
  if (ageMs < 60 * 60 * 1000) return 60 * 1000;
  return 5 * 60 * 1000;
}

/** Whether the collector should ask about `row` now. */
export function collectDue(row: GenerationRow, nowMs: number): boolean {
  if (row.state !== "rendering") return false;
  const sent = Date.parse(row.at);
  const age = Number.isFinite(sent) ? nowMs - sent : 0;
  if (age > COLLECT_FOR_MS) return false;
  const last = row.checkedAt ? Date.parse(row.checkedAt) : NaN;
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= collectEveryMs(age);
}

const findShot = (p: Production, shotId: string): ProductionShot | undefined =>
  p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);

/** The takes of the node a row lands on (mirrors `landPendingImage` and
 *  `landPendingVideo`, fallbacks included). */
export function rowNodeTakes(p: Production, shot: ProductionShot, row: GenerationRow): GraphGenItem[] {
  if (row.media === "image") {
    const target = row.receipt.target;
    if (target?.kind === "editgen") {
      const node = getEditNode(shot, target.nodeId);
      if (node) return node.gens ?? [];
    }
    if (target?.kind === "upscale") return shot.graphUpscale?.gens ?? [];
    return shot.graphImageGens ?? [];
  }
  const target = row.receipt.target;
  if (target?.kind === "sequence") {
    const seq = (p.shotSequences ?? []).find((s) => s.id === target.sequenceId);
    if (seq) return (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === (target.nodeId || "vid0"))?.gens ?? [];
  }
  if (target?.kind === "tween") {
    const block = (shot.graphTweenBlocks ?? []).find((b) => b.id === target.blockId);
    if (block) return block.gens ?? [];
  }
  const nodeId = target?.kind === "editVideoNode" ? "ev0" : target?.kind === "videoNode" ? target.nodeId ?? "vid0" : "vid0";
  return (shot.graphVideoNodes ?? videoNodesFor(shot)).find((n) => n.id === nodeId)?.gens ?? [];
}

/**
 * Whether a fetched result becomes its node's selected take: only when
 * nothing newer was asked of that node since the job was sent. "Newer" is a
 * later job for the same node that the provider accepted (still rendering or
 * landed), or a take on the node asked for after this job was sent. Otherwise
 * the result joins the takes and the selection stays, because a take that
 * selects itself while the user works changes what the nodes wired after it
 * use.
 *
 * A take says when it was saved, not when it was asked for, and a late result
 * is saved long after it was sent. So a take made by a job the log knows is
 * judged by when that job was sent: an older job fetched a moment ago is not
 * "newer" than the job fetched next.
 */
export function nothingNewerAsked(p: Production, shot: ProductionShot, row: GenerationRow, rows: readonly GenerationRow[]): boolean {
  const node = generationRowNode(row, shot);
  const later = rows.some(
    (r) => r.id !== row.id && r.shotId === row.shotId && r.media === row.media && r.at > row.at &&
      (r.state === "rendering" || r.state === "landed") && generationRowNode(r, shot) === node
  );
  if (later) return false;
  if (row.media === "image" && row.receipt.target?.kind === "cameragrid") {
    const sheetAt = normalizeCameraGridData(shot.graphCameraGrid)?.sheetAt;
    return !(sheetAt && sheetAt > row.at);
  }
  const sentAt = new Map<string, string>();
  for (const r of rows) if (r.receipt.historyId) sentAt.set(r.receipt.historyId, r.at);
  return !rowNodeTakes(p, shot, row).some((g) => ((g.jobId && sentAt.get(g.jobId)) || g.at) > row.at);
}

export interface GenerationService {
  /** One image job's receipts. `tag` names the node that asks; `onDisk`
   *  stores what the receipt names beside it (a classic edit's new node).
   *  Throws before anything is sent when the log cannot be kept. */
  imageReceipts(productionId: string, shotId: string, tag?: PendingImageTag, onDisk?: (shot: ProductionShot) => void): JobReceipts<PendingImageGen>;
  /** One video job's receipts. `target` is where its clip belongs. */
  videoReceipts(productionId: string, shotId: string, target?: PendingVideoTarget): JobReceipts<PendingVideoGen>;
  /** Start tracking a job that was not sent through a sink here: one found
   *  in the provider's list of recent jobs ("Find lost generations"). One
   *  job, one row:
   *  - the log has no row of that job id: a `rendering` row is added, dated
   *    `receipt.at` (when the provider took the job);
   *  - its row was stopped or ended as failed: that row tracks again, for
   *    the new shot and the new target (its own receipt is kept: it holds
   *    what was really sent and billed);
   *  - its row is rendering or landed: that row comes back unchanged.
   *  `check` then lands it and bills it like any late result. Throws when
   *  the log cannot be read, and when the job's row is of the other media. */
  track(productionId: string, job: TrackedJob): GenerationRow;
  /** Ask the provider about one row and land its result. Resolves to the
   *  row's state; rejects when the provider says the job failed (the row is
   *  then `failed`) or the check went wrong (the row stays, with a note). */
  check(productionId: string, rowId: string, opts?: CheckOptions): Promise<CheckState>;
  /** `check` over several rows, oldest first, one at a time (so two late
   *  results of one node land in the order they were sent). Never rejects. */
  checkRows(productionId: string, rows: readonly GenerationRow[], opts?: CheckOptions): Promise<FetchTally>;
  /** The rows a fetch can act on: still rendering, and not waited for by
   *  their own job (optionally one shot, one media). Oldest first. */
  rendering(productionId: string, shotId?: string, media?: "image" | "video"): GenerationRow[];
  /** Download a take's file again from the provider that made it, for a take
   *  whose file is gone from disk (Refresh Storyboard Images). Works for a
   *  take that says which job made it (`jobId`) when the log has that job's
   *  row. Free: nothing is generated and nothing is billed; no take is added
   *  and no selection changes. Resolves to the take's new path, or null when
   *  the take names no job the log knows, the provider has no result, or the
   *  file is back meanwhile. Rejects when the provider could not be asked. */
  restoreTake(productionId: string, shotId: string, rel: string): Promise<string | null>;
  /** Stop tracking a row. It stays in the log; the provider may still finish
   *  the job. False when the row is not rendering. */
  stop(productionId: string, rowId: string): boolean;
  /** The user has seen that a take arrived without being selected: take the
   *  mark off the row. */
  acknowledge(productionId: string, rowId: string): void;
  snapshot(productionId: string): GenerationSnapshot;
  /** Told with a production's snapshot whenever its rows change, or a job's
   *  own wait for one of them starts or ends. */
  subscribe(listener: (snapshot: GenerationSnapshot) => void): () => void;
  /** Move the receipts older versions kept on the shot (`pendingImageGen`,
   *  `pendingVideoGen`) into the log. True when `p` was changed and must be
   *  saved. A receipt stays on the shot when the log cannot take it. */
  adoptShotReceipts(p: Production): boolean;
  /** Start asking about rendering rows without a click. Returns its stop. */
  startCollector(opts?: { everyMs?: number }): () => void;
  /** One pass of the collector (what the timer runs). */
  collect(): Promise<void>;
}

/** Rows a window is shown: everything still rendering, and what ended in the
 *  last day (a take that arrived, a failure). */
const SNAPSHOT_ENDED_MS = 24 * 60 * 60 * 1000;

export function createGenerationService(deps: GenerationServiceDeps): GenerationService {
  const now = deps.now ?? (() => Date.now());
  const iso = (): string => new Date(now()).toISOString();
  const inFlight = new Map<string, Promise<CheckState>>();
  /** Ids of rows whose own job is still inside its provider call. */
  const waiting = new Set<string>();
  const listeners = new Set<(snapshot: GenerationSnapshot) => void>();

  const snapshotOf = (productionId: string, rows: GenerationRow[]): GenerationSnapshot => {
    const since = now() - SNAPSHOT_ENDED_MS;
    const shown = rows.filter((r) => {
      if (r.state === "rendering") return true;
      const ended = Date.parse(r.endedAt ?? r.at);
      return Number.isFinite(ended) && ended >= since;
    });
    return { productionId, rows: shown, waiting: shown.filter((r) => r.state === "rendering" && waiting.has(r.id)).map((r) => r.id) };
  };
  const tell = (snapshot: GenerationSnapshot): void => {
    for (const l of listeners) {
      try { l(snapshot); } catch { /* a listener must not break a job */ }
    }
  };
  /** The set of waited rows changed (the rows did not): tell the windows. */
  const changed = (productionId: string): void => {
    try {
      tell(snapshotOf(productionId, deps.log.rows(productionId)));
    } catch { /* an unreadable log has no snapshot to send */ }
  };
  deps.log.subscribe((productionId, rows) => tell(snapshotOf(productionId, rows)));

  function makeReceipts<R extends PendingImageGen | PendingVideoGen>(
    media: "image" | "video",
    productionId: string,
    shotId: string,
    tag: (rec: R) => R,
    onDisk?: (shot: ProductionShot) => void
  ): JobReceipts<R> {
    // Read the log before anything is sent: a job whose row cannot be kept
    // could never be fetched, so it is refused while it is still free.
    deps.log.rows(productionId);
    let rowId: string | undefined;
    let jobId: string | undefined;
    let accepted = false;
    let calls = 0;
    const sink: ReceiptSink<R> = (rec, outcome) => {
      if (rec) {
        accepted = true;
        jobId = rec.historyId ?? jobId;
        if (rec.historyId) deps.onAccepted?.(rec.historyId, rec.model);
        if (rowId) return;
        const receipt = tag(rec);
        rowId = (media === "image"
          ? deps.log.add(productionId, { media: "image", shotId, receipt: receipt as PendingImageGen })
          : deps.log.add(productionId, { media: "video", shotId, receipt: receipt as PendingVideoGen })
        ).id;
        // The job's own call is waiting for this result: nothing else
        // fetches it until that call settles.
        if (calls > 0) {
          waiting.add(rowId);
          changed(productionId);
        }
        if (onDisk) {
          void deps.enqueueProduction(productionId, async () => {
            const fresh = deps.loadProduction(productionId);
            const shot = fresh && findShot(fresh, shotId);
            if (!fresh || !shot) return;
            onDisk(shot);
            deps.saveJobResult(fresh);
          }).catch(() => {});
        }
        return;
      }
      // The job is spent. Only this job's own row changes: another job on
      // the same shot keeps its row, whatever happens here.
      if (!rowId) return;
      deps.log.patch(
        productionId,
        rowId,
        outcome?.failed ? { state: "failed", note: outcome.failed } : { state: "landed", billed: true, clear: ["note"] }
      );
    };
    return {
      async run(call) {
        calls++;
        try {
          return await call(sink);
        } finally {
          calls--;
          if (calls === 0 && rowId && waiting.delete(rowId)) changed(productionId);
        }
      },
      jobId: () => jobId,
      submitted: () => accepted,
      rendering: () => !!rowId && deps.log.get(productionId, rowId)?.state === "rendering",
    };
  }

  /** Write a fetched camera-grid sheet as a fresh generation does (grids
   *  folder, registry, node state). With `select` off the sheet is kept as a
   *  file and the node keeps the newer sheet it shows. */
  function landCameraGrid(p: Production, shot: ProductionShot, buf: Buffer, pending: PendingImageGen, select: boolean): string {
    const dir = `${p.assets.referencesDir}/grids`;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    const rel = `${dir}/camera-grid-${shot.id}-${now().toString(36)}.png`;
    fs.writeFileSync(assetPath(p, rel), buf);
    mediaFiles.register(p, rel, "image", "generated");
    if (!select) return rel;
    const prevGrid = normalizeCameraGridData(shot.graphCameraGrid);
    shot.graphCameraGrid = {
      ...(prevGrid ?? { cols: CAMERA_GRID_COLS, rows: CAMERA_GRID_ROWS }),
      sheetPath: rel,
      sheetAt: iso(),
      gridSource: undefined,
      generation: { provider: prevGrid?.generation?.provider ?? "", model: pending.model, prompt: pending.prompt },
    };
    return rel;
  }

  async function checkOnce(productionId: string, rowId: string, opts: CheckOptions): Promise<CheckState> {
    let row = deps.log.get(productionId, rowId);
    if (!row) throw new Error("That generation is no longer in the list.");
    if (row.state !== "rendering") return row.state;
    // Its own job is still waiting for it and will land it: a second fetch
    // of the same result would land it twice.
    if (waiting.has(row.id)) return "rendering";
    const p = deps.loadProduction(productionId);
    if (!p) throw new Error("Production not found.");
    const shot = findShot(p, row.shotId);
    if (!shot) {
      deps.log.patch(productionId, row.id, { state: "stopped", note: "The frame this was made for was deleted." });
      return "stopped";
    }
    const what = row.media === "image" ? "frame" : "video";
    const jobId = row.receipt.historyId;
    // A take with this job's id is the proof the result is here already.
    const here = findTakeByJob(p, jobId);
    if (here) {
      deps.log.patch(productionId, row.id, { state: "landed", path: here.path, clear: ["note"] });
      return "landed";
    }
    if (row.media === "image" && jobId && !row.receipt.refHashes?.length && deps.imageRefHashes) {
      try {
        const hashes = deps.imageRefHashes(p, shot);
        if (hashes.length) row = deps.log.patch(productionId, row.id, { refHashes: hashes }) ?? row;
      } catch { /* the check still runs without them */ }
    }
    if (!opts.quiet) deps.emit(productionId, `Shot ${shot.number}: checking the ${what} still rendering at ${generationProviderName(row.receipt.model)}…`, "info");
    const checks = (row.checks ?? 0) + 1;
    let image: Buffer | null = null;
    let clip: { buf: Buffer; ext: string; draft?: TakeDraft; finalizesDraft?: string } | null = null;
    try {
      if (row.media === "image") image = await deps.provider(row.receipt.model).recheckPendingImage(row.receipt);
      else clip = await deps.provider(row.receipt.model).recheckPendingVideo(row.receipt);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // Only the provider's own word ends a job. Anything else (network, the
      // CLI, a result that would not download) keeps the row for the next
      // check, with what went wrong.
      if (e instanceof GenerationFailedError) deps.log.patch(productionId, row.id, { state: "failed", note: message, checkedAt: iso(), checks });
      else deps.log.patch(productionId, row.id, { note: message, checkedAt: iso(), checks });
      throw e;
    }
    if (!image && !clip) {
      deps.log.patch(productionId, row.id, { checkedAt: iso(), checks, clear: ["note"] });
      if (!opts.quiet) deps.emit(productionId, `Shot ${shot.number}: the ${what} is still rendering. Check again in a minute.`, "info");
      return "rendering";
    }
    const target = row;
    const landed = await deps.enqueueProduction(productionId, async () => {
      const fresh = deps.loadProduction(productionId);
      const freshShot = fresh && findShot(fresh, target.shotId);
      if (!fresh || !freshShot) return null;
      // The take reached the production while the result downloaded (the
      // path that saved it has also put its cost in Expenses): this fetch
      // lands nothing and bills nothing; the row says where the take is.
      const again = findTakeByJob(fresh, jobId);
      if (again) {
        deps.log.patch(productionId, target.id, { state: "landed", path: again.path, checkedAt: iso(), checks, clear: ["note"] });
        return { already: true as const };
      }
      // A row stopped by the user while its result was downloading lands all
      // the same: the result is here and paid for.
      const select = nothingNewerAsked(fresh, freshShot, target, deps.log.rows(productionId));
      let rel: string;
      if (target.media === "image") {
        if (target.receipt.target?.kind === "cameragrid") {
          rel = landCameraGrid(fresh, freshShot, image!, target.receipt, select);
        } else {
          rel = writeBoardFrame(fresh, freshShot, image!, "png").jpegRel;
          landPendingImage(freshShot, rel, target.receipt, { jobId, select });
        }
      } else {
        const written = writeShotVideo(fresh, freshShot, clip!.buf, clip!.ext);
        // A draft and the final of a draft say how large they are.
        // The provider's record says which draft a job finalized when the
        // receipt does not (a job added from the provider's list).
        const receipt: PendingVideoGen = clip!.finalizesDraft && !target.receipt.finalizesDraft
          ? { ...target.receipt, finalizesDraft: clip!.finalizesDraft }
          : target.receipt;
        const sized = clip!.draft || receipt.finalizesDraft
          ? await deps.videoSize?.(fresh, written).catch(() => undefined)
          : undefined;
        const out = landPendingVideo(fresh, freshShot, written, receipt, {
          jobId, select,
          ...(clip!.draft ? { draft: clip!.draft } : {}),
          ...(sized ? { size: sized } : {}),
        });
        if (out.displaced) mediaFiles.trashFile(fresh, out.displaced, undoTrashDir(fresh));
        rel = out.rel;
      }
      deps.saveJobResult(fresh);
      // Saved: the row says so in the same breath. `billed` goes on before
      // the bill is tried, so a crash in between cannot bill twice.
      deps.log.patch(productionId, target.id, {
        state: "landed", path: rel, billed: true, checkedAt: iso(), checks,
        ...(select ? {} : { arrived: true }),
        clear: select ? ["note", "arrived"] : ["note"],
      });
      return { already: false as const, rel, select, number: freshShot.number };
    });
    if (!landed) {
      deps.log.patch(productionId, row.id, { state: "stopped", note: "The frame this was made for was deleted." });
      return "stopped";
    }
    if (landed.already) return "landed";
    if (!row.billed) {
      try { await deps.bill(productionId, row); } catch { /* the result is in; its cost entry is best-effort */ }
    }
    const after = deps.log.get(productionId, row.id) ?? row;
    try { deps.onLanded?.(productionId, after); } catch { /* a listener must not undo a landing */ }
    deps.emit(
      productionId,
      landed.select
        ? `Shot ${landed.number}: the ${what} that was still rendering is in.`
        : `Shot ${landed.number}: a ${what} that was still rendering is in. It joined its node's takes; the selected take stays, because something newer was asked of that node since.`,
      "done"
    );
    return "landed";
  }

  const service: GenerationService = {
    imageReceipts(productionId, shotId, tag, onDisk) {
      return makeReceipts<PendingImageGen>("image", productionId, shotId, (rec) => (tag ? { ...rec, ...tag } : rec), onDisk);
    },
    videoReceipts(productionId, shotId, target) {
      return makeReceipts<PendingVideoGen>("video", productionId, shotId, (rec) => (target ? { ...rec, target } : rec));
    },
    track(productionId, job) {
      const jobId = job.receipt.historyId;
      const existing = jobId ? deps.log.byJobId(productionId, jobId) : undefined;
      if (existing) {
        if (existing.state === "rendering" || existing.state === "landed") return existing;
        if (existing.media !== job.media) {
          const word = (media: "image" | "video"): string => (media === "image" ? "picture" : "video");
          throw new Error(`That generation is a ${word(existing.media)} in this project's list of generations, not a ${word(job.media)}.`);
        }
        return deps.log.reopen(productionId, existing.id, {
          shotId: job.shotId,
          ...(job.receipt.target ? { target: job.receipt.target } : {}),
          ...(job.media === "image" && job.receipt.surface ? { surface: job.receipt.surface } : {}),
        }) ?? existing;
      }
      const extra = { ...(job.origin ? { origin: job.origin } : {}), ...(job.receipt.at ? { at: job.receipt.at } : {}) };
      return job.media === "image"
        ? deps.log.add(productionId, { media: "image", shotId: job.shotId, receipt: job.receipt, ...extra })
        : deps.log.add(productionId, { media: "video", shotId: job.shotId, receipt: job.receipt, ...extra });
    },
    check(productionId, rowId, opts = {}) {
      const key = `${productionId}\n${rowId}`;
      const running = inFlight.get(key);
      if (running) return running;
      const run = checkOnce(productionId, rowId, opts).finally(() => { inFlight.delete(key); });
      inFlight.set(key, run);
      return run;
    },
    async checkRows(productionId, rows, opts = {}) {
      const tally: FetchTally = { recovered: 0, rendering: 0, dead: 0, errors: 0 };
      const ordered = [...rows].sort((a, b) => a.at.localeCompare(b.at));
      for (const row of ordered) {
        try {
          const state = await service.check(productionId, row.id, opts);
          if (state === "landed") tally.recovered++;
          else if (state === "rendering") tally.rendering++;
          else if (state === "failed") tally.dead++;
        } catch (e) {
          if (e instanceof GenerationFailedError) tally.dead++;
          else tally.errors++;
          tally.firstError ??= e;
        }
      }
      return tally;
    },
    rendering(productionId, shotId, media) {
      return deps.log
        .rows(productionId)
        .filter((r) => r.state === "rendering" && !waiting.has(r.id) && (!shotId || r.shotId === shotId) && (!media || r.media === media))
        .sort((a, b) => a.at.localeCompare(b.at));
    },
    async restoreTake(productionId, shotId, rel) {
      const p = deps.loadProduction(productionId);
      const shot = p && findShot(p, shotId);
      const take = shot && takeAtPath(shot, rel);
      const row = take?.jobId ? deps.log.byJobId(productionId, take.jobId) : undefined;
      if (!row) return null;
      const provider = deps.provider(row.receipt.model);
      const got = row.media === "image" ? await provider.recheckPendingImage(row.receipt) : await provider.recheckPendingVideo(row.receipt);
      if (!got) return null;
      return deps.enqueueProduction(productionId, async () => {
        const fresh = deps.loadProduction(productionId);
        const freshShot = fresh && findShot(fresh, shotId);
        // The take went meanwhile, or its file is back: nothing to put back.
        if (!fresh || !freshShot || !takeAtPath(freshShot, rel) || fs.existsSync(assetPath(fresh, rel))) return null;
        const restored = Buffer.isBuffer(got)
          ? restoreTakeFile(fresh, freshShot, rel, "image", got, "png")
          : restoreTakeFile(fresh, freshShot, rel, "video", got.buf, got.ext);
        deps.saveJobResult(fresh);
        if (row.path === rel) deps.log.patch(productionId, row.id, { path: restored });
        return restored;
      });
    },
    stop(productionId, rowId) {
      const row = deps.log.get(productionId, rowId);
      if (!row || row.state !== "rendering") return false;
      deps.log.patch(productionId, rowId, { state: "stopped" });
      return true;
    },
    acknowledge(productionId, rowId) {
      if (deps.log.get(productionId, rowId)?.arrived) deps.log.patch(productionId, rowId, { clear: ["arrived"] });
    },
    snapshot(productionId) {
      return snapshotOf(productionId, deps.log.rows(productionId));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    adoptShotReceipts(p) {
      let changed = false;
      for (const shot of p.scenes.flatMap((s) => s.shots)) {
        try {
          if (shot.pendingImageGen) {
            const receipt = shot.pendingImageGen;
            deps.log.add(p.meta.id, { media: "image", shotId: shot.id, receipt, origin: "migrated", ...(receipt.at ? { at: receipt.at } : {}) });
            delete shot.pendingImageGen;
            changed = true;
          }
          if (shot.pendingVideoGen) {
            const receipt = shot.pendingVideoGen;
            deps.log.add(p.meta.id, { media: "video", shotId: shot.id, receipt, origin: "migrated", ...(receipt.at ? { at: receipt.at } : {}) });
            delete shot.pendingVideoGen;
            changed = true;
          }
        } catch {
          // The log cannot take it: the receipt stays where it is.
        }
      }
      return changed;
    },
    async collect() {
      let productionIds: string[];
      try {
        productionIds = deps.log.productionIds();
      } catch {
        return;
      }
      // One check at a time per provider; providers side by side.
      const byProvider = new Map<string, Array<{ productionId: string; row: GenerationRow }>>();
      for (const productionId of productionIds) {
        let rows: GenerationRow[];
        try {
          rows = deps.log.rows(productionId);
        } catch {
          continue; // an unreadable log is reported when a job is sent or fetched by hand
        }
        for (const row of rows) {
          if (waiting.has(row.id) || !collectDue(row, now())) continue;
          const provider = generationProviderName(row.receipt.model);
          const list = byProvider.get(provider) ?? [];
          list.push({ productionId, row });
          byProvider.set(provider, list);
        }
      }
      await Promise.all([...byProvider.values()].map(async (list) => {
        list.sort((a, b) => a.row.at.localeCompare(b.row.at));
        for (const { productionId, row } of list) {
          try {
            await service.check(productionId, row.id, { quiet: true });
          } catch {
            // The row carries what went wrong; the next pass asks again.
          }
        }
      }));
    },
    startCollector(opts = {}) {
      let busy = false;
      const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void service.collect().finally(() => { busy = false; });
      }, opts.everyMs ?? 10 * 1000);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
  return service;
}
