/**
 * Media provider + model-option types (master plan step 06 T1).
 *
 * Domain module of `shared/ipc.ts`; the barrel re-exports everything, so
 * `../shared/ipc.js` import paths are unchanged.
 */

import type { GenjutsuMode, PendingVideoGen, PendingWorkflowGen, ReceiptSink } from "./graph.js";

/** Which vendor serves image/video generation (global setting).
 *  `higgsfield-cli` is the Higgsfield account driven through the local
 *  `higgsfield` CLI binary; its model ids are namespaced
 *  `higgsfield-cli:<job_type>`. Legacy `higgsfield:…` picks (removed MCP
 *  transport) route to the CLI, which accepts the old prefix as an alias.
 *  `openart-cli` is likewise the OpenArt account via the local `openart`
 *  CLI binary (`openart-cli:<id>`); it cannot send end frames or multiple
 *  video references, so those requests fail loudly with an MCP redirect. */
export type MediaProviderId = "openart" | "higgsfield-cli" | "openart-cli";

/** Which transport the media-provider pickers show: MCP servers or CLI binaries. */
export type ProviderTransportMode = "mcp" | "cli";

/** Single shared predicate for the transport toggle: the `-cli` suffix is the
 *  source of truth — CLI ids show in "cli" mode, the rest in "mcp" mode. */
export function isProviderVisible(id: MediaProviderId, mode: ProviderTransportMode): boolean {
  return mode === "cli" ? id.endsWith("-cli") : !id.endsWith("-cli");
}

/** Whether the active provider offers an image-upscale path. Only the
 *  Higgsfield CLI probes upscale families; the OpenArt MCP transport has none,
 *  so the upscale node and the Image Suite's Upscale mode are disabled for it. */
export function providerSupportsUpscale(id: MediaProviderId): boolean {
  return id !== "openart";
}

/** Tooltip shown wherever the upscale path is disabled for the active provider. */
export const UPSCALE_UNAVAILABLE_HINT = "Not available when using OpenArt MCP";

/** Whether the active provider offers a video-edit path. Only the Higgsfield
 *  CLI implements `generateVideoEdit` / `videoEditModels`; both OpenArt
 *  transports omit them, so the edit-video node is disabled for them. */
export function providerSupportsVideoEdit(id: MediaProviderId): boolean {
  return id === "higgsfield-cli";
}

/** Tooltip shown wherever the video-edit path is disabled for the active provider. */
export const VIDEO_EDIT_UNAVAILABLE_HINT = "Video editing isn't available on the active provider (requires the Higgsfield CLI)";

/** Whether the active provider offers Higgsfield Genjutsu editing (Motion
 *  Transfer / Object Swap). Genjutsu exists only on the Higgsfield CLI,
 *  so both OpenArt transports get the grayed-out palette treatment — the
 *  same gate as the edit-video node. */
export function providerSupportsGenjutsu(id: MediaProviderId): boolean {
  return id === "higgsfield-cli";
}

/** Tooltip shown wherever a Genjutsu node is disabled for the active provider. */
export const GENJUTSU_UNAVAILABLE_HINT = "Genjutsu isn't available on the active provider (requires the Higgsfield CLI)";

/** The Higgsfield CLI job types behind the Genjutsu node pair (standard
 *  first, then the cheaper "Genjutsu Lite" flash variant). Verified live
 *  against `higgsfield model get` (2026-10-27): every one requires
 *  exactly 1 `video_references`, >=1 `image_references`, an optional
 *  `prompt`, and 480p/720p/1080p (Lite swap: 720p/1080p). */
export const GENJUTSU_MOTION_JOB_TYPES: readonly string[] = ["hf_mult_motion_control", "hf_mult_motion_control_flash"];
/** See GENJUTSU_MOTION_JOB_TYPES. */
export const GENJUTSU_SWAP_JOB_TYPES: readonly string[] = ["hf_mult_replace_object", "hf_mult_replace_object_flash"];

/** The job types a Genjutsu node's model dropdown may offer. */
export function genjutsuJobTypesForMode(mode: GenjutsuMode): readonly string[] {
  return mode === "genjutsu-motion" ? GENJUTSU_MOTION_JOB_TYPES : GENJUTSU_SWAP_JOB_TYPES;
}

