/** Types shared across main, preload, and renderer. */

import type { CallUsage, ChatUsageTotal } from "./usage.js";
import { chatChannels } from "./ipc-channels/chat.js";
import { workspaceChannels, settingsChannels } from "./ipc-channels/workspace.js";
import { sessionChannels } from "./ipc-channels/sessions.js";
import { mcpChannels } from "./ipc-channels/mcp.js";
import { agentChannels } from "./ipc-channels/agents.js";
import { productionChannels } from "./ipc-channels/production.js";
import { ledgerChannels } from "./ipc-channels/ledger.js";
import { modelCustomizerChannels } from "./ipc-channels/model-customizer.js";
import { todoChannels } from "./ipc-channels/todos.js";
import { goalChannels } from "./ipc-channels/goals.js";
import { suiteChannels } from "./ipc-channels/suite.js";
import { windowChannels } from "./ipc-channels/window.js";
import { cameraGridChannels } from "./ipc-channels/camera-grid.js";
import { voiceChannels } from "./ipc-channels/voice.js";
import { mographChannels } from "./ipc-channels/mograph.js";
import { model3dChannels } from "./ipc-channels/model3d.js";
import { accountChannels } from "./ipc-channels/accounts.js";
import type { AccountRow } from "./accounts.js";
import { refineChannels } from "./ipc-channels/refine.js";
import type { Model3dAsk, Model3dEvent, Model3dMode, Model3dModel, Model3dPictureFormat, Model3dTexturing, Model3dTripo, Model3dView } from "./model3d.js";
import type { LoopEstimate } from "./refine/limits.js";
import type { LearnedConstraint, RefineBackendKind, RefineEvent, RefineGoalPicture, RefineLimits, RefineLoop } from "./refine/types.js";
import type { MographSpec } from "./mograph/spec.js";
import type { MographAsset, MographEventIpc, MographExport, MographMeta, MographProjectView, MographSaveResult, MographVersion, MographVersionMeta, ProductionMediaItem, TtsStatus, TtsVoice, VoiceoverOutcome } from "./mograph/types.js";
import type { MographStoryboard, StoryboardApproval } from "./mograph/storyboard.js";
import { updateChannels } from "./ipc-channels/updates.js";
import { teamChannels } from "./ipc-channels/team.js";
import type { TeamView } from "./team-settings.js";
import type { DefaultMediaModelsView, DefaultModelChoices, DefaultModelRow } from "./default-models.js";
import type { VoiceStatusIpc, VoiceProgressIpc, WhisperModel } from "./voice.js";
import type { PromptSnippet } from "./prompt-snippets.js";
import type { HistoryCommitMeta, ProductionHistoryState } from "./production-history.js";
export type { HistoryCommitMeta, ProductionHistoryState } from "./production-history.js";
import type {
  GenParams,
  SequencePromptMode,
  GraphLayout,
  GraphLayoutPatch,
  Graph,
  GraphEditNode,
  GraphGenItem,
  GraphSource,
  TweenBlock,
  PendingImageGen,
  PendingImageTarget,
  PendingVideoTarget,
} from "./ipc/graph.js";
import type { SessionTasks } from "./ipc/todos.js";
import type { SessionGoal, SessionGoalPatch } from "./ipc/goal.js";
import type { SessionSearchHit } from "./ipc/search.js";
import type { LedgerView, ExpensePriceRule } from "./ipc/ledger.js";
import type {
  SuiteSession,
  SuiteSessionState,
  SuiteChanged,
  SuiteGenerateRequest,
  SuiteEntry,
  SuiteExportTarget,
  SuiteExportResult,
  SuiteFrameResult,
} from "./ipc/suite.js";
import type { CanvasBusySnapshot, DetachedCanvasContext, DetachedCanvasState } from "./ipc/window.js";
import type {
  CameraGridCutoutRequest,
  CameraGridCutoutResult,
  CameraGridGenOptions,
  CameraGridImportResult,
} from "./ipc/camera-grid.js";
import type { SelectGraphTakeRequest } from "./selected-output.js";
import type { JobSnapshot } from "./ipc/jobs.js";
import type { GenerationSnapshot, LostGenerationJob, LostGenerationsResult } from "./ipc/generations.js";
import type {
  ProductionMeta,
  ProductionScene,
  ProductionShot,
  ProductionStyle,
  ProductionAssembly,
  ProxyGenerationResult,
  Production,
  CharacterSheet,
  CharacterSheetBuilder,
  ProductRef,
  CustomRef,
  ReferenceCategory,
  ReferenceSaveOptions,
  ReferenceCategoryCreated,
  ReferencePurgePreview,
  ReferencePurgeResult,
  ReferenceRestoreResult,
  ReferenceBulkDeleteResult,
  ReferenceBulkRenameResult,
  ReferenceSaveResult,
  ReferenceTrashEmptied,
  ReferenceTrashListing,
  SuggestedReference,
  OpenArtBoardConfig,
  ImageGenAspectRatio,
  ReferenceImageGenOptions,
  CharacterSheetView,
  CharacterSheetGenOptions,
  StoryboardPdfSettings,
  StoryboardPdfExportOptions,
  StoryboardPdfExportResult,
  StyleFramePdfExportOptions,
  StyleFramePdfExportResult,
  ProductionEvent,
  Retry720pAction,
  ReferencesExternalUpdate,
  BoardRepairReport,
} from "./ipc/production.js";
import type {
  MediaProviderId,
  MediaProviderInfo,
  ModelDiscoveryState,
  HiggsfieldCliStatus,
  OpenArtCliStatus,
  ModelSurface,
  OpenArtModelChoice,
  MediaDefaultChoice,
  MediaDefaultCtx,
  ModelParamExposure,
  ModelParamDefaultValue,
  VideoGenOptions,
  RefSwap,
  GenerationCostRequest,
  VideoModelOptions,
  ImageModelOptions,
  CliModelSchema,
  MediaModelLadder,
  ModelProbeResult,
  DraftUpgradeOptions,
  DraftUpgradeRequest,
} from "./ipc/media.js";

// Domain type modules (step 06 T1). Re-exported here so every existing
// `shared/ipc.js` import path keeps working.
export * from "./ipc/generations.js";
export * from "./ipc/goal.js";
export * from "./ipc/graph.js";
export * from "./ipc/jobs.js";
export * from "./ipc/ledger.js";
export * from "./ipc/media.js";
export * from "./ipc/production.js";
export * from "./ipc/search.js";
export * from "./ipc/suite.js";
export * from "./ipc/todos.js";
export * from "./ipc/window.js";
export * from "./ipc/camera-grid.js";
export * from "./ipc/shot-sequence.js";
export * from "./ipc/timeline.js";
export * from "./voice.js";


export interface ApprovalRequestIpc {
  id: number;
  tool: string;
  summary: string;
  detail: string;
  /** It spends the user's money (a Tripo Studio job): the card offers no "Always", and Deny has the focus. */
  paid?: boolean;
}

export type ApprovalDecisionIpc = "allow" | "allow-session" | "allow-group-session" | "deny";

/** A verification command: an argv array (never a shell string), never a
 *  back door to a shell. Mirrors the core `VerifyCommand`. */
export interface VerifyCommandIpc {
  name: string;
  argv: string[];
  cwd?: string;
}

