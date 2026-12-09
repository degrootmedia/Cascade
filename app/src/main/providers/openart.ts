/**
 * OpenArtClient — the OpenArt MCP server's domain module.
 *
 * Owns the whole OpenArt vertical slice that previously lived inside
 * index.ts's registerIpc() closure: model discovery, live form-schema
 * introspection, per-model option assignment, async image/video generation
 * (including the PENDING-submission → wait/poll loop), project resolution, and
 * the per-model video-options cache. index.ts only wires IPC channels to this
 * module — nothing here touches Electron.
 *
 * The McpManager is injected via the constructor, which is the seam: a fake
 * manager substitutes for the live server in tests, so the module's interface
 * IS the test surface.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { McpManager } from "../mcp.js";
import { assetPath, writeShotVideo, type ImageGenFn, type GenerationRef } from "../pipeline.js";
import { citePrompt, citeSourceTag, isAudioRef, resolvePromptRefs, styleRefNames } from "./refs.js";
import { downloadBytes, tryDownloadBytes, DownloadError, ResultUnavailableError } from "./download.js";
import { GenerationFailedError } from "./job-outcome.js";
import type { MediaProvider, ProviderEmit } from "./types.js";
import { uploadDataUrlReference } from "../openart-upload.js";
import {
  OPENART_JOB_DONE_RX,
  describeOpenArtDurations,
  extractOpenArtVideoOptions,
  openArtCreationResultUrls,
  openArtCreationStatus,
  openArtDurationNumber as durationNumber,
  openArtLooksLikeResolution,
  openArtSchemaFromProps,
  parseOpenArtFormProperties,
  parseOpenArtModels,
  shapeOpenArtModelChoices,
} from "./openart-core.js";
import {
  IMAGE_URI_EXT_RX,
  dataUrlToBytes,
  parseJsonLooseArray,
  parseJsonLooseObject,
  VIDEO_URI_EXT_RX,
} from "../../shared/prompt-grammar.js";
import { closestResolution, resolutionWeight } from "../../shared/resolution.js";
import type {
  CliModelSchema,
  GenerationCostRequest,
  ImageGenAspectRatio,
  ImageModelOptions,
  LedgerGenMeta,
  OpenArtBoardConfig,
  OpenArtModelChoice,
  ModelDiscoveryState,
  PendingImageGen,
  PendingVideoGen,
  Production,
  ProductionShot,
  VideoGenOptions,
  VideoModelOptions,
} from "../../shared/ipc.js";

const SERVER = "openart";

/** Strip the MCP namespace prefix (`openart__…`) from a tool key. */
const rawToolName = (n: string) => n.replace(/^openart__/, "");

/** The log-line callback generation flows emit through (mirrors productionEmit). */
export type OpenArtEmit = ProviderEmit;

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long to keep polling a video job before giving up. Video generation
 *  routinely takes several minutes, so this is far beyond the MCP per-call
 *  timeout (120 s) — a slow render must never look like a "connection
 *  timed out" error, and the finished clip must still be downloaded. */
const VIDEO_WAIT_DEADLINE_MS = 20 * 60_000;

/** The image wait cap per frame (~2.5 min). The OpenArt job keeps rendering
 *  server-side past this cap, so the historyId is recorded as pending and can
 *  be reclaimed by a recheck instead of paying for a second generation. */
const IMAGE_WAIT_DEADLINE_MS = 150_000;

/** How long one recheck probes a pending image job before reporting it as
 *  still rendering. A quick probe, not a fresh generation — if the frame
 *  isn't ready yet the user can recheck again later. */
const IMAGE_RECHECK_DEADLINE_MS = 60_000;

/** How long one video recheck probes a pending job before reporting it as
 *  still rendering (the Fetch button polls, it never blocks for minutes). */
const VIDEO_RECHECK_DEADLINE_MS = 60_000;

/** How long a video job may report itself finished without its output being
 *  fetchable before that is reported as a download failure. Covers the gap
 *  between the status flipping and the clip reaching the CDN; past it the
 *  job fails visibly (receipt kept) instead of polling out the whole wait. */
const VIDEO_RESULT_GRACE_MS = 30_000;

/** The user-facing failure for a finished OpenArt video whose clip couldn't
 *  be fetched. Never substituted with anything else from the reply. */
function videoUnavailableError(historyId: string, reason: string): ResultUnavailableError {
  const job = historyId ? ` (job ${historyId.slice(0, 8)}…)` : "";
  return new ResultUnavailableError(
    `The generated video could not be downloaded from OpenArt (${reason}) — it is visible on the OpenArt website. Use Fetch on the shot to try the download again${job}.`
  );
}

/** How long to wait between non-blocking image poll passes when the server
 *  doesn't tell us (`pollAfterSeconds`). */
const IMAGE_POLL_INTERVAL_MS = 4_000;

/** How long a successful model discovery is served from cache before the
 *  next list re-asks the server (mirrors the Higgsfield CLI catalog TTL). */
const MODEL_CATALOG_TTL_MS = 10 * 60_000;

/** Backoff between model-discovery attempts. Discovery runs against a live
 *  MCP session that may still be warming up (startup, reconnect), so one
 *  failure is never the final word. */
const MODEL_DISCOVERY_RETRY_DELAYS_MS: readonly number[] = [600, 1_800];

/** Thrown when an async OpenArt image job outlives the wait cap. The job is
 *  NOT dead — it keeps rendering server-side — so callers can record the
 *  historyId as pending and reclaim the finished image later. */
export class OpenArtImagePendingError extends Error {
  constructor(readonly historyId: string) {
    super(`OpenArt image generation timed out (${historyId.slice(0, 8)}…).`);
    this.name = "OpenArtImagePendingError";
  }
}

/** Thrown when OpenArt reports the job FAILED/CANCELLED — the job is dead and
 *  nothing can be reclaimed. Distinct from OpenArtImagePendingError so callers
 *  can avoid recording a dead job as pending. */
export class OpenArtImageFailedError extends GenerationFailedError {
  constructor(readonly historyId: string, status: string) {
    super(`OpenArt generation ${status.toLowerCase() || "failed"} (${historyId.slice(0, 8)}…).`);
    this.name = "OpenArtImageFailedError";
  }
}

/** Thrown when an async OpenArt video job outlives the wait cap. The job is
 *  NOT dead — it keeps rendering server-side (or finished but its result
 *  couldn't be downloaded) — so callers can record it as pending and fetch the
 *  finished clip later. */
export class OpenArtVideoPendingError extends Error {
  constructor(readonly historyId: string) {
    super(`OpenArt video generation timed out (${historyId.slice(0, 8)}…).`);
    this.name = "OpenArtVideoPendingError";
  }
}

/** Thrown when OpenArt reports a video job FAILED/CANCELLED — the job is dead
 *  and nothing can be reclaimed. Distinct from OpenArtVideoPendingError so
 *  callers avoid recording a dead job as pending. */
export class OpenArtVideoFailedError extends GenerationFailedError {
  constructor(readonly historyId: string, status: string) {
    super(`OpenArt video generation ${status.toLowerCase() || "failed"} (${historyId.slice(0, 8)}…).`);
    this.name = "OpenArtVideoFailedError";
  }
}

/** Identity of the references uploaded with a submission — their URLs and the
 *  SHA-1 of their bytes. A creation reply echoes these inputs (as URLs or as
 *  image content), so result extraction must never hand one back as the
 *  generated output (a slow job once "downloaded" its own source reference). */
interface InputExclusion {
  urls: Set<string>;
  hashes: Set<string>;
}

/** Minimal shape of an OpenArt project (from list or create). */
interface RawProject { id?: unknown; name?: unknown; canGenerate?: unknown }

/** Single-image start-frame field names in a video model's form schema. */
export const START_FRAME_KEY_RX = /^(startFrame|firstFrame|startImage|sourceImage|inputImage|referenceImage|imageRef|image)$/i;
/** Dedicated end-frame (in-betweening) field names in a video model's form
 *  schema. A model declaring one of these gets the end keyframe in its own
 *  slot; every other model still receives both frames via the array fallback. */
export const END_FRAME_KEY_RX = /^(endFrame|lastFrame|endImage|targetImage|outputImage)$/i;

/** A form key that looks like an array of reference media — the field every
 *  uploaded reference (images and dropped clips) is bound to. Covers the
 *  vendor's common spellings (`visualReferences`, `referenceImages`,
 *  `refImages`, `media`, `inputImages`, …); the start/end frame slots are
 *  excluded so a single-frame object field is never mistaken for the array. */
export const REFERENCE_ARRAY_KEY_RX = /reference|refs?|medias?|inputs?|image_?refs?|video_?refs?|images?|videos?|elements?/i;

/** The model form's array-shaped reference field key, or null when it declares
 *  none. Shared by the binder and the mode picker so a ref-carrying submission
 *  never lands on a form that would silently drop the references. */
export function referenceArrayKey(props: Record<string, unknown>): string | null {
  for (const key of Object.keys(props)) {
    if (!REFERENCE_ARRAY_KEY_RX.test(key)) continue;
    // A dedicated audio array carries sound, not visuals — binding images
    // there would misroute every reference. `audioArrayKey` owns it.
    if (/audio|sound/i.test(key)) continue;
    // `elementTypes`/`mediaTypes` list the accepted kinds, not the media.
    if (/type/i.test(key)) continue;
    if (START_FRAME_KEY_RX.test(key) || END_FRAME_KEY_RX.test(key)) continue;
    const p = props[key] as { type?: string; items?: unknown } | undefined;
    if (!p) continue;
    if (p.type === "array" || p.items) return key;
  }
  return null;
}

/** The form key `videoRefsAssign` would fill with the end keyframe (first
 *  non-array match), or null when the schema declares no dedicated end-frame
 *  slot. Shared by the submit path and the capability probe so the two can
 *  never disagree about what "accepts an end frame" means. */
export function endFrameSlotKey(props: Record<string, unknown>): string | null {
  for (const key of Object.keys(props)) {
    if (!END_FRAME_KEY_RX.test(key)) continue;
    const p = props[key] as { type?: string; items?: unknown } | undefined;
    if (!p) continue;
    if (p.type === "array" || p.items) continue;
    return key;
  }
  return null;
}

/** The model form's dedicated array-shaped AUDIO reference field key
 *  (`audioReferences`, `audioRefs`, `sounds`, …), or null when it declares
 *  none. Boolean audio toggles (`generateAudio`) never match — the field
 *  must be array-shaped to carry uploaded references. */
export function audioArrayKey(props: Record<string, unknown>): string | null {
  for (const key of Object.keys(props)) {
    if (!/audio|sound/i.test(key)) continue;
    if (/type/i.test(key)) continue;
    const p = props[key] as { type?: string; items?: unknown } | undefined;
    if (!p) continue;
    if (p.type === "array" || p.items) return key;
  }
  return null;
}

/** Fit the uploaded visual references into the video model's reference field.
 *
 *  Two shapes, chosen by `opts.frames` — plus a references-only shape:
 *   - Normal image/text-to-video (default): the source frame fills the
 *     start-frame slot (image2video forms mark it required — a submission
 *     without it is rejected) and every reference — the frame, @[name]
 *     artwork, and any dropped video clips — also rides the array-style
 *     visualReferences field. The END-frame slot is never touched, so a second
 *     reference can't be mistaken for an end keyframe.
 *   - In-betweener (`frames: true`): the start/end keyframe pair binds to the
 *     model's dedicated startFrame/endFrame object slots (falling back to the
 *     array when a slot is absent), since a start→end interpolation is exactly
 *     what those slots are for.
 *   - References-only (`refsOnly: true`, the shot-sequence canvas): no frame
 *     slot is set — every input rides the array field, like OpenArt's
 *     element/reference modes expect for peer-frame timelines.
 *
 *  Returns null when no reference field is found — the caller then falls back
 *  to `params.visualReferences`.
 *
 *  For an object-shaped frame field, EVERY schema sub-property is filled
 *  from the uploaded reference (exact field name first, then the conventional
 *  aliases). Schemas like Grok's `startFrame {type,label,url,id}` require
 *  `type` and `label`; mapping only url/id dropped them and the server rejected
 *  the frame with `startFrame.type: expected "image"`. */