/** The Genjutsu feature a model id belongs to, or null for other models.
 *  Accepts namespaced (`higgsfield-cli:…`) and raw ids alike. */
export function genjutsuModeForModelId(id: string): GenjutsuMode | null {
  const raw = rawMediaModelId(id).trim().toLowerCase();
  if (GENJUTSU_MOTION_JOB_TYPES.includes(raw)) return "genjutsu-motion";
  if (GENJUTSU_SWAP_JOB_TYPES.includes(raw)) return "genjutsu-swap";
  return null;
}

/** Whether a model id is any Genjutsu model (either node, either tier). */
export function isGenjutsuModelId(id: string): boolean {
  return genjutsuModeForModelId(id) !== null;
}

/** The model a fresh Genjutsu node starts on (standard tier, namespaced). */
export function defaultGenjutsuModelId(mode: GenjutsuMode): string {
  return `higgsfield-cli:${genjutsuJobTypesForMode(mode)[0]}`;
}

/** Canonicalize a per-style model/resolution override for generation:
 *  absent, blank, or "auto" inherits the production default (sent as
 *  undefined — the provider treats undefined and "auto" alike). */
export function styleFrameOverride(value: string | undefined): string | undefined {
  return value && value !== "auto" ? value : undefined;
}

/** One generation vendor for the Settings picker. */
/** The truth about one vendor's model discovery, separate from its
 *  transport connection: a server can be connected while discovery has
 *  failed or come back empty, and the UI must say so instead of showing a
 *  plain "connected" with zero models behind it. */
export interface ModelDiscoveryState {
  /** idle = never attempted; loading = attempt in flight; ok = last attempt
   *  returned models; empty = last attempt returned none; error = last
   *  attempt threw. */
  state: "idle" | "loading" | "ok" | "empty" | "error";
  /** Models currently on offer (the last good list while stale). */
  modelCount: number;
  /** True when the offered list is the last good one because the latest
   *  discovery failed or came back empty — possibly out of date. */
  stale: boolean;
  /** The last discovery failure, for the status line's tooltip. */
  error?: string;
  /** Epoch ms of the last completed discovery attempt. */
  updatedAt?: number;
}

export interface MediaProviderInfo {
  /** Model-discovery truth, when the vendor tracks it. */
  discovery?: ModelDiscoveryState;
  id: MediaProviderId;
  displayName: string;
  /** Whether the vendor's generation tools are currently connected. */
  available: boolean;
}

/** The Higgsfield CLI transport status (Settings → Media generation). */
export interface HiggsfieldCliStatus {
  /** Resolved binary path, or null when no `higgsfield` binary was found. */
  binary: string | null;
  /** `higgsfield version` output, or null when the binary is missing. */
  version: string | null;
  /** Whether the CLI is signed in (`account status` answers, or asks for a workspace). */
  authenticated: boolean;
  /** The signed-in account email, when known. */
  account: string | null;
  /** The subscription plan, when the reply names one. */
  plan?: string | null;
  /** The credit balance, when the reply gives one. */
  credits?: number | null;
  /** Signed in, but the account belongs to a workspace and none is chosen: it cannot generate until one is. */
  needsWorkspace?: boolean;
  /** The account's workspaces, read when one has to be chosen. */
  workspaces?: { id: string; name: string | null; plan: string | null; credits: number | null; selected: boolean }[];
}

/** The OpenArt CLI transport status (Settings → Media generation). */
export interface OpenArtCliStatus {
  /** Resolved binary path, or null when no `openart` binary was found. */
  binary: string | null;
  /** `openart version` output, or null when the binary is missing. */
  version: string | null;
  /** Whether `account` succeeds (signed in). */
  authenticated: boolean;
  /** The signed-in account email, when known. */
  account: string | null;
  /** The subscription plan, when the reply names one. */
  plan?: string | null;
  /** The credit balance, when the reply gives one. */
  credits?: number | null;
}

