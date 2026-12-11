/**
 * Find lost generations: the way back to a job Cascade has no record of. A
 * job lost before the generation log existed, a job whose send got no answer,
 * a job made on the provider's website.
 *
 * A provider that can list an account's recent jobs says so with
 * `MediaProvider.listRecentJobs`. This module:
 * - asks each provider and reports one that cannot be asked, or that threw,
 *   with a plain reason instead of failing the whole lookup
 *   (`findLostGenerations`);
 * - leaves out what the production already has (`matchLostGenerations`);
 * - turns a job the user picked into a row of the generation log
 *   (`trackFoundJob`). The caller then runs `generations.check` on that row,
 *   so the result lands through the same code as any late result and is
 *   recorded in Expenses once (it was never counted).
 *
 * No Electron and no provider code in here: the handlers in `index.ts` hand
 * in the providers, the log's rows and the production.
 */
import type {
  GenerationRow,
  LostGeneration,
  LostGenerationsProvider,
  LostGenerationsResult,
  PendingImageGen,
  PendingImageTarget,
  PendingVideoGen,
  PendingVideoTarget,
  Production,
  ProviderJobListing,
} from "../shared/ipc.js";
import type { TrackedJob } from "./generations.js";
import { findTakeByJob } from "./pipeline.js";

/** Jobs asked of each provider per media kind when the caller names no number. */
export const LOST_LIST_DEFAULT = 40;
/** The most a caller may ask for. */
export const LOST_LIST_MAX = 200;

/** Said when the job the user adds is in the production already. */
export const ALREADY_IN_PROJECT = "That generation is already in this project.";

/** Why a provider without `listRecentJobs` shows no jobs. */
export function noJobListReason(providerName: string): string {
  return `Cascade cannot read ${providerName}'s list of recent generations yet.`;
}

/** A row that makes its job known: Cascade tracks it or has its result. A
 *  stopped or failed row does not: a job the user stopped tracking and the
 *  provider finished all the same is exactly what is looked for here. */
const isLive = (row: GenerationRow): boolean => row.state === "rendering" || row.state === "landed";

export interface LostMatch {
  /** Finished at the provider, not in the production. Newest first. */
  finished: LostGeneration[];
  /** Still rendering at the provider, not tracked by the production. Newest first. */
  rendering: LostGeneration[];
}

/**
 * The listed jobs a production does not have. A job is known, and left out,
 * when a take with its id exists anywhere in the production (shots and
 * sequences), or the log has a row of it that is rendering or landed. Jobs
 * the provider calls failed are left out too: there is nothing to fetch.
 */
export function matchLostGenerations(
  listings: readonly ProviderJobListing[],
  rows: readonly GenerationRow[],
  production: Production
): LostMatch {
  const rowOfJob = new Map<string, GenerationRow>();
  for (const row of rows) {
    const jobId = row.receipt.historyId;
    if (!jobId) continue;
    const have = rowOfJob.get(jobId);
    // One job has one row; should there be two, the live one speaks.
    if (!have || (!isLive(have) && isLive(row))) rowOfJob.set(jobId, row);
  }
  const finished: LostGeneration[] = [];
  const rendering: LostGeneration[] = [];
  const seen = new Set<string>();
  for (const job of listings) {
    if (!job.jobId || seen.has(job.jobId)) continue;
    seen.add(job.jobId);
    if (job.status !== "finished" && job.status !== "rendering") continue;
    const row = rowOfJob.get(job.jobId);
    if (row && isLive(row)) continue;
    if (findTakeByJob(production, job.jobId)) continue;
    const lost: LostGeneration = { ...job };
    if (row && (row.state === "stopped" || row.state === "failed")) {
      lost.row = { id: row.id, shotId: row.shotId, state: row.state, ...(row.receipt.target ? { target: row.receipt.target } : {}) };
    }
    (job.status === "finished" ? finished : rendering).push(lost);
  }
  const newestFirst = (a: LostGeneration, b: LostGeneration): number => b.createdAt.localeCompare(a.createdAt);
  return { finished: finished.sort(newestFirst), rendering: rendering.sort(newestFirst) };
}

/** What the lookup needs of a provider. */
export interface LostLookupProvider {
  id: string;
  name: string;
  listRecentJobs?(opts: { media: "image" | "video"; limit: number }): Promise<ProviderJobListing[]>;
}

export interface LostLookupDeps {
  providers: readonly LostLookupProvider[];
  /** The log's rows and the production. Read after the providers answered,
   *  so a result that landed while they were asked is known. */
  known(): { rows: readonly GenerationRow[]; production: Production };
  /** Jobs to ask of each provider per media kind. */
  limit?: number;
}

