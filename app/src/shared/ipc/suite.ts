/**
 * Image Generation & Editing Suite types (Spec 01).
 *
 * Domain module of `shared/ipc.ts`; the barrel re-exports everything, so
 * `../shared/ipc.js` import paths are unchanged.
 *
 * The suite is vendor-blind: it only knows `MediaProvider`-shaped concepts
 * (a namespaced model id, a resolution, an aspect ratio, a params bag) and
 * production-relative output paths served over `cascade-media://`. No vendor
 * id ever appears in this file, so a new backend needs zero suite changes.
 */
import { stripStyleParagraph } from "../prompt-grammar.js";
import type { GenParams, PendingImageGen } from "./graph.js";
import { imageAspectRatio, type CustomRef, type ImageGenAspectRatio, type Production } from "./production.js";

/** The suite's three modes: generate from a prompt, edit an image with a
 *  prompt, or upscale an image (no prompt — an upscale-capable model). */
export type SuiteMode = "generate" | "edit" | "upscale";

/** One immutable generation/edit result in the suite timeline. */
export interface SuiteEntry {
  /** Stable id. The page that sends a job chooses it (`SuiteGenerateRequest.id`), so the page, the queue's job and
   *  History all name the same job from the moment it is queued; main makes one when none is given. */
  id: string;
  /**
   * The suite image this one was made from: an Edit's or Upscale's source, when that source is a suite image
   * (`suiteSourceParentId`). Null for a Generate, and for an edit of a reference or a frame. History and pruning work
   * it out from `sourcePath` rather than trusting this field: files written before 2026-12-08 hold the image that was
   * selected at submit time here, which was only filing.
   */
  parentId: string | null;
  kind: SuiteMode;
  /** ISO timestamp. */
  createdAt: string;
  /** Provider-namespaced model id actually submitted (opaque here). */
  model: string;
  resolution: string;
  aspectRatio?: ImageGenAspectRatio;
  prompt: string;
  /** Resolved `@[name]` tag names present in `prompt` at submit time. */
  promptRefs: string[];
  /** Production-relative path of the output (`cascade-media://` serves it). */
  outputPath: string;
  /** A vendor job that outlived the submit call (wait timed out or the
   *  finished image couldn't be downloaded). The result is reclaimable via
   *  `recheckSuiteEntry` without paying for a second generation — the same
   *  receipt the storyboard keeps on a shot. While present, `outputPath`
   *  is empty (no file on disk yet). */
  pending?: PendingImageGen;
  /** Source reference id for edits; absent for pure generations. */
  sourceRefId?: string;
  /** Source image path for edits when the source isn't a production reference
   *  (a node-graph frame or a shot's board frame). Production-relative. */
  sourcePath?: string;
  /** Reference ids passed in at submit time. */
  refIds: string[];
  /** Generate mode: the production style applied (text + look frame). */
  styleId?: string;
  params?: GenParams;
  /** Live credit quote captured at submit time (display only). */
  quotedCredits?: number;
  /** Why the job failed, in the provider's words when it gave any. With no `outputPath` and no `pending` the entry is
   *  a failed job kept in History (Try again, Delete). Beside a `pending` receipt it is only why the wait ended: the
   *  job is still fetched. */
  error?: string | null;
  /** Beside a `pending` receipt: the job's cost is in Expenses already (its own call recorded it and got the
   *  picture; only saving the picture failed), so the fetch that lands it must not record it again. */
  paid?: true;
}

/** What History shows an entry as. `rendering`: the provider has the job and its result is fetched when it is ready
 *  (the wait that sent it is over, or Cascade was closed meanwhile). Whether a job of this window's queue is still
 *  waiting for it ("generating") is the queue's knowledge, not the entry's. */
export type SuiteEntryState = "done" | "rendering" | "failed";

export function suiteEntryState(entry: Pick<SuiteEntry, "outputPath" | "pending" | "error">): SuiteEntryState {
  if (entry.pending) return "rendering";
  return entry.outputPath ? "done" : "failed";
}

