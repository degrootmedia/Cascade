/**
 * MediaProvider — the abstraction layer over image/video generation
 * (MCP servers and local CLI binaries).
 *
 * OpenArt was originally hardcoded through the whole main process
 * (`const SERVER = "openart"` + `findTool(/^openart_…/)` inside OpenArtClient).
 * The second vendor (Higgsfield) makes the seam real: every generation flow
 * in index.ts resolves the active provider through the registry and talks to
 * this interface, never to a vendor class directly.
 *
 * Model ids are provider-namespaced where they leave the provider
 * (`higgsfield-cli:<id>`, `openart-cli:<id>`): price rules, stored configs,
 * and the renderer treat them opaquely, and each provider maps
 * foreign/unknown ids back to "auto" instead of submitting a cross-vendor
 * id to its server.
 */
import type { McpManager } from "../mcp.js";
import type { ImageGenFn } from "../pipeline.js";
import type {
  CliModelSchema,
  DraftUpgradeOptions,
  ImageGenAspectRatio,
  ImageModelOptions,
  GenerationCostRequest,
  LedgerGenMeta,
  MediaProviderId,
  OpenArtBoardConfig,
  OpenArtModelChoice,
  PendingImageGen,
  PendingVideoGen,
  Production,
  ProductionEvent,
  ProviderJobListing,
  ModelDiscoveryState,
  ProductionShot,
  ReceiptSink,
  TakeDraft,
  VideoGenOptions,
  VideoModelOptions,
  WorkflowChoice,
  WorkflowCostRequest,
  WorkflowGenRequest,
  WorkflowGenResult,
  PendingWorkflowGen,
} from "../../shared/ipc.js";

/** A recorder (the expenses ledger) observing every successful generation. */
export interface GenerationRecorder {
  onGeneration: (meta: LedgerGenMeta) => void;
}

/** The log-line callback generation flows emit through (mirrors productionEmit). */
export type ProviderEmit = (m: string, l?: ProductionEvent["level"]) => void;

/** One fetched-but-not-landed workflow run (recheck result): output
 *  bytes in CLI reply order. Landing (write + register) and ledger
 *  billing are the caller's, mirroring the pending image/video rechecks. */
export interface WorkflowFetchResult {
  /** Vendor job id. */
  jobId: string;
  /** Output kind (the workflow's declared type). */
  kind: "image" | "video";
  /** Every output file's bytes, in the order the CLI reported them. */
  files: { buf: Buffer; ext: string; url: string; label?: string; x?: number; y?: number; w?: number; h?: number }[];
  /** Result URLs in CLI reply order. */
  resultUrls: string[];
}

export interface MediaProvider {
  readonly id: MediaProviderId;
  readonly displayName: string;

  /** Sync best-effort check: does the connected MCP surface expose this
   *  vendor's generation tools? (No network — reads McpManager.getTools().) */
  isAvailable(): boolean;

  /** The model dropdown. Ids leaving the provider are namespaced (see
   *  above); no synthetic "auto" entry — callers pick explicitly. */
  listModelChoices(): Promise<OpenArtModelChoice[]>;

  /** Remaining credit balance, or null when it can't be read. */
  getCredits(): Promise<number | null>;

  /**
   * Resolve the Step 3 image generator, or null when the vendor isn't
   * connected. `modelOverride` forces a specific model id (per-frame edit
   * runs); "auto"/undefined uses the production config. `aspectRatio`
   * selects the generated image's shape.
   */
  imageGenFn(
    p: Production,
    modelOverride?: string,
    resolutionOverride?: string,
    onNotice?: (msg: string) => void,
    aspectRatio?: ImageGenAspectRatio
  ): ImageGenFn | null;

  /**
   * Generate one video clip for a shot. The shot's current frame (full
   * resolution) is always the first visual reference unless a node-graph
   * pipe or explicit frameRefs supply other frames; @[name] tags and
   * extraRefs add more. With `opts.refsOnly` (every generation surface:
   * video node, classic, sequence) every input rides the reference
   * arrays and no start/end frame slot is set; `frameRefs` (the
   * in-betweener) is the only start/end-frame path. With
   * `opts.withoutSource` there is no source frame at all: the references
   * are the whole input, the shot's frame is never added, and a model that
   * can only animate a start frame is refused by name before anything is
   * sent (`assertReferenceInputs` guards the resolved references). Writes
   * the finished clip into the shot's board folder
   * under `video/` and returns its workspace-relative path.
   */
  generateVideoClip(
    p: Production,
    shot: ProductionShot,
    opts: VideoGenOptions,
    emit: ProviderEmit,
    sourcePathOverride?: string,
    extraRefs?: { name: string; dataUrl: string }[],
    frameRefs?: { start: { name: string; dataUrl: string }; end?: { name: string; dataUrl: string } }
  ): Promise<{ rel: string; jobId?: string; draft?: TakeDraft }>;

