/**
 * The generation log: one row for every job a provider accepted for a
 * production. Main owns it (`main/generation-log.ts`, one file per production
 * in app data); windows get a snapshot and a change event.
 *
 * A row is written the moment the provider returns the job's id and is never
 * replaced by another job. It is how a result that outlived its wait is
 * fetched later, by this job's own id, on the node that asked for it. Before
 * this, a shot held one receipt per media kind (`pendingImageGen`,
 * `pendingVideoGen`) and the next job on that shot took its place.
 */
import type { PendingImageGen, PendingImageTarget, PendingVideoGen, PendingVideoTarget, ProductionShot } from "../ipc.js";

/** Where a row is in its life.
 *  - `rendering`: the provider has the job; its result is not in Cascade yet.
 *  - `landed`: the result is in Cascade (`path` when it came in by a fetch).
 *  - `failed`: the provider said the job failed or was cancelled (`note`).
 *  - `stopped`: the user stopped tracking it. The provider may still finish it. */
export type GenerationRowState = "rendering" | "landed" | "failed" | "stopped";

interface GenerationRowBase {
  /** The row's own id (not the provider's job id). */
  id: string;
  /** The shot the result belongs to. A sequence's job names its anchor shot;
   *  the sequence is in `receipt.target`. */
  shotId: string;
  state: GenerationRowState;
  /** ISO time the provider accepted the job. */
  at: string;
  /** ISO time the row left `rendering`. */
  endedAt?: string;
  /** The file the result was saved as, when it came in by a fetch. */
  path?: string;
  /** `failed`: the provider's words. `rendering`: what the last check said
   *  when it could not get the result (a failed download, a network error). */
  note?: string;
  /** The cost is in Expenses. Set before anything that can still fail. */
  billed?: boolean;
  /** How the row got here when not from a submit in this Cascade:
   *  `migrated` from a shot's old receipt, `found` in the provider's list. */
  origin?: "migrated" | "found";
  /** ISO time of the last check with the provider, and how many there were. */
  checkedAt?: string;
  checks?: number;
  /** The result came in by a fetch and was not made the selected take,
   *  because something newer had been asked of that node since. */
  arrived?: boolean;
}

/** One accepted job. `receipt` is what the provider reported at submit: the
 *  job id, model, prompt, the settings that were billed, the hashes of what
 *  was uploaded, and `target` / `surface` (which node asked). */
export type GenerationRow =
  | (GenerationRowBase & { media: "image"; receipt: PendingImageGen })
  | (GenerationRowBase & { media: "video"; receipt: PendingVideoGen });

/** What main sends a window: every row of one production still `rendering`,
 *  and the rows that ended in the last day (so "a take arrived" and a failure
 *  can be shown). */
export interface GenerationSnapshot {
  productionId: string;
  rows: GenerationRow[];
  /** Ids of rendering rows whose own job is still waiting for the result in
   *  this Cascade. They are in progress, not to be fetched: Fetch and its
   *  counts leave them out. */
  waiting: string[];
}

/** The rows a Fetch can act on: rendering, and not waited for by their own
 *  job. Oldest first. */
