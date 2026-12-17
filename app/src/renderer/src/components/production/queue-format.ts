import { generationRowForJob, isActiveJobState, type GenerationRow, type GenerationSnapshot, type JobKind, type JobRecord } from "../../../../shared/ipc.js";

const VIDEO_KINDS: ReadonlySet<JobKind> = new Set<JobKind>([
  "video", "videoNode", "editVideoNode", "draftUpgrade", "sequenceVideo", "sequenceEditVideo",
  "recheckVideo", "fetchVideos", "tweenBlock", "stitch", "unstitch", "mographExport",
]);

/** A suite's own work (a Mograph request or export, a 3D request, a refinement loop): main runs it, with no provider
 *  task behind it. */
const SUITE_WORK: ReadonlySet<JobKind> = new Set<JobKind>(["mograph", "mographExport", "model3d", "refine3d", "refineMograph"]);
export const isSuiteWork = (kind: JobKind): boolean => SUITE_WORK.has(kind);

export type SuitePanel = "image" | "mograph" | "model3d";
/** The suite a job's row opens; null for a shot's job (opened on the storyboard). */
export function jobSuite(kind: JobKind): SuitePanel | null {
  if (kind === "suite") return "image";
  if (kind === "mograph" || kind === "mographExport" || kind === "refineMograph") return "mograph";
  if (kind === "model3d" || kind === "refine3d") return "model3d";
  return null;
}
/** The Mograph Suite tab a job's row opens its video on: the export's, the refinement loop's, or the request's chat. */
export function mographTab(kind: JobKind): "chat" | "export" | "refine" {
  return kind === "mographExport" ? "export" : kind === "refineMograph" ? "refine" : "chat";
}
/** The suites with work running now, for the dots on their nav buttons. */
export function suitesWorking(jobs: readonly JobRecord[]): Set<SuitePanel> {
  const out = new Set<SuitePanel>();
  for (const j of jobs) {
    const s = jobSuite(j.kind);
    if (s && isActiveJobState(j.state)) out.add(s);
  }
  return out;
}

/** Text jobs run on the chat LLM, not an image/video provider (Bug #19:
 *  magic-prompt writing was falling through to "image"). A suite's request
 *  runs on it too. */
const TEXT_KINDS: ReadonlySet<JobKind> = new Set<JobKind>(["magicPrompts", "mograph", "model3d", "refine3d", "refineMograph"]);

export type JobMediaType = "image" | "video" | "text";

/** Image, video or text, for the row's type label and icon. */
export function jobMediaType(kind: JobKind): JobMediaType {
  if (TEXT_KINDS.has(kind)) return "text";
  return VIDEO_KINDS.has(kind) ? "video" : "image";
}

/** The row's type label ("Image", "Video", "Text (LLM)"). */
export function jobMediaTypeLabel(kind: JobKind): string {
  if (kind === "mograph" || kind === "mographExport") return kind === "mograph" ? "Mograph Suite" : "Mograph Suite · MP4";
  if (kind === "model3d") return "3D Suite";
  if (kind === "refine3d") return "3D Suite · Refine";
  if (kind === "refineMograph") return "Mograph Suite · Refine";
  const type = jobMediaType(kind);
  return type === "video" ? "Video" : type === "text" ? "Text (LLM)" : "Image";
}

/** The row's placeholder icon when it has no thumbnail. */
export function jobMediaTypeIcon(kind: JobKind): string {
  const type = jobMediaType(kind);
  return type === "video" ? "\u25B6" : type === "text" ? "\u270E" : "\u25A3";
}

/** "higgsfield-cli:kling-2" -> "Kling 2 (Higgsfield)"; plain ids are OpenArt. */
export function friendlyModel(job: Pick<JobRecord, "provider" | "model">): string {
  const model = job.model ?? "";
  const bare = model.replace(/^(higgsfield-cli|openart-cli):/, "");
  const nice = bare ? bare.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "";
  const prov =
    job.provider === "higgsfield-cli" || model.startsWith("higgsfield-cli:") ? "Higgsfield"
    : job.provider === "openart-cli" || job.provider === "openart" || model.startsWith("openart-cli:") ? "OpenArt"
    : "";
  if (nice && prov) return `${nice} (${prov})`;
  return nice || prov;
}

/** "42s", "3m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** How long a job has been running (frozen at its finish time once done). */
export function jobElapsedMs(job: JobRecord, nowMs: number): number {
  const start = Date.parse(job.startedAt);
  if (Number.isNaN(start)) return 0;
  const end = !isActiveJobState(job.state) && job.finishedAt ? Date.parse(job.finishedAt) : nowMs;
  return Math.max(0, (Number.isNaN(end) ? nowMs : end) - start);
}

/** The generation-log row of a queue job that ended as failed or interrupted
 *  while the provider is still making it: its wait ran out, it did not fail.
 *  Its result is fetched by this row; sending the job again would pay again.
 *  Undefined for every other job. */