/** One verification command's outcome. Mirrors the core `VerifyResult`. */
export interface VerifyResultIpc {
  name: string;
  argv: string[];
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

/** The one-time consent request shown before any check auto-runs. */
export interface VerificationRequestIpc {
  id: number;
  commands: VerifyCommandIpc[];
}

export type VerificationDecisionIpc = "workspace" | "session" | "deny";

/** Optional OS-level sandbox mode for command execution (default "none"). */
export type SandboxModeIpc = "none" | "srt" | "docker";

/** Settings → Advanced → Agent: prompt caching and compaction. */
export interface ContextSettingsIpc {
  /** Anthropic prompt caching of agent requests; applies with a direct Anthropic key. */
  promptCache: boolean;
  /** How long a conversation stays cached between requests. */
  cacheTtl: "1h" | "5m";
  /** Compact conversations above this many thousand tokens; null: automatic (100 with caching, 30 without). */
  compactAtK: number | null;
}

/** Mirror of the core AgentEvent, safe to send over IPC. */
export type AgentEventIpc =
  | { type: "text-delta"; text: string }
  | { type: "text-done"; text: string }
  | { type: "tool-start"; call: { name: string; args: Record<string, unknown> } }
  | { type: "tool-result"; name: string; result: string; isError: boolean; images?: string[] }
  | { type: "turn-done"; usage: Record<string, number | undefined>; model?: string }
  /** A model call counted with no turn-done: compaction's notes, or an agent step that failed after the provider
   *  billed it (cut off, refused, empty). */
  | { type: "usage"; purpose: "compaction" | "agent"; model: string; usage: Record<string, number | undefined> }
  /** Chat: what the reply's model calls used, sent as it ends (before agent-done or the closing error). */
  | { type: "turn-usage"; calls: CallUsage[]; estimateUsd: number | null; chat: ChatUsageTotal }
  /** Chat: the chat's total changed outside a reply (the call that names it). */
  | { type: "chat-usage"; chat: ChatUsageTotal }
  | { type: "agent-done"; finalText: string; totalCredits: number }
  | { type: "group-enabled"; group: string }
  | {
      type: "notice";
      text: string;
      /** "caution": a warning, not an error — rendered in the autonomous button's yellow (Feature #28). "info": neither (a compaction). */
      tone?: "caution" | "info";
      /** More, behind a "Show details" button (a compaction's notes). */
      detail?: string;
    }
  | { type: "error"; message: string }
  | { type: "verification-start"; commands: string[] }
  | { type: "verification-result"; results: VerifyResultIpc[] }
  | { type: "repair-round"; round: number; max: number }
  | { type: "verification-exhausted"; rounds: number };

/** An agent event tagged with the chat (session) it belongs to, so the renderer
 *  can route it to the right transcript even when multiple chats are live. */
export interface ChatEvent {
  sessionId: string;
  event: AgentEventIpc;
}

/** UI color theme (Settings → Appearance). "light" is the Softimage XSI
 *  gray palette and "graphite" is the clean neutral dark; every theme is a
 *  token set in styles.css. */
export type UiTheme = "dark" | "light" | "graphite";

/** UI icon set (Settings → Appearance). "colorful" is the original full-color
 *  artwork; "minimal" is single-color outline glyphs tinted by the theme's
 *  --icon-tint token (white on dark themes, dark gray on light). */
export type UiIconSet = "colorful" | "minimal";

export interface SettingsView {
  /** Selected LLM API provider id (see shared/providers.ts). */
  provider: string;
  hasApiKey: boolean;
  /** The saved key as it may be shown — vendor prefix, dots, last four
   *  characters (maskApiKey) — or null when none is saved. The key itself
   *  never leaves the main process. */
  apiKeyHint: string | null;
  model: string;
  workspace: string | null;
  /** Default for new chats: follow the active Production Assistant project. */
  followProduction: boolean;
  /** UI accent color (hex). */
  accent: string;
  /** UI color theme. */
  theme: UiTheme;
  /** UI icon set. */
  iconSet: UiIconSet;
  /** Absolute path to the external image editor, or null when not set. */
  externalEditor: string | null;
  /** Absolute path to the external audio editor, or null when not set. */
  audioEditor: string | null;
}

export interface ModelInfo {
  id: string;
  thinking: boolean;
  vision: boolean;
  /** Numeric cost used for cheapest-first ordering; units are provider-specific
   *  (gab credits vs. USD per 1M output tokens for Cheaper Inference). */
  baseCost: number;
  /** Short badge text, e.g. "12" (gab credits) or "$3.50/1M". */
  costLabel: string;
  /** Tooltip detail, e.g. "12 credits per message" or "in $0.70 / out $3.50 per 1M tokens". */
  costTitle: string;
  /** Billing semantics detected from the model's own fields (see providers.ts).
   *  "per-message" prices a request exactly; "per-token" only supports a
   *  relative ranking, so the UI shows costTier instead of costLabel. */
  costKind: import("./providers.js").CostKind;
  /** Relative rank across the provider's list ("cheapest"/"mid"/"priciest"),
   *  or null when the model is unpriced or costs can't be ranked. */
  costTier: import("./providers.js").CostTier;
}

/** Result of listing the current provider's models — carries the real failure
 *  reason so Settings can show it instead of an empty dropdown. */
export type ModelListResult =
  | {
      ok: true;
      models: ModelInfo[];
      /** The provider's own default chat model, when it can name one
       *  (Anthropic: the newest active Sonnet). Used instead of the cheapest
       *  model when nothing is selected yet. */
      recommended?: string;
      /** The model in effect for the listed provider once this list has been
       *  taken into account, when listing can change it (Anthropic: a newer
       *  recommended model replaces the default until the user picks one). */
      selected?: string;
      /** Connection test only: the model that answered the test request. */
      tested?: string;
    }
  | { ok: false; error: string };

/** Chat-side account balance for the active provider: credits (gab) or US
 *  dollars (Cheaper Inference), tagged so the footer formats it correctly. */
export interface ChatBalance {
  amount: number;
  unit: "credits" | "usd";
}

export interface SkillInfo {
  name: string;
  description: string;
  /** Namespace the skill lives under ("spec", "oracle", "code", …). */
  namespace?: string;
  /** How the agent should treat the skill: sequential / advisory / utility. */
  kind?: "sequential" | "advisory" | "utility";
}

/** Per-directory instructions (CASCADE.md) status for the current workspace. */
export interface WorkspaceInstructionsInfo {
  workspace: string | null;
  /** True when an instructions file exists and is loaded into the system prompt. */
  active: boolean;
  /** Absolute path to the active instructions file (or the folder if none yet). */
  file: string | null;
}

/** The Production Assistant project a chat can bind its folder to. */
export interface ActiveProductionInfo {
  id: string;
  name: string;
  /** Absolute path of the production's own folder (the chat's workspace root). */
  folder: string;
}

/** The current chat's folder binding: a fixed folder, pure chat, or the active
 *  Production Assistant project (which mirrors whatever production is open). */
export interface WorkspaceState {
  /** Effective folder the agent may touch, or null when it has none. */
  workspace: string | null;
  /** True when this chat follows the active Production Assistant project. */
  followProduction: boolean;
  /** The active production, when one has been opened (for the picker label). */
  production: ActiveProductionInfo | null;
}

export interface SessionMeta {
  id: string;
  title: string;
  updatedAt: string;
  /** One-line snippet of the last user/assistant message ("" if none). */
  preview: string;
}

/** Result of undoing a chat's last agent turn. */
export interface UndoResultIpc {
  restored: number;
  /** Relative (workspace-relative) paths of the restored files. */
  files: string[];
}

export interface McpStatusIpc {
  /** Model-discovery truth for media-backed servers (OpenArt): the
   *  transport can be "connected" while no models are loaded. */
  discovery?: ModelDiscoveryState;
  name: string;
  /** `signed-out`: signed out on purpose (Settings → Accounts); it stays unconnected until signed in again. */
  status: "connected" | "error" | "disabled" | "signed-out";
  toolCount: number;
  error?: string;
}

export interface AgentMeta {
  id: string;
  name: string;
  description: string;
  avatar: { kind: "emoji"; value: string } | { kind: "image"; path: string } | null;
  model: string;
  allowedTools: "all" | string[];
  createdAt: string;
  updatedAt: string;
  hasPrompt: boolean;
}

export interface AgentDetail {
  meta: AgentMeta;
  prompt: string;
  avatarDataUrl?: string | null;
}

/* ---------- Production Assistant ---------- */

/** Summary of a saved production (sidebar/list payload). */
export interface ChatAttachment {
  /** Data URL of the file (any MIME: `data:image/png;base64,…`, `data:application/pdf;base64,…`, …). */
  dataUrl: string;
  /** Original filename. */
  name: string;
  /** MIME type. */
  mime: string;
}

/** Items rendered in the chat transcript. Owned by the renderer, persisted via
 *  `syncDisplay` so the transcript survives a reload. */
export type DisplayItem =
  | { kind: "user"; text: string; attachments?: ChatAttachment[]; images?: string[] }
  | { kind: "assistant"; text: string; streaming?: boolean }
  | { kind: "tool"; name: string; args: string; result?: string; isError?: boolean; images?: string[] }
  | { kind: "mention"; filename: string; image: string }
  | { kind: "agent-switch"; agentId: string | null; name: string; description?: string; model?: string; avatar: { kind: "emoji"; value: string } | { kind: "image"; path: string } | null; avatarDataUrl?: string | null; at: string }
  | { kind: "notice"; text: string; tone?: "caution" | "info"; detail?: string }
  | { kind: "checks"; commands: string[]; results?: VerifyResultIpc[]; exhausted?: number }
  /** What a reply's model calls used, each call as the provider reported it. */
  | { kind: "usage"; calls: CallUsage[]; estimateUsd: number | null };

/** API exposed to the renderer via contextBridge. */
export interface CascadeApi {
  sendMessage(sessionId: string, text: string, attachments?: ChatAttachment[]): Promise<void>;
  stop(sessionId: string): void;
  /** Undo the file changes made by a chat's most recent agent turn. */
  undoLast(sessionId: string): Promise<UndoResultIpc>;
  /** Turn plan mode on/off for the current chat (persisted per session). */
  setPlanMode(sessionId: string, on: boolean): Promise<void>;
  /** Whether plan mode is currently on for the given chat. */
  getPlanMode(sessionId: string): Promise<boolean>;
  /** Turn autonomous mode on/off for the current chat (persisted per session).
   *  Autonomous mode skips the approval gate entirely. */
  setAutonomousMode(sessionId: string, on: boolean): Promise<void>;
  /** Whether autonomous mode is currently on for the given chat. */
  getAutonomousMode(sessionId: string): Promise<boolean>;
  respondApproval(id: number, decision: ApprovalDecisionIpc): void;
  /** Answer the one-time "run these checks automatically?" consent request. */
  respondVerification(id: number, decision: VerificationDecisionIpc): void;
  onAgentEvent(cb: (e: ChatEvent) => void): () => void;
  onApprovalRequest(cb: (req: ApprovalRequestIpc) => void): () => void;
  /** Main withdrew approval card `id` (the request that asked stopped; it was denied): take it off the screen. */
  onApprovalCancel(cb: (id: number) => void): () => void;
  onVerificationRequest(cb: (req: VerificationRequestIpc) => void): () => void;
  /** Main withdrew verification consent card `id` (its chat was stopped): take it off the screen. */
  onVerificationCancel(cb: (id: number) => void): () => void;
  /** Called when a reference image is picked/uploaded via the OpenArt native picker. */
  onMentionAdded(cb: (e: { sessionId: string; dataUrl: string; filename: string }) => void): () => void;

  pickWorkspace(): Promise<string | null>; // default folder (Settings)
  pickSessionWorkspace(): Promise<string | null>; // current chat's folder
  setSessionWorkspace(dir: string): Promise<void>; // set current chat's folder (from a recent)
  /** Switch the current chat to pure chat (no folder, no tools). */
  setSessionWorkspaceNone(): Promise<void>;
  /** Bind the current chat's folder to the active Production Assistant project. */
  setSessionWorkspaceProduction(): Promise<void>;
  /** Clear the default folder for new chats (Settings → None). */
  clearDefaultWorkspace(): Promise<void>;
  /** Make new chats follow the active Production Assistant project by default. */
  setDefaultWorkspaceProduction(): Promise<void>;
  getRecentWorkspaces(): Promise<string[]>; // recent folders
  /** The current chat's folder binding (effective folder, follow flag, production). */
  getWorkspaceState(): Promise<WorkspaceState>;
  /** Fired when the current chat's folder binding can change (active production
   *  opened/closed, chat focused) so the header chip re-reads it. */
  onWorkspaceChanged(cb: () => void): () => void;
  getSettings(): Promise<SettingsView>;
  setApiKey(key: string): Promise<void>;
  /** Forget the selected provider's saved key (its model choice is kept). */
  clearApiKey(): Promise<void>;
  setModel(model: string): Promise<void>;
  setProvider(id: string): Promise<void>;
  setAccent(color: string): Promise<void>;
  setTheme(theme: UiTheme): Promise<void>;
  setIconSet(iconSet: UiIconSet): Promise<void>;
  pickExternalEditor(): Promise<string | null>;
  setExternalEditor(path: string | null): Promise<void>;
  pickAudioEditor(): Promise<string | null>;
  setAudioEditor(path: string | null): Promise<void>;
  /** Open an audio asset (cascade-media URL) in the configured audio editor. */
  editAudioExternally(opts: { src: string }): Promise<void>;
  /** Media model ids the user hides from the generation model dropdowns. */
  getHiddenMediaModels(): Promise<string[]>;
  setHiddenMediaModels(ids: string[]): Promise<void>;
  /** Chat/LLM model ids hidden from the LLM pickers (Model Customizer, Feature #9). */
  getHiddenLlmModels(): Promise<string[]>;
  setHiddenLlmModels(ids: string[]): Promise<void>;
  /** Manual per-model kind assignments (model id → "image" | "video") that
   *  override the provider's auto-detected flags in every model dropdown. */
  getModelKindOverrides(): Promise<Record<string, "image" | "video">>;
  setModelKindOverrides(overrides: Record<string, "image" | "video">): Promise<void>;
  /** Per-dropdown remembered last choices (context → model/settings). */
  getMediaDefaults(): Promise<Partial<Record<MediaDefaultCtx, MediaDefaultChoice>>>;
  setMediaDefault(ctx: MediaDefaultCtx, patch: MediaDefaultChoice): Promise<void>;
  /** Settings → Default Models: the model each generator starts on, per media
   *  provider. `effective` is what the pickers of the provider in use start on. */
  getDefaultMediaModels(): Promise<DefaultMediaModelsView>;
  /** Set one row's default for a media provider; null takes it away. */
  setDefaultMediaModel(provider: MediaProviderId, row: DefaultModelRow, model: string | null): Promise<void>;
  /** The models each provider's rows offer, for the Default Models dropdowns. */
  defaultModelChoices(): Promise<DefaultModelChoices[]>;
  /** The user's saved media model arrangement (dropdowns follow it). */
  getMediaModelOrder(): Promise<string[]>;
  setMediaModelOrder(ids: string[]): Promise<void>;
  /** User overrides for the creative prompt templates (Settings → Prompts),
   *  keyed by template id. Absent id = the built-in wording. */
  getPromptTemplates(): Promise<Record<string, string>>;
  setPromptTemplates(overrides: Record<string, string>): Promise<void>;
  /** The user's prompt-snippet library (global user setting; never stored
   *  resolves to the seeded starter library in shared/prompt-snippets.ts). */
  getPromptSnippets(): Promise<PromptSnippet[]>;
  setPromptSnippets(snippets: PromptSnippet[]): Promise<void>;
  /** Dev Model Customizer: per-parameter placement (`modelId::flag` →
   *  core/advanced/hidden). */
  getModelOptionExposure(): Promise<Record<string, ModelParamExposure>>;
  setModelOptionExposure(key: string, placement: ModelParamExposure | null): Promise<void>;
  resetModelOptionExposure(): Promise<void>;
  /** Per-model surface assignments (which pickers a model is offered on). */
  getModelSurfaces(): Promise<Record<string, ModelSurface[]>>;
  setModelSurfaces(surfaces: Record<string, ModelSurface[]>): Promise<void>;
  resetModelSurfaces(): Promise<void>;
  /** Dev Model Customizer: per-surface parameter defaults applied when a model
   *  loads (`<modelId>::<surface>::<flag>` → value). */
  getModelParamDefaults(): Promise<Record<string, ModelParamDefaultValue>>;
  setModelParamDefault(key: string, value: ModelParamDefaultValue | null): Promise<void>;
  resetModelParamDefaults(): Promise<void>;
  /** Probe one media provider's catalog (dev Model Customizer). Read-only. */
  probeModels(providerId: MediaProviderId): Promise<ModelProbeResult>;
  /** Probe one model's full option schema from a specific provider. */
  probeModelOptions(providerId: MediaProviderId, modelId: string): Promise<CliModelSchema | null>;
  /** Drop a provider's cached probes so the next probe refetches. */
  refreshModelProbe(providerId?: MediaProviderId): Promise<void>;
  /** Dollar value of one Higgsfield credit for the Expenses total (null when
   *  unset — credit rows show their credits and contribute $0 until set).
   *  Edited in the dev Model Customizer; saving re-prices history. */
  getHiggsfieldCreditRate(): Promise<number | null>;
  setHiggsfieldCreditRate(v: number | null): Promise<number | null>;
  /** Append the no-music instruction to every video generation prompt at
   *  submission time (video only; stored prompts untouched). Default ON. */
  getAppendNoMusicToVideoPrompts(): Promise<boolean>;
  setAppendNoMusicToVideoPrompts(v: boolean): Promise<void>;
  /** Dev Mode: verbose human-readable submission logging. */
  getDevMode(): Promise<boolean>;
  setDevMode(v: boolean): Promise<void>;
  /** Max model turns per agent send (long agentic tasks); clamped to a range. */
  getMaxIterations(): Promise<number>;
  setMaxIterations(v: number): Promise<number>;
  /** Prompt caching (direct Anthropic key) and when old turns are folded into notes. */
  getContextSettings(): Promise<ContextSettingsIpc>;
  setContextSettings(v: Partial<ContextSettingsIpc>): Promise<ContextSettingsIpc>;
  /** Default for new chats: start in autonomous mode (no approval prompts). */
  getAutonomousByDefault(): Promise<boolean>;
  setAutonomousByDefault(v: boolean): Promise<void>;
  /** Whether the agent may capture the primary display (`capture_screen` tool). */
  getScreenCaptureEnabled(): Promise<boolean>;
  setScreenCaptureEnabled(v: boolean): Promise<void>;
  /** Optional OS-level sandbox for command execution (default "none"). */
  getSandboxMode(): Promise<SandboxModeIpc>;
  setSandboxMode(v: SandboxModeIpc): Promise<void>;
  /** Credit-free dry run: build + log the request, throw before vendor call. */
  getSubmissionDryRun(): Promise<boolean>;
  setSubmissionDryRun(v: boolean): Promise<void>;
  /** Reveal the Dev Mode submission log in the OS file manager. */
  openSubmissionLog(): Promise<void>;
  /** Show the native media context menu (Save as / Copy image / Edit externally / Open file folder) at the given page coords.
   *  `previewOf`: the `cascade-media://` URL of the file the picture stands for (the app's preview of a 3D model or a
   *  Lottie animation); "Open file folder" then shows that file, and the picture is not offered for editing. */
  showImageMenu(opts: { src: string; x: number; y: number; media?: "image" | "video"; productionId?: string; relPath?: string; dataUrl?: string; previewOf?: string }): Promise<void>;
  /** Download an image URL via the native save dialog (same as the native menu's "Save image as…"). */
  saveImage(src: string): Promise<void>;
  /** Copy an image to the clipboard from its own source (production file, data URL, or remote URL — same target shape as `editImageExternally`). `x`/`y` page coords are only a last-resort hit-test fallback for sources main cannot decode. */
  copyImage(target: { src?: string; productionId?: string; relPath?: string; dataUrl?: string; x?: number; y?: number }): Promise<void>;
  /** Open an image in the external editor (same as the native menu's "Edit in <editor>"). */
  editImageExternally(opts: { src?: string; productionId?: string; relPath?: string; dataUrl?: string }): Promise<void>;
  /** Reveal a production image/video file in the OS file manager. Accepts an
   *  explicit `productionId`+`relPath` or a `cascade-media://` src. */
  showInFolder(opts: { productionId?: string; relPath?: string; src?: string }): Promise<void>;
  /** Fired when the user picks File → Settings… from the native menu. */
  onOpenSettings(cb: () => void): () => void;
  /** Fired after the window's page zoom changes (Ctrl+/-/0 or pinch), so canvases can re-rasterize. */
  onZoomChanged(cb: () => void): () => void;
  /** Step the sending window's whole-page zoom by a level delta (the
   *  panel-aware Ctrl+wheel fallback when no panel zoom claims the wheel).
   *  Fire-and-forget: wheel gestures arrive at input rate. */
  zoomPageBy(levelDelta: number): void;
  listModels(): Promise<ModelListResult>;
  /** Settings "Test connection": list models AND send a 1-token completion
   *  to the selected model, so a key that can list but not run inference
   *  (model/IP restriction, missing inference scope) fails here. */
  testConnection(): Promise<ModelListResult>;
  getCredits(): Promise<ChatBalance | null>;
  /** Remaining credit balance on the signed-in OpenArt account (null when OpenArt isn't connected). */
  getOpenArtCredits(): Promise<number | null>;