export type ModelSurface =
  | "image:generate" // image generation: master board / node / references / characters / style frames
  | "image:edit"     // image editing: classic edit popup + edit-image node
  | "image:upscale"  // image upscaling: the upscale node + the Image Suite's Upscale mode
  | "video:generate" // video generation: classic video modal + video node
  | "video:tween"    // in-betweener timeline
  | "video:editnode"; // node-graph edit-video node

/** Every surface key, in display order. */
export const MODEL_SURFACES: readonly ModelSurface[] = [
  "image:generate", "image:edit", "image:upscale", "video:generate", "video:tween", "video:editnode",
];

/** Legacy surface keys from before surfaces were collapsed into pools. Each
 *  maps to the single surface that now owns its pickers. */
const LEGACY_MODEL_SURFACES: Record<string, ModelSurface> = {
  "image:master": "image:generate",
  "image:node": "image:generate",
  "image:reference": "image:generate",
  "image:character": "image:generate",
  "image:edit": "image:edit",
  "image:editnode": "image:edit",
  "video:modal": "video:generate",
  "video:node": "video:generate",
  "video:tween": "video:tween",
  "video:editnode": "video:editnode",
};

/** Coerce a stored/legacy surface list to the current keys, dropping unknowns.
 *  The single home for surface-key migration (settings read/write and the
 *  main-side surface application both go through here). */
export function normalizeModelSurfaces(list: unknown): ModelSurface[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<ModelSurface>();
  for (const raw of list) {
    const key = String(raw);
    const mapped = LEGACY_MODEL_SURFACES[key] ?? (MODEL_SURFACES.includes(key as ModelSurface) ? (key as ModelSurface) : null);
    if (mapped) out.add(mapped);
  }
  return [...out];
}

/** Whether a model is offered on a surface. Undefined/absent `surfaces`, or an
 *  empty list, means "everywhere it can go" (the default until the user
 *  restricts it) — an empty array must never hide a model from every picker. */
export function modelOnSurface(
  m: Pick<OpenArtModelChoice, "surfaces">,
  surface: ModelSurface
): boolean {
  return !m.surfaces || m.surfaces.length === 0 || m.surfaces.includes(surface);
}

/** An OpenArt model surfaced in the Step 3 model dropdown. */
export interface OpenArtModelChoice {
  id: string;
  displayName: string;
  description: string;
  /** Whether the model accepts reference images (extra meta for Auto). */
  imageInput: boolean;
  /** Whether the model generates video (surfaced in the video-generation modal). */
  videoInput: boolean;
  /** Base credit cost for one job (may be null for metadata). */
  cost: number | null;
  /** Advertised video-mode spellings from the model list (e.g. `image2video`,
   *  `element2video`). Used to submit in the mode that actually carries
   *  references; absent for non-video models. */
  videoModes?: string[];
  /** Surfaces this model is allowed on, applied main-side from settings. */
  surfaces?: ModelSurface[];
}

/** The one kind classification every dropdown follows: a model is IMAGE only
 *  when it outputs images and is not a video generator — video models accept
 *  an input image (image-to-video), so the imageInput flag alone can't
 *  classify. Matches the auto-detected kind in Models & expenses and what an
 *  "image" manual override bakes (videoInput cleared). */
export const isImageModel = (m: Pick<OpenArtModelChoice, "imageInput" | "videoInput">): boolean =>
  m.imageInput && !m.videoInput;
/** A model the video dropdowns offer — any video-capable generator. */
export const isVideoModel = (m: Pick<OpenArtModelChoice, "videoInput">): boolean => m.videoInput;

/** One generation dropdown's remembered last choice (Settings-backed, global
 *  per context): each dropdown starts where the user last left it. */
export interface MediaDefaultChoice {
  model?: string;
  resolution?: string;
  durationSec?: number;
  aspectRatio?: string;
}
/** The dropdown contexts a media default is remembered for. */
export type MediaDefaultCtx = "image" | "video" | "edit" | "reference" | "character" | "tween" | "upscale";

/** The one aspect-ratio default every generation surface shares. The vendor
 *  image default is 1:1; Cascade deliberately forces 16:9 unless the user
 *  picks another ratio the model lists. Never send "16x9" — the wire value
 *  is "16:9". */