/**
 * Ask every provider for its recent pictures and videos and keep what the
 * production does not have. One provider's trouble is that provider's
 * `unavailable`, never the lookup's failure. Providers are asked side by
 * side; one provider's two lists one after the other (two runs of a vendor's
 * CLI at once can fail each other).
 */
export async function findLostGenerations(deps: LostLookupDeps): Promise<LostGenerationsResult> {
  const asked = Number(deps.limit);
  const limit = Number.isFinite(asked) && asked >= 1 ? Math.min(LOST_LIST_MAX, Math.round(asked)) : LOST_LIST_DEFAULT;
  const listed = await Promise.all(
    deps.providers.map(async (provider) => {
      if (!provider.listRecentJobs) return { provider, listings: [] as ProviderJobListing[], unavailable: noJobListReason(provider.name) };
      const listings: ProviderJobListing[] = [];
      const failures: Array<{ media: "image" | "video"; message: string }> = [];
      for (const media of ["image", "video"] as const) {
        try {
          listings.push(...(await provider.listRecentJobs({ media, limit })));
        } catch (e) {
          failures.push({ media, message: e instanceof Error ? e.message : String(e) });
        }
      }
      // Both lists failing the same way is one reason (not signed in, no
      // network); otherwise each failed list is named.
      const unavailable = !failures.length
        ? undefined
        : failures.length === 2 && failures[0].message === failures[1].message
          ? failures[0].message
          : failures.map((f) => `${f.media === "image" ? "Pictures" : "Videos"} could not be listed: ${f.message}`).join(" ");
      return { provider, listings, unavailable };
    })
  );
  const { rows, production } = deps.known();
  return {
    providers: listed.map(({ provider, listings, unavailable }): LostGenerationsProvider => {
      const match = matchLostGenerations(listings, rows, production);
      return { provider: provider.id, name: provider.name, ...(unavailable ? { unavailable } : {}), jobs: match.finished, rendering: match.rendering };
    }),
  };
}

/** A preview picture larger than this is not shown (the tile stays without one). */
export const LOST_THUMB_MAX_BYTES = 3 * 1024 * 1024;
const LOST_THUMB_TIMEOUT_MS = 15_000;

/** What `fetch` gives back, as far as a preview needs it. */
interface ThumbResponse {
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * The preview pictures of the jobs a lookup listed. A window cannot load a
 * provider's address itself (its content policy allows only Cascade's own
 * pictures), so main fetches the preview and hands it over as a data URL.
 * Only an address the provider listed in the production's last lookup is
 * ever fetched: a window names a job, never an address. Null when there is
 * no preview, or it could not be fetched, is no picture, or is too large.
 */