  listSessions(): Promise<SessionMeta[]>;
  /** Full-text search across every chat's transcript (read-only; no storage change). */
  searchSessions(query: string, limit?: number): Promise<SessionSearchHit[]>;
  loadSession(id: string): Promise<DisplayItem[]>;
  /** What a chat's model calls have used so far (null: none counted yet). */
  getChatUsage(id: string): Promise<ChatUsageTotal | null>;
  /** Tell main which chat is now focused (keeps its active-chat pointer in sync). */
  activateSession(id: string): void;
  /** Mirror the renderer's transcript into the session file so it survives a reload. */
  syncDisplay(sessionId: string, display: DisplayItem[]): void;
  newSession(): Promise<string>; // returns the new session id
  getCurrentSessionId(): Promise<string>;
  removeSession(id: string, mode: "delete" | "archive"): Promise<boolean>;
  /** Re-derive a chat's title from its context via Arya. Resolves to the new title. */
  renameSession(id: string): Promise<string | null>;
  onSessionRenamed(cb: (e: { id: string; title: string }) => void): () => void;
  /** Read a chat's durable task list (restored from disk — survives restarts). */
  getSessionTodos(sessionId: string): Promise<SessionTasks>;
  /** Fired after a chat's todo_write persists, so the panel updates live. */
  onTodosChanged(cb: (e: { sessionId: string; tasks: SessionTasks }) => void): () => void;
  /** Read a chat's durable goal (objective + status + continuation flag). */
  getSessionGoal(sessionId: string): Promise<SessionGoal>;
  /** Pause/resume/mark done the goal, or toggle opt-in auto-continuation. */
  setSessionGoal(sessionId: string, patch: SessionGoalPatch): Promise<SessionGoal>;
  /** Fired after a chat's goal changes (model tools or the UI). */
  onGoalChanged(cb: (e: { sessionId: string; goal: SessionGoal }) => void): () => void;

  listSkills(): Promise<SkillInfo[]>;
  openSkillsFolder(): Promise<void>;

  getWorkspaceInstructions(): Promise<WorkspaceInstructionsInfo>;
  openWorkspaceInstructions(): Promise<void>;

  getMcpConfig(): Promise<string>;
  setMcpConfig(text: string): Promise<McpStatusIpc[]>;
  getMcpStatus(): Promise<McpStatusIpc[]>;
  reloadMcp(): Promise<McpStatusIpc[]>;
  /**
   * Sign in, through the browser, to a URL server that was signed out on this computer and is the user's own (a
   * vendor's server Cascade signs in to is signed in from Settings → Accounts, and is refused here). Resolves with
   * every server's status once signed in; rejects with the reason when the sign-in did not finish.
   */
  signInMcpServer(name: string): Promise<McpStatusIpc[]>;
  /** End a sign-in started with `signInMcpServer` (it rejects with "sign-in cancelled"). */
  cancelMcpSignIn(name: string): void;
  /** Server names whose tools attach only on user request (leaner default payload). */
  getMcpOnDemand(): Promise<string[]>;
  setMcpOnDemand(names: string[]): Promise<void>;
  /** Server names Mograph Suite may use too (none by default). */
  getMcpMograph(): Promise<string[]>;
  setMcpMograph(names: string[]): Promise<void>;
  /** Server names 3D Suite (beta) may use (none by default). */
  getMcpModel3d(): Promise<string[]>;
  setMcpModel3d(names: string[]): Promise<void>;
  /** Generation vendors (OpenArt/Higgsfield) with their connection state. */
  listMediaProviders(): Promise<MediaProviderInfo[]>;
  /** Which vendor serves image/video generation (global setting). */
  getMediaProvider(): Promise<MediaProviderId>;
  setMediaProvider(id: MediaProviderId): Promise<void>;
  /** Remaining credit balances per media vendor (null per vendor when unconnected). */
  getMediaCredits(): Promise<Record<MediaProviderId, number | null>>;
  /** Custom path to the `higgsfield` CLI binary (null = resolve from PATH). */
  getHiggsfieldCliBinary(): Promise<string | null>;
  setHiggsfieldCliBinary(path: string | null): Promise<void>;
  /** The Higgsfield CLI transport status (binary, version, auth). */
  getHiggsfieldCliStatus(): Promise<HiggsfieldCliStatus>;
  /** Custom path to the `openart` CLI binary (null = resolve from PATH). */
  getOpenArtCliBinary(): Promise<string | null>;
  setOpenArtCliBinary(path: string | null): Promise<void>;
  /** The OpenArt CLI transport status (binary, version, auth). */
  getOpenArtCliStatus(): Promise<OpenArtCliStatus>;

  /** Local voice input (Whisper): binary present + model downloaded. */
  getVoiceStatus(): Promise<VoiceStatusIpc>;
  /** Download the Whisper model if needed; resolves with the fresh status. */
  prepareVoice(): Promise<VoiceStatusIpc>;
  /** Transcribe one chunk of 16-bit mono PCM (16 kHz); returns the text. */
  transcribeVoice(samples: ArrayBuffer, sampleRate: number): Promise<{ text: string }>;
  /** Whether the composer offers voice input. */
  getVoiceEnabled(): Promise<boolean>;
  setVoiceEnabled(v: boolean): Promise<void>;
  /** Selected whisper.cpp model size. */
  getWhisperModel(): Promise<WhisperModel>;
  setWhisperModel(model: WhisperModel): Promise<void>;
  /** Custom path to the `whisper-cli` binary (null = resolve bundled / PATH). */
  getVoiceCliBinary(): Promise<string | null>;
  setVoiceCliBinary(path: string | null): Promise<void>;
  /** Fired while the Whisper model downloads on first use. */
  onVoiceProgress(cb: (e: VoiceProgressIpc) => void): () => void;

  /** The version of the Cascade that is running, as Settings shows it beside Done. */
  getAppVersion(): Promise<string>;
  /** The newer version of Cascade that is downloaded and waiting for a restart, if any. */
  getReadyUpdate(): Promise<string | null>;
  /** Restart into it; resolves `false` while a chat or a generation is running. */
  restartToUpdate(): Promise<boolean>;
  /** Fired with its version when a newer Cascade has been downloaded. */
  onUpdateReady(cb: (version: string) => void): () => void;

  /** What the team has set for everyone (see shared/team-settings.ts). */
  getTeam(): Promise<TeamView>;
  /** Fired when the team's settings changed: settings, model lists and pickers are stale. */
  onTeamChanged(cb: () => void): () => void;

  listAgents(): Promise<AgentMeta[]>;
  getAgent(id: string): Promise<AgentDetail | null>;
  createAgent(data: { name: string; description?: string; avatar?: AgentMeta["avatar"]; model?: string; allowedTools?: "all" | string[]; prompt?: string }): Promise<string>;
  updateAgent(id: string, patch: Partial<{ name: string; description: string; avatar: AgentMeta["avatar"]; model: string; allowedTools: "all" | string[]; prompt: string }>): Promise<void>;
  uploadAgentAvatar(id: string, dataUrl: string): Promise<string>;
  duplicateAgent(id: string): Promise<string>;
  removeAgent(id: string, mode: "delete" | "archive"): Promise<boolean>;
  exportAgent(id: string): Promise<{ json: string; md: string } | null>;
  importAgent(json: string, md: string): Promise<string>;
  getSessionAgent(sessionId: string): Promise<string | null>;
  setSessionAgent(sessionId: string, agentId: string | null): Promise<void>;
  onAgentSwitched(cb: (e: { sessionId: string; agentId: string | null; frame: DisplayItem }) => void): () => void;