export const DEFAULT_ASPECT_RATIO = "16:9";

/** The resolution a cheap Seedance 2.5 draft is made at. On the Higgsfield
 *  CLI every Seedance 2.5 job at this resolution is sent as a draft
 *  (`--draft true`); the vendor can finalize it at a higher one later. The
 *  rule and everything built on it live in `shared/draft.ts`. */
export const DRAFT_RESOLUTION = "480p";

/** One line of the Upgrade panel: a resolution and the vendor's live price
 *  for it. `credits` is null while no price could be had; `unavailable` then
 *  says why, in words for the user, and the choice cannot be confirmed. */
export interface DraftUpgradeChoice {
  resolution: string;
  credits: number | null;
  unavailable?: string;
}

/** What can be done with one draft right now, read live from the vendor.
 *  Nothing here is remembered: it is asked for each time the panel opens. */
export interface DraftUpgradeOptions {
  /** When the draft stops being upgradeable (ISO time). */
  expiresAt: string;
  expired: boolean;
  /** Why this draft cannot be upgraded from this computer (or why nothing
   *  can be sent at all), in words for the user. Said once, above the choices. */
  blocked?: string;
  /** The same take at a higher resolution. Empty once expired. */
  finalize: DraftUpgradeChoice[];
  /** A new generation of the same request: it may differ from the draft. */
  regenerate: DraftUpgradeChoice[];
}

/** What the Upgrade panel asks for, once confirmed. */
export interface DraftUpgradeRequest {
  /** The draft take's file. It names the take wherever it is (a shot's video
   *  node or in-between block, a sequence's video node). */
  rel: string;
  resolution: string;
  /** `finalize`: the same take at a higher resolution; it takes the draft's
   *  place. `regenerate`: a new take from the draft's own request; it may
   *  differ from the draft and joins the node's takes. */
  mode: "finalize" | "regenerate";
}

/** A model id with any `<vendor>:` namespace stripped (`higgsfield-cli:seedance_2_5`
 *  → `seedance_2_5`). */
export function rawMediaModelId(id: string): string {
  const i = id.indexOf(":");
  return i >= 0 ? id.slice(i + 1) : id;
}

/** Whether a model id is Seedance 2.5 — the ONLY model whose 480p is a cheap
 *  draft that can be upgraded later (`shared/draft.ts`). Accepts the common separators
 *  (`seedance_2_5` / `seedance-2.5` / `seedance_2.5`); a distinct draft model
 *  (`seedance_2_5_draft`) is deliberately NOT a match. */
export function isSeedance25Model(id: string): boolean {
  return /^seedance[-_]?2[._-]?5$/i.test(rawMediaModelId(id).trim());
}

/** Whether a video model is a cheap 480p-only "draft" model (e.g. OpenArt's
 *  separate "Seedance 2.5 Draft"), matched from its display name or id so a
 *  vendor rename still lands. Such a model only offers 480p. */
export function isDraftOnlyModel(choice: { id: string; displayName?: string }): boolean {
  return /draft/i.test(`${choice.id} ${choice.displayName ?? ""}`);
}

/** Normalize a chosen aspect ratio to the shared default. Empty/whitespace
 *  falls back to 16:9; otherwise the caller's value is returned verbatim
 *  (only values the model lists is ever submitted). */
export function resolveAspectRatio(chosen?: string | null): string {
  return chosen && chosen.trim() ? chosen : DEFAULT_ASPECT_RATIO;
}

/** Keep only CLI-safe scalar option values (string/number/boolean/string[])
 *  from an untrusted params bag. Providers ignore unknown keys for the active
 *  model, but non-scalar shapes (objects from a corrupt doc or a raw IPC
 *  payload) must never reach argv or persisted state. Undefined for
 *  absent/empty bags so callers can omit the field. */
export function sanitizeGenParams(params: unknown): Record<string, string | number | boolean | string[]> | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) return undefined;
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v) && v.every((e) => typeof e === "string")) out[k] = [...v];
  }
  return Object.keys(out).length ? out : undefined;
}

/** Where a model parameter renders in the options form. "hidden" removes it
 *  from the UI entirely; core/advanced place it in the exposed list or the
 *  collapsible Advanced panel. */