  /**
   * Recheck a pending image job and return the finished bytes, or null when
   * it's still rendering (or the result still can't be fetched). Throws
   * `GenerationFailedError` when the job is dead (FAILED/CANCELLED — nothing
   * left to reclaim): only that drops the receipt. Any other throw (no
   * network, a CLI that won't start) leaves it for another Fetch.
   */
  recheckPendingImage(rec: PendingImageGen): Promise<Buffer | null>;

  /**
   * Recheck a pending video job and return the finished bytes + file
   * extension, or null when it's still rendering (or the result still can't be
   * fetched). Throws `GenerationFailedError` when the job is dead
   * (FAILED/CANCELLED — nothing left to reclaim); any other throw leaves the
   * receipt, as for `recheckPendingImage`. `draft` is set when the job was a
   * draft (see `shared/draft.ts`): the take then records it as one.
   */
  recheckPendingVideo(rec: PendingVideoGen): Promise<{ buf: Buffer; ext: string; draft?: TakeDraft; finalizesDraft?: string } | null>;

  /**
   * The account's most recent jobs of one media kind, newest first, as the
   * vendor lists them ("Find lost generations"). Read-only: nothing is
   * submitted or downloaded. A job the list gives too little of to fetch
   * later (no id, no model, an unknown status) is left out. Throws when the
   * list cannot be read (not installed, not signed in, no network, a reply
   * that is no list). Optional: a provider without it has no list Cascade
   * can read.
   */
  listRecentJobs?(opts: { media: "image" | "video"; limit: number }): Promise<ProviderJobListing[]>;

  /**
   * Resolve the vendor-side project/collection a production's frames should
   * land in, or null when the vendor has no such concept (or resolution
   * fails — generation then falls back to the account default rather than
   * blocking). `onNotice` reports a fallback so it is never silent.
   */
  resolveProject(p: Production, onNotice?: (msg: string) => void): Promise<string | null>;

  /** The resolution / length options a video model accepts. Null when the
   *  model (or its options) can't be read. */
  videoModelOptions(modelId: string, withImage: boolean): Promise<VideoModelOptions | null>;

  /** The quality options an image model accepts. Null when the model
   *  declares none or can't be read (the caller hides the quality
   *  dropdown and the vendor default applies). */
  imageModelOptions(modelId: string): Promise<ImageModelOptions | null>;

  /** The full normalized option schema for a model. Optional — providers
   *  without a schema surface omit it and callers fall back to the
   *  ladder methods. */
  modelOptions?(modelId: string): Promise<CliModelSchema | null>;

  /** Live per-config credit quote for one generation (no job submitted).
   *  Optional — providers without a cost surface omit it and callers treat
   *  the quote as unknown (null). Never throws: unreadable quotes resolve
   *  null so the UI hides the price instead of blocking submit. */
  getGenerationCost?(req: GenerationCostRequest): Promise<number | null>;

  /** What one image costs in the vendor's own credits, to tell the user (no
   *  job submitted). Kept apart from `getGenerationCost`, whose credits go
   *  into the expenses ledger and are priced there at the Higgsfield rate.
   *  Optional; never throws (null = unknown). */
  imagePrice?(req: GenerationCostRequest, withReferences: boolean): Promise<number | null>;

  /** Ids of the video-capable models that accept a dedicated end frame
   *  (the in-betweener's start→end submit path). Empty when none is proven —
   *  the caller unions this with the user's manual allowlist before the
   *  tween dropdown shows anything. */
  videoEndFrameModels(): Promise<string[]>;

  /** Ids (namespaced) of models that accept a video input (the edit-video
   *  node's capability probe). Optional — providers without video-edit
   *  models omit it and the caller offers nothing. */
  videoEditModels?(): Promise<string[]>;