  /* Production Assistant */
  listProductions(): Promise<ProductionMeta[]>;
  /** Native folder dialog for a new production. Returns abs path or null. */
  pickProductionFolder(): Promise<string | null>;
  createProduction(name: string, folder: string): Promise<Production>;
  /** Re-register an existing production folder whose JSON is missing. Returns the existing document when the folder is already registered. */
  importProduction(folder: string): Promise<Production>;
  loadProduction(id: string): Promise<Production | null>;
  /** The saved project, without marking it as the one the user just opened. */
  readProduction(id: string): Promise<Production | null>;
  /** Fires in every window when a background job saved something to a project. */
  onProductionChanged(cb: (productionId: string) => void): () => void;
  /** Persist a whole renderer snapshot; resolves with the saved document
   *  (its stamped `rev` is how optimistic callers resync their revision). */
  saveProduction(p: Production, meta?: HistoryCommitMeta): Promise<Production>;
  /** App-wide undo: restore the previous document snapshot (board
   *  folders reconciled on disk). Null when there is nothing to undo.
   *  Never deletes generated files, refunds credits, or touches the
   *  job ledger — only the document's registration of media rewinds. */
  undoProduction(id: string): Promise<Production | null>;
  redoProduction(id: string): Promise<Production | null>;
  productionHistoryState(id: string): Promise<ProductionHistoryState>;
  /** Subscribe to undo/redo availability changes for any production. */
  onHistoryChanged(cb: (e: { productionId: string } & ProductionHistoryState) => void): () => void;
  /** Edit-menu Undo/Redo clicks (main sends to the focused window). */
  onUndoRequest(cb: () => void): () => void;
  onRedoRequest(cb: () => void): () => void;
  removeProduction(id: string, mode: "delete" | "archive"): Promise<boolean>;
  /** Native file dialog for a script (pdf/docx/txt/md/fountain). */
  pickScriptFile(): Promise<string | null>;
  /** Step 2: open a native file dialog for a reference image. Returns a data URL or null. */
  pickReferenceImage(): Promise<string | null>;
  /**
   * Shrink an oversize image data URL to a JPEG data URL at or under the
   * 15MB import limit (quality first, then dimensions). Throws when the
   * image can't be decoded or shrunk far enough.
   */
  downsampleImage(dataUrl: string): Promise<string>;
  /**
   * Step 3 node graph: save a dropped video/audio file into the production's
   * referencesDir (on disk, keeping media out of the JSON). Returns the
   * workspace-relative path and the media kind, or null when the production
   * is gone.
   */
  addReferenceMedia(productionId: string, fileName: string, mime: string, bytes: ArrayBuffer): Promise<{ path: string; kind: "video" | "audio" } | null>;
  /**
   * Step 2/3: save a reference image (inline data URL) into the production's
   * referencesDir on disk and return the workspace-relative path, so image
   * references stop riding the JSON as data URLs.
   */
  addReferenceImage(productionId: string, fileName: string, dataUrl: string): Promise<{ path: string } | null>;
  /**
   * Step 2: put a picked picture (inline data URL) on an EXISTING reference
   * card — the empty card's import or the populated card's replace — in one
   * atomic main-side op. The card keeps its id, place and every other field.
   * Rejects with a message for the user (not a picture, damaged, can't be
   * written or saved) and then nothing has changed. Returns the saved production.
   */
  setReferenceImage(productionId: string, refId: string, dataUrl: string): Promise<Production>;
  /**
   * Step 3: a completed frame dragged onto another frame becomes a reference.
   * Copies the source frame's original file (full resolution — never the
   * resized thumbnail `boardImage` returns) into this production's
   * referencesDir and returns its workspace-relative path. The source shot may
   * live in a different production.
   */
  addBoardFrameReference(productionId: string, sourceProductionId: string, sourceShotId: string, fileName: string): Promise<{ path: string } | null>;
  /**
   * Step 2: delete a custom reference — its JSON entry and every node +
   * connection it had across all shots (output pipe, video sources, tween
   * keyframes, edit-node sources, prompt tags, canvas placement). Its files
   * are not deleted: they move, with the record, into the project Trash
   * (`listReferenceTrash`). Returns the updated production.
   */
  deleteReference(productionId: string, refId: string): Promise<Production>;
  /** Where a reference is used, by the accounting purge uses (the project
   *  document, the suites, the job queue): what a delete should name before
   *  it asks. Empty = nothing uses it. Changes nothing. */
  referenceDeleteReasons(productionId: string, refId: string): Promise<string[]>;
  /**
   * Save references to disk under their own names. One reference and no
   * `folder`: the save dialog, offering `<reference name>.<type>` ("Save image
   * as…" / "Save video as…"). Several: a folder dialog, then one file each,
   * named after the reference. `folder` given: no dialog, straight into it
   * (the retry of the ones that failed). Never overwrites in a folder: the
   * same file already there is reported as `already`, a different one leaves
   * this copy a numbered name. Every reference is tried; each is reported.
   * Changes nothing in the project.
   */
  saveReferencesAs(productionId: string, refIds: string[], folder?: string): Promise<ReferenceSaveResult>;
  /** `referenceDeleteReasons` for a selection: one answer per id. Changes nothing. */
  referencesDeleteReasons(productionId: string, refIds: string[]): Promise<Record<string, string[]>>;
  /**
   * Delete several references with one save (one undo step). Each goes to
   * the Trash exactly as `deleteReference` sends it; one whose file can't be
   * moved stays, and is named in `failed` with the reason.
   */
  deleteReferences(productionId: string, refIds: string[]): Promise<ReferenceBulkDeleteResult>;
  /**
   * Rename several references with one save (one undo step), in the order
   * given. A name another reference has is numbered (`Name.001`), as every
   * rename does; every `@[name]` tag follows its reference. All or nothing:
   * an unusable name or an unknown id rejects, with nothing changed.
   */
  renameReferences(productionId: string, renames: Array<{ id: string; name: string }>): Promise<ReferenceBulkRenameResult>;
  /** What "Purge unused references" would move to the Trash right now. Changes nothing. */
  referencePurgePreview(productionId: string): Promise<ReferencePurgePreview>;
  /** Purge the previewed references that are still unused (checked again in
   *  main): records leave the project, files move to the Trash. One undo step. */
  purgeReferences(productionId: string, refIds: string[]): Promise<ReferencePurgeResult>;
  /** The project's trashed references (read from disk), newest first. */
  listReferenceTrash(productionId: string): Promise<ReferenceTrashListing>;
  /** Put one trashed reference back: record to the panel, file to the references folder. */
  restoreReferenceFromTrash(productionId: string, itemId: string): Promise<ReferenceRestoreResult>;
  /** Permanently delete the named Trash items. The only permanent delete of references. */
  emptyReferenceTrash(productionId: string, itemIds: string[]): Promise<ReferenceTrashEmptied>;
  /**
   * Step 2: rename a custom reference and rewrite its `@[name]` tags across
   * every prompt store (composer, video, edit, edit-video, edit nodes, tween
   * blocks, magic prompts) so its node graph follows the new name instead of
   * disconnecting. Returns the updated production.
   */
  renameReference(productionId: string, refId: string, name: string): Promise<Production>;
  /**
   * Magic Prompt reconciliation: save a script/model cited name as an alias
   * on the chosen character/product/reference and rewrite its `@[cited]`
   * tags to the canonical `@[Name]` everywhere. Returns the production.
   */
  assignReferenceAlias(productionId: string, citedName: string, refId: string): Promise<Production>;
  /**
   * Magic Prompt reconciliation: dismiss a cited name as a plain noun — its
   * tags become plain text everywhere and the name is remembered.
   */
  dismissMagicRef(productionId: string, citedName: string): Promise<Production>;
  /** Draft a reference's one-line visual-summary card from its image (vision). */
  describeReference(productionId: string, refId: string): Promise<Production>;
  /** Magic Stage 1: build/refresh the Story Bible only (Cast & Sets review follows). */
  generateMagicBible(productionId: string): Promise<Production>;
  /** Record a Cast & Sets decision for one bible entity (map / text-only / pending create). */
  setMagicRefDecision(productionId: string, entityName: string, refIds: string[], textOnly: boolean, pendingCreate: boolean, confirmed: boolean): Promise<Production>;
  /**
   * Step 2: generate (or AI-edit) a reference image via OpenArt and persist it
   * into the production's referencesDir. With `sourceRefId` the reference's
   * current image is edited in place; otherwise a brand-new reference is added
   * (named by `name`) to the given `categoryId`. Returns the updated
   * production.
   */
  generateReferenceImage(productionId: string, opts: ReferenceImageGenOptions): Promise<Production>;
  /**
   * Step 2 character builder: generate a character-sheet reference image via
   * OpenArt — the user's description plus the always-on framing (full body shot
   * with a face-closeup inset, front or front + back view, neutral pose /
   * expression / lighting on a plain gray background). Attached to a character
   * reference, creating the character when that name isn't on the production
   * yet. Returns the updated production.
   */
  generateCharacterSheet(productionId: string, opts: CharacterSheetGenOptions): Promise<Production>;
  /** Delete a reference's on-disk file (image or media) when the reference is
   *  removed, so the references folder doesn't accumulate orphans. */
  removeReferenceFile(productionId: string, rel: string): Promise<void>;
  /**
   * Step 2: rescan the production's referencesDir and adopt every on-disk
   * image no reference/character/product points at yet — images dropped into
   * the folder externally show up in the panel. Returns the updated production.
   */
  scanReferencesFolder(productionId: string): Promise<Production>;
  /**
   * Step 1: ingest a script. `source` is an absolute file path or a Google
   * Docs share URL. Resolves to the updated production.
   */
  ingestScript(productionId: string, source: string): Promise<Production>;
  /** Step 2 magic wand: refine the style notes via one LLM call. Returns the refined text. */
  refineStylePrompt(productionId: string, style: string): Promise<string>;
  /**
   * Step 2 character builder: refine the character description via one LLM call
   * (polishes the user's rough text into a concrete visual description — the
   * always-on sheet framing is NOT part of it). Returns the refined text.
   */
  refineCharacterDescription(productionId: string, description: string): Promise<string>;
  /**
   * Step 2: generate up to 5 distinct named styles (name + generation prompt)
   * from the user's rough style notes. The renderer assigns numbers/ids and
   * persists them as the production's `styles` set.
   */
  generateStyles(productionId: string, notes: string): Promise<{ name: string; prompt: string }[]>;
  /**
   * Step 2: look at a reference image (data URL) and distill one named style
   * from it. The caller is responsible for checking the active model supports
   * image input first.
   */
  styleFromImage(productionId: string, imageDataUrl: string): Promise<{ name: string; prompt: string; imagePath?: string }>;
  /** Step 2: the markdown style presets in the app-level presets folder. */
  listStylePresets(): Promise<{ name: string; prompt: string; file: string }[]>;
  /** Step 2: reveal the style-presets folder so presets can be added/edited. */
  openStylePresetsFolder(): Promise<void>;
  /**
   * Step 2: generate a style frame (look plate) for one style via the active
   * media provider — fixed neutral-subject scaffold + the style's text —
   * persist it to styles/ and point the style at it (frameSource "generated").
   * Returns the updated production.
   */
  generateStyleFrame(productionId: string, styleId: string, model?: string, resolution?: string, params?: Record<string, string | number | boolean | string[]>): Promise<Production>;
  /**
   * Step 2: attach an existing image (data URL) as one style's frame
   * (frameSource "upload"). Returns the updated production.
   */
  setStyleFrame(productionId: string, styleId: string, imageDataUrl: string): Promise<Production>;
  /** Step 3: lock the look — copy an approved shot frame to styles/ and point
   *  the shot's style (or the master) at it (frameSource "anchor"). */
  useShotAsStyleFrame(productionId: string, shotId: string, styleId?: string): Promise<Production>;
  /**
   * Step 2: reclaim a style frame from a vendor job that outlived the
   * generating call (the wait timed out or a transient error hit). Rechecks
   * the pending job and downloads/attaches the frame when it's ready.
   */
  recheckStyleFrame(productionId: string, styleId: string): Promise<Production>;
  /** Insert a shot (mid-numbered) before the given position; returns updated production. A caller-supplied `shotId` makes creation idempotent (a retry returns the existing shot). */
  insertShot(productionId: string, sceneNumber: number, index: number, shotId?: string): Promise<Production>;
  /** Remove a shot by its stable id. Idempotent: a retry after an uncertain response succeeds when the shot is already gone. A `baseRev` rejects a stale delete with a recoverable conflict instead of silently applying. */
  deleteShot(productionId: string, shotId: string, baseRev?: number): Promise<Production>;
  /** Edit a shot's audio/visual text. */
  updateShot(productionId: string, shotId: string, patch: { audio?: string; visual?: string }): Promise<Production>;
  /** Manually set a shot's 4-digit number. Rejected when the number is malformed, below 0100, or already used by another shot; board files relocate with the number. */
  setShotNumber(productionId: string, shotId: string, number: string): Promise<Production>;
  /** Move a shot before another shot (or to the end of the production when beforeShotId is null, or to the end of one scene when endSceneNumber is set). Re-numbers and relocates board files. A `baseRev` rejects a stale reorder with a recoverable conflict. Repeating the same reorder is a no-op. */
  reorderShot(productionId: string, shotId: string, beforeShotId: string | null, endSceneNumber?: number, baseRev?: number): Promise<Production>;
  /** Bring an outdated panel (preserved from a previous script re-ingest) back into the active storyboard with a fresh number; its board files relocate with it. */
  restoreOutdatedShot(productionId: string, shotId: string): Promise<Production>;
  /** Permanently delete an outdated panel and its preserved board files. Idempotent (a retry succeeds when already gone); a `baseRev` rejects a stale delete with a recoverable conflict. */
  removeOutdatedShot(productionId: string, shotId: string, baseRev?: number): Promise<Production>;
  /**
   * Delete a shot sequence. When the sequence has a generated video, the clip
   * is first copied into the references panel's "Shot Sequences" category (the
   * confirm dialog warns about this), so the generated work survives the
   * span. Idempotent (a retry succeeds when already gone). Returns the updated production.
   */
  deleteShotSequence(productionId: string, sequenceId: string, baseRev?: number): Promise<Production>;
  /**
   * Delete one stored take from a shot sequence's canvas (right-click a take).
   * The file is unlinked and the history entry dropped. Returns the updated
   * production.
   */
  deleteSequenceTake(productionId: string, sequenceId: string, rel: string): Promise<Production>;
  /** Start a production without a script: one scene with five blank shots (refuses when scenes already exist). */
  startBlank(productionId: string): Promise<Production>;
  /** Insert an empty scene after the given ordinal (0 = before the first, null = at the end); later scenes renumber. */
  addScene(productionId: string, afterSceneNumber: number | null): Promise<Production>;
  /** Rename a scene (addressed by its ordinal). The title is trimmed; an empty title is rejected. Only the title changes — ordinals, shots, and numbering are untouched, and script.md is rewritten with the new heading. */
  renameScene(productionId: string, sceneNumber: number, title: string): Promise<Production>;
  /** Delete a scene and all of its shots (Feature #12). Board folders
   *  archive recoverably (like shot delete) and the whole removal is
   *  one app-wide-undo step. A `baseRev` rejects a stale delete. */
  deleteScene(productionId: string, sceneNumber: number, baseRev?: number): Promise<Production>;
  /**
   * Step 3: generate storyboard frames via the OpenArt MCP server. Generates
   * for shots without artwork (or all shots when `regenerateAll`), capped at
   * `maxShots` per run. When OpenArt isn't connected, prompts are exported to
   * <folder>/boards/prompts.md instead (manual generation + import workflow).
   */
  generateBoards(productionId: string, opts?: { maxShots?: number; regenerateAll?: boolean }): Promise<Production>;
  /** Step 3: regenerate a single shot's frame (same MCP-or-prompts fallback). */
  regenerateBoard(productionId: string, shotId: string): Promise<Production>;
  /** Step 3: regenerate several frames in parallel (single shared production). */
  regenerateBoards(productionId: string, shotIds: string[]): Promise<Production>;
  /**
   * Step 3: fetch every picture of this shot that is still rendering at its
   * provider (jobs that outlived their wait, or whose result would not
   * download). Each one is asked for by its own job id and lands on the node
   * that asked for it (image node, an edit node, upscale, camera grid).
   */
  recheckBoard(productionId: string, shotId: string): Promise<Production>;
  /**
   * Step 3/4: the same for this shot's videos (the storyboard clip, video and
   * edit-video nodes, in-between blocks, sequences anchored on this shot).
   * With nothing rendering it adopts clips already in the shot's `video/`
   * folder that were never recorded.
   */
  recheckVideo(productionId: string, shotId: string): Promise<Production>;
  /**
   * Fetch every generation of this production still rendering at a provider
   * (frames, edits, upscales, camera grids, videos, in-betweens, sequences,
   * style frames), then adopt clips on disk that were never recorded.
   */
  fetchGenerations(productionId: string): Promise<Production>;
  /** The name `fetchGenerations` had while it covered videos only. */
  fetchPendingVideos(productionId: string): Promise<Production>;
  /** Ask the provider about one row of the generation log and land its
   *  result ("Check now" on a node's list). */
  recheckGeneration(productionId: string, rowId: string): Promise<Production>;
  /** Stop tracking one row. It stays in the log as stopped; the provider may
   *  still finish the job. Answers with the production's snapshot. */
  stopGeneration(productionId: string, rowId: string): Promise<GenerationSnapshot>;
  /** Take the "a take arrived" mark off a row (the user has seen it). */
  acknowledgeGeneration(productionId: string, rowId: string): Promise<GenerationSnapshot>;
  /**
   * The generation log of one production as a window shows it: every row
   * still rendering and what ended in the last day. Call on open, then
   * subscribe with `onGenerationsChanged`.
   */
  generationsSnapshot(productionId: string): Promise<GenerationSnapshot>;
  /** Subscribe to generation-log changes (every production; filter on
   *  `snapshot.productionId`). Returns the unsubscribe function. */
  onGenerationsChanged(cb: (snapshot: GenerationSnapshot) => void): () => void;
  /**
   * Find lost generations: each connected provider's recent jobs that this
   * production has no take of and no live row for (finished ones, and ones
   * still rendering there), newest first. Read-only; nothing is downloaded.
   * A provider whose list cannot be read is reported in its own entry
   * (`unavailable`), not as a failure of the call. `limit`: jobs asked of
   * each provider per media kind (default 40, at most 200).
   */
  lostGenerations(productionId: string, opts?: { limit?: number }): Promise<LostGenerationsResult>;
  /**
   * The preview picture of one job of the last `lostGenerations` answer, as
   * a data URL (a window may not load a provider's address itself). Null
   * when the job has no preview or it could not be read.
   */
  lostGenerationThumb(productionId: string, jobId: string): Promise<string | null>;
  /**
   * Add one job from `lostGenerations` to a shot: it gets a row in the
   * generation log, is fetched from the provider and lands on `target` as
   * any late result does (it joins the node's takes; it is selected only
   * when the node has nothing newer), and its cost is recorded in Expenses.
   * Without `target` a picture goes on the image node and a video on the
   * shot's first video node. A job still rendering is tracked and lands when
   * it is done. Rejects with "That generation is already in this project."
   * when a take of that job exists.
   */
  addLostGeneration(
    productionId: string,
    shotId: string,
    job: LostGenerationJob,
    target?: PendingImageTarget | PendingVideoTarget
  ): Promise<Production>;
  /**
   * Step 3/4: stop tracking this shot's generations still rendering (they
   * cannot be fetched afterwards; generate again to try again). `kind` picks
   * pictures or videos; omitted means both. For a job stuck past recovery (an
   * expired result link, a job the provider never called failed).
   */
  clearPending(productionId: string, shotId: string, kind?: "image" | "video"): Promise<Production>;
  /** Step 3: write every shot's generation prompt to <folder>/boards/prompts.md. */
  exportBoardPrompts(productionId: string): Promise<Production>;
  /** Step 3: return one shot's full generation prompt (used by the per-frame copy button). */
  getBoardPrompt(productionId: string, shotId: string): Promise<string | null>;
  /** Step 3: set a shot's editable board prompt (empty clears the override back to auto-derived). */
  updateBoardPrompt(productionId: string, shotId: string, prompt: string, meta?: HistoryCommitMeta): Promise<Production>;
  /**
   * Step 3: discard a shot's manually edited prompt and re-derive it from the
   * current design (style, brand, references) + script. Returns the updated
   * production.
   */
  refreshBoardPrompt(productionId: string, shotId: string): Promise<Production>;
  /** Step 3: OpenArt image-capable models for the model dropdown (includes "auto"). */
  listOpenArtModels(): Promise<OpenArtModelChoice[]>;
  /** Models & expenses: probe BOTH media vendors and bake each model's pricing
   *  ladder (resolution ladder + video length range). Never filtered by the
   *  hidden-model list — the settings tab must show every model. */
  listAllMediaModels(): Promise<MediaModelLadder[]>;
  /** Step 3: native multi-picker for externally generated frames. Returns paths. */
  pickBoardImages(): Promise<string[]>;
  /**
   * Step 3: import externally generated frames. With `shotId`, the first file
   * is assigned to that shot; otherwise files are matched by the 4-digit shot
   * number in their filename (e.g. "0100.png"). With no files at all, the
   * <folder>/boards/import/ directory is scanned instead.
   */
   importBoards(productionId: string, files?: string[], shotId?: string): Promise<Production>;
  /**
   * Step 3: import one dropped file onto a single panel. The renderer reads
   * the OS file as a data URL (browser File drops carry no disk path, unlike
   * the native picker behind `pickBoardImages`), so this is the drop-target
   * sibling of `importBoards` — same frame write + history wiring, one shot.
   */
  importBoardImage(productionId: string, shotId: string, fileName: string, dataUrl: string): Promise<Production>;
  /**
   * Step 3: import one dropped video file onto a single panel. The clip is
   * saved as a reference video and piped into the frame output — the same
   * end state as a node-graph reference-node → output wiring. Bytes ride
   * raw (ArrayBuffer, like `addReferenceMedia`), never as a data URL.
   */
  importBoardVideo(productionId: string, shotId: string, fileName: string, mime: string, bytes: ArrayBuffer): Promise<Production>;
  /** Full-resolution board frame for the lightbox (perf 2.5): a
   *  cascade-media:// URL streamed by media-protocol.ts, not a base64 blob.
   *  Usable directly as an <img> src. */
  boardImageFull(productionId: string, shotId: string, framePath?: string): Promise<string | null>;
  boardThumbnail(productionId: string, shotId: string, framePath?: string): Promise<string | null>;
  /** Batch board thumbnails: one IPC for N shots (perf 1.4). Returns only the
   *  shots that resolved to artwork; missing frames are omitted. */
  boardThumbnails(productionId: string, shotIds: string[]): Promise<Record<string, string>>;
  /**
   * Refresh Storyboard Images: a stored path whose file was moved or renamed
   * is linked to that same file again, found by the tag in its name. No take
   * is made and no selection or output wire changes. A path whose file is
   * nowhere is kept and marked missing in the media registry. Returns the
   * updated production; the counts go out as activity lines.
   */
  refreshBoardLinks(productionId: string): Promise<Production>;
  /**
   * Step 3: scan for drift between shot numbers and board folders (frames
   * living under a stale `boards/<NNNN>`, lost output pipes, orphaned
   * folders, truly missing frames). Read-only — returns the report the
   * user confirms before anything moves.
   */
  scanBoardRelinks(productionId: string): Promise<BoardRepairReport>;
  /**
   * Step 3: apply the repair — rename each drifted folder to its shot's
   * current number, rewrite stored paths, and re-register each frame from
   * the node graph's wiring. Nothing is deleted. Returns the production.
   */
  applyBoardRelinks(productionId: string): Promise<Production>;
  deleteBoardImage(productionId: string, shotId: string): Promise<Production>;
  /**
   * Step 3: edit a shot's current frame via an image-input model — the frame
   * is sent as a visual reference alongside `prompt`, and the result becomes
   * the new current frame (the old one moves into the history). `params`
   * carries the schema-driven model options (variant, seed, …); absent means
   * vendor defaults.
   */
  editBoard(productionId: string, shotId: string, model: string, prompt: string, params?: Record<string, string | number | boolean | string[]>, resolution?: string): Promise<Production>;
  /**
   * Step 3: make a stored frame primary, selecting its image/edit generation
   * and wiring that node to the output. The path stays stable as history grows.
   */
  promoteBoardHistory(productionId: string, shotId: string, framePath: string): Promise<Production>;
  /**
   * Step 3: permanently delete one stored generation (image/video/edit/
   * edit-video/in-betweener take) from a shot — removes the history entry and
   * unlinks the file. Rejected when the generation is currently feeding the
   * storyboard, the animatic, or a node pipe. Returns the updated production.
   */
  deleteGeneration(productionId: string, shotId: string, rel: string): Promise<Production>;
  /**
   * Step 3/4: save any stored generated image or clip as a new reference —
   * copy the file into referencesDir and add a `CustomRef` named "Saved Ref"
   * (then "Saved Ref.001", ".002", …), without tagging any prompt. Returns the updated
   * production.
   */
  saveGenerationAsReference(productionId: string, shotId: string, rel: string, sequenceId?: string, opts?: ReferenceSaveOptions): Promise<Production>;
  /** A file of the production's folder (a suite's result: a Mograph export or frame, a 3D picture) as a new
   *  reference, a picture or a video by its kind. Saved, and broadcast as `production:changed`. */
  saveProductionFileAsReference(productionId: string, rel: string, opts?: ReferenceSaveOptions): Promise<{ reference: CustomRef; production: Production }>;
  /** The save-reference popup's "New category": adds a category by name, or answers with the one already carrying
   *  that name (any letter case) without adding a second. Saved, and broadcast as `production:changed`. */
  createReferenceCategory(productionId: string, name: string): Promise<ReferenceCategoryCreated>;
  /** A picture of the production's folder as a shot's frame (a new take of its frame generator, piped to the output).
   *  Saved, and broadcast as `production:changed`. */
  useProductionFileAsFrame(productionId: string, rel: string, shotId: string): Promise<{ shotNumber: string; production: Production }>;
  /**
   * Any video lightbox: save the frame the video is paused on as a new image
   * reference — main extracts the exact `timeSec` frame via ffmpeg and stores
   * it as `Video still` (then `Video still.001`, …), without tagging any prompt.
   * `videoRel` is the clip's workspace-relative path. Returns the updated
   * production.
   */
  saveVideoStill(productionId: string, videoRel: string, timeSec: number, opts?: ReferenceSaveOptions): Promise<Production>;
  /**
   * Create (or return the existing) 720p duplicate of a video reference:
   * transcodes its file into referencesDir and appends a reference named
   * `<name>_720p`. Idempotent per source reference. Returns the updated
   * production plus the duplicate reference.
   */
  createReference720p(productionId: string, refId: string): Promise<{ production: Production; ref: CustomRef }>;
  /** Step 4: one LLM call assigning durationSec + transition to every shot. */
  planAnimatic(productionId: string): Promise<Production>;
  /** Step 4: pick an audio file, copy it into the production's audio/
   *  folder, and return its path + probed duration for timeline placement. */
  importTimelineAudio(productionId: string): Promise<{ rel: string; name: string; durationSec: number | null } | null>;
  /**
   * Step 3/4: generate a video clip for one shot, using its current frame
   * (full resolution) plus any @[name] references as visual references.
   * Writes the clip into the shot's board folder under `video/` and stores the
   * relative path on the shot.
   */
  generateVideo(productionId: string, shotId: string, opts: VideoGenOptions): Promise<Production>;
  /**
   * Step 3 node graph: generate one frame from a custom prompt (the prompt
   * composer's text) without touching the shot's artwork — the result is
   * stored on the image generation node. Returns the updated production.
   */
  generateFrameNode(productionId: string, shotId: string, opts: { prompt: string; model: string; resolution: string; params?: GenParams }): Promise<Production>;
  /**
   * Step 3 node graph: generate one video clip for the video generation node.
   * `sourcePath` overrides the animated source frame (workspace-relative);
   * when absent the shot's current frame is used. The result is stored on the
   * video generation node. Returns the updated production.
   */
  generateVideoNode(productionId: string, shotId: string, opts: { nodeId?: string; prompt: string; model: string; resolution: string; durationSec: number; sourcePath?: string; refIds?: string[]; refSwaps?: RefSwap[]; params?: GenParams }): Promise<Production>;
  /**
   * What a draft take (named by its file) can become right now, each choice
   * with the provider's live price. Spends nothing; asked each time the
   * Upgrade panel opens.
   */
  draftUpgradeOptions(productionId: string, rel: string): Promise<DraftUpgradeOptions>;
  /**
   * Upgrade a draft take, or generate a new take from its request (see
   * `DraftUpgradeRequest`). An upgrade takes the draft's place everywhere and
   * keeps the draft in the take's history; it is never sent twice. Resolves
   * with the updated production when the clip is in.
   */
  upgradeDraft(productionId: string, req: DraftUpgradeRequest): Promise<Production>;
  /**
   * Put a version kept under a take (`GraphGenItem.versions`) in the take's
   * place: the original draft, or the final again. Free; nothing is deleted.
   */
  restoreTakeVersion(productionId: string, rel: string, versionRel: string): Promise<Production>;
  /**
   * Shot sequence canvas: generate the sequence's clip. The member frames
   * wired into the video node ride as visual references (the first doubles as
   * the animated source frame). The clip is written to the sequence's own
   * folder under `out/sequences/` and recorded on its video node — the
   * selected take IS the sequence video that replaces the span in the
   * animatic. Returns the updated production.
   */
  generateSequenceVideo(productionId: string, sequenceId: string, opts: { nodeId?: string; prompt: string; model: string; resolution: string; durationSec: number; refIds?: string[]; params?: GenParams; mode?: SequencePromptMode; targetSec?: number }): Promise<Production>;
  /**
   * Magic Sequence Prompt: write one prompt for the whole sequence, its
   * scenes separated by timecodes from 0:00 to `targetSec`, citing only the
   * given general references. Nothing is saved: the canvas applies the result
   * (the sequence's graph is renderer-owned), so a failure replaces nothing.
   */
  writeSequenceMagicPrompt(productionId: string, sequenceId: string, opts: { targetSec: number; referenceIds: string[] }): Promise<{ prompt: string; referenceIds: string[]; targetSec: number; writtenAt: string }>;
  /**
   * Step 3 in-betweener node: generate one action block's clip (start keyframe
   * → end keyframe interpolation for `blockId`). The clip is stored on the
   * block's history; it joins the stitched output only via `stitchTween`.
   * Returns the updated production.
   */
  generateTweenBlock(productionId: string, shotId: string, blockId: string, opts: { model?: string; resolution?: string; durationSec?: number }): Promise<Production>;
  /**
   * Step 3 in-betweener node: stitch every action block's selected clip (in
   * timeline order) into one continuous clip. Tries a lossless `-c copy`
   * concat first; when the block codecs differ it falls back to a re-encoded
   * preview stitch (flagged on `graphTweenReencoded`) — the assembly package
   * always uses the original per-block clips regardless. When the tween node
   * is piped to the output, the stitched clip becomes the shot's videoPath.
   * Returns the updated production.
   */
  stitchTween(productionId: string, shotId: string): Promise<Production>;
  /**
   * Step 3 in-betweener node: undo a stitch — drop the continuous clip
   * (`graphTweenOutput`) and, when the tween feeds the output, unbind the
   * feed so the shot falls back to its individual block clips. The per-block
   * clips and the timeline stay intact, so the user can view/edit and re-stitch.
   * Returns the updated production.
   */
  unstitchTween(productionId: string, shotId: string): Promise<Production>;
  /**
   * Step 3 node graph: AI-edit one image for an edit-image node. The source
   * image is that node's source pipe (another edit node's selection, the image
   * node's selection, or a reference), falling back to the shot's current
   * frame. The result is stored on the named edit node (`nodeId`; the first
   * node when omitted). Returns the updated production.
   */
  generateEditNode(productionId: string, shotId: string, opts: { nodeId?: string; prompt: string; model: string; resolution: string; params?: GenParams }): Promise<Production>;
  /**
   * Step 3 node graph: upscale the upscale node's source image (its source
   * pipe, falling back to the shot's current frame) and store the result on
   * the shot's upscale node. Returns the updated production.
   */
  generateUpscaleNode(productionId: string, shotId: string, opts: { model: string; resolution: string; params?: GenParams }): Promise<Production>;
  /**
   * Step 3 node graph: make a generation node's selected output the shot's
   * primary output (artwork for frames, videoPath for clips). Returns the
   * updated production.
   */
  applyGraphOutput(productionId: string, shotId: string, opts: { kind: "image" | "video"; path: string }): Promise<Production>;
  /**
   * Step 3 node graph: apply a reference as the shot's primary output (a
   * reference piped into the frame output). Image refs are written to the
   * boards dir as the artwork; video refs become the shot's videoPath.
   * Returns the updated production.
   */
  applyGraphRefOutput(productionId: string, shotId: string, refId: string): Promise<Production>;
  /**
   * Step 3 node graph: select the shot's output take through the one
   * write-through — a storyboard promotion by stored path, a canvas selection
   * by node kind + take index (the index moves; the mirrors re-derive only
   * when that node feeds the output), or an unpipe. Main validates, applies,
   * and returns the updated production, so the storyboard and the canvas can
   * never show different outputs.
   */
  selectGraphTake(productionId: string, shotId: string, req: SelectGraphTakeRequest): Promise<Production>;
  /**
   * Step 3 node graph: persist one shot's canvas state (node positions,
   * sizes, collapsed ref tiles, viewport). The merge is per-key and deletions
   * are explicit (a `remove` id list) — two windows moving different nodes
   * fold together, and a stale whole-document save can't wholesale replace a
   * newer layout. Returns the updated production.
   */
  updateGraphLayout(productionId: string, shotId: string, patch: GraphLayoutPatch, meta?: HistoryCommitMeta): Promise<Production>;
  /**
   * Narrow graph-field edit for one shot: only allow-listed renderer-owned
   * graph fields are applied, onto the freshest document main-side, so an
   * unrelated edit cannot overwrite a generation that landed after the
   * renderer's snapshot. Returns the updated production.
   */
  updateGraphShotFields(productionId: string, shotId: string, patch: Partial<ProductionShot>, meta?: HistoryCommitMeta): Promise<Production>;
  /**
   * The main job ledger's current state for one production — every
   * non-terminal generation job plus recently finished ones. Call on open,
   * then subscribe via `onJobsChanged`, so busy/result state survives window
   * reloads and is identical across windows (the ledger is main-authoritative).
   */
  jobsSnapshot(productionId: string): Promise<JobSnapshot>;
  /** Cancel an active ledger job (queued jobs never start). */
  jobsCancel(jobId: string): Promise<boolean>;
  /** Remove a finished/failed/interrupted job from the queue panel. */
  jobsDismiss(jobId: string): Promise<void>;
  /** Re-run a failed/interrupted/cancelled job from its recorded settings. */
  jobsRetry(jobId: string): Promise<void>;
  /**
   * Subscribe to job-ledger changes. Fires for every production (filter by
   * `snapshot.productionId`); returns the unsubscribe function.
   */
  onJobsChanged(cb: (snapshot: JobSnapshot) => void): () => void;
  /**
   * Subscribe to media-model catalog invalidations. Main broadcasts this
   * to EVERY window when a provider's model probes are refreshed (Model
   * Customizer "Refresh probe") so all open pickers — including a
   * detached canvas window, which never sees the main window's DOM
   * events — reload their model lists and surface newly listed models.
   */
  onModelsChanged(cb: () => void): () => void;
  /** Step 4: streamable `cascade-media://` URL for a shot's generated video. */
  videoUrl(productionId: string, shotId: string): Promise<string | null>;
  /** Step 4: remove a shot's generated video file and clear videoPath. */
  removeVideo(productionId: string, shotId: string): Promise<Production>;
  /** Step 4: the resolution / length options a video model accepts (from its
   *  live form schema). Null when the model form can't be read. */
  videoModelOptions(modelId: string, withImage?: boolean): Promise<VideoModelOptions | null>;
  /** Step 3: the quality options an image model accepts (from its live
   *  catalog detail). Null when the model declares none or can't be read —
   *  the storyboard quality dropdown hides itself and the vendor default
   *  applies. */
  imageModelOptions(modelId: string): Promise<ImageModelOptions | null>;
  /** Step 3/4: the full normalized option schema for a model (from its live
   *  `model get --json` detail). Null when the model form can't be read —
   *  callers fall back to `videoModelOptions`/`imageModelOptions`. */
  modelOptions(modelId: string): Promise<CliModelSchema | null>;
  /** Step 3 in-betweener: ids of the video-capable models that accept a
   *  dedicated end-frame slot (live form/schema probe) unioned with the
   *  user's manual allowlist (Settings → Media generation). The tween model
   *  lists offer ONLY these ids. */
  videoEndFrameModels(): Promise<string[]>;
  /** Ids (namespaced) of the video models that accept a video input (the
   *  edit-video node's capability probe). Empty when none is proven. */
  videoEditModels(): Promise<string[]>;
  /** Ids (namespaced) of the image models that upscale an existing image
   *  (the upscale node + Image Suite Upscale mode capability probe), unioned
   *  with the models the user assigned to the `image:upscale` surface. */
  imageUpscaleModels(): Promise<string[]>;
  /** Step 3/4: live per-config credit quote for one generation (Higgsfield
   *  CLI `generate cost` preflight — no job submitted). Null for providers
   *  without a cost surface and whenever the quote can't be read — callers
   *  hide the quote and never block submit. Fractional credits possible. */
  generationCost(req: GenerationCostRequest): Promise<number | null>;
  /** Step 3 node graph: edit one video (mandatory video source + prompt +
   *  references) and store the result on the shot's edit-video node. */
  generateEditVideoNode(productionId: string, shotId: string, opts: { nodeId?: string; prompt: string; model: string; resolution: string; durationSec?: number; sourcePath?: string; sourceRefId?: string; refIds?: string[]; refSwaps?: RefSwap[]; params?: GenParams }): Promise<Production>;
  /** Shot sequence canvas: edit one video on one of its edit-mode video nodes
   *  (mandatory source clip + prompt + references). The result is stored on the
   *  sequence's video node take history. */
  generateSequenceEditVideo(productionId: string, sequenceId: string, opts: { nodeId?: string; prompt: string; model: string; resolution?: string; durationSec?: number; sourcePath?: string; sourceRefId?: string; refIds?: string[]; params?: GenParams }): Promise<Production>;
  /** Step 3: Magic Prompt — generate content-only prompts for the full storyboard (enables magic).
   *  `unmappedTextOnly` (Cast & Sets' Write): every entry left with no reference is saved as text only in the same run. */
  generateMagicPrompts(productionId: string, opts?: { unmappedTextOnly?: boolean }): Promise<Production>;
  /** Step 3: Magic Prompt — regenerate ONE shot's content prompt, replacing only that entry. */
  regenerateMagicPrompt(productionId: string, shotId: string): Promise<Production>;
  /** Step 3: toggle Magic Prompt alternate state on/off (false restores original prompts). */
  setMagicEnabled(productionId: string, enabled: boolean): Promise<Production>;
  /** Board external edit — re-encode any externally modified originals to their JPEG previews. */
  checkExternalEdits(): Promise<void>;
  /** Re-derive one board frame's JPEG preview from its archived original (the
   *  UI "Refresh" fallback for an externally edited take). No-op without one. */
  refreshMedia(productionId: string, rel: string): Promise<"refreshed" | "up-to-date" | "no-original" | "missing">;
  /** Fired after an externally edited board's JPEG preview has been regenerated. */
  onBoardExternalUpdate(cb: (e: { productionId: string; jpegRel: string; originalRel: string }) => void): () => void;
  /** Fired the moment a reference file is saved over outside Cascade, so every
   *  surface painting that reference (and any board frame copying it) reloads
   *  its pixels. `shotIds` are the refreshed board copies. */
  onReferencesExternalUpdate(cb: (e: ReferencesExternalUpdate) => void): () => void;
  /**
   * Step 5: gather all full-res frames + video clips + audio into the export
   * folder and write the EDL, After Effects rebuild script, and manifest.
   * `cfg` overrides the persisted fps / target resolution. Returns the
   * updated production.
   */
  assemblyBuild(productionId: string, cfg?: Partial<Pick<ProductionAssembly, "fps" | "width" | "height">>): Promise<Production>;
  /**
   * Step 5: render the assembled timeline to MP4 via ffmpeg (3-pass: normalize
   * per-shot segments → concat → mix VO + music). Requires an ffmpeg binary
   * (bundled ffmpeg-static, else a system `ffmpeg`). Returns the updated
   * production.
   */
  assemblyRender(productionId: string): Promise<Production>;
  /**
   * Animatic proxies: ready proxy per timeline video source
   * (source rel → proxy rel). Missing/stale entries are absent —
   * preview falls back to the original, so editing never waits.
   */
  listProxies(productionId: string): Promise<Record<string, string>>;
  /**
   * Generate 720p fast-decode proxies for the timeline's video sources
   * (or the given subset) as a recorded background job. Proxies are
   * preview-only: render and export always read the originals.
   */
  generateProxies(productionId: string, srcRels?: string[]): Promise<ProxyGenerationResult>;
  /** Step 5: open the export folder in the OS file manager. */
  assemblyOpenFolder(productionId: string): Promise<void>;
  /** Immediately copy any production file into the assembly export folder. */
  assemblySend(productionId: string, rel: string): Promise<string>;
  /** Tag/untag a video generation as an assembly "select". */
  setGenerationSelect(productionId: string, shotId: string, rel: string, selected: boolean): Promise<Production>;
  /**
   * Step 3: render the storyboard (panel stills + Audio/Visual boxes) to a
   * landscape PDF via a Save dialog. Remembers the version label + layout on
   * the production. Resolves to the saved path (null when cancelled) and the
   * updated production.
   */
  exportStoryboardPdf(productionId: string, opts: StoryboardPdfExportOptions): Promise<StoryboardPdfExportResult>;
  /**
   * Step 3: render ONLY the selected shots as a style-frame deck — one
   * frame image per landscape PDF page, in storyboard order, via a Save
   * dialog. Selected shots with no frame are skipped (counted in the
   * result); an export where none has a frame fails instead of writing.
   */
  exportStyleFramePdf(productionId: string, opts: StyleFramePdfExportOptions): Promise<StyleFramePdfExportResult>;
  /** Step 3: pick a logo image (PNG/JPG) — copied into the production folder
   *  and printed in the lower-right corner of every storyboard-PDF page.
   *  Resolves to the updated production, or null when the user cancels. */
  pickStoryboardLogo(productionId: string): Promise<Production | null>;
  /** Step 3: remove the stored storyboard-PDF logo. */
  clearStoryboardLogo(productionId: string): Promise<Production>;
  /** Step 3: data URL of the stored storyboard-PDF logo (for the export
   *  dialog preview), or null when none is attached. */
  storyboardLogoImage(productionId: string): Promise<string | null>;
  /** Expenses: one production's ledger (entries + running total + per-kind
   *  counts). Scope is the production — the ledger is saved per project. */
  getLedger(productionId: string): Promise<LedgerView>;
  /** Expenses: the pricing rules edited from Settings. Global — pricing is
   *  per-model, not per-project. */
  getExpensePriceRules(): Promise<ExpensePriceRule[]>;
  /** Expenses: persist the pricing rules edited from Settings. Saving re-prices
   *  every existing generation against the new ranges (manual rows untouched). */
  setExpensePriceRules(rules: ExpensePriceRule[]): Promise<void>;
  /** Expenses: re-run the current rules over every production's generations and
   *  update prices (manual rows untouched). Resolves to this project's view. */
  repriceExpenses(productionId: string): Promise<LedgerView>;
  /** Expenses: save the current price rules to a user-picked CSV file.
   *  Resolves to the saved path, or null when the user cancels. */
  exportExpensePriceRules(): Promise<string | null>;
  /** Expenses: load price rules from a user-picked CSV file and apply them.
   *  Resolves to the applied rules (or null when the user cancels). */
  importExpensePriceRules(): Promise<{ path: string; rules: ExpensePriceRule[] } | null>;
  /** Expenses: add a manual "purchased asset" row to one production's ledger. */
  addManualExpense(productionId: string, label: string, amount: number): Promise<LedgerView>;
  /** Expenses: remove one row from a production's ledger. */
  removeLedgerEntry(productionId: string, id: string): Promise<LedgerView>;
  /** Expenses: open one production's human-readable CSV ledger in the OS file
   *  manager. */
  openLedgerFile(productionId: string): Promise<void>;
  /** Pre-generate the node-graph reference-thumbnail cache for every
   *  production (compressed JPEGs), reusing valid entries and pruning stale
   *  ones. Counts: newly encoded / reused from cache / could not encode. */
  regenerateThumbnails(): Promise<{ generated: number; fromDisk: number; failed: number; projects: number }>;
  onProductionEvent(cb: (e: ProductionEvent) => void): () => void;