export type ModelParamExposure = "core" | "advanced" | "hidden";

/** One user-configured parameter default (dev Model Customizer). Kept in the
 *  same scalar shapes the options form edits: enum/string as string, numeric
 *  as number, boolean as boolean, repeatable as string[]. */
export type ModelParamDefaultValue = string | number | boolean | string[];

/** A provider parameter that is not a first-class exposed control. Derived
 *  from the provider's live schema as a projection (see CliOptionField). */
export interface ModelParamOption {
  /** CLI flag as consumed by the provider layer, e.g. "--variant". */
  flag: string;
  /** Stable storage key inside a params map, e.g. "variant". */
  key: string;
  /** Ordered values offered by the UI. */
  values: string[];
  /** Value used when the user has not chosen one. */
  defaultValue?: string;
  /** Presentation class. "advanced" renders inside the collapsible panel. */
  exposure: "exposed" | "advanced";
  /** Human label for the control. */
  label?: string;
}

/** Substitution of one reference for another on a single submission (the
 *  720p-retry flow: swap an oversize video reference for its `_720p`
 *  duplicate). Applied by the IPC handler to ref ids and prompt tags
 *  before the provider call; saved wiring/prompts are never rewritten. */
export interface RefSwap {
  fromRefId: string;
  toRefId: string;
}

/** Choices made in the per-shot video-generation modal. */
export interface VideoGenOptions {
  /** OpenArt video model id, or "auto" for Cascade to pick. */
  model: string;
  /** Output resolution label (e.g. "480p", "720p", "1080p"). */
  resolution: string;
  /** Desired clip length in seconds. */
  durationSec: number;
  /**
   * Edit-video only: the source clip's measured length in seconds. With no
   * length pick (`durationSec` 0 = Auto) the edit asks the model for this
   * length, as near as the model allows, instead of leaving it to the
   * model's own default (5s on most). Absent when the clip could not be
   * measured: then nothing is asked for, as before.
   */
  sourceDurationSec?: number;
  /** Motion/animation prompt (may contain @[name] reference tags). */
  prompt: string;
  /**
   * Per-model, schema-driven option values keyed by canonical flag name
   * (see `CliModelSchema`). Optional and additive — same semantics as
   * `OpenArtBoardConfig.params` for the video path.
   */
  params?: Record<string, string | number | boolean | string[]>;
  /**
   * Reference mode: submit every input through the model's reference
   * arrays, never the dedicated start/end frame slots. Every generation
   * surface sets this — the video generation node, the classic video
   * interface, and the shot-sequence canvas (whose member frames are
   * peer references, not one animated still). Several Higgsfield
   * models (e.g. minimax_h3, wan3_0) reject mixing reference media
   * with start_image/end_image outright. A model with no reference
   * array falls back to a lone start frame (nothing to mix). The
   * in-betweener is the ONLY start/end-frame surface: it passes
   * `frameRefs` and never sets this.
   */
  refsOnly?: boolean;
  /**
   * No source frame: the references (the caller's extras and the prompt's
   * `@[name]` chips) are the whole input. Set by main only, when nothing is
   * wired as a source and the shot has no frame (`planVideoInputs` in
   * `shared/video-inputs.ts`); a renderer's value is never taken. The
   * provider then never falls back to the shot's frame, never moves a
   * reference into a source/start-frame slot to stand in for one, and
   * refuses before anything is sent when the model (or the transport) can
   * only animate a start frame - naming that model.
   */
  withoutSource?: boolean;
  /**
   * The job's receipt hook (see `ReceiptSink`): called with the vendor job's
   * record the moment it is accepted, so the caller can keep it (a wait that
   * runs out, a crash or a quit then loses nothing: the clip is fetched
   * later), and with `null` when the job is spent.
   */
  onPending?: ReceiptSink<PendingVideoGen>;
  /** Per-submission reference substitutions (see RefSwap). */
  refSwaps?: RefSwap[];
}