export function videoRefsAssign(
  refs: Record<string, unknown>[],
  props: Record<string, unknown>,
  opts?: { frames?: boolean; refsOnly?: boolean }
): Record<string, unknown> | null {
  if (!refs.length) return null;
  // Audio references bind separately from visuals: a dedicated audio
  // field when the form declares one, never a frame slot. Without a
  // dedicated field they ride the visual array as typed elements
  // (the vendor's own visualReference shape carries `type: "audio"`).
  const audioRefs = refs.filter((r) => String(r.type ?? "").toLowerCase() === "audio");
  const visualRefs = audioRefs.length ? refs.filter((r) => String(r.type ?? "").toLowerCase() !== "audio") : refs;
  const audioKey = audioRefs.length ? audioArrayKey(props) : null;
  const arrayRefs = audioKey ? visualRefs : refs;
  const withAudio = (bound: Record<string, unknown>): Record<string, unknown> =>
    audioKey ? { ...bound, [audioKey]: audioRefs } : bound;
  // Reference mode (every generation surface): the array field only. A
  // form with NO reference array falls through to a lone start-frame
  // binding below — never start slot + array together.
  let startOnlyFallback = false;
  if (opts?.refsOnly === true) {
    const refKey = referenceArrayKey(props);
    if (refKey) return withAudio(arrayRefs.length ? { [refKey]: arrayRefs } : {});
    startOnlyFallback = true;
  }
  const keys = Object.keys(props);
  const fillObject = (ref: Record<string, unknown>, properties: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const pk of Object.keys(properties)) {
      const name = pk.toLowerCase().replace(/[_-]/g, "");
      if (name === "type" || name === "kind") out[pk] = ref.type ?? "image";
      else if (name === "label" || name === "name" || name === "title") out[pk] = String(ref.label ?? ref.name ?? "");
      else if (/imageurl|image|url|src|uri|path/.test(name)) out[pk] = String(ref.url ?? ref.accessURL ?? "");
      else if (/referenceid|refid|^id$/.test(name)) out[pk] = String(ref.id ?? "");
      else if (ref[pk] !== undefined) out[pk] = ref[pk];
    }
    return out;
  };
  const out: Record<string, unknown> = {};
  const frameRef = visualRefs[0] ?? refs[0];
  // Pass 1a: the single start-frame object field (the common image2video shape)
  // — the source frame, required by image2video forms in every mode.
  for (const key of keys) {
    if (!START_FRAME_KEY_RX.test(key)) continue;
    const p = props[key] as { type?: string; items?: unknown; properties?: Record<string, unknown> } | undefined;
    if (!p) continue;
    if (p.type === "array" || p.items) { /* array-shaped — handle in pass 2 */ continue; }
    if (p.properties && typeof p.properties === "object") {
      const filled = fillObject(frameRef as Record<string, unknown>, p.properties);
      out[key] = Object.keys(filled).length ? filled : frameRef;
    } else {
      out[key] = frameRef;
    }
    break;
  }
  // Pass 1b: end-frame object field — in-betweening ONLY. Normal generation must
  // never set it, else a second reference becomes an accidental end keyframe.
  // Models without this slot still get both frames through the pass-2 fallback.
  let endFilled = false;
  if (opts?.frames === true && refs.length > 1) {
    const endKey = endFrameSlotKey(props);
    if (endKey) {
      const p = props[endKey] as { properties?: Record<string, unknown> } | undefined;
      if (p?.properties && typeof p.properties === "object") {
        const filled = fillObject(refs[1] as Record<string, unknown>, p.properties);
        out[endKey] = Object.keys(filled).length ? filled : refs[1];
      } else {
        out[endKey] = refs[1];
      }
      endFilled = true;
    }
  }
  if (startOnlyFallback) return Object.keys(out).length || audioKey ? withAudio(out) : null;
  if (opts?.frames === true && Object.keys(out).length && (refs.length < 2 || endFilled)) return withAudio(out);
  // Pass 2: array-style reference fields — every ref (the source frame plus
  // extras) so positional citation stays aligned and video clips upload. The
  // field name varies by vendor (`visualReferences`, `referenceImages`, …),
  // so scan for any array-shaped reference field.
  const refKey = referenceArrayKey(props);
  if (refKey) return withAudio(arrayRefs.length ? { ...out, [refKey]: arrayRefs } : out);
  return Object.keys(out).length || audioKey ? withAudio(out) : null;
}

/** Fold a param name for alias matching (`negative_prompt` = `negativePrompt`). */
const foldParamName = (s: string): string => s.toLowerCase().replace(/[_-]+/g, "");

/**
 * The model-specific params a submission may carry: the subset of `values`
 * (a node's stored options, keyed by flag/name/alias) that the model's live
 * form actually declares, re-keyed to the form's own property names and
 * coerced to the declared shapes. Undeclared keys are never sent (a stale
 * pick from a previous model must not leak into the next submission), enum
 * values the form does not list are dropped rather than guessed, and keys
 * the dedicated assigners already own (`owned`) are left to them. Media /
 * reference / frame-slot fields are skipped - the reference binders own
 * them. With no form (unreadable), `props` is empty and nothing is
 * forwarded: an unknown schema cannot prove a key is declared.
 */
export function declaredParamsAssign(
  props: Record<string, unknown>,
  values: Record<string, string | number | boolean | string[]> | undefined,
  owned: ReadonlySet<string> = new Set()
): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  if (!values || !Object.keys(values).length) return out;
  const folded = new Map<string, string | number | boolean | string[]>();
  for (const [k, v] of Object.entries(values)) {
    const f = foldParamName(k);
    if (!folded.has(f)) folded.set(f, v);
  }
  for (const key of Object.keys(props)) {
    if (owned.has(key)) continue;
    const fk = foldParamName(key);
    if (fk === "prompt") continue;
    if (START_FRAME_KEY_RX.test(key) || END_FRAME_KEY_RX.test(key)) continue;
    const p = props[key] as {
      type?: string; enum?: unknown[]; items?: unknown; properties?: unknown;
      minimum?: unknown; maximum?: unknown; oneOf?: unknown[]; anyOf?: unknown[];
    } | undefined;
    if (!p) continue;
    if (p.type === "object" || p.properties) continue;
    const isArray = p.type === "array" || p.items !== undefined;
    if (isArray && (REFERENCE_ARRAY_KEY_RX.test(key) || /audio|sound/i.test(key))) continue;
    const v = key in values ? values[key] : folded.get(fk);
    if (v === undefined || v === null || v === "") continue;
    // Closed value set (enum / oneOf / anyOf consts): only a listed literal
    // may be sent, in the form's own spelling (and type).
    const closed: unknown[] = [];
    if (Array.isArray(p.enum)) closed.push(...p.enum);
    for (const c of [...(p.oneOf ?? []), ...(p.anyOf ?? [])]) {
      const entry = c as { const?: unknown; enum?: unknown[] } | null | undefined;
      if (entry?.const !== undefined) closed.push(entry.const);
      if (Array.isArray(entry?.enum)) closed.push(...entry.enum);
    }
    if (isArray) {
      let items = (Array.isArray(v) ? v : [v]).map((e) => String(e).trim()).filter(Boolean);
      if (closed.length) {
        const canon = new Map(closed.map((e) => [String(e).toLowerCase(), String(e)]));
        items = items.map((i) => canon.get(i.toLowerCase())).filter((e): e is string => e !== undefined);
      }
      if (items.length) out[key] = items;
      continue;
    }
    if (Array.isArray(v)) continue; // repeatable value for a scalar field - corrupt shape
    if (closed.length) {
      const match = closed.find((e) => String(e).toLowerCase() === String(v).trim().toLowerCase());
      if (match !== undefined && (typeof match === "string" || typeof match === "number" || typeof match === "boolean")) out[key] = match;
      continue;
    }
    const t = String(p.type ?? "").toLowerCase();
    if (/bool/.test(t)) {
      out[key] = v === true || v === 1 || String(v).trim() === "1" || String(v).trim().toLowerCase() === "true";
    } else if (/int|number|float|double|decimal/.test(t)) {
      let n = typeof v === "number" ? v : Number(String(v).trim());
      if (!Number.isFinite(n)) continue;
      if (/int/.test(t)) n = Math.round(n);
      if (typeof p.minimum === "number") n = Math.max(p.minimum, n);
      if (typeof p.maximum === "number") n = Math.min(p.maximum, n);
      out[key] = n;
    } else if (typeof v === "string") {
      const s = v.trim();
      if (s) out[key] = s;
    } else {
      out[key] = v;
    }
  }
  return out;
}

export class OpenArtClient implements MediaProvider {
  readonly id = "openart" as const;
  readonly displayName = "OpenArt";

  /** True when the connected MCP surface exposes OpenArt image generation. */
  isAvailable(): boolean {
    return this.findTool(/^openart_.*generate.*image$/i) !== null;
  }
  private readonly videoOptionsCache = new Map<string, { o: VideoModelOptions | null; at: number }>();
  /** The last successful model discovery. Kept (and served, marked stale)
   *  when a later discovery fails or comes back empty, so a transient MCP
   *  hiccup never drops every picker to zero models. */
  private lastGoodModels: { choices: OpenArtModelChoice[]; at: number } | null = null;
  /** Set by refreshProbes: the next list re-discovers even inside the TTL. */
  private discoveryStale = false;
  /** In-flight discovery, shared by concurrent callers (one server round
   *  trip per burst, like the Higgsfield CLI catalog fetch). */
  private discoveryFetch: Promise<OpenArtModelChoice[]> | null = null;
  /** The discovery truth Settings shows next to the connection state. */
  private discovery: ModelDiscoveryState = { state: "idle", modelCount: 0, stale: false };
  private readonly VIDEO_OPTIONS_NULL_TTL_MS = 2 * 60_000;

  /** Drop cached video-option probes (dev customizer refresh). */
  refreshProbes(): void {
    this.videoOptionsCache.clear();
    // A manual refresh also forces model re-discovery on the next list —
    // the last good list stays on offer until the fresh one lands.
    this.discoveryStale = true;
  }

  /** A recorder (the expenses ledger) that observes every successful
   *  generation with its resolved metadata. Injected so the tally is testable
   *  at the same seam as the McpManager fake. */
  constructor(
    private readonly mcp: McpManager,
    private readonly recorder?: { onGeneration: (meta: LedgerGenMeta) => void },
    /** Discovery tuning (tests shrink the retry backoff to zero). */
    private readonly discoveryOpts: { retryDelaysMs?: readonly number[]; catalogTtlMs?: number } = {}
  ) {}

  /** Fire the generation recorder; a tally write must never break a
   *  generation, so recorder errors are non-fatal. */
  private fireGeneration(meta: LedgerGenMeta): void {
    try {
      this.recorder?.onGeneration(meta);
    } catch {
      /* ignored */
    }
  }

  // ---- tool discovery -------------------------------------------------------

  /** The first connected OpenArt tool whose raw name matches `pattern`, or null. */
  private findTool(pattern: RegExp): string | null {
    for (const key of Object.keys(this.mcp.getTools())) {
      const raw = rawToolName(key);
      if (pattern.test(raw)) return raw;
    }
    return null;
  }

  // ---- model discovery ------------------------------------------------------

  /** Parse the OpenArt model-list reply into dropdown choices. */
  private parseOpenArtModels(raw: string): Array<Record<string, unknown>> {
    return parseOpenArtModels(raw);
  }

  /** Shape the OpenArt model list into dropdown choices. */
  private shapeModelChoices(raw: string): OpenArtModelChoice[] {
    return shapeOpenArtModelChoices(raw);
  }

  /** The discovery truth for Settings: connection state alone must never
   *  claim health while zero models are loaded. */
  modelDiscovery(): ModelDiscoveryState {
    return { ...this.discovery };
  }

  /** The OpenArt model dropdown, resolved from the connected server.
   *
   *  Discovery is cached (TTL), retried with backoff, and failure-tolerant:
   *  a failed or empty discovery keeps serving the last good list (marked
   *  stale in `modelDiscovery()`) instead of dropping every picker to
   *  zero, and only a failure with no previous success throws — preserving
   *  the loud error first-run callers already handle. An empty parse is a
   *  failure, not an empty catalog (a signed-in catalog is never empty;
   *  an unparseable reply once read as "no models" everywhere). */
  private async cachedModelChoices(): Promise<OpenArtModelChoice[]> {
    const ttl = this.discoveryOpts.catalogTtlMs ?? MODEL_CATALOG_TTL_MS;
    if (!this.discoveryStale && this.lastGoodModels && Date.now() - this.lastGoodModels.at < ttl) {
      return this.lastGoodModels.choices;
    }
    if (!this.discoveryFetch) {
      let tracked: Promise<OpenArtModelChoice[]>;
      tracked = this.discoverModels().finally(() => {
        if (this.discoveryFetch === tracked) this.discoveryFetch = null;
      });
      this.discoveryFetch = tracked;
    }
    return this.discoveryFetch;
  }