  /* Image Generation & Editing Suite (Spec 01) */
  /** Load the persisted suite session for one production (empty when none). */
  loadSuiteSession(productionId: string): Promise<SuiteSession>;
  /** Persist the page's part of one production's suite session: the draft and the selection. History is main's
   *  and is not written from a page (`SuiteSessionState`). */
  saveSuiteSession(productionId: string, state: SuiteSessionState): Promise<void>;
  /** A production's History as main has it, sent whenever main changes it: a job was accepted, landed or failed
   *  (whichever page sent it, open or not), a late result was fetched, an entry was deleted. */
  onSuiteChanged(cb: (e: SuiteChanged) => void): () => void;
  /** Delete one suite entry (and its output file). Returns the session. */
  deleteSuiteEntry(productionId: string, entryId: string): Promise<SuiteSession>;
  /** Copy one entry's output into the production as a reference. */
  exportSuiteEntry(productionId: string, entryId: string, target: SuiteExportTarget, name?: string, categoryId?: string): Promise<SuiteExportResult>;
  /** "Use as frame for shot": one entry's picture becomes the shot's frame (a new take of its frame generator, piped
   *  to the output). Saved, and broadcast as `production:changed`. */
  useSuiteEntryAsFrame(productionId: string, entryId: string, shotId: string): Promise<SuiteFrameResult>;
  /** Run one suite generation/edit through the active `MediaProvider`, writing
   *  the output into the production's suite folder. Vendor-blind. */
  generateSuiteImage(productionId: string, req: SuiteGenerateRequest): Promise<SuiteEntry>;
  /** Recheck a pending suite entry's vendor job: when the finished image is
   *  downloadable, writes it into the suite folder and completes the entry
   *  in place (returned); still-rendering returns the entry unchanged. */
  recheckSuiteEntry(productionId: string, entryId: string): Promise<SuiteEntry>;