export function fetchableRows(snapshot: GenerationSnapshot | null | undefined, shotId?: string, media?: "image" | "video"): GenerationRow[] {
  if (!snapshot) return [];
  const waiting = new Set(snapshot.waiting);
  return snapshot.rows
    .filter((r) => r.state === "rendering" && !waiting.has(r.id) && (!shotId || r.shotId === shotId) && (!media || r.media === media))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The canvas node a row's result lands on, in the ids the node graph uses for
 *  its fetch buttons. Mirrors where main lands it (`landGenerationRow`):
 *  - image: the edit node that asked while it exists, the upscale or
 *    camera-grid node, else the image node;
 *  - video: the video or edit-video node (`video:<nodeId>`), an in-between
 *    block (`tween:<blockId>`), a sequence's node
 *    (`sequence:<sequenceId>:<nodeId>`), or the storyboard's own clip
 *    (`videoPath`). */
export function generationRowNode(row: GenerationRow, shot?: Pick<ProductionShot, "graphEditNodes">): string {
  if (row.media === "image") {
    const target = row.receipt.target;
    if (target?.kind === "editgen") {
      const exists = !shot || (shot.graphEditNodes ?? []).some((n) => n.id === target.nodeId);
      return exists ? `editgen:${target.nodeId}` : "imagegen";
    }
    if (target?.kind === "upscale" || target?.kind === "cameragrid") return target.kind;
    return "imagegen";
  }
  const target = row.receipt.target;
  if (target?.kind === "videoPath") return "videoPath";
  if (target?.kind === "tween") return `tween:${target.blockId}`;
  if (target?.kind === "sequence") return `sequence:${target.sequenceId}:${target.nodeId}`;
  if (target?.kind === "editVideoNode") return "video:ev0";
  return `video:${target?.kind === "videoNode" ? target.nodeId ?? "vid0" : "vid0"}`;
}

/** The rows whose result came in by a fetch and joined its node's takes
 *  without being selected (something newer had been asked of that node). The
 *  node and the storyboard card say so until the user has seen it. */
export function arrivedRows(snapshot: GenerationSnapshot | null | undefined, shotId?: string): GenerationRow[] {
  if (!snapshot) return [];
  return snapshot.rows.filter((r) => r.state === "landed" && r.arrived && !!r.path && (!shotId || r.shotId === shotId));
}

/** The log row of a provider job id (a queue job's `taskId`), if the
 *  snapshot has it. A queue job that ended as failed while its row is still
 *  `rendering` did not fail: its wait ran out and the provider is still
 *  making it. */
export function generationRowForJob(snapshot: GenerationSnapshot | null | undefined, jobId: string | undefined): GenerationRow | undefined {
  if (!snapshot || !jobId) return undefined;
  return snapshot.rows.find((r) => r.receipt.historyId === jobId);
}

/** Short words for a row in a list: what it is and when it was sent. */
export function generationRowLabel(row: GenerationRow): string {
  const prompt = (row.receipt.prompt ?? "").replace(/\s+/g, " ").trim();
  return prompt.length > 80 ? `${prompt.slice(0, 77)}...` : prompt || (row.media === "image" ? "Picture" : "Video");
}

/** The provider's name for a model id, for "Rendering at <provider>". */
export function generationProviderName(model: string | undefined): string {
  if ((model ?? "").startsWith("higgsfield")) return "Higgsfield";
  return "OpenArt";
}

// ---- Find lost generations -------------------------------------------------
// The way back to a job Cascade has no record of: one lost before the log
// existed, one whose send got no answer, one made on the provider's website.
// Main reads the provider's own list of recent jobs, leaves out what this
// production already has, and a picked job is added to a node through the
// same landing as any late result (`main/lost-generations.ts`).

/** One job in a provider's own list of recent jobs, as Cascade reads it. */
export interface ProviderJobListing {
  /** The provider's id of the job (a receipt's `historyId`, a take's `jobId`). */
  jobId: string;
  media: "image" | "video";
  /** `finished`: the result is at the provider. `rendering`: queued or being
   *  made. `failed`: the provider said it failed or was cancelled. */
  status: "finished" | "rendering" | "failed";
  /** ISO time the provider took the job. */
  createdAt: string;
  /** The prompt the job was sent with ("" for a model that takes none). */
  prompt: string;
  /** The model id Cascade would put on a receipt for it, namespaced by
   *  provider (`higgsfield-cli:<job type>`). Best effort: the job may have
   *  been made with something Cascade does not offer. */
  model: string;
  /** The model's name as the provider shows it. */
  modelName?: string;
  /** The result's address, once finished. Full size: a picture can be tens of
   *  megabytes, so show `thumbUrl` in a list. */
  url?: string;
  /** A small preview picture of the result (also for a video). */
  thumbUrl?: string;
  /** The settings the provider lists for the job, kept so adding it records
   *  the cost of what was made. */
  resolution?: string;
  aspectRatio?: string;
  durationSec?: number;
  quality?: string;
}

/** A listed job this production has no take of and no live row for. `row` is
 *  set when the log holds a row of this job that no longer tracks it (stopped
 *  by the user, or ended as failed): where it was first asked for. */
export interface LostGeneration extends ProviderJobListing {
  row?: {
    id: string;
    shotId: string;
    state: "stopped" | "failed";
    target?: PendingImageTarget | PendingVideoTarget;
  };
}

/** What one provider's list gave. */
export interface LostGenerationsProvider {
  /** The provider's id (`higgsfield-cli`, `openart`, `openart-cli`). */
  provider: string;
  /** Its name, for a heading. */
  name: string;
  /** Why this provider's list could not be read, in whole or in part: Cascade
   *  cannot list its jobs, or the provider's own words (not signed in, no
   *  network). `jobs` and `rendering` hold what could be read. */
  unavailable?: string;
  /** Finished jobs this production does not have. Newest first. */
  jobs: LostGeneration[];
  /** Jobs still rendering at the provider that this production does not
   *  track. Newest first. Adding one tracks it; it lands when it is done. */
  rendering: LostGeneration[];
}

/** The answer of `production:lostGenerations`. */
export interface LostGenerationsResult {
  providers: LostGenerationsProvider[];
}

/** The job to add with `production:addLostGeneration`: what a
 *  `LostGeneration` says about it (the whole entry may be passed). */
export type LostGenerationJob = Pick<ProviderJobListing, "jobId" | "media" | "model" | "prompt" | "createdAt"> &
  Partial<Pick<ProviderJobListing, "resolution" | "aspectRatio" | "durationSec" | "quality">>;