/** Per-config credit quote for one generation (Higgsfield CLI `generate
 *  cost` preflight — mirrors `generate create` args but submits nothing).
 *  Only structural price drivers travel: prompt text and reference bytes
 *  never affect the price, so the probe sends a constant placeholder prompt
 *  and no media flags (zero uploads). */
export interface GenerationCostRequest {
  /** Provider-namespaced model id (only `higgsfield-cli:*` quotes; anything
   *  else resolves null with zero spawns). */
  model: string;
  /** Whether this is an image or video quote (gates `--duration`). */
  kind: "image" | "video";
  /** Output resolution label (e.g. "720p", "2k"). */
  resolution?: string;
  /** Desired clip length in seconds (video only). */
  durationSec?: number;
  /**
   * Edit-video on Auto length (no `durationSec`): the clip the edit will be
   * made from. Main measures it and prices the length the submit will ask
   * for (see `VideoGenOptions.sourceDurationSec`), so the quote and the
   * submit agree. `path` is relative to the production's folder.
   */
  autoLengthSource?: { productionId: string; path: string };
  /** Filled in by main from `autoLengthSource`; a value sent by a window is
   *  not used. */
  sourceDurationSec?: number;
  /** Aspect ratio wire value (e.g. "16:9"). */
  aspectRatio?: string;
  /** Quality tier label (image models that declare one). */
  quality?: string;
  /** Schema-driven extras (variant, mode, …) keyed by canonical flag. */
  params?: Record<string, string | number | boolean | string[]>;
}

/** The resolution / length options a video model actually accepts, read from
 *  its live form schema. Used to populate the video modal per model. */
export interface VideoModelOptions {
  /** Resolution labels the model accepts (e.g. ["720p","1080p"]). */
  resolutions: string[];
  /** Clip lengths in seconds the model accepts (closed set). Empty when
   *  the model takes any length — see `durationRange`. */
  durations: number[];
  /** Open-ended clip length: the model accepts any integer seconds,
   *  optionally bounded by `min`/`max` (absent bound = the vendor enforces
   *  it server-side but doesn't publish it). Present only for open-integer
   *  duration params (then `durations` is empty); the UI expands the
   *  range into one dropdown option per second. */
  durationRange?: { min?: number; max?: number; step?: number };
  /** Accepted aspect ratios. The UI default is forced by
   *  `DEFAULT_ASPECT_RATIO` regardless of the vendor default. */
  aspectRatios?: string[];
  /** Accepted quality labels (models that declare a quality/definition enum). */
  qualities?: string[];
  defaultQuality?: string;
  defaultResolution?: string;
  /** Remaining provider params rendered in the Advanced panel. */
  params?: ModelParamOption[];
}

/** The quality options an image model actually accepts, read from its live
 *  catalog detail. Used to populate the storyboard quality dropdown per
 *  model. Null when the model (or its options) can't be read. */
export interface ImageModelOptions {
  /** Quality labels the model accepts (e.g. ["basic","high"]). */
  qualities: string[];
  /** The model's declared default quality, when it names one we recognize. */
  defaultQuality?: string | null;
  /** Accepted aspect ratios. UI default is forced by `DEFAULT_ASPECT_RATIO`. */
  aspectRatios?: string[];
  /** Accepted --resolution values. */
  resolutions?: string[];
  defaultResolution?: string;
  /** GPT Image 2.5 "--variant" values ("submodels" in UI copy). */
  submodels?: string[];
  defaultSubmodel?: string;
  /** Remaining provider params rendered in the Advanced panel. */
  params?: ModelParamOption[];
}

/** How a schema-driven model option value is rendered and emitted. */
export type CliOptionKind =
  | "enum"      // values[] present — a closed pick list
  | "integer"   // whole numbers (duration, seed, batch_size)
  | "number"    // free numeric input
  | "boolean"   // explicit true/false flag
  | "string"    // free text
  | "array"     // repeatable flag / list value (reference arrays)
  | "json";     // structured payload (passed inline or via @file)

/** Display grouping for the schema-driven options form. */
export type CliOptionGroup = "core" | "reference" | "control" | "advanced";