  /* Detached canvas window (Spec 03) */
  /** Open (or retarget) the single detached canvas window. Resolves to its state. */
  openDetachedCanvas(ctx: DetachedCanvasContext): Promise<DetachedCanvasState>;
  /** Close the detached canvas window. Resolves to its (cleared) state. */
  closeDetachedCanvas(): Promise<DetachedCanvasState>;
  /** Whether a detached canvas window is open and what it currently shows. */
  getDetachedCanvasState(): Promise<DetachedCanvasState>;
  /** The main window's selected storyboard frame changed (hot path — a send). */
  canvasSelectionChanged(frameId: string | null): void;
  /** Publish this window's in-flight canvas jobs; main relays to the sibling
   *  window so "Generating…" shows wherever the graph lives. */
  canvasBusyChanged(snapshot: CanvasBusySnapshot): void;
  /** Fired in the detached window with its context (also on retarget/reload). */
  onCanvasContext(cb: (ctx: DetachedCanvasContext) => void): () => void;
  /** Fired in the detached window when the main window's frame selection moves. */
  onCanvasSelectionChanged(cb: (e: { frameId: string | null }) => void): () => void;
  /** Fired with the other window's in-flight canvas jobs (main ↔ detached). */
  onCanvasBusy(cb: (snapshot: CanvasBusySnapshot) => void): () => void;
  /** Fired in the main window when the detached canvas window closes. */
  onDetachedClosed(cb: () => void): () => void;

