/**
 * What History says about Image Suite's jobs: which entry is being made, which is waiting its turn, which the
 * provider is still rendering, which failed, and the jobs that have no entry yet (queued, being sent, or left
 * unsent when Cascade closed).
 *
 * The entries are History itself (main's, `suite:changed`); the jobs are the queue's (main's job ledger,
 * `production:jobsChanged`). A job and its entry share one id: the page chooses it and sends it with the request
 * (`SuiteGenerateRequest.id`), and the queue keeps the request (`JobRecord.settings`). Pure: no React, no IPC.
 */
import { suiteEntryState, type JobRecord, type SuiteEntry, type SuiteGenerateRequest } from "../../../../shared/ipc.js";

/** A History row's state. `generating`: its job is running in Cascade now. `rendering`: its job's wait ran out (or
 *  Cascade was closed) and the provider still has it. `interrupted`: Cascade closed before it was sent. */
export type SuiteRowState = "done" | "generating" | "rendering" | "failed" | "queued" | "interrupted";

/** A job that has no entry in History: not sent yet, being sent, or ended before the provider accepted it. */
export interface SuiteJobRow {
  job: JobRecord;
  state: Exclude<SuiteRowState, "done" | "rendering">;
  /** What was asked for, from the request the queue kept (empty when it kept none). */
  request: Partial<SuiteGenerateRequest>;
}

/** The request a queue job of Image Suite was started with. */
function jobRequest(job: JobRecord): Partial<SuiteGenerateRequest> {
  const first = Array.isArray(job.settings) ? (job.settings[0] as unknown) : undefined;
  return first && typeof first === "object" ? (first as Partial<SuiteGenerateRequest>) : {};
}

/** The History entry a queue job is for (the id its request carries). */
export function suiteJobEntryId(job: JobRecord): string | undefined {
  const id = jobRequest(job).id;
  return typeof id === "string" && id ? id : undefined;
}

/** A production's Image Suite jobs among the queue's (other suites and the storyboard share the queue). */
export function imageSuiteJobs(jobs: readonly JobRecord[] | null | undefined, productionId: string): JobRecord[] {
  return (jobs ?? []).filter((j) => j.productionId === productionId && j.channel === "suite:generate");
}

function jobRowState(job: JobRecord): SuiteJobRow["state"] | null {
  switch (job.state) {
    case "queued":
      return "queued";
    case "submitting":
    case "running":
    case "fetching":
      return "generating";
    case "interrupted":
      return "interrupted";
    case "failed":
      return "failed";
    default:
      return null; // succeeded, cancelled: History has what came of it
  }
}

/** Finds the entry a job is for: by the id its request carries, else (a request that named none: a job kept from
 *  before requests carried one, or sent through another door) by the provider's id on the entry's receipt. */
function entryFinder(entries: readonly SuiteEntry[]): (job: JobRecord) => string | undefined {
  const ids = new Set(entries.map((e) => e.id));
  const byReceipt = new Map<string, string>();
  for (const e of entries) if (e.pending?.historyId) byReceipt.set(e.pending.historyId, e.id);
  return (job) => {
    const id = suiteJobEntryId(job);
    if (id && ids.has(id)) return id;
    return (job.taskId ? byReceipt.get(job.taskId) : undefined) ?? id;
  };
}

/** Each entry's state: its own (picture, receipt, or neither), unless a job for it is in the queue right now. */
export function suiteEntryStates(entries: readonly SuiteEntry[], jobs: readonly JobRecord[]): Map<string, SuiteRowState> {
  const entryOf = entryFinder(entries);
  const active = new Map<string, "queued" | "generating">();
  for (const job of jobs) {
    const id = entryOf(job);
    const state = jobRowState(job);
    if (!id || (state !== "queued" && state !== "generating")) continue;
    // Two jobs for one entry: one is running, the other will be refused when its turn comes.
    if (active.get(id) !== "generating") active.set(id, state);
  }
  const out = new Map<string, SuiteRowState>();
  for (const entry of entries) {
    const own = suiteEntryState(entry);
    out.set(entry.id, own === "done" ? "done" : (active.get(entry.id) ?? own));
  }
  return out;
}

/** The jobs History has no entry for, as they will run: the one being sent, the queue behind it in order, then
 *  those that ended unsent. */
export function suiteJobRows(entries: readonly SuiteEntry[], jobs: readonly JobRecord[]): SuiteJobRow[] {
  const have = new Set(entries.map((e) => e.id));
  const entryOf = entryFinder(entries);
  const rows: SuiteJobRow[] = [];
  for (const job of jobs) {
    const state = jobRowState(job);
    const id = entryOf(job);
    if (!state || (id && have.has(id))) continue;
    rows.push({ job, state, request: jobRequest(job) });
  }
  const rank = (s: SuiteJobRow["state"]): number => (s === "generating" ? 0 : s === "queued" ? 1 : 2);
  return rows.sort((a, b) => rank(a.state) - rank(b.state) || a.job.startedAt.localeCompare(b.job.startedAt));
}

export interface SuiteQueueCounts {
  generating: number;
  queued: number;
  rendering: number;
  failed: number;
  interrupted: number;
}

/** How many of each there are, entries and entry-less jobs together. */
export function suiteQueueCounts(states: ReadonlyMap<string, SuiteRowState>, rows: readonly SuiteJobRow[]): SuiteQueueCounts {
  const counts: SuiteQueueCounts = { generating: 0, queued: 0, rendering: 0, failed: 0, interrupted: 0 };
  for (const state of [...states.values(), ...rows.map((r) => r.state)]) {
    if (state !== "done") counts[state] += 1;
  }
  return counts;
}

/** The History header's words for them ("1 generating · 2 queued"), or "" when every entry is a picture. */
export function suiteQueueCountsText(counts: SuiteQueueCounts): string {
  const parts: Array<[number, string]> = [
    [counts.generating, "generating"],
    [counts.queued, "queued"],
    [counts.rendering, "still rendering"],
    [counts.failed, "failed"],
    [counts.interrupted, "not sent"],
  ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(" · ");
}

/** A row state's word, beside the row's kind ("Generate · Queued"). */
export const SUITE_STATE_WORD: Record<Exclude<SuiteRowState, "done">, string> = {
  generating: "Generating",
  queued: "Queued",
  rendering: "Still rendering",
  failed: "Failed",
  interrupted: "Not sent",
};

/** The request that makes a failed entry again, under the same id (so the result replaces it in History). */
export function suiteRetryRequest(entry: SuiteEntry): SuiteGenerateRequest {
  return {
    id: entry.id,
    kind: entry.kind,
    model: entry.model,
    resolution: entry.resolution,
    prompt: entry.prompt,
    ...(entry.aspectRatio ? { aspectRatio: entry.aspectRatio } : {}),
    ...(entry.sourceRefId ? { sourceRefId: entry.sourceRefId } : {}),
    ...(!entry.sourceRefId && entry.sourcePath ? { sourcePath: entry.sourcePath } : {}),
    ...(entry.refIds.length ? { refIds: entry.refIds } : {}),
    ...(entry.styleId ? { styleId: entry.styleId } : {}),
    ...(entry.params && Object.keys(entry.params).length ? { params: entry.params } : {}),
    ...(typeof entry.quotedCredits === "number" ? { quotedCredits: entry.quotedCredits } : {}),
  };
}