export function jobStillRendering(job: Pick<JobRecord, "state" | "taskId">, generations: GenerationSnapshot | null | undefined): GenerationRow | undefined {
  if ((job.state !== "failed" && job.state !== "interrupted") || !job.taskId) return undefined;
  const row = generationRowForJob(generations, job.taskId);
  return row?.state === "rendering" ? row : undefined;
}

/** Footer summary: "2 generating, 1 queued, 1 failed". `stillRendering`: ids
 *  of the jobs `jobStillRendering` names; they count as rendering at the
 *  provider, not as failed or interrupted. */
export function queueFooterText(jobs: JobRecord[], stillRendering?: ReadonlySet<string>): string {
  const rendering = jobs.filter((j) => stillRendering?.has(j.id)).length;
  const n = (f: (j: JobRecord) => boolean) => jobs.filter((j) => !stillRendering?.has(j.id) && f(j)).length;
  const parts: string[] = [];
  const gen = n((j) => j.state === "submitting" || j.state === "running");
  const fetching = n((j) => j.state === "fetching");
  const queued = n((j) => j.state === "queued");
  const failed = n((j) => j.state === "failed");
  const interrupted = n((j) => j.state === "interrupted");
  const done = n((j) => j.state === "succeeded");
  if (gen) parts.push(`${gen} generating`);
  if (fetching) parts.push(`${fetching} fetching`);
  if (queued) parts.push(`${queued} queued`);
  if (rendering) parts.push(`${rendering} still rendering`);
  if (failed) parts.push(`${failed} failed`);
  if (interrupted) parts.push(`${interrupted} interrupted`);
  if (done) parts.push(`${done} done`);
  return parts.length ? parts.join(", ") : "Nothing in the queue";
}

/** Ids "Clear finished" dismisses: Completed rows only. Failed (and
 *  interrupted/cancelled) rows stay until dismissed or retried. */
export function clearFinishedIds(jobs: JobRecord[]): string[] {
  return jobs.filter((j) => j.state === "succeeded").map((j) => j.id);
}

/** The "current run": every job seen since the queue last had zero active
 *  jobs. Returns the new run id set given the previous one. */
export function nextRunIds(prev: ReadonlySet<string>, jobs: JobRecord[]): Set<string> {
  const active = jobs.filter((j) => isActiveJobState(j.state));
  if (active.length === 0) return new Set();
  const next = new Set(prev);
  for (const j of jobs) if (isActiveJobState(j.state) || next.has(j.id)) next.add(j.id);
  return next;
}

export interface RunProgress {
  active: number;
  /** 0-1, null when nothing is active. */
  fraction: number | null;
  /** True while running jobs report no percentage (bar shimmers). */
  shimmer: boolean;
}

/** Total progress across the current run. If EVERY active job reports a
 *  percentage the bar is their average; otherwise it is the finished share of
 *  the run (completed + failed + cancelled out of all jobs in the run). */
export function runProgress(jobs: JobRecord[], runIds: ReadonlySet<string>): RunProgress {
  const active = jobs.filter((j) => isActiveJobState(j.state));
  if (active.length === 0) return { active: 0, fraction: null, shimmer: false };
  const allReport = active.every((j) => typeof j.progress === "number");
  if (allReport) {
    const avg = active.reduce((n, j) => n + (j.progress as number), 0) / active.length / 100;
    return { active: active.length, fraction: Math.min(1, Math.max(0, avg)), shimmer: false };
  }
  const inRun = jobs.filter((j) => runIds.has(j.id) || isActiveJobState(j.state));
  const finished = inRun.filter((j) => j.state === "succeeded" || j.state === "failed" || j.state === "cancelled").length;
  return { active: active.length, fraction: inRun.length ? finished / inRun.length : 0, shimmer: true };
}

/** Failed/interrupted jobs the user has not yet seen (panel not opened since). */
export function unseenProblemIds(jobs: JobRecord[], seen: ReadonlySet<string>, generations?: GenerationSnapshot | null): string[] {
  // A job whose wait ran out while the provider is still making it is no
  // problem: it did not fail, and Cascade brings its result in.
  return jobs
    .filter((j) => (j.state === "failed" || j.state === "interrupted") && !seen.has(j.id) && !jobStillRendering(j, generations))
    .map((j) => j.id);
}

/** Does opening this job land in the node view (vs the classic shot panel)? */
export function jobOpensNodeView(job: Pick<JobRecord, "kind" | "nodeId">): boolean {
  if (job.nodeId) return true;
  return ["frameNode", "editNode", "videoNode", "editVideoNode", "sequenceVideo", "sequenceEditVideo", "cameraGrid", "upscale", "tweenBlock", "stitch", "unstitch"].includes(job.kind);
}