  /* 16-panel camera grid (Spec 04) */
  /** Generate (or regenerate) a shot's camera-grid sheet in place through the
   *  active `MediaProvider`. Writes the sheet into referencesDir and returns
   *  the saved production. Vendor-blind. */
  generateCameraGrid(productionId: string, shotId: string, opts: CameraGridGenOptions): Promise<Production>;
  /** Use a wired image (e.g. a grid downloaded from OpenArt by hand) as the
   *  camera-grid sheet to cut panels out of — the manual fallback when the auto
   *  download fails. Main copies it into referencesDir and returns the copy's
   *  path; the renderer then binds it as the sheet. */
  importCameraGridImage(productionId: string, shotId: string, source: GraphSource): Promise<CameraGridImportResult>;
  /** Crop marqueed panels out of a camera-grid sheet into standalone
   *  references (one per rect), saving the production. Returns the created
   *  references + the saved production. */
  cutoutCameraGrid(req: CameraGridCutoutRequest): Promise<CameraGridCutoutResult>;

  /* Mograph Suite: its own videos, agent and events (nothing here
   * touches chats, sessions or productions). */
  /** The videos of a production, newest first. */
  listMographs(productionId: string): Promise<MographMeta[]>;
  createMograph(productionId: string, title?: string): Promise<MographProjectView>;
  openMograph(id: string): Promise<MographProjectView | null>;
  renameMograph(id: string, title: string): Promise<MographMeta[]>;
  /** "Use production brand" for one video: whether the agent is told the production's palette, font and styles. */
  setMographUseBrand(id: string, on: boolean): Promise<boolean>;
  deleteMograph(id: string): Promise<MographMeta[]>;
  /** Start a request to the Mograph agent. Progress and the result arrive as Mograph events. */
  sendMograph(id: string, text: string): Promise<boolean>;
  stopMograph(id: string): void;
  /** Save an edit made in the timeline editor. `baseRev` is the rev the edit was made against. */
  saveMographSpec(id: string, baseRev: number, spec: MographSpec): Promise<MographSaveResult>;
  /** Keep the current spec as a named version. */
  saveMographVersion(id: string, label: string): Promise<MographVersionMeta[]>;
  getMographVersion(id: string, versionId: string): Promise<MographVersion | null>;
  revertMograph(id: string, versionId: string): Promise<MographProjectView>;
  /** Approve revision `rev` of the storyboard. It starts the build request with the app's approval message (`sent`, shown as the user's). Refused while the assistant works on the project. */
  approveMographStoryboard(id: string, rev: number): Promise<StoryboardApproval>;
  /** Put the shots of revision `rev` in this order (every shot id once): one new revision, by the artist. */
  reorderMographStoryboard(id: string, rev: number, order: string[]): Promise<MographStoryboard>;
  /** Drop the change waiting for approval: the approved storyboard is the current one again. */
  discardMographStoryboardChange(id: string): Promise<MographStoryboard>;
  /** Pick image and video files to add to the project. */
  addMographAssets(id: string): Promise<MographAsset[]>;
  /** Add a pasted or dropped image (a data URL). */
  addMographAssetData(id: string, name: string, dataUrl: string): Promise<MographAsset[]>;
  /** Add dropped files that are on disk (videos). The preload turns each File into its path. */
  addMographAssetFiles(id: string, files: File[]): Promise<MographAsset[]>;
  /** The production's files a video can use: its references' pictures and videos, 3D Suite's models, Image Suite's pictures. */
  listMographProductionMedia(id: string): Promise<ProductionMediaItem[]>;
  /** One of those in the video's assets (a copy made before, of the same file, is used again): the asset. */
  addMographFromProduction(id: string, key: string): Promise<MographAsset>;
  deleteMographAsset(id: string, rel: string): Promise<MographAsset[]>;
  /** Record the video and write an MP4. Progress arrives as Mograph "export" events. */
  exportMograph(id: string, quality?: "final" | "draft"): Promise<MographExport>;
  /** Save the frame the video shows at `timeMs` as a PNG next to the exports. */
  exportMographFrame(id: string, timeMs: number): Promise<{ file: string; bytes: number }>;
  cancelMographExport(id: string): void;
  revealMographExport(id: string, file: string): Promise<boolean>;
  /** "Use in storyboard": the export becomes the shot's clip (a reference video piped to its output), in Animatic and
   *  Assembly. The shot's number and the reference's name. */
  useMographInStoryboard(id: string, file: string, shotId: string): Promise<{ shot: string; reference: string }>;
  /** An export to the Recycle Bin and off the video's list: the list left. */
  deleteMographExport(id: string, file: string): Promise<MographExport[]>;
  getMographTts(): Promise<TtsStatus>;
  /** Save (or with null, forget) the voice service key. It is never returned. */
  setMographTtsKey(key: string | null): Promise<TtsStatus>;
  listMographVoices(): Promise<TtsVoice[]>;
  generateMographVoiceover(id: string, voiceId: string): Promise<VoiceoverOutcome>;
  removeMographVoiceover(id: string): Promise<MographProjectView>;
  onMographEvent(cb: (e: MographEventIpc) => void): () => void;