/** How a schema field's value reaches the CLI argv. */
export type CliOptionEmit =
  | "value"        // --flag <value>
  | "boolean-flag" // --flag true | --flag false (always explicit)
  | "repeat"       // --flag <v> repeated per item
  | "json-file";   // JSON written to a temp file, emitted as --flag @<path>

/** One normalized model parameter from `model get <job_type> --json`. */
export interface CliOptionField {
  /** Canonical folded name, e.g. "aspect_ratio". */
  name: string;
  /** Emitted flag without dashes, e.g. "aspect_ratio". */
  flag: string;
  /** Folded aliases for value lookup (["aspectratio", ...]). */
  aliases: string[];
  kind: CliOptionKind;
  group: CliOptionGroup;
  /** Enum member set (kind === "enum" only). */
  values?: string[];
  default?: string | number | boolean | string[] | null;
  min?: number;
  max?: number;
  step?: number;
  /** Whether the CLI requires the flag (or only conditionally). */
  required?: boolean | "conditional";
  /** Raw human constraint text from the CLI, if any. */
  constraint?: string;
  /** Media role for reference fields (e.g. "image_references"). */
  mediaRole?: string;
  repeatable?: boolean;
  /** Max accepted items for repeatable fields (e.g. 16). */
  maxItems?: number;
  emit: CliOptionEmit;
  /** Provenance for debugging. */
  source: "parameters" | "topLevel";
}

/** The normalized per-model option schema, derived live from
 *  `model get <job_type> --json`. Rendered by `<ModelOptionsForm>` and
 *  consumed by the generic arg builder. */
export interface CliModelSchema {
  jobType: string;
  /** CLI version that produced the schema (support-report provenance). */
  cliVersion: string | null;
  /** Epoch ms of the fetch (TTL + staleness display). */
  fetchedAt: number;
  fields: CliOptionField[];
  aspectRatios: string[];
  durations: number[];
  roles: string[];
  /** Last raw `model get --json` payload (for constraint parsing). */
  raw: unknown;
}

/** A discovered media model with its pricing ladder baked — the read model for
 *  the Settings → Models & expenses tab. One entry per model from EITHER
 *  vendor (ids are provider-namespaced, so the union can't collide). */
export interface MediaModelLadder {
  /** Which vendor surfaced this model (the settings tab groups by it). */
  provider: MediaProviderId;
  /** The model choice as surfaced by its vendor (display name, capabilities). */
  choice: OpenArtModelChoice;
  /** Resolution ladder, low → high (image: fixed 1k/2k/4k buckets; video:
   *  read from the model's live form options, kind defaults when unreadable). */
  resolutions: string[];
  /** Cheapest video length in seconds this model accepts (null for images). */
  durMin: number | null;
  /** Most expensive video length in seconds this model accepts (null for images). */
  durMax: number | null;
}

/** One probed model in the dev Model Customizer. */
export interface ModelProbeEntry {
  /** The provider namespaced choice (id, display name, capabilities). */
  choice: OpenArtModelChoice;
  /** Whether the user hides this model from generation dropdowns. */
  hidden: boolean;
  /** Manual kind override, when set. */
  kindOverride?: "image" | "video";
}

/** One provider's probe result for the dev Model Customizer. */
export interface ModelProbeResult {
  provider: MediaProviderId;
  displayName: string;
  available: boolean;
  error?: string;
  models: ModelProbeEntry[];
}

/** Which reference media kinds each transport can actually send. Mirrors the
 *  main-side PROVIDER_CAPABILITIES (kept here so the renderer can warn
 *  before generation instead of the submit failing). */
export const PROVIDER_REF_SUPPORT: Record<MediaProviderId, { image: boolean; video: boolean; audio: boolean }> = {
  openart: { image: true, video: true, audio: true },
  "higgsfield-cli": { image: true, video: true, audio: true },
  "openart-cli": { image: true, video: false, audio: false },
};

const REF_PROVIDER_NAMES: Record<MediaProviderId, string> = {
  openart: "OpenArt MCP",
  "higgsfield-cli": "Higgsfield CLI",
  "openart-cli": "OpenArt CLI",
};

/** A user-facing warning when any attached reference is a kind the active
 *  provider can't use, or null when all are usable. */