/** The page's own part of a session: what is being typed and which picture is shown. History (`entries`) is main's
 *  and is never written from a page: a page's copy of it is older than main's the moment a job it did not send, or
 *  sent before it was reopened, finishes (2026-12-17: pictures were made, saved, and then dropped from History by the
 *  page's next save). */
export interface SuiteSessionState {
  draft: SuiteDraft;
  selectedId: string | null;
}

/** Told to every window when main changes a production's History (`suite:changed`). */
export interface SuiteChanged {
  productionId: string;
  entries: SuiteEntry[];
}

/** An entry id a page may choose: short, and safe as a file-free key. */
export const SUITE_ENTRY_ID = /^[A-Za-z0-9._-]{1,80}$/;

/** A fresh entry id (the page's, or main's for a request that names none). */
export function newSuiteEntryId(): string {
  return `suite-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The prompt-panel draft, persisted so it survives tab switches and restarts. */
export interface SuiteDraft {
  mode: SuiteMode;
  prompt: string;
  model: string;
  resolution: string;
  aspectRatio?: ImageGenAspectRatio;
  refIds: string[];
  sourceRefId?: string;
  /** Production-relative source image when editing a non-reference frame. */
  sourcePath?: string;
  /** Generate mode: the Design style to apply (its text + look frame). */
  styleId?: string;
  params?: GenParams;
  /** Cast & Sets: the bible entity this draft is creating a reference for.
   *  On "Save as reference" the new reference auto-maps to it. Persisted
   *  with the draft so the round-trip survives leaving the suite. */
  pendingEntity?: string;
}

/** A handoff payload from an existing popup into the suite (not persisted). */
export type SuiteSeed = SuiteDraft;

/** Persisted per-production suite state. */
export interface SuiteSession {
  version: 1;
  entries: SuiteEntry[];
  /** Timeline selection restored on reopen. */
  selectedId: string | null;
  draft: SuiteDraft;
}

/** Where a suite entry's output is exported to: the production's references
 *  (a citable reference). A shot's frame goes through `useSuiteEntryAsFrame`. */
export type SuiteExportTarget = "references";

/** One suite submit. The suite is vendor-blind — `model` is a namespaced id
 *  the active `MediaProvider` resolves (or "auto"/empty for the house
 *  default). */
export interface SuiteGenerateRequest {
  /** The id of the History entry this job makes (`SUITE_ENTRY_ID`), chosen by the sender. A request sent again with
   *  the id of a job that failed replaces that entry (Try again, the queue's Retry); one whose entry is in History or
   *  still rendering at the provider is refused, so a replayed request is never paid for twice. */
  id?: string;
  kind: SuiteMode;
  model: string;
  resolution: string;
  aspectRatio?: ImageGenAspectRatio;
  prompt: string;
  /** Edit mode: the reference whose current image is the source. */
  sourceRefId?: string;
  /** Edit mode: a production-relative source image path (non-reference frame).
   *  Ignored when `sourceRefId` is set. */
  sourcePath?: string;
  /** Extra reference ids to upload (beyond @tag auto-resolution). */
  refIds?: string[];
  /** Generate mode: the production style to apply — its prompt text becomes the
   *  Style paragraph and, when the style owns a look frame, the frame is
   *  uploaded at reference 0 with the shared LOOK clause prepended (the same
   *  cohesion storyboard generation uses). Ignored for edit/upscale. */
  styleId?: string;
  params?: GenParams;
  /** Live credit quote captured by the renderer (display only). */
  quotedCredits?: number;
}

/** Result of a suite export: the created reference, the production-relative
 *  path of the exported file, and the updated production. */
export interface SuiteExportResult {
  path: string;
  ref: CustomRef | null;
  production: Production;
}

/** Result of "Use as frame for shot": the shot's number and the production it was saved in. */
export interface SuiteFrameResult {
  shotNumber: string;
  production: Production;
}

/** Upper bound on stored entries per production — oldest leaf entries are
 *  pruned first so a long-running suite can't grow the session file forever. */
export const SUITE_ENTRY_CAP = 500;

const samePath = (a: string, b: string): boolean => a.replace(/\\/g, "/") === b.replace(/\\/g, "/");

/**
 * The suite image an entry was made from, or null: the entry (not itself) whose output is this entry's `sourcePath`.
 * A Generate never has one, whatever was selected when it was made, and neither does an edit of a reference or a frame
 * (its source is not in the suite). The one rule for History, pruning and the parent `suite:generate` records.
 * The source was made before the entry (`createdAt` absent: the entry is being made now): a file name freed by a
 * deletion and given to a later picture does not make that picture the parent of an older edit.
 */
export function suiteSourceParentId(entry: Pick<SuiteEntry, "id" | "kind" | "sourcePath"> & { createdAt?: string }, entries: readonly SuiteEntry[]): string | null {
  if (entry.kind === "generate" || !entry.sourcePath) return null;
  let source: SuiteEntry | null = null;
  for (const e of entries) {
    if (e.id === entry.id || !e.outputPath || !samePath(e.outputPath, entry.sourcePath)) continue;
    if (entry.createdAt !== undefined && e.createdAt > entry.createdAt) continue;
    if (!source || e.createdAt > source.createdAt) source = e;
  }
  return source?.id ?? null;
}

/** The empty draft the suite starts from (also the seed fallback). */
export function emptySuiteDraft(): SuiteDraft {
  return { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] };
}

/** The draft that exactly replays one timeline entry: every field comes from
 *  the entry (absent optionals stay absent — never leaked from whatever draft
 *  was showing before), so selecting an image always displays the prompt,
 *  model, and settings that were actually used for it. Edit entries never
 *  carry a style (see the suite's edit flow), so their style id is dropped. */
export function draftFromSuiteEntry(entry: SuiteEntry): SuiteDraft {
  const draft: SuiteDraft = {
    mode: entry.kind,
    // Edit prompts never carry a style — a legacy entry stored before that
    // rule replays without its Style paragraph.
    prompt: entry.kind === "edit" ? stripStyleParagraph(entry.prompt) : entry.prompt,
    model: entry.model,
    resolution: entry.resolution,
    refIds: [...entry.refIds],
  };
  if (entry.aspectRatio) draft.aspectRatio = entry.aspectRatio;
  if (entry.sourceRefId) draft.sourceRefId = entry.sourceRefId;
  else if (entry.sourcePath) draft.sourcePath = entry.sourcePath;
  if (entry.kind === "generate" && entry.styleId) draft.styleId = entry.styleId;
  if (entry.params) draft.params = { ...entry.params };
  return draft;
}

/** A fresh, empty session document. */
export function emptySuiteSession(): SuiteSession {
  return { version: 1, entries: [], selectedId: null, draft: emptySuiteDraft() };
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

function normalizeParams(v: unknown): GenParams | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: GenParams = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string") out[k] = val;
    else if (typeof val === "number" || typeof val === "boolean") out[k] = String(val);
    else if (Array.isArray(val) && val.every((e) => typeof e === "string")) out[k] = val.join(",");
  }
  return Object.keys(out).length ? out : undefined;
}

/** Coerce a stored/legacy mode to the current union (unknown → "generate"). */
function normalizeSuiteMode(v: unknown): SuiteMode {
  return v === "edit" ? "edit" : v === "upscale" ? "upscale" : "generate";
}

export function normalizeSuiteDraft(raw: unknown): SuiteDraft {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const draft: SuiteDraft = {
    mode: normalizeSuiteMode(d.mode),
    prompt: typeof d.prompt === "string" ? d.prompt.slice(0, 8000) : "",
    model: typeof d.model === "string" ? d.model : "",
    resolution: typeof d.resolution === "string" && d.resolution ? d.resolution : "1k",
    refIds: stringList(d.refIds),
  };
  const aspect = imageAspectRatio(d.aspectRatio);
  if (aspect) draft.aspectRatio = aspect;
  if (typeof d.sourceRefId === "string" && d.sourceRefId) draft.sourceRefId = d.sourceRefId;
  if (typeof d.sourcePath === "string" && d.sourcePath && isProductionRelative(d.sourcePath)) draft.sourcePath = d.sourcePath;
  if (typeof d.styleId === "string" && d.styleId) draft.styleId = d.styleId;
  if (typeof d.pendingEntity === "string" && d.pendingEntity.trim()) draft.pendingEntity = d.pendingEntity.trim().slice(0, 120);
  const params = normalizeParams(d.params);
  if (params) draft.params = params;
  return draft;
}

/** Coerce an untrusted pending-job receipt. A receipt with neither a job
 *  id nor a result URL can never be rechecked, so it normalizes away. */
function normalizePending(raw: unknown): PendingImageGen | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const historyId = typeof r.historyId === "string" && r.historyId ? r.historyId.slice(0, 200) : undefined;
  const url = typeof r.url === "string" && /^https?:\/\//.test(r.url) ? r.url.slice(0, 4000) : undefined;
  if (!historyId && !url) return undefined;
  const pending: PendingImageGen = {
    ...(historyId ? { historyId } : {}),
    ...(url ? { url } : {}),
    prompt: typeof r.prompt === "string" ? r.prompt.slice(0, 8000) : "",
    model: typeof r.model === "string" ? r.model.slice(0, 200) : "",
    at: typeof r.at === "string" && r.at ? r.at : new Date(0).toISOString(),
  };
  if (typeof r.resolution === "string" && r.resolution) pending.resolution = r.resolution.slice(0, 40);
  if (typeof r.aspectRatio === "string" && r.aspectRatio) pending.aspectRatio = r.aspectRatio.slice(0, 20);
  if (typeof r.quality === "string" && r.quality) pending.quality = r.quality.slice(0, 40);
  const refHashes = stringList(r.refHashes).slice(0, 32);
  if (refHashes.length) pending.refHashes = refHashes;
  const refUrls = stringList(r.refUrls).filter((u) => /^https?:\/\//.test(u)).slice(0, 32);
  if (refUrls.length) pending.refUrls = refUrls;
  // The options the job was sent with: a fetched picture is priced with them, as its own call would have been.
  // (They were dropped here, so a fetch recorded the cost of the model's defaults.)
  if (r.params && typeof r.params === "object" && !Array.isArray(r.params)) {
    const params: NonNullable<PendingImageGen["params"]> = {};
    for (const [k, val] of Object.entries(r.params as Record<string, unknown>).slice(0, 64)) {
      if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") params[k] = val;
      else if (Array.isArray(val) && val.every((x) => typeof x === "string")) params[k] = val as string[];
    }
    if (Object.keys(params).length) pending.params = params;
  }
  return pending;
}

function normalizeEntry(raw: unknown): SuiteEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== "string" || !e.id) return null;
  const pending = normalizePending(e.pending);
  const failed = typeof e.error === "string" && !!e.error;
  // A finished entry must name a real output file. A pending entry has no file yet (its receipt is the durable
  // handle) and a failed one never gets one (its reason is what History shows), so those may carry "".
  if (!pending && !failed && (typeof e.outputPath !== "string" || !isProductionRelative(e.outputPath))) return null;
  if (typeof e.outputPath === "string" && e.outputPath && !isProductionRelative(e.outputPath)) return null;
  const entry: SuiteEntry = {
    id: e.id,
    parentId: typeof e.parentId === "string" && e.parentId ? e.parentId : null,
    kind: normalizeSuiteMode(e.kind),
    createdAt: typeof e.createdAt === "string" && e.createdAt ? e.createdAt : new Date(0).toISOString(),
    model: typeof e.model === "string" ? e.model : "",
    resolution: typeof e.resolution === "string" && e.resolution ? e.resolution : "1k",
    prompt: typeof e.prompt === "string" ? e.prompt.slice(0, 8000) : "",
    promptRefs: stringList(e.promptRefs),
    outputPath: typeof e.outputPath === "string" ? e.outputPath : "",
    ...(pending ? { pending } : {}),
    refIds: stringList(e.refIds),
  };
  const aspect = imageAspectRatio(e.aspectRatio);
  if (aspect) entry.aspectRatio = aspect;
  if (typeof e.sourceRefId === "string" && e.sourceRefId) entry.sourceRefId = e.sourceRefId;
  if (typeof e.sourcePath === "string" && e.sourcePath && isProductionRelative(e.sourcePath)) entry.sourcePath = e.sourcePath;
  if (typeof e.styleId === "string" && e.styleId) entry.styleId = e.styleId;
  const params = normalizeParams(e.params);
  if (params) entry.params = params;
  if (typeof e.quotedCredits === "number" && Number.isFinite(e.quotedCredits)) entry.quotedCredits = e.quotedCredits;
  if (typeof e.error === "string" && e.error) entry.error = e.error.slice(0, 2000);
  if (pending && e.paid === true) entry.paid = true;
  return entry;
}

/** Coerce an untrusted session payload to the current shape. Never throws —
 *  a corrupt file / IPC payload yields an empty session (the caller logs). */
export function normalizeSuiteSession(raw: unknown): SuiteSession {
  if (!raw || typeof raw !== "object") return emptySuiteSession();
  const s = raw as Record<string, unknown>;
  const entries = Array.isArray(s.entries)
    ? s.entries.map(normalizeEntry).filter((e): e is SuiteEntry => e !== null)
    : [];
  const selectedId = typeof s.selectedId === "string" && entries.some((e) => e.id === s.selectedId) ? s.selectedId : null;
  return { version: 1, entries, selectedId, draft: normalizeSuiteDraft(s.draft) };
}

/** True when `rel` is a safe production-relative path: non-empty, no NUL, and
 *  no `..` segment (which could escape the production root). The main-side
 *  `assetPath` re-checks containment; this is the cheap IPC-boundary guard. */
export function isProductionRelative(rel: unknown): rel is string {
  if (typeof rel !== "string" || !rel.trim() || rel.includes("\0")) return false;
  if (rel.startsWith("/") || rel.startsWith("\\") || /^[a-zA-Z]:/.test(rel)) return false;
  const parts = rel.split(/[\\/]+/);
  return parts.every((seg) => seg !== "..");
}

/** Prune a session to the entry cap, dropping oldest leaf entries first (an
 *  entry nothing branches from); roots protect their descendants. Returns the
 *  pruned session (or the input when already within cap). */
export function pruneSuiteSession(session: SuiteSession): SuiteSession {
  if (session.entries.length <= SUITE_ENTRY_CAP) return session;
  const order = [...session.entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const kept = new Set(session.entries.map((e) => e.id));
  // Each entry's parent by what it was made from (never by the stored, possibly selection-made `parentId`).
  const parentOf = new Map(session.entries.map((e) => [e.id, suiteSourceParentId(e, session.entries)]));
  const remainingChildren = (id: string): boolean =>
    session.entries.some((c) => parentOf.get(c.id) === id && kept.has(c.id));
  // Repeat passes: removing a leaf can turn its parent into one.
  let changed = true;
  while (kept.size > SUITE_ENTRY_CAP && changed) {
    changed = false;
    for (const e of order) {
      if (kept.size <= SUITE_ENTRY_CAP) break;
      if (!kept.has(e.id) || remainingChildren(e.id)) continue;
      kept.delete(e.id);
      changed = true;
    }
  }
  if (kept.size === session.entries.length) return session;
  const entries = session.entries.filter((e) => kept.has(e.id));
  const selectedId = session.selectedId && kept.has(session.selectedId) ? session.selectedId : null;
  return { ...session, entries, selectedId };
}