  /* 3D Suite (beta): each production's conversation and gallery (<production>/3d); one request at a time for all. */
  openModel3d(productionId: string): Promise<Model3dView>;
  /** Send a message, with pictures for reference (images only, at most MODEL3D_MAX_PICTURES). Progress and the result
   *  arrive as 3D events. False when refused (a request is already running, for this production or another). */
  sendModel3d(productionId: string, text: string, attachments?: ChatAttachment[]): Promise<boolean>;
  /** Stop the request that is running, whichever production's it is. */
  stopModel3d(): void;
  /** Start a new conversation; the models stay in the gallery. */
  clearModel3d(productionId: string): Promise<Model3dView>;
  /** Show a file of the production's gallery in Explorer. */
  revealModel3dFile(productionId: string, name: string): Promise<boolean>;
  openModel3dFolder(productionId: string): Promise<boolean>;
  /** Rename a model of the gallery (each of its files, and its record): the gallery after. */
  renameModel3d(productionId: string, stem: string, name: string): Promise<Model3dModel[]>;
  /** Delete a model of the gallery: its files go to the Recycle Bin. The gallery after. */
  deleteModel3d(productionId: string, stem: string): Promise<Model3dModel[]>;
  /** A model's picture becomes a production reference (named as asked, made unique): the name it got. */
  saveModel3dAsReference(productionId: string, stem: string, name?: string, categoryId?: string): Promise<{ name: string }>;
  /** Forma or Tripo (one switch for every production); the agent of the next message follows it. */
  setModel3dMode(productionId: string, mode: Model3dMode): Promise<Model3dView>;
  /**
   * Set Forma up for 3D Suite: Cascade fetches it (once), adds it to the MCP list and ticks "3D Suite" next to it.
   * Resolves with the reason when it could not; the suite's servers then say the rest (a `servers` event).
   */
  setupForma(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Open the browser on Tripo's sign-in page; resolves when signed in (or with the reason it did not). */
  signInTripo(): Promise<Model3dTripo>;
  cancelTripoSignIn(): void;
  signOutTripo(): Promise<Model3dTripo>;
  /** Add a model of the production's gallery (its .glb, by file name) to one of the production's Mograph videos. */
  addModel3dToMograph(productionId: string, projectId: string, fileName: string): Promise<{ ok: true; rel: string } | { ok: false; error: string }>;
  /** A production's gallery as it is on disk now, newest first. */
  listModel3dModels(productionId: string): Promise<Model3dModel[]>;
  /** Whether a gallery model can be textured (its UVs, its script, a change made outside Cascade); null when it has no .glb. */
  model3dTexturing(productionId: string, stem: string): Promise<Model3dTexturing | null>;
  /** Add packed UVs to a Forma model of the gallery (rebuilt from its script, checked before it is replaced). Throws in words. */
  addModel3dUvs(productionId: string, stem: string): Promise<Model3dTexturing>;
  /**
   * Write a picture drawn from a model's file over its picture (in that picture's format: `pictureTarget`), raw bytes
   * like `addReferenceMedia`. Refused when the model file is no longer the one drawn (`modelMtimeMs`). The gallery after.
   */
  saveModel3dPreview(productionId: string, stem: string, bytes: ArrayBuffer, format: Model3dPictureFormat, modelMtimeMs: number): Promise<Model3dModel[]>;
  /** What was asked for a gallery model: its record's messages, or the chat's before the model was first named (empty: unknown). */
  model3dAsked(productionId: string, stem: string): Promise<Model3dAsk[]>;
  onModel3dEvent(cb: (e: Model3dEvent) => void): () => void;

  /* Settings → Models & Providers → Accounts: every outside account the app signs in to (shared/accounts.ts). */
  /** The lines as known now; `fresh` reads every one again. Each line that changes arrives by `onAccountsChanged`. */
  listAccounts(fresh?: boolean): Promise<AccountRow[]>;
  /** Sign in through the browser; `switchAccount` signs out first and asks the vendor to ask who you are. Resolves
   *  with the lines once the sign-in ended (the line says how). */
  signInAccount(id: string, opts?: { switchAccount?: boolean }): Promise<AccountRow[]>;
  cancelAccountSignIn(id: string): void;
  signOutAccount(id: string): Promise<AccountRow[]>;
  /** Choose the billing workspace of an account that has to have one; resolves with the lines, read again. */
  setAccountWorkspace(id: string, workspaceId: string): Promise<AccountRow[]>;
  onAccountsChanged(cb: (rows: AccountRow[]) => void): () => void;

  /* Refinement loops (3D Suite's Forma models and Blender scenes, Mograph Suite's videos): bounded, opt-in, on a copy. */
  listRefineLoops(productionId: string): Promise<RefineLoop[]>;
  getRefineLoop(id: string): Promise<RefineLoop | null>;
  /** Before Start: what the loop would cost at its limits, its judge, and whether the judge is the builder's own model. */
  estimateRefineLoop(req: RefineEstimateRequest): Promise<RefineEstimate>;
  /** Start a loop (the user's click on Start, which shows the limits it approves). Throws when the subject is busy. */
  startRefineLoop(req: RefineStartRequest): Promise<RefineLoop>;
  /** Stop a loop: it puts the best back and keeps every checkpoint. */
  stopRefineLoop(id: string): Promise<RefineLoop | null>;
  approveRefinePass(id: string): Promise<RefineLoop>;
  /** A better candidate that waited for the user: make it the best (`use`), or keep the best. */
  resolveRefineHeld(id: string, use: boolean): Promise<RefineLoop>;
  resumeRefineLoop(id: string): Promise<RefineLoop>;
  /** Put the loop's working copy back to any checkpoint (the user's own model is written only by Accept). */
  restoreRefineCandidate(id: string, candidateId: string): Promise<RefineLoop>;
  /** Write a candidate to the user's own model, scene or video ("replace" asks on a card first), or beside it ("new"). */
  acceptRefineCandidate(id: string, candidateId: string, how: "replace" | "new"): Promise<RefineLoop>;
  /** A new loop from one of this loop's candidates (default: what its working copy holds), with a budget of its own. */
  continueRefineLoop(id: string, limits?: Partial<RefineLimits>, brief?: string, candidateId?: string): Promise<RefineLoop>;
  listRefineConstraints(): Promise<LearnedConstraint[]>;
  /** Save a suggested rule for the loop's production (optionally edited first). */
  saveRefineSuggestion(loopId: string, suggestionId: string, text?: string): Promise<LearnedConstraint[]>;
  dismissRefineSuggestion(loopId: string, suggestionId: string): Promise<RefineLoop>;
  updateRefineConstraint(id: string, patch: { text?: string; active?: boolean; backends?: RefineBackendKind[] }): Promise<LearnedConstraint[]>;
  deleteRefineConstraint(id: string): Promise<LearnedConstraint[]>;
  /** "all": every production on this computer (asked on a card); "project": back to its own production. */
  setRefineConstraintScope(id: string, scope: "project" | "all"): Promise<LearnedConstraint[]>;
  onRefineEvent(cb: (e: RefineEvent) => void): () => void;
}

/** What a loop refines, and how: the setup's fields. */
export interface RefineStartRequest {
  productionId: string;
  backend: RefineBackendKind;
  subject: { id: string; label: string; detail?: Record<string, string> };
  brief: string;
  limits?: Partial<RefineLimits>;
  judgeModel?: string;
  /** Pictures of what the result should look like (at most REFINE_GOAL_MAX): sent with every revision and judge call. */
  goal?: RefineGoalPicture[];
}

export interface RefineEstimateRequest {
  productionId: string;
  backend: RefineBackendKind;
  limits?: Partial<RefineLimits>;
  judgeModel?: string;
  /** How many goal pictures the loop would carry (they are read by every model call). */
  goalPictures?: number;
}

export interface RefineEstimate {
  estimate: LoopEstimate;
  limits: RefineLimits;
  /** The builder's model (the suite's), and the judge's. */
  builder: string | null;
  judge: string | null;
  /** The judge is the builder's own model: it grades its own work. */
  sameAsBuilder: boolean;
  /** The judge's model is known to see pictures (a judge that cannot see is refused). */
  judgeSees: boolean;
  /** The builder's model is known to see pictures (goal pictures are shown to it; otherwise only named). */
  builderSees: boolean;
}

/* ---------- IPC channel contract ----------
 *
 * The single wiring map between renderer-facing methods (CascadeApi) and the
 * IPC channels main listens on. The preload adapter builds `window.cascade`
 * from this map mechanically, so adding a channel means editing ONE entry here
 * instead of three files (ipc.ts + preload + main handlers). Main validates
 * every handler's channel against this map at startup. `kind` records whether
 * the renderer side is a request/response (`invoke`) or fire-and-forget
 * (`send`); the `on*` subscriptions are hand-wired in preload (they take
 * callbacks, not payloads).
 */
export interface IpcChannelSpec {
  /** The CascadeApi method that fronts this channel. */
  method: keyof CascadeApi;
  kind: "invoke" | "send";
}

export const ipcContract = {
  ...chatChannels,
  ...workspaceChannels,
  ...settingsChannels,
  ...sessionChannels,
  ...mcpChannels,
  ...agentChannels,
  ...productionChannels,
  ...ledgerChannels,
  ...modelCustomizerChannels,
  ...todoChannels,
  ...goalChannels,
  ...suiteChannels,
  ...windowChannels,
  ...cameraGridChannels,
  ...voiceChannels,
  ...mographChannels,
  ...model3dChannels,
  ...accountChannels,
  ...refineChannels,
  ...updateChannels,
  ...teamChannels,
} as const satisfies Record<string, IpcChannelSpec>;

/** The subscription methods on CascadeApi, which preload wires by hand. */
type SubscriptionMethod =
  | "onAgentEvent"
  | "onApprovalRequest"
  | "onApprovalCancel"
  | "onVerificationRequest"
  | "onVerificationCancel"
  | "onMentionAdded"
  | "onOpenSettings"
  | "onZoomChanged"
  | "onSessionRenamed"
  | "onTodosChanged"
  | "onGoalChanged"
  | "onWorkspaceChanged"
  | "onAgentSwitched"
  | "onBoardExternalUpdate"
  | "onProductionEvent"
  | "onCanvasContext"
  | "onCanvasSelectionChanged"
  | "onCanvasBusy"
  | "onDetachedClosed"
  | "onVoiceProgress"
  | "onMographEvent"
  | "onModel3dEvent"
  | "onAccountsChanged"
  | "onRefineEvent"
  | "onUpdateReady"
  | "onTeamChanged"
  | "onModelsChanged"
  | "onUndoRequest"
  | "onRedoRequest";

/** Every non-subscription method on CascadeApi must be wired in ipcContract,
 *  and every contract method must exist on CascadeApi — a type-level drift
 *  guard so the two can't fall out of sync without failing typecheck. */
type ContractMethod = (typeof ipcContract)[keyof typeof ipcContract]["method"];
type ExposedMethod = Exclude<keyof CascadeApi, SubscriptionMethod>;
type AssertEqual<A, B> = A extends B ? (B extends A ? true : false) : false;
const _ipcContractCoversApi: AssertEqual<ExposedMethod, ContractMethod> = true;