  /** Ids (namespaced) of models that upscale an existing image (the upscale
   *  node + Image Suite Upscale mode capability probe). Optional — providers
   *  without an upscale path omit it and the caller unions nothing, falling
   *  back to the user's `image:upscale` surface assignments alone. */
  imageUpscaleModels?(): Promise<string[]>;

  /** Edit one video: the source video is mandatory; image/video references
   *  ride along. Optional — callers surface a clear error when the active
   *  provider doesn't implement it. */
  generateVideoEdit?(
    p: Production,
    shot: ProductionShot,
    opts: VideoGenOptions,
    emit: ProviderEmit,
    sourceVideoPath: string,
    extraRefs?: { name: string; dataUrl: string }[]
  ): Promise<{ rel: string; jobId?: string; draft?: TakeDraft }>;

  /** What can be done with a draft right now, each choice with the vendor's
   *  live price. Spends nothing. Optional: only a vendor with drafts has it. */
  draftUpgradeOptions?(draft: TakeDraft, model: string): Promise<DraftUpgradeOptions>;

  /** Make a clip from a draft's own request: the upgrade (`finalize`, the
   *  same take at a higher resolution) or a new take at another resolution.
   *  An upgrade is never sent twice: see the Higgsfield CLI provider.
   *  `adopted` says the job was one the vendor already held. */
  generateFromDraft?(
    p: Production,
    shot: ProductionShot,
    opts: { draft: TakeDraft; model: string; resolution: string; finalize: boolean; prompt: string; onPending?: ReceiptSink<PendingVideoGen> },
    emit: ProviderEmit
  ): Promise<{ rel: string; jobId: string; resolution: string; adopted: boolean; estimated?: number; actual?: number }>;

  /** Warm any per-model caches after a successful model list.
   *  Fire-and-forget: never blocks the caller. */
  prewarm?(models: OpenArtModelChoice[]): void;

  /** Drop cached catalog/option probes so the next probe refetches from the
   *  vendor (dev Model Customizer "Refresh"). Fire-and-forget. */
  refreshProbes?(): void;

  /** The truth about this vendor's last model discovery (separate from
   *  transport availability), for truthful Settings status. Optional —
   *  vendors that don't track discovery omit it. */
  modelDiscovery?(): ModelDiscoveryState;

  /** Workflows this vendor exposes (`workflow list`). Optional — vendors
   *  without a workflow surface omit the whole workflow group. */
  listWorkflowChoices?(): Promise<WorkflowChoice[]>;

  /** The normalized option schema for one workflow (`workflow get`).
   *  Optional, like `modelOptions`. */
  workflowOptions?(workflow: string): Promise<CliModelSchema | null>;

  /** Live credit quote for one workflow run (no job submitted). Optional,
   *  like `getGenerationCost`; never throws (null = unknown). */
  getWorkflowCost?(req: WorkflowCostRequest): Promise<number | null>;

  /** Run one workflow end-to-end: submit, wait, download every output,
   *  write + register the files in the project, and record the run in
   *  the expenses ledger with the parameters actually sent. Optional —
   *  callers surface a clear error when the active provider omits it. */
  generateWorkflow?(p: Production, req: WorkflowGenRequest, emit: ProviderEmit): Promise<WorkflowGenResult>;

  /** Recheck an orphaned workflow job and download its outputs (bytes
   *  only — landing + billing are the caller's, mirroring
   *  `recheckPendingImage`/`recheckPendingVideo`). Null while still
   *  rendering; throws `GenerationFailedError` when the job is dead. */
  recheckWorkflow?(rec: PendingWorkflowGen): Promise<WorkflowFetchResult | null>;
}

/** The dependencies every provider is constructed with (the seam). */
export interface ProviderDeps {
  mcp: McpManager;
  recorder?: GenerationRecorder;
}

// Re-exported so vendor modules and tests share one vocabulary.
export type { WorkflowChoice, WorkflowCostRequest, WorkflowGenRequest, WorkflowGenResult, PendingWorkflowGen } from "../../shared/ipc.js";
export type {
  ModelDiscoveryState,
  CliModelSchema,
  ImageGenAspectRatio,
  ImageModelOptions,
  GenerationCostRequest,
  LedgerGenMeta,
  MediaProviderId,
  OpenArtBoardConfig,
  OpenArtModelChoice,
  PendingImageGen,
  PendingVideoGen,
  Production,
  ProductionShot,
  VideoGenOptions,
  VideoModelOptions,
};