export function createLostThumbs(deps: { fetch(url: string, init: { signal: AbortSignal }): Promise<ThumbResponse> }): {
  remember(productionId: string, result: LostGenerationsResult): void;
  get(productionId: string, jobId: string): Promise<string | null>;
} {
  const listed = new Map<string, Map<string, string>>();
  const fetched = new Map<string, Promise<string | null>>();
  const load = async (url: string): Promise<string | null> => {
    try {
      const res = await deps.fetch(url, { signal: AbortSignal.timeout(LOST_THUMB_TIMEOUT_MS) });
      if (!res.ok) return null;
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) return null;
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > LOST_THUMB_MAX_BYTES) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > LOST_THUMB_MAX_BYTES) return null;
      return `data:${type};base64,${bytes.toString("base64")}`;
    } catch {
      return null;
    }
  };
  return {
    remember(productionId, result) {
      const urls = new Map<string, string>();
      for (const provider of result.providers) {
        for (const job of [...provider.jobs, ...provider.rendering]) {
          if (job.thumbUrl && /^https:\/\//i.test(job.thumbUrl)) urls.set(job.jobId, job.thumbUrl);
        }
      }
      listed.set(productionId, urls);
      // Previews of an earlier lookup are let go with it.
      for (const key of [...fetched.keys()]) if (key.startsWith(`${productionId}\n`)) fetched.delete(key);
    },
    get(productionId, jobId) {
      const url = listed.get(productionId)?.get(jobId);
      if (!url) return Promise.resolve(null);
      const key = `${productionId}\n${jobId}`;
      let run = fetched.get(key);
      if (!run) {
        run = load(url);
        fetched.set(key, run);
        // A preview that did not come is asked for again next time.
        void run.then((got) => { if (got === null && fetched.get(key) === run) fetched.delete(key); });
      }
      return run;
    },
  };
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** The picture node a found job lands on: the image node unless one is named.
 *  Only the fields a target has are kept. */
function imageTargetOf(target: unknown): PendingImageTarget {
  if (target === undefined || target === null) return { kind: "imagegen" };
  const t = target as { kind?: unknown; nodeId?: unknown };
  if (t.kind === "imagegen" || t.kind === "upscale" || t.kind === "cameragrid") return { kind: t.kind };
  if (t.kind === "editgen" && text(t.nodeId)) return { kind: "editgen", nodeId: text(t.nodeId)! };
  throw new Error("That generation cannot be added: a picture cannot go on that node.");
}

/** The video node a found job lands on: the shot's first video node unless
 *  one is named. A found job replaces no take and has no known source frame,
 *  so `replacesTake` and `sourcePath` are never taken from the caller. */
function videoTargetOf(target: unknown): PendingVideoTarget {
  if (target === undefined || target === null) return { kind: "videoNode", nodeId: "vid0" };
  const t = target as { kind?: unknown; nodeId?: unknown; blockId?: unknown; sequenceId?: unknown };
  if (t.kind === "videoPath" || t.kind === "editVideoNode") return { kind: t.kind };
  if (t.kind === "videoNode") return { kind: "videoNode", nodeId: text(t.nodeId) ?? "vid0" };
  if (t.kind === "tween" && text(t.blockId)) return { kind: "tween", blockId: text(t.blockId)! };
  if (t.kind === "sequence" && text(t.sequenceId)) return { kind: "sequence", sequenceId: text(t.sequenceId)!, nodeId: text(t.nodeId) ?? "vid0" };
  throw new Error("That generation cannot be added: a video cannot go on that node.");
}

/**
 * The job to track for a listed job the user adds to `shotId`: a receipt as a
 * submit would have left it (`historyId` = the provider's job id, dated when
 * the provider took the job), with `origin: "found"`. Without a `target` a
 * picture goes on the image node and a video on the shot's first video node.
 * The arguments come from a window, so everything is checked and only known
 * fields are kept. Throws with words for the user.
 */
export function foundJobToTrack(shotId: string, job: unknown, target?: unknown): TrackedJob {
  const j = (job && typeof job === "object" ? job : {}) as Record<string, unknown>;
  const jobId = text(j.jobId);
  const media = j.media;
  const model = text(j.model);
  const created = typeof j.createdAt === "string" ? Date.parse(j.createdAt) : NaN;
  if (!jobId || jobId.length > 200) throw new Error("That generation cannot be added: it has no job id.");
  if (media !== "image" && media !== "video") throw new Error("That generation cannot be added: it is neither a picture nor a video.");
  if (!model || model === "auto") throw new Error("That generation cannot be added: its model is not known.");
  if (!Number.isFinite(created)) throw new Error("That generation cannot be added: the time it was made is not known.");
  const at = new Date(created).toISOString();
  const prompt = typeof j.prompt === "string" ? j.prompt : "";
  const resolution = text(j.resolution);
  if (media === "image") {
    const aspectRatio = text(j.aspectRatio);
    const quality = text(j.quality);
    const receipt: PendingImageGen = {
      historyId: jobId, prompt, model, at,
      ...(resolution ? { resolution } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(quality ? { quality } : {}),
      surface: "node",
      target: imageTargetOf(target),
    };
    return { media: "image", shotId, receipt, origin: "found" };
  }
  const durationSec = typeof j.durationSec === "number" && Number.isFinite(j.durationSec) && j.durationSec > 0 ? j.durationSec : undefined;
  const receipt: PendingVideoGen = {
    historyId: jobId, prompt, model, at,
    ...(resolution ? { resolution } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    target: videoTargetOf(target),
  };
  return { media: "video", shotId, receipt, origin: "found" };
}

/**
 * The log row of a listed job the user adds to a shot, ready for
 * `generations.check`. `track` is the generation service's (`track`): it adds
 * the row, or puts the job's stopped or failed row back to rendering for this
 * shot and node. Refuses an unknown shot and a job the production already has
 * (a take of it, or a row that landed).
 */
export function trackFoundJob(args: {
  production: Production;
  shotId: string;
  job: unknown;
  target?: unknown;
  track(job: TrackedJob): GenerationRow;
}): GenerationRow {
  const shot = args.production.scenes.flatMap((s) => s.shots).find((s) => s.id === args.shotId);
  if (!shot) throw new Error("Shot not found.");
  const found = foundJobToTrack(shot.id, args.job, args.target);
  if (findTakeByJob(args.production, found.receipt.historyId)) throw new Error(ALREADY_IN_PROJECT);
  const row = args.track(found);
  if (row.state === "landed") throw new Error(ALREADY_IN_PROJECT);
  return row;
}