export function unusableRefsMessage(
  id: MediaProviderId,
  refs: ReadonlyArray<{ name: string; media?: "video" | "audio" }>
): string | null {
  const sup = PROVIDER_REF_SUPPORT[id];
  const bad = refs.filter((r) => (r.media === "video" && !sup.video) || (r.media === "audio" && !sup.audio));
  if (!bad.length) return null;
  const list = bad.map((r) => `"${r.name}" (${r.media})`).join(", ");
  return `${REF_PROVIDER_NAMES[id]} can't use these references: ${list}. They won't be sent — remove them or switch provider before generating.`;
}

/** One Higgsfield CLI workflow (`workflow list`), namespaced so it can
 *  never collide with a model id: `higgsfield-cli:workflow:<job_type>`.
 *  Workflows submit through `generate workflow`, never `generate create`. */
export interface WorkflowChoice {
  /** Provider-namespaced id (`higgsfield-cli:workflow:image_decompose`). */
  id: string;
  /** Raw CLI workflow name (`image_decompose`). */
  jobType: string;
  displayName: string;
  /** Output kind the CLI declares. */
  type: "image" | "video";
}

/** Credit quote for one workflow run (`generate cost workflow <name>`).
 *  Only the workflow's declared `cost_params` may travel — the CLI
 *  rejects media flags ("Model does not accept media inputs.") and
 *  non-cost params ("Unknown params") on this form — so `params` is
 *  filtered to cost params by the provider before anything is sent. */
export interface WorkflowCostRequest {
  /** Namespaced workflow id or raw workflow name. */
  workflow: string;
  /** Candidate params; only declared cost params reach the CLI. */
  params?: Record<string, string | number | boolean | string[]>;
}

/** One finished workflow output file, written into the project. */
export interface WorkflowResultFile {
  /** Workspace-relative path (registered in the media registry). */
  rel: string;
  /** File extension without the dot (e.g. "png"). */
  ext: string;
  /** Vendor result URL it was downloaded from. */
  url: string;
  /** Vendor label for structured (layered) results, e.g. "bottle" or
   *  "background" from image_decompose. Absent for plain results. */
  label?: string;
  /** Placement of a cropped layer on the source canvas (pixels), when
   *  the vendor reports it — layers are bounding-box crops, not
   *  full-canvas frames. Absent for plain results. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/** One completed workflow generation. */
export interface WorkflowGenResult {
  /** Vendor job id. */
  jobId: string;
  /** Output kind (the workflow's declared type). */
  kind: "image" | "video";
  /** Every output file, in the order the CLI reported them. */
  files: WorkflowResultFile[];
  /** Result URLs in CLI reply order (provenance the node design reads). */
  resultUrls: string[];
}

/** One workflow generation request. General for any CLI workflow: scalar
 *  options ride `params` (validated against the live `workflow get`
 *  schema; unknown keys are ignored), media rides the explicit `media`
 *  map keyed by workflow param name, or the `refs` shorthand which the
 *  provider routes onto the workflow's declared reference params. */
export interface WorkflowGenRequest {
  /** Namespaced workflow id or raw workflow name. */
  workflow: string;
  /** Scalar options keyed by param name (`mode`, `resolution`, …). */
  params?: Record<string, string | number | boolean | string[]>;
  /** Convenience prompt; sent as `prompt` when the workflow declares it. */
  prompt?: string;
  /** Media keyed by workflow param name (array params take lists,
   *  object params take one ref). Undeclared keys fail before submit. */
  media?: Record<string, { name: string; dataUrl: string } | { name: string; dataUrl: string }[]>;
  /** Unkeyed refs routed by media kind onto declared reference params. */
  refs?: { name: string; dataUrl: string }[];
  /** Shot the run belongs to (ledger scoping), when there is one. */
  shotId?: string;
  /** Override for the generate-wait budget (ms). Defaults by output kind. */
  waitTimeoutMs?: number;
  /** Pending-job receipt hook (mirrors `VideoGenOptions.onPending`):
   *  fired with the vendor job's record the moment it is submitted, and
   *  with `null` once the run completes. */
  onPending?: (rec: PendingWorkflowGen | null) => void;
}