  /** One full discovery pass: attempts with backoff until a non-empty
   *  catalog lands, then the last-good / throw contract above. */
  private async discoverModels(): Promise<OpenArtModelChoice[]> {
    const delays = this.discoveryOpts.retryDelaysMs ?? MODEL_DISCOVERY_RETRY_DELAYS_MS;
    this.discovery = { ...this.discovery, state: "loading" };
    let lastError: Error | null = null;
    let lastWasEmpty = false;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      if (attempt > 0) await sleepMs(delays[attempt - 1]);
      try {
        const choices = await this.fetchModelChoicesOnce();
        if (choices.length) {
          this.lastGoodModels = { choices, at: Date.now() };
          this.discoveryStale = false;
          this.discovery = { state: "ok", modelCount: choices.length, stale: false, updatedAt: Date.now() };
          return choices;
        }
        lastWasEmpty = true;
        lastError = new Error("OpenArt returned no models — the server is connected, but its model list came back empty.");
      } catch (e) {
        lastWasEmpty = false;
        lastError = e instanceof Error ? e : new Error(String(e));
      }
    }
    const kept = this.lastGoodModels?.choices ?? [];
    this.discovery = {
      state: lastWasEmpty ? "empty" : "error",
      modelCount: kept.length,
      stale: kept.length > 0,
      error: lastError ? String(lastError.message ?? lastError).replace(/^Error:\s*/, "") : undefined,
      updatedAt: Date.now(),
    };
    if (kept.length) return kept;
    throw lastError ?? new Error("OpenArt model discovery failed.");
  }

  /** The OpenArt model dropdown, resolved from the connected server. */
  async listModelChoices(): Promise<OpenArtModelChoice[]> {
    return this.cachedModelChoices();
  }

  /** One raw model-list round trip (no cache, no retry). */
  private async fetchModelChoicesOnce(): Promise<OpenArtModelChoice[]> {
    const raw = await this.mcp.callRaw(SERVER, "openart_model_list", {});
    return this.shapeModelChoices(raw);
  }

  /** The signed-in OpenArt account's remaining credit balance, or null. */
  async getCredits(): Promise<number | null> {
    const obj = parseJsonLooseObject(await this.mcp.callRaw(SERVER, "openart_account_get", {}));
    const credits = obj?.credits;
    return typeof credits === "number" && Number.isFinite(credits) ? Math.round(credits) : null;
  }

  /** Turn a stored choice into the id to actually call. "auto" (or empty)
   *  resolves to the first eligible model. An EXPLICIT pick that isn't in the
   *  vendor's list fails loudly instead of silently generating on a different
   *  model — a stale pick left over from a media-provider switch once billed
   *  a job to the wrong model. */
  private resolveOpenArtModel(choice: string, refsPresent: boolean, models: OpenArtModelChoice[]): string {
    void refsPresent;
    const trimmed = (choice ?? "").trim();
    if (trimmed && models.some((m) => m.id === trimmed)) return trimmed;
    if (trimmed && trimmed !== "auto" && models.length) {
      throw new Error(`"${trimmed}" isn't an OpenArt model (the active media provider is OpenArt) — re-pick the model and retry; switching media providers can strand a stale pick.`);
    }
    const withInput = models.filter((m) => m.imageInput);
    const pool = withInput.length ? withInput : models;
    return pool[0]?.id ?? "";
  }

  // ---- video-options cache --------------------------------------------------

  /** Does a form enum label look like a video resolution? Accepts "4K"/"2K"/
   *  "8K" (incl. "4K Ultra HD"), "480p"/"1080p"/"2160p", "1920x1080", bare
   *  numbers like "1080", and "HD"/"FHD"/"QHD"/"UHD"/"Full HD" — plus annotated
   *  labels like "4K Ultra HD (3840x2160)" that contain a resolution token. */
  private looksLikeResolution(s: string): boolean {
    return openArtLooksLikeResolution(s);
  }

  /** Extract the field map out of an OpenArt open_model_form_get reply. */
  private parseModelFormProperties(raw: string): Record<string, unknown> | null {
    return parseOpenArtFormProperties(raw);
  }

  /** Pull the resolution/duration options out of a model form's props map. */
  private extractVideoOptions(props: Record<string, unknown>): VideoModelOptions {
    return extractOpenArtVideoOptions(props);
  }

  /** Human-readable summary of accepted clip lengths ("4–15s" for a
   *  contiguous range, "5, 10s" for discrete picks) for validation errors. */
  private static describeDurations(durations: number[]): string {
    return describeOpenArtDurations(durations);
  }

  /** Resolve a video model's live form props (first image2video or
   *  text2video mode whose form parses, mirroring generateVideoClip's mode
   *  selection). Null when the form tool is missing or no mode parses. */
  private async fetchVideoFormProps(modelId: string, withImage: boolean): Promise<Record<string, unknown> | null> {
    const formRaw = this.findTool(/^openart_model_form_get$/);
    if (!formRaw) return null;
    if (typeof modelId !== "string" || !modelId || modelId === "auto") return null;
    const modes = withImage
      ? ["image2video", "image_to_video", "img2video", "video2video"]
      : ["text2video", "text_to_video", "video2video"];
    for (const mode of modes) {
      try {
        const props = this.parseModelFormProperties(await this.mcp.callRaw(SERVER, formRaw, { model: modelId, mode }));
        if (props) return props;
      } catch { /* try the next mode spelling */ }
    }
    return null;
  }

  /** Resolve a video model's accepted resolutions/lengths from its live form
   *  schema. Mode-aware: image-to-video and text-to-video forms declare
   *  different option sets, so the caller says which one it needs.
   *
   *  Mode selection mirrors generateVideoClip exactly — the FIRST mode whose
   *  form parses wins — so the dropdown always shows what the submitted mode
   *  accepts, never a different mode's resolutions (a text2video enum must not
   *  leak 1080p into an image2video node that the site limits to 480p/720p). */
  private async fetchVideoModelOptions(modelId: string, withImage: boolean): Promise<VideoModelOptions | null> {
    const props = await this.fetchVideoFormProps(modelId, withImage);
    return props ? this.extractVideoOptions(props) : null;
  }

  /** Cached options for a model+mode, honoring the null-result TTL. */
  private cachedVideoOptions(modelId: string, withImage: boolean): VideoModelOptions | null | undefined {
    const key = `${modelId}|${withImage ? 1 : 0}`;
    const hit = this.videoOptionsCache.get(key);
    if (!hit) return undefined;
    if (hit.o !== null || Date.now() - hit.at < this.VIDEO_OPTIONS_NULL_TTL_MS) return hit.o;
    return undefined;
  }

  /** Resolve (from cache when fresh) + store options for a model+mode. */
  private async resolveVideoOptions(modelId: string, withImage: boolean): Promise<VideoModelOptions | null> {
    const cached = this.cachedVideoOptions(modelId, withImage);
    if (cached !== undefined) return cached;
    const o = await this.fetchVideoModelOptions(modelId, withImage);
    this.videoOptionsCache.set(`${modelId}|${withImage ? 1 : 0}`, { o, at: Date.now() });
    return o;
  }

  /** The resolution / length options a video model accepts (from its live form
   *  schema). Null when the model form can't be read — including foreign
   *  (Higgsfield `higgsfield-cli:…` / legacy `higgsfield:…`) ids, which this
   *  vendor must never introspect. Cached per model+mode. */
  videoModelOptions(modelId: string, withImage: boolean): Promise<VideoModelOptions | null> {
    if (modelId.startsWith("higgsfield:") || modelId.startsWith("higgsfield-cli:")) return Promise.resolve(null);
    return this.resolveVideoOptions(modelId, withImage);
  }

  /** Image models expose no standalone quality selector on OpenArt: quality
   *  already rides the resolution tier (resolutionAssign maps 1k/2k/4k onto
   *  the model's sizing/quality fields). Always null so the storyboard
   *  quality dropdown stays hidden for this vendor. */
  imageModelOptions(_modelId: string): Promise<ImageModelOptions | null> {
    return Promise.resolve(null);
  }

  /** Broad form probe for the dev customizer: the first mode whose form
   *  parses (image and video modes both tried). Null when the form tool is
   *  missing or no mode parses. */
  private async fetchAnyFormProps(modelId: string): Promise<Record<string, unknown> | null> {
    const formRaw = this.findTool(/^openart_model_form_get$/);
    if (!formRaw) return null;
    if (typeof modelId !== "string" || !modelId || modelId === "auto") return null;
    const modes = ["image2video", "text2video", "image2image", "text2image", "img2video", "element2video", "video2video"];
    for (const mode of modes) {
      try {
        const props = this.parseModelFormProperties(await this.mcp.callRaw(SERVER, formRaw, { model: modelId, mode }));
        if (props) return props;
      } catch { /* try the next mode spelling */ }
    }
    return null;
  }

  /** The full normalized option schema for a model (dev customizer probe).
   *  Null for foreign (Higgsfield) ids and when no form parses. */
  async modelOptions(modelId: string): Promise<CliModelSchema | null> {
    const raw = (modelId ?? "").trim();
    if (!raw || raw === "auto" || raw.startsWith("higgsfield:") || raw.startsWith("higgsfield-cli:")) return null;
    const props = await this.fetchAnyFormProps(raw).catch(() => null);
    return props ? openArtSchemaFromProps(raw, props) : null;
  }

  /** Warm the per-model option cache for every video-capable model in both
   *  modes. Fire-and-forget: the caller returns immediately so listing models
   *  never waits on form lookups. */
  prewarm(models: OpenArtModelChoice[]): void {
    const seen = new Set<string>();
    for (const m of models) {
      if (!m.videoInput) continue;
      for (const withImage of [true, false]) {
        const key = `${m.id}|${withImage ? 1 : 0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        void this.resolveVideoOptions(m.id, withImage).catch(() => {});
      }
      // The in-betweener filters its model list to end-frame-capable models,
      // so their capability rides the same warm-up pass (same fetched schemas).
      void this.resolveVideoEndFrame(m.id).catch(() => {});
    }
  }

  /** Whether a video model's image-to-video form declares a dedicated
   *  end-frame slot (the in-betweener's start→end submit path fills it).
   *  Tri-state: true/false when the form parses, null when the form can't be
   *  read (unknown — the caller decides whether unknowns qualify). Cached
   *  with the same null-result TTL as the options cache. */
  async videoEndFrameSupport(modelId: string): Promise<boolean | null> {
    return this.resolveVideoEndFrame(modelId);
  }

  private readonly videoEndFrameCache = new Map<string, { v: boolean | null; at: number }>();

  /** Resolve (from cache when fresh) + store one model's end-frame support. */
  private async resolveVideoEndFrame(modelId: string): Promise<boolean | null> {
    if (typeof modelId !== "string" || !modelId || modelId === "auto") return null;
    const hit = this.videoEndFrameCache.get(modelId);
    if (hit && (hit.v !== null || Date.now() - hit.at < this.VIDEO_OPTIONS_NULL_TTL_MS)) return hit.v;
    let v: boolean | null = null;
    try {
      const props = await this.fetchVideoFormProps(modelId, true);
      if (props) v = endFrameSlotKey(props) !== null;
    } catch { /* unknown — leave null */ }
    this.videoEndFrameCache.set(modelId, { v, at: Date.now() });
    return v;
  }

  /** Ids of the video-capable models whose forms declare a dedicated
   *  end-frame slot. Empty when none is proven — the caller unions this with
   *  the user's manual allowlist before the tween dropdown offers anything.
   *  Capability lookups run concurrently off the warm cache. */
  async videoEndFrameModels(): Promise<string[]> {
    let models: OpenArtModelChoice[] = [];
    try {
      models = await this.listModelChoices();
    } catch { return []; }
    const video = models.filter((m) => m.videoInput && m.id && m.id !== "auto");
    const support = await Promise.all(video.map(async (m) => ({ id: m.id, v: await this.resolveVideoEndFrame(m.id).catch(() => null) })));
    return support.filter((s) => s.v === true).map((s) => s.id);
  }

// ---- option assignment ----------------------------------------------------

  /** Map a requested aspect ratio onto whatever sizing param the model's
   *  schema declares. Only sets a value when the schema accepts it: either an
   *  enum carrying the matching "16:9"-style string, or a boolean
   *  cinematic/landscape toggle (16:9 → on, 1:1 → off; the others have no boolean
   *  representation so they fall back to the model default). Returns null when
   *  the model has no supported option — its default then applies rather than
   *  us guessing a malformed value. Defaults to 16:9 so storyboards stay
   *  widescreen unless a caller (reference generation) picks another ratio. */
  private aspectRatioAssign(props: Record<string, unknown>, aspectRatio: ImageGenAspectRatio = "16:9"): Record<string, unknown> | null {
    const ratioRx = new RegExp(`^${aspectRatio.replace(":", "[:xX]")}$`);
    for (const key of Object.keys(props)) {
      if (!/aspect|orient|format/i.test(key)) continue;
      const p = props[key] as { type?: string; enum?: unknown[] } | undefined;
      if (!p) continue;
      if (Array.isArray(p.enum)) {
        const want = p.enum.find((v) => ratioRx.test(String(v)));
        if (want !== undefined) return { [key]: want };
        continue; // has an aspect option but no matching literal — don't guess
      }
      if (p.type === "boolean" && /cinema|widescreen|wide|landscape/i.test(key)) {
        if (aspectRatio === "16:9") return { [key]: true };
        if (aspectRatio === "1:1") return { [key]: false };
        continue;
      }
    }
    return null;
  }

  /** Map the 1k/2k/4k bucket onto whatever sizing param the model's schema
   *  declares. When the model's enum doesn't carry the exact requested tier
   *  (OpenArt caps some image models at 2K), the CLOSEST supported tier is
   *  chosen rather than sending nothing — an unsupported pick that fell through
   *  to the vendor default rendered at the smallest size (a Seedream 5 Pro "4K"
   *  pick came back 1424×800 because its form only offers 1K/2K). */
  private resolutionAssign(resolution: string, props: Record<string, unknown>): Record<string, unknown> | null {
    const want = String(resolution).replace(/\s+/g, "").toLowerCase();
    const wantWeight = resolutionWeight(want);
    const tier = wantWeight !== null && wantWeight >= 4000 ? 4 : wantWeight !== null && wantWeight >= 2000 ? 2 : 1;
    for (const key of Object.keys(props)) {
      const p = props[key] as { type?: string; enum?: unknown[] } | undefined;
      if (!p) continue;
      // Quadruple/HD/quality boolean toggles: enabled at 2k+, off at 1k.
      if (p.type === "boolean" && /upscale|hd|high|super|quality/i.test(key)) {
        return { [key]: tier > 1 };
      }
      // Explicit pixel width/height (numeric models like GPT Image 2).
      if (/^(size|width|height|image_width|image_height)/i.test(key) && (p.type === "integer" || p.type === "number")) {
        return { [key]: tier === 4 ? 4096 : tier === 2 ? 2048 : 1024 };
      }
      // Enum sizing fields: the exact tier label when present, else the closest
      // supported tier so a "4k" pick on a 2K-capped model still lands on 2K.
      if (Array.isArray(p.enum)) {
        const vals = p.enum.map((v) => String(v));
        const exact = vals.find((v) => v.replace(/\s/g, "").toLowerCase() === want);
        if (exact !== undefined) return { [key]: exact };
        if (/resolution|quality|definition|size|tier/i.test(key)) {
          const tiers = vals.filter((v) => resolutionWeight(v) !== null);
          if (tiers.length) return { [key]: closestResolution(want, tiers) };
          if (tier === 1) {
            const low = vals.find((v) => /^(standard|base|normal|low|1)$/i.test(v.trim()));
            if (low !== undefined) return { [key]: low };
          }
        }
        continue;
      }
    }
    return null; // unknown shape — omit, model default applies
  }

  /** Force exactly one frame per shot when the model exposes an image-count field. */
  private imageCountAssign(props: Record<string, unknown>): Record<string, unknown> | null {
    for (const key of Object.keys(props)) {
      const p = props[key] as { type?: string } | undefined;
      if (!p) continue;
      if ((p.type === "integer" || p.type === "number") && /imageCount|image_count|^count$/i.test(key)) {
        return { [key]: 1 };
      }
    }
    return null;
  }

  /** Map the chosen duration onto whatever length param the video model's
   *  schema declares. Tries, in order: an exact/positive enum label, an
   *  exact-positive numeric match (label variants like "2s"/"2 sec" → 2), a
   *  bare integer/number, a numeric field with min/max bounds (clamped), a
   *  free-form string (the "Ns" format OpenArt forms use), then an
   *  exact-positive oneOf/anyOf const. Sentinel values (-1/0/auto — OpenArt's
   *  "let the model pick" length) are NEVER chosen, and a non-exact request
   *  is never silently coerced: both produced a wrong-length clip (5s default
   *  when the field was dropped, and an auto-length clip when a -1 sentinel
   *  won a nearest-pick tie). The caller's validation (extractVideoOptions)
   *  rejects lengths the form can't do before this runs. */
  private videoDurationAssign(durationSec: number, props: Record<string, unknown>): Record<string, unknown> | null {
    const want = Math.round(durationSec);
    const wantStr = String(want);
    const exactPositive = (v: unknown): boolean => {
      const n = durationNumber(v);
      return Number.isFinite(n) && n > 0 && Math.round(n) === want;
    };
    for (const key of Object.keys(props)) {
      const p = props[key] as {
        type?: string; enum?: unknown[]; minimum?: unknown; maximum?: unknown;
        oneOf?: unknown[]; anyOf?: unknown[];
      } | undefined;
      if (!p || !/duration|length|seconds|clip|frames|time/i.test(key)) continue;
      if (Array.isArray(p.enum) && p.enum.length) {
        const exact = p.enum.find((v) => String(v).replace(/\s+/g, "").toLowerCase() === wantStr);
        if (exact !== undefined) return { [key]: exact };
        const num = p.enum.find(exactPositive);
        if (num !== undefined) return { [key]: num };
      }
      if (p.type === "integer" || p.type === "number") return { [key]: want };
      if ((p.minimum !== undefined || p.maximum !== undefined) &&
          (p.type === undefined || p.type === "integer" || p.type === "number")) {
        const min = Number(p.minimum) > 0 ? Number(p.minimum) : 1;
        const max = Number(p.maximum) > 0 ? Number(p.maximum) : min + 15;
        return { [key]: Math.max(min, Math.min(max, want)) };
      }
      if (p.type === "string") return { [key]: `${want}s` };
      const union = [...(p.oneOf ?? []), ...(p.anyOf ?? [])] as Array<{ const?: unknown } | null | undefined>;
      const exactConst = union.find((c) => c && exactPositive(c.const));
      if (exactConst && exactConst.const !== undefined) return { [key]: exactConst.const };
    }
    return null;
  }

  /** Map a resolution label ("480p"/"720p"/"1080p") onto the video model's
   *  sizing param; falls back to the model default when nothing matches. */
  private videoResolutionAssign(resolution: string, props: Record<string, unknown>): Record<string, unknown> | null {
    const label = String(resolution).replace(/\s+/g, "").toLowerCase();
    for (const key of Object.keys(props)) {
      const p = props[key] as { type?: string; enum?: unknown[] } | undefined;
      if (!p || !/resolution|quality|definition|size/i.test(key)) continue;
      if (Array.isArray(p.enum)) {
        const exact = p.enum.find((v) => String(v).replace(/\s+/g, "").toLowerCase() === label);
        if (exact !== undefined) return { [key]: exact };
        continue;
      }
      if (p.type === "boolean" && /hd|high|quality|upscale|super/i.test(key)) {
        return { [key]: label !== "480p" && label !== "720p" };
      }
    }
    return null;
  }

/** Fit the uploaded visual references into the video model's reference field.
   *  Normal generation binds them as an array; the in-betweener passes
   *  `frames: true` to reach the dedicated start/end slots; the sequence
   *  canvas passes `refsOnly: true` (via opts) to skip the frame slots
   *  entirely. See the free function for the exact rules. */
private videoRefsAssign = videoRefsAssign;

  /** Build the OpenArt generate-tool arguments for one board.
   *
   *  The generate tool takes a nested `{ model, mode, params, projectId }`
   *  shape; `params` must match the resolved model's form schema. The canonical
   *  field map comes from the live model form (fetched per run) — the static
   *  tool schema doesn't carry per-model field names, so we never rely on it for
   *  more than confirming the nested `params` wrapper. We fill the known keys:
   *   - prompt          (the shot prompt)
   *   - aspectRatio     → the requested ratio (16:9 by default — storyboards
   *                       are widescreen; reference generation picks 1:1/4:3/16:9)
   *   - resolution / resolutionTier per the 1k/2k/4k dropdown
   *   - imageCount      → 1 (exactly one frame per shot)
   *   - visualReferences → uploaded reference art (image2image mode only)
   *   - every other parameter the model's live form declares that the node
   *     carries (`extraParams`, e.g. Seedream's `background`) - see
   *     `declaredParamsAssign`; undeclared keys are never sent. The merged
   *     subset comes back as `sentParams` so the job records (pending
   *     receipt, expense ledger) show what was actually sent.
   */
  private imageGenArgs(
    prompt: string,
    refs: Record<string, unknown>[],
    cfg: OpenArtBoardConfig,
    models: OpenArtModelChoice[],
    projectId: string | null,
    mode: string,
    formProps: Record<string, unknown> | null,
    aspectRatio: ImageGenAspectRatio = "16:9",
    extraParams?: Record<string, string | number | boolean | string[]>
  ): { args: Record<string, unknown>; sentParams: Record<string, string | number | boolean | string[]> } {
    const props = formProps ?? {};
    const params: Record<string, unknown> = { prompt };

    // Storyboards stay widescreen by default; reference generation passes the
    // ratio the user picked in the modal.
    const asp = this.aspectRatioAssign(props, aspectRatio);
    if (asp) Object.assign(params, asp);
    // Resolution bucket → the model's resolution/resolutionTier label.
    const res = this.resolutionAssign(cfg.resolution, props);
    if (res) Object.assign(params, res);
    // Exactly one frame per shot.
    const count = this.imageCountAssign(props);
    if (count) Object.assign(params, count);
    // Reference art — accepted only under image2image (text2image has no
    // reference field), so `mode` is "image2image" whenever refs exist.
    if (refs.length) {
      const vk = Object.keys(props).find((k) => /visualReference|references/i.test(k));
      if (vk) params[vk] = refs;
    }
    // Model-specific options the node carries (background, seed, ...) -
    // only the ones this model's live form declares, and never a key the
    // dedicated assigners above already own.
    const sentParams = declaredParamsAssign(props, extraParams, new Set(Object.keys(params)));
    Object.assign(params, sentParams);

    const args: Record<string, unknown> = { mode, params };
    // model is REQUIRED by the OpenArt tool (minLength 1); guard against the
    // empty string from a failed model-list so the error stays readable.
    const model = this.resolveOpenArtModel(cfg.model, refs.length > 0, models);
    if (model) args.model = model;
    // Route into the production's own OpenArt project when one is resolved, so
    // every frame for a production lands in a project named after the production.
    if (projectId) args.projectId = projectId;
    return { args, sentParams };
  }

  /** Build the OpenArt generate-tool args for one video clip. Mirrors the
   *  image path: nested `{ mode, params, model?, projectId? }`, with params
   *  matched against the resolved model's live form schema. */
  private videoGenArgs(
    prompt: string,
    refs: Record<string, unknown>[],
    opts: VideoGenOptions,
    modelId: string,
    projectId: string | null,
    mode: string,
    formProps: Record<string, unknown> | null,
    frames: boolean
  ): { args: Record<string, unknown>; sentParams: Record<string, string | number | boolean | string[]> } {
    const props = formProps ?? {};
    const params: Record<string, unknown> = { prompt };
    const res = this.videoResolutionAssign(opts.resolution, props);
    if (res) Object.assign(params, res);
    const dur = this.videoDurationAssign(opts.durationSec, props);
    if (dur) Object.assign(params, dur);
    if (refs.length) {
      const refAssign = this.videoRefsAssign(refs, props, { frames, ...(opts.refsOnly === true ? { refsOnly: true } : {}) });
      if (refAssign) Object.assign(params, refAssign);
      else params.visualReferences = refs; // last-resort fallback
    }
    // Model-specific options the node carries - only the ones this model's
    // live form declares, and never a key the dedicated assigners own.
    const sentParams = declaredParamsAssign(props, opts.params, new Set(Object.keys(params)));
    Object.assign(params, sentParams);
    const args: Record<string, unknown> = { mode, params };
    if (modelId) args.model = modelId;
    if (projectId) args.projectId = projectId;
    return { args, sentParams };
  }

// ---- reply parsing --------------------------------------------------------

  /**
   * The OpenArt generate tool is asynchronous: the submission reply is a
   * `{"status":"PENDING","historyId":"…","pollAfterSeconds":N}` object and the
   * finished image arrives later on a creation_* tool. Pull the historyId out
   * of that submission reply (tolerating trailing prose).
   */
  private openArtHistoryId(text: string): string | null {
    const obj = parseJsonLooseObject(text);
    if (obj && typeof obj.historyId === "string" && obj.historyId) return obj.historyId;
    return text.match(/"historyId"\s*:\s*"([^"]+)"/)?.[1] ?? null;
  }

  /** Fetch result bytes via the shared failsafe downloader (retries,
   *  timeout, error-page rejection); null when not fetchable yet. */
  private async fetchImageBuffer(url: string, kind: "image" | "video" = "image"): Promise<Buffer | null> {
    return (await tryDownloadBytes([url], { attempts: 3, kind }))?.buf ?? null;
  }

  /** The finished media bytes out of one creation poll reply, or null when the
   *  job hasn't produced output yet. Result-bearing fields are read first and
   *  the echoed input/reference URLs the creation reply carries are never
   *  treated as output — a slow job (the camera grid) once downloaded its own
   *  source reference as the sheet. Uploaded inputs are excluded by identity
   *  too (`exclude`), so an echoed input image attachment can't win when no
   *  result URL is present. While the reply reports a non-terminal status,
   *  nothing is downloaded at all. Returns the source URL (when known) so the
   *  video path can preserve the file extension. */
  private async creationResult(
    res: { text: string; images: Buffer[]; uris: string[] },
    video: boolean,
    exclude?: InputExclusion
  ): Promise<{ buf: Buffer; url?: string } | null> {
    const { status } = openArtCreationStatus(res.text);
    if (status && !OPENART_JOB_DONE_RX.test(status) && !/FAILED|CANCELLED/i.test(status)) return null;
    // Try EVERY output candidate, one attempt each per poll (the poll loop is
    // the outer retry): a dead first CDN URL must not strand a finished job
    // whose bytes another URL can serve. A candidate that turns out to be an
    // uploaded input (by its bytes) is skipped, never returned.
    const fetchFirst = async (urls: string[]): Promise<{ buf: Buffer; url: string } | null> => {
      for (const url of urls) {
        const buf = (await tryDownloadBytes([url], { attempts: 1, timeoutMs: 20_000, kind: video ? "video" : "image" }))?.buf;
        if (buf && !this.isExcludedInput(buf, exclude)) return { buf, url };
      }
      return null;
    };
    const { listed, linked } = this.resultCandidates(res, video, exclude);
    const fromReply = await fetchFirst(listed);
    if (fromReply) return fromReply;
    const image = this.pickResultImage(res.images, exclude);
    if (image) return { buf: image };
    return fetchFirst(linked);
  }

  /** The URLs one creation reply offers as the job's OUTPUT: those `listed`
   *  in the structured result fields of the reply text, and those `linked`
   *  as resource links on the reply. Uploaded inputs are dropped by identity.
   *  The reply text is never blind-scanned for "some media URL": a creation
   *  reply echoes its inputs ahead of its outputs, so the first URL in the
   *  text is routinely an input — a video job once stored its own reference
   *  clip that way. */
  private resultCandidates(
    res: { text: string; uris: string[] },
    video: boolean,
    exclude?: InputExclusion
  ): { listed: string[]; linked: string[] } {
    const listed = openArtCreationResultUrls(res.text, video).filter((u) => !exclude?.urls.has(u));
    const linked = res.uris.filter(
      (u) => (video ? VIDEO_URI_EXT_RX : IMAGE_URI_EXT_RX).test(u) && !exclude?.urls.has(u) && !listed.includes(u)
    );
    return { listed, linked };
  }

  /** Build the input identity for one submission: the uploaded reference URLs
   *  plus a SHA-1 of each reference's bytes. Undefined when there are no refs
   *  (nothing to exclude). */
  private inputExclusion(refs: GenerationRef[], uploaded: Record<string, unknown>[]): InputExclusion | undefined {
    const urls = new Set<string>();
    for (const u of uploaded) {
      const url = (u as { url?: unknown }).url;
      if (typeof url === "string" && url) urls.add(url);
    }
    const hashes = new Set<string>();
    for (const r of refs) {
      const bytes = dataUrlToBytes(r.dataUrl);
      if (bytes && bytes.length) hashes.add(createHash("sha1").update(bytes).digest("hex"));
    }
    return urls.size || hashes.size ? { urls, hashes } : undefined;
  }

  /** Rebuild the submit-time input exclusion from a persisted pending record,
   *  so a recheck excludes the same echoed inputs the original wait did. */
  private pendingExclusion(rec: { refUrls?: string[]; refHashes?: string[] }): InputExclusion | undefined {
    const urls = new Set(rec.refUrls ?? []);
    const hashes = new Set(rec.refHashes ?? []);
    return urls.size || hashes.size ? { urls, hashes } : undefined;
  }

  /** Serialize an exclusion for persistence on the pending record. */
  private static exclusionArrays(exclude?: InputExclusion): { refHashes?: string[]; refUrls?: string[] } {
    if (!exclude) return {};
    const out: { refHashes?: string[]; refUrls?: string[] } = {};
    if (exclude.hashes.size) out.refHashes = [...exclude.hashes];
    if (exclude.urls.size) out.refUrls = [...exclude.urls];
    return out;
  }

  /** Whether a candidate buffer is one of the submission's uploaded inputs. */
  private isExcludedInput(buf: Buffer, exclude?: InputExclusion): boolean {
    return !!exclude && exclude.hashes.size > 0 && exclude.hashes.has(createHash("sha1").update(buf).digest("hex"));
  }

  /** The first image attachment that isn't an echoed input, or null. */
  private pickResultImage(images: Buffer[], exclude?: InputExclusion): Buffer | null {
    for (const b of images) if (!this.isExcludedInput(b, exclude)) return b;
    return null;
  }

/**
   * One poll pass over an async OpenArt image job. Returns the finished bytes
   * (`buf`), or `{ failed }` when the server reports FAILED/CANCELLED. When
   * both are empty the job is still rendering — or the deadline passed.
   * Transient per-call errors surface as a normal rejection (the caller's
   * wait/recheck decides whether that is fatal).
   */
  private async pollOpenArtImage(
    historyId: string,
    deadlineMs: number,
    exclude?: InputExclusion
  ): Promise<{ buf: Buffer | null; failed?: string }> {
    const waitRaw = this.findTool(/^openart_creation_wait$/);
    const getRaw = this.findTool(/^openart_creation_get$/);
    if (!waitRaw && !getRaw) return { buf: null };

    const deadline = Date.now() + deadlineMs;

    // Prefer the NON-blocking `get`. A batch submits and waits off many frames
    // at once, and a long server-side `wait` per frame piles up behind the MCP
    // client's per-call timeout (later frames "timed out" while their jobs kept
    // rendering). Polling `get` is cheap and parallel-safe; the blocking wait is
    // only a fallback when `get` isn't exposed.
    const pollWith = getRaw
      ? () => this.mcp.callRawContent(SERVER, getRaw, { historyId })
      : () => this.mcp.callRawContent(SERVER, waitRaw!, { historyId, timeoutSeconds: 30 });

    while (Date.now() < deadline) {
      let res: { text: string; images: Buffer[]; uris: string[] };
      try {
        res = await pollWith();
      } catch {
        // Transient per-call failure (client timeout, dropped connection). The
        // job keeps rendering server-side, so sleep and poll again instead of
        // reporting the frame as lost.
        await sleepMs(IMAGE_POLL_INTERVAL_MS);
        continue;
      }
      const got = await this.creationResult(res, false, exclude);
      if (got) return { buf: got.buf };
      const { status, failed } = openArtCreationStatus(res.text);
      if (failed) return { buf: null, failed: status };
      const obj = parseJsonLooseObject(res.text);
      await sleepMs(Math.max(1, Number(obj?.pollAfterSeconds ?? 4)) * 1000);
    }
    return { buf: null };
  }

  /**
   * Wait for an async OpenArt image generation to finish, then return the
   * pixels. Uses the server's blocking `openart_creation_wait` where present
   * (looping on STILL_RUNNING); falls back to polling `openart_creation_get`.
   * Returns null if no wait/get tool exists or completion surfaces no
   * fetchable image (caller then errors); throws OpenArtImagePendingError
   * when the wait cap passes with the job still running; throws a plain Error
   * on FAILED/CANCELLED.
   */
  private async waitOpenArtImage(historyId: string, deadlineMs = IMAGE_WAIT_DEADLINE_MS, exclude?: InputExclusion): Promise<Buffer | null> {
    if (!this.findTool(/^openart_creation_wait$/) && !this.findTool(/^openart_creation_get$/)) return null;
    const { buf, failed } = await this.pollOpenArtImage(historyId, deadlineMs, exclude);
    if (buf) return buf;
    if (failed) throw new OpenArtImageFailedError(historyId, failed);
    throw new OpenArtImagePendingError(historyId);
  }

  /** Record an OpenArt image job that outlived the generating call on the shot,
   *  so the finished frame can be reclaimed later instead of re-paid. A fresh
   *  submission or a successful recheck clears it. */
  private recordPendingImage(
    shot: ProductionShot | undefined,
    rec: { historyId?: string; url?: string; prompt: string; model: string; resolution?: string; aspectRatio?: string }
  ): PendingImageGen | undefined {
    if (!shot) return undefined;
    shot.pendingImageGen = { ...rec, at: new Date().toISOString() };
    return shot.pendingImageGen;
  }

  /** Record an OpenArt video job that outlived the generating call on the
   *  shot, so the finished clip can be fetched later instead of re-paid. A
   *  fresh submission or a successful fetch clears it. The call site tags
   *  `target` (the provider doesn't know which node asked). */
  private recordPendingVideo(shot: ProductionShot | undefined, rec: Omit<PendingVideoGen, "at" | "target">): PendingVideoGen | undefined {
    if (!shot) return undefined;
    shot.pendingVideoGen = { ...rec, at: new Date().toISOString() };
    return shot.pendingVideoGen;
  }

  /**
   * Recheck a pending image job and return the finished bytes, or null when
   * it's still rendering (or the result URL still can't be fetched). With a
   * `historyId` this re-polls `openart_creation_get`/`wait` and downloads the
   * image like the original wait; with just a `url` it re-fetches that. Throws
   * when the server reports the job FAILED/CANCELLED (nothing left to reclaim).
   */
  async recheckPendingImage(rec: PendingImageGen): Promise<Buffer | null> {
    if (rec.historyId) {
      if (!this.findTool(/^openart_creation_wait$/) && !this.findTool(/^openart_creation_get$/)) return null;
      // The original wait excluded the submitted references (style frame +
      // content refs) by identity — without the same exclusion a recheck whose
      // reply carries no result URL picks the echoed input attachment (usually
      // the style frame) as the "finished" frame.
      const exclude = this.pendingExclusion(rec);
      const { buf, failed } = await this.pollOpenArtImage(rec.historyId, IMAGE_RECHECK_DEADLINE_MS, exclude);
      if (buf) return buf;
      if (failed) throw new OpenArtImageFailedError(rec.historyId, failed);
      return null;
    }
    if (rec.url) return this.fetchImageBuffer(rec.url);
    return null;
  }

  /** The file extension to store a fetched clip under, from its source URL
   *  (falls back to mp4). */
  private videoExtFromUrl(url?: string): string {
    if (!url) return "mp4";
    try {
      return (path.extname(new URL(url).pathname) || ".mp4").replace(/^\./, "").toLowerCase() || "mp4";
    } catch {
      return "mp4";
    }
  }

  /**
   * Recheck a pending video job and return the finished clip bytes + extension,
   * or null when it's still rendering (or the result still can't be fetched).
   * With a `historyId` this re-polls `openart_creation_get`/`wait` (a bounded
   * probe, unlike the submit-time 20-min wait); with just a `url` it re-fetches
   * that. Throws when the server reports the job FAILED/CANCELLED, and a
   * `ResultUnavailableError` when the job finished but its clip still can't
   * be downloaded (the receipt stays valid — the caller must keep it).
   */
  async recheckPendingVideo(rec: PendingVideoGen): Promise<{ buf: Buffer; ext: string } | null> {
    if (rec.historyId) {
      try {
        // Same input exclusion as the submit-time wait (see the image path).
        return await this.waitOpenArtVideo(rec.historyId, undefined, VIDEO_RECHECK_DEADLINE_MS, this.pendingExclusion(rec));
      } catch (e) {
        // Still rendering past the short probe — the user can fetch again.
        if (e instanceof OpenArtVideoPendingError) return null;
        throw e;
      }
    }
    if (rec.url) {
      const buf = await this.fetchImageBuffer(rec.url, "video");
      return buf ? { buf, ext: this.videoExtFromUrl(rec.url) } : null;
    }
    return null;
  }

  /**
   * Wait for an async OpenArt video generation, returning the bytes + the
   * file extension to store under. Polls with the non-blocking
   * openart_creation_get (the blocking openart_creation_wait can exceed the
   * MCP client's per-call timeout on long jobs, so it's only a fallback).
   * A transient per-call timeout is ignored and polling continues — the
   * server-side job isn't cancelled by the client giving up on a response.
   *
   * The submission's uploaded inputs are excluded by identity (`exclude`), so
   * an input the reply echoes — a video reference above all — can never come
   * back as the clip. A job that reports itself finished while no output can
   * be fetched gets a short grace (CDN lag) and then throws a
   * `ResultUnavailableError`: a visible failure with the receipt kept, never
   * a silent substitute.
   */
  private async waitOpenArtVideo(
    historyId: string,
    onStatus?: (status: string) => void,
    deadlineMs = VIDEO_WAIT_DEADLINE_MS,
    exclude?: InputExclusion
  ): Promise<{ buf: Buffer; ext: string } | null> {
    const waitRaw = this.findTool(/^openart_creation_wait$/);
    const getRaw = this.findTool(/^openart_creation_get$/);
    if (!getRaw && !waitRaw) return null;

    const deadline = Date.now() + deadlineMs;

    const pollOnce = async (): Promise<{ text: string; images: Buffer[]; uris: string[] } | null> => {
      try {
        if (getRaw) return await this.mcp.callRawContent(SERVER, getRaw, { historyId });
        if (waitRaw) return await this.mcp.callRawContent(SERVER, waitRaw, { historyId, timeoutSeconds: 30 });
      } catch {
        // Transient timeout (e.g. the blocking wait exceeding the MCP client's
        // call timeout). The creation keeps running server-side, so we just
        // sleep and poll again instead of treating this as a failure.
        return null;
      }
      return null;
    };

    let lastStatus = "";
    // Set while the job reports itself finished but nothing could be fetched:
    // when that began (0 = not in that state), and why (for the error).
    let unavailableSince = 0;
    let unavailableReason = "";
    while (Date.now() < deadline) {
      const res = await pollOnce();
      if (res) {
        const got = await this.creationResult(res, true, exclude);
        if (got) return { buf: got.buf, ext: this.videoExtFromUrl(got.url) };
        const { status, failed } = openArtCreationStatus(res.text);
        if (failed) {
          throw new OpenArtVideoFailedError(historyId, status);
        }
        if (OPENART_JOB_DONE_RX.test(status)) {
          const { listed, linked } = this.resultCandidates(res, true, exclude);
          unavailableReason = listed.length || linked.length
            ? "the download failed"
            : "the finished job listed no output video";
          unavailableSince ||= Date.now();
          if (Date.now() - unavailableSince >= VIDEO_RESULT_GRACE_MS) throw videoUnavailableError(historyId, unavailableReason);
        } else {
          unavailableSince = 0;
        }
        if (status && status !== lastStatus) {
          lastStatus = status;
          onStatus?.(status);
        }
      }
      await sleepMs(5000);
    }
    // Out of time. A job last seen FINISHED is not "still rendering" — say
    // what actually went wrong; either way the caller keeps the receipt.
    if (unavailableSince) throw videoUnavailableError(historyId, unavailableReason);
    throw new OpenArtVideoPendingError(historyId);
  }

  // ---- projects -------------------------------------------------------------

/** Parse the OpenArt project-list/create reply into project objects. */
  private parseOpenArtProjects(text: string): RawProject[] {
    const scan = (arr: unknown[]): RawProject[] => arr.filter((x) => x && typeof x === "object") as RawProject[];
    const arr = parseJsonLooseArray(text);
    if (arr) return scan(arr);
    const o = parseJsonLooseObject(text);
    if (o) {
      if (o.id !== undefined) return [o as unknown as RawProject]; // single created/found project
      for (const key of ["items", "projects", "data", "list", "results"]) {
        const v = o[key];
        if (Array.isArray(v)) return scan(v);
        // Nested envelopes: { data: { projects: [...] } } or { data: { id, … } }.
        if (v && typeof v === "object") {
          const rec = v as RawProject;
          if (rec.id !== undefined) return [rec];
          for (const k2 of ["items", "projects", "data", "list", "results"]) {
            const v2 = (v as Record<string, unknown>)[k2];
            if (Array.isArray(v2)) return scan(v2);
          }
        }
      }
    }
    return [];
  }

  /**
   * Resolve the OpenArt project a production's frames should land in: the
   * project named after the production. Reuses an existing project
   * with that name (only ones Cascade can generate into), or creates it.
   * Returns the project id, or null when OpenArt's project tools aren't
   * available / an error occurs — generation then falls back to the account
   * default project rather than blocking. `onNotice` (when given) reports the
   * exact reason for a fallback so a silent wrong-project generation can't
   * happen again.
   */
  async resolveProject(p: Production, onNotice?: (msg: string) => void): Promise<string | null> {
    const listRaw = this.findTool(/^openart_project_list$/);
    const createRaw = this.findTool(/^openart_project_create$/);
    const projectName = (p.meta.name || "").trim();
    if (!projectName) return null;
    if (!listRaw) {
      onNotice?.(`No OpenArt project tool is connected — frames will land in the account's default project instead of "${projectName}".`);
      return null;
    }
    const target = projectName.toLowerCase();
    try {
      const listText = await this.mcp.callRaw(SERVER, listRaw, {});
      const existing = this.parseOpenArtProjects(listText);
      const byName = existing.filter(
        (pr) => typeof pr.id === "string" && typeof pr.name === "string" &&
          pr.name.trim().toLowerCase() === target
      );
      // Prefer a project Cascade can generate into; a same-named project that
      // merely lacks the canGenerate flag is still better than a duplicate —
      // a failed generate surfaces a readable error instead.
      const match = byName.find((pr) => pr.canGenerate) ?? byName[0];
      if (match && typeof match.id === "string") return match.id;
      if (!createRaw) {
        onNotice?.(`No OpenArt project named "${projectName}" exists yet and the create tool isn't connected — generating into the account's default project.`);
        return null;
      }
      const createdText = await this.mcp.callRaw(SERVER, createRaw, { name: projectName });
      const created = this.parseOpenArtProjects(createdText)[0];
      const id = created && typeof created.id === "string" ? created.id : null;
      if (!id) {
        onNotice?.(`Couldn't read the id of the OpenArt project created for "${projectName}" — generating into the account's default project instead.`);
      }
      return id;
    } catch (e) {
      onNotice?.(`Couldn't resolve the OpenArt project "${projectName}" (${e instanceof Error ? e.message : String(e)}) — generating into the account's default project.`);
      return null;
    }
  }

  // ---- generation -----------------------------------------------------------

  /** The live form of an image model, or null when it can't be read. */
  private async imageFormProps(modelId: string, mode: string): Promise<Record<string, unknown> | null> {
    const formRaw = modelId ? this.findTool(/^openart_model_form_get$/) : null;
    if (!formRaw) return null;
    try {
      return this.parseModelFormProperties(await this.mcp.callRaw(SERVER, formRaw, { model: modelId, mode }));
    } catch {
      return null;
    }
  }

  /** OpenArt's own price for one image, asked with the settings the order is sent with. */
  async imagePrice(req: GenerationCostRequest, withReferences: boolean): Promise<number | null> {
    const tool = this.findTool(/^openart_model_cost$/);
    // (References change the price, and a quote cannot carry them.)
    if (!tool || withReferences) return null;
    try {
      const mode = "text2image";
      const [models, form] = await Promise.all([this.listModelChoices(), this.imageFormProps(req.model, mode)]);
      if (!form) return null; // it would price the model's default settings
      const cfg = { model: req.model, resolution: req.resolution } as OpenArtBoardConfig;
      const { args } = this.imageGenArgs("", [], cfg, models, null, mode, form, req.aspectRatio as ImageGenAspectRatio | undefined, req.params);
      const { prompt: _none, ...params } = args.params as Record<string, unknown>;
      const items = parseJsonLooseObject(await this.mcp.callRaw(SERVER, tool, { ...args, params }))?.items;
      const total = Array.isArray(items) ? (items[0] as { totalCredits?: unknown } | undefined)?.totalCredits : null;
      return typeof total === "number" && Number.isFinite(total) ? total : null;
    } catch {
      return null;
    }
  }

  /**
   * Resolve the Step 3 image generator. First (and only in-app) choice is the
   * OpenArt MCP server; returns null when it isn't connected or exposes no
   * image-generation tool, in which case the caller falls back to exporting
   * prompts for manual generation + import. `modelOverride` forces a specific
   * OpenArt model id (per-frame edit runs); "auto"/undefined uses the config.
   * `onNotice` reports a project-resolution fallback (frames landing in the
   * account default project instead of the production-named one) to the caller's
   * log so it's never silent. `aspectRatio` selects the generated image's
   * shape (16:9 by default; reference generation passes the modal's choice).
   */
  imageGenFn(p: Production, modelOverride?: string, resolutionOverride?: string, onNotice?: (msg: string) => void, aspectRatio: ImageGenAspectRatio = "16:9"): ImageGenFn | null {
    const toolName = this.findTool(/^openart_.*generate.*image$/i);
    if (!toolName) return null;

// Resolved lazily on the first shot (cache the production-named project id for
    // the rest of the run); null when the lookup/create fails.
    let projectId: string | null | undefined;

    return async (prompt: string, refs: GenerationRef[], shot?: ProductionShot, genParams?: Record<string, string | number | boolean | string[]>, onPending?: (rec: PendingImageGen | null) => void): Promise<Buffer> => {
      // A newer job's receipt replaces an older one when it is recorded
      // (the new historyId is the one a future recheck must poll), never
      // before: a job that fails before that leaves it as it was. A success
      // clears it through clearPending, which also tells the persistence
      // sink, or a run that never records its own pending (a synchronous
      // reply with no historyId) would strand the stale record.
      let supersededPending = !!shot?.pendingImageGen;

      /** Persist an orphaned job both on the shot (the storyboard flow) and,
       *  when the caller supplied a sink, wherever it stores pending jobs (a
       *  style frame, a reference, …). */
      let pendingRecorded = false;
      let sinkKey = "";
      const recordPending = (rec: Omit<PendingImageGen, "at">): void => {
        pendingRecorded = true;
        const full: PendingImageGen = { ...rec, at: new Date().toISOString() };
        this.recordPendingImage(shot, full);
        // Notify on receipt changes only: the orphan re-report at the wait
        // names the same job the submit already reported.
        const key = `${full.historyId ?? ""}|${full.url ?? ""}`;
        if (key !== sinkKey) {
          sinkKey = key;
          onPending?.(full);
        }
      };
      /** The receipt is spent (job done or dead): drop it in memory and tell
       *  the persistence sink, so a just-saved record can't strand the shot. */
      const clearPending = (): void => {
        if (shot?.pendingImageGen) delete shot.pendingImageGen;
        if (pendingRecorded || supersededPending) {
          supersededPending = false;
          pendingRecorded = false;
          sinkKey = "";
          onPending?.(null);
        }
      };

      // Resolve the dropdown choice (incl. "auto") fresh per run, so edits to
      // the model dropdown are honored without an app restart.
      let models: OpenArtModelChoice[] = [];
      try {
        models = await this.listModelChoices();
      } catch { models = []; }
      const cfgUsed: OpenArtBoardConfig = {
        ...(p.openArt ?? { model: "auto", resolution: "1k" }),
        ...(modelOverride ? { model: modelOverride } : {}),
        ...(resolutionOverride ? { resolution: resolutionOverride } as Partial<OpenArtBoardConfig> : {}),
      };

      // Upload reference art (deduped) so image-capable models can use it.
      // References are only meaningful under image2image (text2image exposes no
      // reference field), so their presence picks the mode below. Binding is
      // positional (probed live: visualReferences + "reference image N" prose
      // with no ids) — citations are anchored by citePrompt below.
      const uploaded: Record<string, unknown>[] = [];
      const submitted: (string | null)[] = [];
      for (const [i, r] of refs.entries()) {
        // Image models take images only — never upload a video/audio ref as one.
        if (!/^data:image\//i.test(r.dataUrl)) { submitted[i] = null; continue; }
        try {
          const vr = await uploadDataUrlReference(this.mcp, r.dataUrl, r.name);
          uploaded.push(vr);
          submitted[i] = String((vr as { id?: unknown }).id ?? (vr as { url?: unknown }).url ?? "").trim() || "";
        } catch { /* non-fatal: ref falls back to text-only */ }
      }
      const fullPrompt = citePrompt(prompt, refs, submitted, styleRefNames(p));
      const hasRefs = refs.length > 0;
      const mode = hasRefs ? "image2image" : "text2image";

      // Fetch the resolved model's actual form so we know the real field names
      // (aspectRatio, resolution/resolutionTier, imageCount, visualReferences).
      // This is what makes 16:9 and references actually reach the generate call.
      const modelId = this.resolveOpenArtModel(cfgUsed.model, hasRefs, models);
      const formProps = await this.imageFormProps(modelId, mode);

      if (projectId === undefined) {
        projectId = await this.resolveProject(p, onNotice).catch(() => null);
      }
      // Schema-driven model options the node/modal carries; the storyboard
      // batch passes none, so the production's stored params ride instead
      // (mirrors the Higgsfield CLI contract). imageGenArgs forwards only
      // the ones this model's live form declares.
      const extraParams = genParams ?? cfgUsed.params;
      const { args, sentParams } = this.imageGenArgs(fullPrompt, uploaded, cfgUsed, models, projectId, mode, formProps, aspectRatio, extraParams);
      const sentParamsField = Object.keys(sentParams).length ? { params: { ...sentParams } } : {};
      // Diagnostics: name the resolved model + mode so a wrong-model
      // suspicion can be settled from the log (mirrors Higgsfield's submit line).
      onNotice?.(`Submitting image job via ${modelId || "(model resolution failed)"} (mode=${mode}${hasRefs ? ` refs x${uploaded.length}` : " no refs"})`);
      const { text, images } = await this.mcp.callRawFull(SERVER, toolName, args);

      // Ledger metadata is in scope on every success path below — model and
      // resolution are resolved here, not at the IPC handler call sites.
      const genMeta: LedgerGenMeta = {
        kind: "image",
        model: modelId ?? "",
        resolution: cfgUsed.resolution,
        aspectRatio,
        ...sentParamsField,
        at: Date.now(),
        productionId: p.meta.id,
        shotId: shot?.id,
      };

      // OpenArt's generate tool is async — a PENDING submission carries the
      // historyId but no pixels, and any image content on that reply is an echo
      // of the input reference, never the result. So when a job id is present,
      // wait for the creation first; only a synchronous submission (no job id)
      // is trusted to carry the result image directly — and even then an
      // uploaded input is excluded by identity.
      const exclude = this.inputExclusion(refs, uploaded);
      let buffer: Buffer | null = null;
      const historyId = this.openArtHistoryId(text);
      if (historyId) {
        // Record the receipt NOW, before the wait: if the app closes (or
        // crashes) mid-wait, the persisted record still names the job and a
        // recheck can download the finished frame instead of re-paying.
        recordPending({ historyId, prompt, model: modelId ?? "auto", resolution: cfgUsed.resolution, aspectRatio, ...sentParamsField, ...OpenArtClient.exclusionArrays(exclude) });
        try {
          const done = await this.waitOpenArtImage(historyId, IMAGE_WAIT_DEADLINE_MS, exclude);
          if (done) buffer = done;
          // no image surfaced despite completion — fall through to URL scan
        } catch (e) {
          // Any failure past submission — the wait cap passing OR a transient
          // transport error — leaves the job rendering server-side. Record it
          // as pending so the finished frame can be rechecked and downloaded
          // without paying twice. Only a dead (FAILED/CANCELLED) job is skipped.
          // The input identity rides along so the recheck excludes the same
          // echoed references (notably the style frame) the wait did.
          if (!(e instanceof OpenArtImageFailedError)) {
            recordPending({ historyId, prompt, model: modelId ?? "auto", resolution: cfgUsed.resolution, aspectRatio, ...sentParamsField, ...OpenArtClient.exclusionArrays(exclude) });
          } else {
            clearPending();
          }
          throw e;
        }
      }
      if (!buffer && images.length) buffer = this.pickResultImage(images, exclude);

      // Some MCP image tools return text containing a URL to the result. Read
      // the result fields only (never the echoed reference URLs).
      if (!buffer) {
        const urls = openArtCreationResultUrls(text, false).filter((u) => !exclude?.urls.has(u));
        const fallbackUrl = text.match(/https:\/\/[^\s"')\]}>]+/)?.[0];
        if (fallbackUrl && !urls.includes(fallbackUrl) && !exclude?.urls.has(fallbackUrl)) urls.push(fallbackUrl);
        if (!urls.length) throw new Error(`OpenArt returned no image (${text.slice(0, 120) || "empty reply"})`);
        let downloaded: Buffer;
        try {
          downloaded = (await downloadBytes(urls, { attempts: 3, kind: "image" })).buf;
        } catch (e) {
          // The image is ready but couldn't be fetched — record the URL so a
          // recheck can retry the download without regenerating. The input
          // identity rides along so a later historyId recheck (or an echo
          // check) can still tell input from output.
          recordPending({ url: e instanceof DownloadError && e.url ? e.url : urls[0], prompt, model: modelId ?? "auto", resolution: cfgUsed.resolution, aspectRatio, ...sentParamsField, ...OpenArtClient.exclusionArrays(exclude) });
          throw e;
        }
        if (this.isExcludedInput(downloaded, exclude)) {
          throw new Error("OpenArt returned the input reference instead of a generated image — retry the job.");
        }
        buffer = downloaded;
      }

      clearPending();
      this.fireGeneration(genMeta);
      return buffer;
    };
  }

  /**
   * Generate one video clip for a shot. The shot's current frame (full
   * resolution) is always the first visual reference; any @[name] tags in the
   * prompt add more. Writes the finished clip into the shot's board folder
   * under `video/` and returns its workspace-relative path (the caller owns
   * what happens with the clip — the classic flow makes it the shot's
   * videoPath; the node graph stores it on its generation node).
   */
  async generateVideoClip(
    p: Production,
    shot: ProductionShot,
    opts: VideoGenOptions,
    emit: OpenArtEmit,
    sourcePathOverride?: string,
    extraRefs?: { name: string; dataUrl: string }[],
    frameRefs?: { start: { name: string; dataUrl: string }; end?: { name: string; dataUrl: string } }
  ): Promise<{ rel: string }> {
    const toolName = this.findTool(/^openart_.*generate.*video$/i);
    if (!toolName) throw new Error("OpenArt MCP isn't connected (no video-generation tool found), so videos can't be generated in-app.");

    let models: OpenArtModelChoice[] = [];
    try {
      models = await this.listModelChoices();
    } catch { models = []; }

    // References: the source frame(s) first (occupying @image1, and @image2
    // for an in-betweening end frame) — the shot's own artwork unless a
    // node-graph pipe supplies another frame (or the caller passes keyframe
    // data URLs directly) — then any extra references, then the @[name] tags
    // in the prompt, each uploaded as a visualReference.
    const refs: { name: string; dataUrl: string }[] = [];
    if (frameRefs) {
      refs.push(frameRefs.start);
      if (frameRefs.end) refs.push(frameRefs.end);
    } else {
      const sourceRel = sourcePathOverride?.trim() || shot.artwork;
      if (!sourceRel) throw new Error("No source frame — pipe a frame into the video node or generate one first.");
      {
        const buf = fs.readFileSync(assetPath(p, sourceRel));
        const ext = (path.extname(sourceRel).slice(1).toLowerCase() || "jpg").replace("jpeg", "jpg");
        const mime = ext === "jpg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
        refs.push({ name: `Shot ${shot.number} frame`, dataUrl: `data:${mime};base64,${buf.toString("base64")}` });
      }
    }
    refs.push(...(extraRefs ?? []));
    const { resolved, extras } = resolvePromptRefs(p, opts.prompt, refs.length, true);
    refs.push(...extras);

    // Resolve the model id ("auto" → first video-capable model), then discover
    // the mode the model's form accepts: image-to-video when references are
    // present, text-to-video otherwise. Try the common OpenArt mode spellings
    // so a slow/failed form lookup for one spelling doesn't drop the refs.
    // In-betweening ("auto" + an end keyframe) prefers a model with a
    // dedicated end-frame slot; anything else falls back to the first video
    // model (both frames still ride the array fallback). An explicit pick
    // that isn't in the vendor's list fails loudly — silently substituting a
    // different model once billed a stale cross-vendor pick to the wrong
    // model. (An empty list proves nothing, so it still falls through.)
    const picked = (opts.model ?? "").trim();
    if (picked && picked !== "auto" && models.length && !models.some((m) => m.id === picked)) {
      throw new Error(`"${picked}" isn't an OpenArt model (the active media provider is OpenArt) — re-pick the model and retry; switching media providers can strand a stale pick.`);
    }
    let modelId = picked && picked !== "auto" && !picked.startsWith("higgsfield:") && !picked.startsWith("higgsfield-cli:") ? picked : "";
    if (!modelId) {
      const video = models.filter((m) => m.videoInput);
      if (frameRefs?.end && video.length > 1) {
        const support = await Promise.all(video.map(async (m) => this.resolveVideoEndFrame(m.id).catch(() => null)));
        modelId = video.find((_, i) => support[i] === true)?.id ?? "";
      }
      modelId = modelId || video[0]?.id || "";
    }
    // Mode choice. The model list advertises the exact video-mode spellings
    // (OpenArt rejects a model+media combination it doesn't know), so prefer
    // those over guesses. When references are present, mode spellings that
    // carry references (`element2video`, `*reference*`, `omni`) go first —
    // image2video only animates the frame as a literal first frame and
    // exposes no reference array.
    const isRefyMode = (m: string) => /element|reference|ref2|omni/i.test(m);
    const advertised = models.find((mm) => mm.id === modelId)?.videoModes ?? [];
    const staticRefModes = ["element2video", "image2video", "image_to_video", "img2video", "reference2video", "reference_to_video", "ref2video", "reference_video", "omni2video", "omni", "multimodal2video", "video2video", "video"];
    const staticTextModes = ["text2video", "text_to_video", "video"];
    const modeCandidates = refs.length
      ? [...advertised.filter(isRefyMode), ...advertised.filter((m) => !isRefyMode(m)), ...staticRefModes]
      : [...advertised.filter((m) => !isRefyMode(m)), ...advertised.filter(isRefyMode), ...staticTextModes];
    // De-dupe while preserving order.
    const seenModes = new Set<string>();
    const orderedModes = modeCandidates.filter((m) => (seenModes.has(m) ? false : (seenModes.add(m), true)));
    let mode = orderedModes[0] ?? (refs.length ? "element2video" : "text2video");
    let formProps: Record<string, unknown> | null = null;
    let formRawReply = "";
    if (modelId) {
      const formRaw = this.findTool(/^openart_model_form_get$/);
      if (formRaw) {
        // Prefer a mode whose form actually declares an array reference field
        // when references were uploaded. Fall back to the first parsing mode
        // when no mode advertises a reference array.
        //
        // In-betweening overrides that: the first refy mode's form may carry
        // only the visualReferences array — with no startFrame/endFrame object
        // slots — so the keyframe pair would ride the array as plain
        // references and the interpolation would be wrong. When the caller
        // supplies an end keyframe, keep probing and prefer a mode whose form
        // declares BOTH frame slots (the startFrame slot is what fills pass
        // 1a; `endFrameSlotKey` is the same probe the submit path and the
        // capability test share).
        const wantFrames = !!frameRefs?.end;
        let refMode: { mode: string; props: Record<string, unknown> } | null = null;
        let frameMode: { mode: string; props: Record<string, unknown> } | null = null;
        for (const m of orderedModes) {
          let raw = "";
          try {
            raw = await this.mcp.callRaw(SERVER, formRaw, { model: modelId, mode: m });
          } catch { /* try the next mode spelling */ continue; }
          const props = this.parseModelFormProperties(raw);
          if (!props) {
            if (!formRawReply) formRawReply = String(raw ?? "");
            continue;
          }
          if (formProps === null) { formProps = props; mode = m; }
          if (!refs.length) break;
          if (wantFrames) {
            const hasStart = Object.keys(props).some((k) => {
              if (!START_FRAME_KEY_RX.test(k)) return false;
              const fld = props[k] as { type?: string; items?: unknown } | undefined;
              return !!fld && fld.type !== "array" && !fld.items;
            });
            if (hasStart && endFrameSlotKey(props)) { frameMode = { mode: m, props }; break; }
            // A ref-array-only mode is still a fallback — keep probing for a
            // frame-slot mode before settling on it.
            if (referenceArrayKey(props) && !refMode) refMode = { mode: m, props };
            continue;
          }
          if (referenceArrayKey(props)) { refMode = { mode: m, props }; break; }
        }
        const chosen = frameMode ?? refMode;
        if (chosen) { formProps = chosen.props; mode = chosen.mode; }
      }
    }

    // Uploads ride the same positional binding as images (probed live); the
    // sign request uses purpose "create-video" — using the image purpose can
    // make OpenArt reject the upload and silently drop the reference. Video
    // references upload at native resolution: input-size caps vary per model,
    // and an oversized clip failing is recoverable via the user-approved
    // 720p-copy retry (the IPC handler offers it) instead of a silent
    // pre-emptive downscale of every clip.
    const uploaded: Record<string, unknown>[] = [];
    const submitted: (string | null)[] = [];
    for (const [i, r] of refs.entries()) {
      try {
        const vr = await uploadDataUrlReference(this.mcp, r.dataUrl, r.name, "create-video");
        // Keep the kind on the uploaded reference so the binder can split
        // audio from visuals even when the server's shape omits `type`.
        if (isAudioRef(r) && String((vr as { type?: unknown }).type ?? "").toLowerCase() !== "audio") (vr as Record<string, unknown>).type = "audio";
        uploaded.push(vr);
        submitted[i] = String((vr as { id?: unknown }).id ?? (vr as { url?: unknown }).url ?? "").trim() || "";
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        emit(`Reference "${r.name}" couldn't be uploaded (${why}) — continuing without it.`, "error");
      }
    }
    // The pinned @[source] tag stands for the source frame uploaded first.
    const fullPrompt = citeSourceTag(citePrompt(resolved, refs, submitted, styleRefNames(p)), submitted);

    const projectId = await this.resolveProject(p, (m) => emit(m)).catch(() => null);

    // Fail loudly when the model's live form proves it can't do the requested
    // length. Silently coercing here (nearest-enum pick in videoDurationAssign,
    // or omitting the field so the service falls back to its default) once
    // turned a 2s tween block into a 5s clip. Unknown options (unreadable
    // form, or no duration field at all) still pass through unchecked.
    if (formProps && Number.isFinite(opts.durationSec)) {
      const supported = this.extractVideoOptions(formProps).durations;
      const want = Math.round(opts.durationSec);
      if (supported.length && !supported.includes(want)) {
        throw new Error(
          `"${modelId || "the video model"}" doesn't support a ${want}s clip (supports ${OpenArtClient.describeDurations(supported)}) — retime the block or pick another model.`
        );
      }
    }

    // Fail loudly when audio was wired in but the model's live form
    // proves it has nowhere to bind (no audio field and no reference
    // array — a start-frame-only form). An unreadable form still
    // passes through on the visualReferences fallback in videoGenArgs.
    const audioInputs = refs.filter((r) => isAudioRef(r));
    if (audioInputs.length && formProps && !audioArrayKey(formProps) && !referenceArrayKey(formProps)) {
      throw new Error(
        `"${modelId || "the video model"}" doesn't accept audio references (its form has no audio or reference-array field), so ${audioInputs.map((r) => `"${r.name}"`).join(", ")} can't be uploaded — pick an audio-capable model or remove the audio reference. Nothing was submitted.`
      );
    }

    const { args, sentParams } = this.videoGenArgs(fullPrompt, uploaded, opts, modelId, projectId, mode, formProps, !!frameRefs);
    const sentParamsField = Object.keys(sentParams).length ? { params: { ...sentParams } } : {};
    // Diagnostics: surface exactly what reaches OpenArt so a silently-ignored
    // length (the recurring "asked 2s, got the 5s default" bug) is visible in
    // the job log instead of a mystery. The params carry no secrets.
    const paramsObj = (args.params as Record<string, unknown>) ?? {};
    const durationKeys = Object.keys(paramsObj).filter((k) => /duration|length|seconds|clip|frames|time/i.test(k));
    // Reference binding diagnostic: which array field the uploaded refs landed
    // in, or a warning when they didn't (the "video reference isn't uploading"
    // failure mode). `paramsObj[k] === uploaded` identifies the field the
    // binder assigned, since `videoGenArgs` passes that exact array.
    const refArrayKey = uploaded.length
      ? Object.keys(paramsObj).find((k) => Array.isArray(paramsObj[k]) && (paramsObj[k] as unknown[]).some((el) => uploaded.includes(el as Record<string, unknown>)))
      : undefined;
    // When the refs couldn't be bound, dump the chosen mode's form fields
    // (array-shaped ones marked `[]`) so the real reference field name is
    // visible instead of a mystery.
    const formFieldDump = formProps
      ? Object.keys(formProps)
          .map((k) => {
            const p = formProps[k] as { type?: unknown; items?: unknown } | undefined;
            return `${k}${p?.type === "array" || p?.items ? "[]" : ""}`;
          })
          .join(", ")
      : "";
    const refInfo = refs.length
      ? ` refs ${uploaded.length}/${refs.length}` +
        (refArrayKey
          ? ` → ${refArrayKey}`
          : uploaded.length
            ? ` ⚠ no reference array field in the ${mode} form${formFieldDump ? ` — fields: [${formFieldDump}]` : ""}`
            : "")
      : "";
    const formKeys = formProps ? Object.keys(formProps) : [];
    const formDurationish = formKeys.filter((k) => /duration|length|seconds|clip|frames|time|time_?span|video/i.test(k));
    const formReplyInfo = formProps
      ? ""
      : formRawReply
        ? ` form reply (no props parsed): ${formRawReply.replace(/\s+/g, " ").slice(0, 600)}`
        : " no model form was returned";
    // Compact schema dump for the video-ish fields (types/enum/min/max only) so
    // a mismatched duration/resolution shape is visible in the job log.
    const schemaDump = formProps
      ? Object.entries(formProps)
          .filter(([k]) => /duration|length|seconds|resolution|quality|definition|size|clip|frames|time/i.test(k))
          .map(([k, v]) => {
            const p = (v ?? {}) as { type?: unknown; enum?: unknown; minimum?: unknown; maximum?: unknown; default?: unknown; oneOf?: unknown; anyOf?: unknown };
            const parts = [`"${k}"`];
            if (p.type !== undefined) parts.push(`type=${String(p.type)}`);
            if (Array.isArray(p.enum)) parts.push(`enum=[${p.enum.map((e) => JSON.stringify(e)).join(",")}]`);
            if (p.minimum !== undefined) parts.push(`min=${String(p.minimum)}`);
            if (p.maximum !== undefined) parts.push(`max=${String(p.maximum)}`);
            if (p.default !== undefined) parts.push(`default=${JSON.stringify(p.default)}`);
            if (Array.isArray(p.oneOf)) parts.push(`oneOf=${JSON.stringify(p.oneOf).slice(0, 220)}`);
            if (Array.isArray(p.anyOf)) parts.push(`anyOf=${JSON.stringify(p.anyOf).slice(0, 220)}`);
            return parts.join(" ");
          })
          .join(" | ")
      : "";
    emit(
      `Shot ${shot.number}: submitting video job${modelId ? ` via ${modelId}` : ""}…${refInfo} ` +
      (durationKeys.length
        ? `params ${durationKeys.map((k) => `${k}=${JSON.stringify(paramsObj[k])}`).join(", ")}`
        : `⚠ no duration/length param was set (OpenArt may default to 5s). Model form fields: [${formKeys.join(", ")}]${formDurationish.length ? ` — duration-ish: [${formDurationish.join(", ")}]` : ""}${schemaDump ? ` — ${schemaDump}` : ""}${formReplyInfo}`)
    );
    // A newer job's receipt replaces an older one when it is recorded (the
    // new job is the one a future Fetch must poll), never before: a job that
    // fails before that leaves it as it was. A success still clears it.
    const supersededVideoPending = !!shot.pendingVideoGen;

    const { text, images } = await this.mcp.callRawFull(SERVER, toolName, args);

    const historyId = this.openArtHistoryId(text);
    // Identity of everything uploaded with this job. The replies echo the
    // inputs (a video reference comes back as a perfectly valid video URL),
    // so every result lookup below excludes them — same rule as the image
    // path. It rides the pending record so a later Fetch applies it too.
    const exclude = this.inputExclusion(refs, uploaded);
    // The submission reply may advertise a direct result URL (no job id); keep
    // it so a failed download can be retried by a recheck. Read through the
    // structured extractor, never a blind scan: an echoed input is not a result.
    const directUrl = openArtCreationResultUrls(text, true).find((u) => !exclude?.urls.has(u));

    // Record the receipt NOW (see the image path): a close or crash during
    // the long video wait must not lose the job id a Fetch would poll.
    let videoPendingRecorded = false;
    const videoPendingFields = {
      ...(historyId ? { historyId } : {}),
      ...(directUrl ? { url: directUrl } : {}),
      prompt: opts.prompt,
      model: modelId ?? "auto",
      resolution: opts.resolution || "",
      durationSec: opts.durationSec,
      ...sentParamsField,
      ...(sourcePathOverride?.trim() ? { sourcePath: sourcePathOverride.trim() } : {}),
      ...OpenArtClient.exclusionArrays(exclude),
    };
    if (historyId || directUrl) {
      const full = this.recordPendingVideo(shot, videoPendingFields);
      videoPendingRecorded = true;
      if (full) opts.onPending?.(full);
    }

    const done = await (async (): Promise<{ buf: Buffer; ext: string }> => {
      try {
        if (images.length) return { buf: images[0], ext: "mp4" };
        if (historyId) {
          const v = await this.waitOpenArtVideo(
            historyId,
            (status) => emit(`Shot ${shot.number}: video ${status.toLowerCase()}… still rendering.`, "info"),
            VIDEO_WAIT_DEADLINE_MS,
            exclude
          );
          if (v) return v;
        }
        if (!directUrl) throw new Error(`OpenArt returned no video (${text.slice(0, 120) || "empty reply"})`);
        // Time-limited and retried like every other result download: a
        // stalled transfer fails (the receipt below keeps the URL for a
        // Fetch) instead of holding the job forever.
        const { buf } = await downloadBytes([directUrl], { attempts: 3, kind: "video" });
        if (this.isExcludedInput(buf, exclude)) throw videoUnavailableError(historyId ?? "", "the reply only returned an uploaded input");
        return { buf, ext: this.videoExtFromUrl(directUrl) };
      } catch (e) {
        // Any failure past submission that isn't a dead job — the wait cap
        // passing, a transient transport error, or a finished clip whose
        // download failed — leaves the job reclaimable server-side. Record it
        // so the clip can be fetched later instead of re-paid. A FAILED/
        // CANCELLED job has nothing to reclaim, and a job with neither an id
        // nor a URL can't be re-polled, so neither is recorded.
        if (!(e instanceof OpenArtVideoFailedError) && (historyId || directUrl)) {
          const full = this.recordPendingVideo(shot, videoPendingFields);
          if (full) opts.onPending?.(full);
        } else if (e instanceof OpenArtVideoFailedError && videoPendingRecorded) {
          if (shot.pendingVideoGen) delete shot.pendingVideoGen;
          videoPendingRecorded = false;
          opts.onPending?.(null);
        }
        throw e;
      }
    })();

    const safeExt = /^[a-z0-9]{2,4}$/i.test(done.ext) ? done.ext : "mp4";
    const rel = writeShotVideo(p, shot, done.buf, safeExt);

    if (shot.pendingVideoGen) delete shot.pendingVideoGen;
    if (videoPendingRecorded || supersededVideoPending) opts.onPending?.(null);

    this.fireGeneration({
      kind: "video",
      model: modelId ?? "",
      resolution: opts.resolution || "",
      durationSec: opts.durationSec,
      ...sentParamsField,
      at: Date.now(),
      productionId: p.meta.id,
      shotId: shot.id,
    });

    return { rel };
  }
}
