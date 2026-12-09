/**
 * Settings persistence. The API key is encrypted with Electron safeStorage
 * (OS keychain-backed) and stored base64-encoded; it is never written in
 * plain text and never sent to the renderer. Keys and models are stored per
 * LLM API provider (see shared/providers.ts) — switching providers in
 * Settings keeps each one's key and model choice intact.
 */
import { app, safeStorage } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { getProvider, maskApiKey } from "../shared/providers.js";
import { normalizeSandboxMode, type SandboxMode } from "@core";
import { normalizeModelSurfaces, resolveAspectRatio, type ModelParamDefaultValue, type ModelSurface, type UiIconSet, type UiTheme, type VerifyCommandIpc } from "../shared/ipc.js";
import { coerceWhisperModel, isWhisperModel, type WhisperModel } from "../shared/voice.js";
import { resolvePromptSnippets, sanitizePromptSnippets, type PromptSnippet } from "../shared/prompt-snippets.js";
import { sanitizeHiddenLlmModels } from "../shared/llm-visibility.js";
import { cleanIdList, cleanKindOverrides, cleanParamDefault, cleanSurfaceMap, locksMedia, TEAM_MAX_MODELS, type TeamLocked, type TeamSettings, type TeamView } from "../shared/team-settings.js";
import { cleanDefaultMediaModels, cleanDefaultModelId, DEFAULT_MODEL_PROVIDERS, DEFAULT_MODEL_ROWS, isDefaultModelProvider, isDefaultModelRow, type DefaultMediaModels, type DefaultModelRow } from "../shared/default-models.js";
import type { MediaProviderId } from "../shared/ipc.js";

interface SettingsFile {
  /** Selected LLM API provider id (see shared/providers.ts). */
  provider: string;
  /** base64-encrypted API keys, one per provider id. */
  encryptedApiKeys: Record<string, string>;
  /** Last chosen model per provider id. */
  models: Record<string, string>;
  /**
   * Cheap background model per provider id (compaction, chat titles),
   * auto-recorded from each models:list response as the cheapest usable
   * model. Falls back to the selected model when unknown.
   */
  helpers: Record<string, string>;
  /**
   * The provider's own recommended chat model per provider id, auto-recorded
   * from models:list when the provider can name one (Anthropic: the newest
   * active Sonnet). Used until the user picks a model, ahead of the registry's
   * built-in default.
   */
  recommendedModels: Record<string, string>;
  workspace: string | null;
  /**
   * Default for new chats: when true, a new chat's folder mirrors the active
   * Production Assistant project instead of `workspace`.
   */
  followProduction: boolean;
  /** Default for new chats: start in autonomous mode (no approval prompts). */
  autonomousByDefault: boolean;
  /** Max model turns per agent send for long agentic tasks (default 250). */
  maxIterations: number;
  /** Anthropic prompt caching of agent requests (default on). See getContextSettings. */
  promptCache?: boolean;
  /** How long a conversation stays cached between requests (default 1 hour). */
  cacheTtl?: "1h" | "5m";
  /** Compact conversations above this many thousand tokens; absent or null: automatic. */
  compactAtK?: number | null;
  /**
   * Automated verification commands the user approved "for this workspace",
   * keyed by absolute workspace path. On the first successful mutation in a
   * session the agent asks once; choosing "workspace" persists the detected
   * checks here so every chat in that folder verifies automatically. Absent =
   * never approved (the agent asks, or stays silent when nothing is detected).
   */
  verifyCommandsByWorkspace: Record<string, VerifyCommandIpc[]>;
  /** Id of the production currently open in the Production Assistant (null when
   *  none has been opened); the folder chats bound to "Active Production" use. */
  activeProductionId: string | null;
  /** Most recently used folders, most-recent first. */
  recentWorkspaces: string[];
  /** Most recently opened production folders, most-recent first (max 10). */
  recentProductions: string[];
  /**
   * MCP server names whose tools are attached only on user request (not sent
   * in the default model payload). OpenArt defaults to on-demand because its
   * schema set is large and rarely needed.
   */
  mcpOnDemand: string[];
  /**
   * MCP server names Mograph Suite may use too (Settings > MCP servers, "Mograph Suite"). None by default: a
   * server's tools open every request they are in, and an image server would be a way round the video's assets.
   */
  mcpMograph: string[];
  /**
   * MCP server names 3D Suite (beta) may use (Settings > MCP servers, "3D Suite"). None by default. Inside 3D
   * Suite these servers' tools are always attached: the surface exists for them, so "On demand" does not apply.
   */
  mcpModel3d: string[];
  /** How 3D Suite models: Forma (local, textured by Tripo) or Tripo Studio (model and texture). */
  model3dMode: "forma" | "tripo";
  /** Which MCP vendor serves image/video generation (global setting). */
  mediaProvider: string;
  /** Custom path to the `higgsfield` CLI binary (null = resolve from PATH). */
  higgsfieldCliBinary: string | null;
  /** Custom path to the `openart` CLI binary (null = resolve from PATH). */
  openartCliBinary: string | null;
  /** Dollar value of one Higgsfield credit for the Expenses total (null =
   *  unset — credit rows show their credits and contribute $0 until set).
   *  Edited in the dev Model Customizer; saving re-prices history. */
  higgsfieldCreditUsd: number | null;
  /** UI color theme, applied as `data-theme` on the renderer root. */
  theme: UiTheme;
  /** UI icon set, applied as `data-icon-set` on the renderer root. */
  iconSet: UiIconSet;
  /** UI accent color (hex), applied to the --accent CSS variable. */
  accent: string;
  /** Absolute path to the external image editor executable (e.g. Photoshop). */
  externalEditor: string | null;
  /** Absolute path to the external audio editor (e.g. Audacity), or null. */
  audioEditor: string | null;
  /**
   * Media model ids the user hides from the generation model dropdowns
   * (Settings → Models & expenses toggles). Filtered main-side so every
   * dropdown — boards, video modal, node graph, tween, references — excludes
   * them without the renderer knowing the list.
   */
  hiddenMediaModels: string[];
  /**
   * Chat/LLM model ids hidden in the Model Customizer (Feature #9). The
   * header model picker, Settings → Model and the agent editor list only the
   * models not in it. Kept separate from hiddenMediaModels so image/video
   * customizations are untouched.
   */
  hiddenLlmModels: string[];
  /**
   * Manual per-model kind assignments from the Models & expenses
   * drag-and-drop (model id → "image" | "video"). Applied main-side to the
   * model choices so every generation dropdown respects the user's
   * classification over the provider's auto-detected flags.
   */
  modelKindOverrides: Record<string, "image" | "video">;
  /**
   * Per-generation-dropdown remembered last choices (see MediaDefaultCtx in
   * shared/ipc.ts): each model dropdown starts where the user last left it,
   * globally across productions. Written by every dropdown's onChange.
   */
  mediaDefaults: Record<string, MediaDefaultChoice>;
  /**
   * Settings → Default Models: the model each generator starts on, per media
   * provider (provider id → row → model id; see shared/default-models.ts).
   * A row that is absent has no default: the picker starts on the last model
   * used. Publisher copies this into the team's file.
   */
  defaultMediaModels?: DefaultMediaModels;
  /**
   * The user's preferred media model arrangement (Settings → Models &
   * expenses drag-to-reorder). Sorted into every generation dropdown
   * main-side; models missing from the list keep discovery order after it.
   */
  mediaModelOrder: string[];
  /**
   * Per-parameter placement from the dev Model Customizer, keyed by
   * `<namespaced model id>::<flag>` → core/advanced/hidden. Applied main-side
   * to `production:modelOptions` so every options form follows it. Dedicated
   * (owned) flags are never overridable. Absent = the schema's default group.
   */
  modelOptionExposure: Record<string, "core" | "advanced" | "hidden">;
  /**
   * Per-model surface assignments from the dev Model Customizer: which
   * pickers (master image picker, generate/edit nodes, video modal, tween,
   * edit-video node, …) offer a model. Absent/empty = every applicable
   * surface (the default).
   */
  modelSurfaces: Record<string, ModelSurface[]>;
  /**
   * Per-surface parameter defaults from the dev Model Customizer, keyed by
   * `<namespaced model id>::<surface>::<flag>` → value. Seeded into a surface's
   * params when that model loads (the user's saved per-shot/per-node value
   * always wins). Absent = no default (the vendor's own default applies).
   */
  modelParamDefaults: Record<string, ModelParamDefaultValue>;
  /** User overrides for the creative prompt templates (shared/prompt-templates.ts),
   *  keyed by template id. Absent id = the built-in wording. */
  promptTemplates: Record<string, string>;
  /**
   * The user's prompt-snippet library (shared/prompt-snippets.ts) — global
   * across all projects. `null` = never customized, resolves to the seeded
   * starter library; any stored array (even empty) is used as-is so seeded
   * snippets stay deletable.
   */
  promptSnippets: PromptSnippet[] | null;
  /** Custom path to the `whisper-cli` binary (null = resolve bundled / PATH). */
  whisperCliBinary: string | null;
  /** Whether the chat composer offers voice input (local Whisper). */
  voiceEnabled: boolean;
  /** Selected whisper.cpp model size (ggml-<model>.bin). */
  whisperModel: WhisperModel;
  /** Whether the agent may capture the primary display (`capture_screen`). */
  screenCaptureEnabled: boolean;
  /**
   * Optional OS-level sandbox for command execution. Default "none": approval
   * gating + shell:false, NOT OS isolation. "srt"/"docker" are honored only when
   * the backend is on PATH; otherwise the user is told and nothing is faked.
   */
  sandboxMode: SandboxMode;
  /**
   * Append the no-music instruction to every video generation prompt at
   * submission time (see shared/no-music.ts). ON by default; the stored
   * project prompt is never modified. Video prompts only.
   */
  appendNoMusicToVideoPrompts: boolean;
  /** Dev Mode: when true, every generation submission is logged. */
  devMode: boolean;
  /** Credit-free dry run: build + log the real request, throw before vendor call. */
  submissionDryRun: boolean;
  /** Last main-window bounds + maximized flag, restored on launch. */
  windowState: WindowState | null;
  /**
   * The team defaults already written here (see setTeam): `provider`,
   * `models.<provider id>` and `mediaModels.<media provider id>.<row>` → the
   * value that was applied. A default is written again only when the team
   * changes it, so the user's own later choice stays.
   */
  teamDefaultsApplied?: Record<string, string>;
  /**
   * The chat model ids each provider last listed, recorded from models:list
   * before the team's list narrows it. Publisher makes the team's list of
   * allowed models from this and `hiddenLlmModels`.
   */
  knownLlmModels?: Record<string, string[]>;
}

/** A dropdown context's remembered last choice (see shared/ipc.ts). */
interface MediaDefaultChoice {
  model?: string;
  resolution?: string;
  durationSec?: number;
  aspectRatio?: string;
}

/** Persisted main-window geometry. x/y are null when never positioned. */
export interface WindowState {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  isMaximized: boolean;
}

const DEFAULTS: SettingsFile = {
  provider: "gab",
  encryptedApiKeys: {},
  models: {},
  helpers: {},
  recommendedModels: {},
  workspace: null,
  followProduction: false,
  autonomousByDefault: false,
  maxIterations: 250,
  verifyCommandsByWorkspace: {},
  activeProductionId: null,
  recentWorkspaces: [],
  recentProductions: [],
  mcpOnDemand: ["openart"],
  mcpMograph: [],
  mcpModel3d: [],
  model3dMode: "forma",
  mediaProvider: "openart",
  higgsfieldCliBinary: null,
  openartCliBinary: null,
  higgsfieldCreditUsd: null,
  accent: "#4f8ef7",
  theme: "dark",
  iconSet: "colorful",
  externalEditor: null,
  audioEditor: null,
  hiddenMediaModels: [],
  hiddenLlmModels: [],
  modelKindOverrides: {},
  mediaDefaults: {},
  mediaModelOrder: [],
  modelOptionExposure: {},
  modelSurfaces: {},
  modelParamDefaults: {},
  promptTemplates: {},
  promptSnippets: null,
  whisperCliBinary: null,
  voiceEnabled: false,
  whisperModel: "base.en",
  screenCaptureEnabled: true,
  sandboxMode: "none",
  appendNoMusicToVideoPrompts: true,
  devMode: false,
  submissionDryRun: false,
  windowState: null,
};
const MAX_RECENT_WORKSPACES = 10;
const MAX_RECENT_PRODUCTIONS = 10;

function settingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

let cache: SettingsFile | null = null;

function load(): SettingsFile {
  if (cache) return cache;
  let s: SettingsFile = { ...DEFAULTS };
  try {
    s = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsPath(), "utf8")) };
  } catch {
    // no settings file yet — use defaults
  }
  // Migration from pre-provider settings: a single key + model belonged to gab.
  const legacy = s as unknown as { encryptedApiKey?: string; model?: string };
  if (legacy.encryptedApiKey && !s.encryptedApiKeys["gab"]) {
    s.encryptedApiKeys["gab"] = legacy.encryptedApiKey;
  }
  if (legacy.model && !s.models["gab"]) {
    s.models["gab"] = legacy.model;
  }
  delete legacy.encryptedApiKey;
  delete legacy.model;
  if (!getProvider(s.provider)) s.provider = "gab";
  // Higgsfield MCP transport removed — the CLI is the successor. Migrate a
  // stored `higgsfield` global pick to `higgsfield-cli` so existing profiles
  // keep generating. (An MCP server the user named "higgsfield" is their own
  // server: its "On demand" tick is theirs and is left alone.)
  if ((s.mediaProvider as string) === "higgsfield") s.mediaProvider = "higgsfield-cli";
  if (s.mediaProvider !== "higgsfield-cli" && s.mediaProvider !== "openart-cli" && s.mediaProvider !== "openart") s.mediaProvider = "openart";
  // Prune orphaned `higgsfield:*` per-model keys (MCP-namespaced ids no
  // longer list); `higgsfield-cli:` rows are untouched. Media-default model
  // values with the legacy prefix are rewritten to the CLI prefix so
  // dropdown seeding survives (the CLI also accepts the old prefix).
  if (Array.isArray(s.hiddenMediaModels) && s.hiddenMediaModels.some((id) => typeof id === "string" && id.startsWith("higgsfield:"))) {
    s.hiddenMediaModels = s.hiddenMediaModels.filter((id) => typeof id === "string" && !id.startsWith("higgsfield:"));
  }
  if (s.modelKindOverrides) {
    for (const id of Object.keys(s.modelKindOverrides)) {
      if (id.startsWith("higgsfield:")) delete s.modelKindOverrides[id];
    }
  }
  if (Array.isArray(s.mediaModelOrder) && s.mediaModelOrder.some((id) => typeof id === "string" && id.startsWith("higgsfield:"))) {
    s.mediaModelOrder = s.mediaModelOrder.filter((id) => typeof id === "string" && !id.startsWith("higgsfield:"));
  }
  if (s.modelOptionExposure) {
    for (const k of Object.keys(s.modelOptionExposure)) {
      if (k.startsWith("higgsfield:")) delete s.modelOptionExposure[k];
    }
  }
  if (s.modelSurfaces) {
    for (const id of Object.keys(s.modelSurfaces)) {
      if (id.startsWith("higgsfield:")) delete (s.modelSurfaces as Record<string, unknown>)[id];
    }
  }
  if (s.modelParamDefaults) {
    for (const k of Object.keys(s.modelParamDefaults)) {
      if (k.startsWith("higgsfield:")) delete s.modelParamDefaults[k];
    }
  }
  if (s.mediaDefaults) {
    for (const ctx of Object.keys(s.mediaDefaults)) {
      const m = (s.mediaDefaults as Record<string, { model?: unknown }>)[ctx]?.model;
      if (typeof m === "string" && m.startsWith("higgsfield:")) {
        (s.mediaDefaults as Record<string, { model?: string }>)[ctx].model = `higgsfield-cli:${m.slice("higgsfield:".length)}`;
      }
    }
  }
  cache = s;
  return cache!;
}

function save(): void {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(load(), null, 2), "utf8");
}

function currentProvider(): string {
  const p = load().provider;
  return getProvider(p) ? p : "gab";
}

/* ---------- The team's settings (shared/team-settings.ts) ---------- */

let team: TeamSettings | null = null;
/** This computer makes the team's settings: nothing of the team's applies here. */
let makesTeamSettings = false;

/** What the team locks, where it applies. Undefined = the user's own value is the one in force. */
function locked<K extends keyof TeamLocked>(key: K): TeamLocked[K] | undefined {
  return makesTeamSettings ? undefined : team?.locked[key];
}

/**
 * Put the team's settings in force (null = there are none). What they lock is
 * read from them from now on and is never written into the user's file. Each
 * default is written once, and again only after the team changes it.
 */
export function setTeam(next: TeamSettings | null, makesHere: boolean): void {
  team = next;
  makesTeamSettings = makesHere;
  if (!team || makesHere) return;
  const s = load();
  const applied = { ...(s.teamDefaultsApplied ?? {}) };
  const { provider, models = {} } = team.defaults;
  let changed = false;
  if (provider && getProvider(provider) && applied.provider !== provider) {
    s.provider = provider;
    applied.provider = provider;
    changed = true;
  }
  for (const [id, model] of Object.entries(models)) {
    if (!getProvider(id) || applied[`models.${id}`] === model) continue;
    s.models = { ...s.models, [id]: model };
    applied[`models.${id}`] = model;
    changed = true;
  }
  // The image and video models each generator starts on. One the team took
  // away is cleared here too, while it is still the value the team set.
  const teamMedia = team.defaults.mediaModels ?? {};
  const mine = cleanDefaultMediaModels(s.defaultMediaModels);
  let mediaChanged = false;
  for (const provider of DEFAULT_MODEL_PROVIDERS) {
    for (const { id: row } of DEFAULT_MODEL_ROWS) {
      const key = `mediaModels.${provider}.${row}`;
      const want = teamMedia[provider]?.[row];
      if (want) {
        if (applied[key] === want) continue;
        mine[provider] = { ...mine[provider], [row]: want };
        applied[key] = want;
      } else if (key in applied) {
        if (mine[provider]?.[row] === applied[key]) {
          const { [row]: _gone, ...rest } = mine[provider] ?? {};
          mine[provider] = rest;
        }
        delete applied[key];
      } else {
        continue;
      }
      mediaChanged = true;
    }
  }
  if (mediaChanged) {
    s.defaultMediaModels = cleanDefaultMediaModels(mine);
    changed = true;
  }
  if (!changed) return;
  s.teamDefaultsApplied = applied;
  save();
}

export function getTeamView(): TeamView {
  return {
    published: team?.published ?? null,
    locked: !makesTeamSettings && locksMedia(team),
    lockedLlm: Object.keys(locked("llmModels") ?? {}),
    makesHere: makesTeamSettings,
  };
}

/** The chat models the team lets a provider use; null when it may use any. */
export function getAllowedLlmModels(provider?: string): string[] | null {
  return locked("llmModels")?.[provider ?? currentProvider()] ?? null;
}

/** `model` when the team allows it; otherwise the team's default for the provider, or the first model it allows. */
export function allowedModel(model: string, provider?: string): string {
  const id = provider ?? currentProvider();
  const allowed = getAllowedLlmModels(id);
  if (!allowed || allowed.includes(model)) return model;
  const preferred = team?.defaults.models?.[id];
  return preferred && allowed.includes(preferred) ? preferred : allowed[0];
}

/** Record the chat models a provider listed (called from models:list with the whole list). */
export function setKnownLlmModels(provider: string, ids: string[]): void {
  const s = load();
  const known = cleanIdList(ids, TEAM_MAX_MODELS).sort();
  if (JSON.stringify(s.knownLlmModels?.[provider]) === JSON.stringify(known)) return;
  s.knownLlmModels = { ...s.knownLlmModels, [provider]: known };
  save();
}

/** Base URL of the selected provider (e.g. "https://gab.ai/v1"). */
export function getBaseUrl(): string {
  return getProvider(currentProvider())?.baseUrl ?? "";
}

export function getProviderId(): string {
  return currentProvider();
}

export function setProvider(id: string): void {
  if (!getProvider(id)) return;
  load().provider = id;
  save();
}

export function getApiKey(provider?: string): string | null {
  const s = load();
  const enc = s.encryptedApiKeys[provider ?? currentProvider()];
  if (!enc) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, "base64"));
  } catch {
    return null;
  }
}

export function hasApiKey(provider?: string): boolean {
  return getApiKey(provider) !== null;
}

export function setApiKey(key: string, provider?: string): void {
  const s = load();
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("OS encryption unavailable; refusing to store API key in plain text");
  }
  s.encryptedApiKeys[provider ?? currentProvider()] = safeStorage.encryptString(key).toString("base64");
  save();
}

/** Forget the provider's saved key. Its model choice is kept. */
export function clearApiKey(provider?: string): void {
  const s = load();
  const id = provider ?? currentProvider();
  if (!(id in s.encryptedApiKeys)) return;
  // A fresh object, never `delete` in place: with no settings file yet the
  // map is still the shared DEFAULTS object.
  s.encryptedApiKeys = Object.fromEntries(Object.entries(s.encryptedApiKeys).filter(([k]) => k !== id));
  save();
}

/** The saved key as it may be shown (see maskApiKey) — never the key itself.
 *  Null when no key is saved. */
export function getApiKeyHint(provider?: string): string | null {
  const key = getApiKey(provider);
  return key === null ? null : maskApiKey(key);
}

export function getModel(provider?: string): string {
  const s = load();
  const id = provider ?? currentProvider();
  const model = s.models[id] || s.recommendedModels?.[id] || (getProvider(id)?.defaultModel ?? "");
  // Every chat, agent and background job asks here, so this is where the team's list is kept.
  return allowedModel(model, id);
}

/** Record the provider's recommended chat model (called from models:list). */
export function setRecommendedModel(model: string, provider?: string): void {
  const s = load();
  const id = provider ?? currentProvider();
  if (!model || s.recommendedModels?.[id] === model) return;
  s.recommendedModels = { ...s.recommendedModels, [id]: model };
  save();
}

export function setModel(model: string, provider?: string): void {
  const id = provider ?? currentProvider();
  // "" forgets the choice (the provider's default is then in force); any other must be one the team allows.
  if (model && allowedModel(model, id) !== model) return;
  load().models[id] = model;
  save();
}

/**
 * Cheap background model for the provider (compaction, chat titles): the
 * auto-recorded cheapest usable model, falling back to the selected model.
 */
export function getHelperModel(provider?: string): string {
  const id = provider ?? currentProvider();
  const helper = load().helpers?.[id];
  // One recorded before the team narrowed its list is not used: the chat model stands in.
  return helper && allowedModel(helper, id) === helper ? helper : getModel(id);
}

/** Record the provider's background model (called from models:list). */
export function setHelperModel(model: string, provider?: string): void {
  if (!model) return;
  load().helpers[provider ?? currentProvider()] = model;
  save();
}

export function getWorkspace(): string | null {
  return load().workspace;
}

export function setWorkspace(dir: string | null): void {
  load().workspace = dir;
  save();
}

/** Default for new chats: follow the active Production Assistant project. */
export function getFollowProduction(): boolean {
  return load().followProduction === true;
}

export function setFollowProduction(on: boolean): void {
  load().followProduction = on;
  save();
}

/** Default for new chats: start in autonomous mode (no approval prompts). */
export function getAutonomousByDefault(): boolean {
  return load().autonomousByDefault === true;
}

export function setAutonomousByDefault(on: boolean): void {
  load().autonomousByDefault = on === true;
  save();
}

/** Custom path to the `whisper-cli` binary (null = resolve bundled / PATH). */
export function getWhisperCliBinary(): string | null {
  return load().whisperCliBinary ?? null;
}

export function setWhisperCliBinary(bin: string | null): void {
  load().whisperCliBinary = bin && bin.trim() ? bin.trim() : null;
  save();
}

/** Whether the chat composer offers voice input (local Whisper). */
export function getVoiceEnabled(): boolean {
  return load().voiceEnabled === true;
}

export function setVoiceEnabled(on: boolean): void {
  load().voiceEnabled = on === true;
  save();
}

/** Selected whisper.cpp model size (validated; falls back to the default). */
export function getWhisperModel(): WhisperModel {
  return coerceWhisperModel(load().whisperModel);
}

export function setWhisperModel(model: WhisperModel): void {
  if (!isWhisperModel(model)) return;
  load().whisperModel = model;
  save();
}

/** Whether the agent may capture the primary display (`capture_screen`). */
export function getScreenCaptureEnabled(): boolean {
  return load().screenCaptureEnabled !== false;
}

export function setScreenCaptureEnabled(on: boolean): void {
  load().screenCaptureEnabled = on === true;
  save();
}

/** Optional OS-level sandbox for command execution (default "none"). */
export function getSandboxMode(): SandboxMode {
  return normalizeSandboxMode(load().sandboxMode);
}

export function setSandboxMode(mode: SandboxMode): void {
  load().sandboxMode = normalizeSandboxMode(mode);
  save();
}

/** Default + bounds for the per-send model-turn cap (long agentic tasks). */
export const DEFAULT_MAX_ITERATIONS = 250;
export const MIN_MAX_ITERATIONS = 10;
export const MAX_MAX_ITERATIONS = 2000;

/** Max model turns per agent send; clamped to a sane range. */
export function getMaxIterations(): number {
  const v = load().maxIterations;
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_MAX_ITERATIONS;
  return Math.min(MAX_MAX_ITERATIONS, Math.max(MIN_MAX_ITERATIONS, Math.floor(v)));
}

/** Set the turn cap (clamped); returns the normalized value. */
export function setMaxIterations(v: number): number {
  const n = Math.floor(Number(v));
  const next = Number.isFinite(n)
    ? Math.min(MAX_MAX_ITERATIONS, Math.max(MIN_MAX_ITERATIONS, n))
    : DEFAULT_MAX_ITERATIONS;
  load().maxIterations = next;
  save();
  return next;
}

/** Bounds of the compaction threshold, in thousands of tokens. */
export const MIN_COMPACT_AT_K = 20;
export const MAX_COMPACT_AT_K = 500;
/** The automatic threshold: with caching, sending the history again is cheap and every compaction rewrites the
 *  cache, so it waits longer; without, it compacts at about today's 120,000 characters. */
export const AUTO_COMPACT_AT_K = { cached: 100, uncached: 30 } as const;

export interface ContextSettings {
  promptCache: boolean;
  cacheTtl: "1h" | "5m";
  /** Thousands of tokens; null: automatic (AUTO_COMPACT_AT_K). */
  compactAtK: number | null;
}

const clampCompactAtK = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(MAX_COMPACT_AT_K, Math.max(MIN_COMPACT_AT_K, Math.round(v))) : null;

/** Prompt caching and compaction, as Settings → Advanced → Agent shows them. */
export function getContextSettings(): ContextSettings {
  const s = load();
  return { promptCache: s.promptCache !== false, cacheTtl: s.cacheTtl === "5m" ? "5m" : "1h", compactAtK: clampCompactAtK(s.compactAtK) };
}

/** Change some of them (each checked and clamped); returns all of them as stored. */
export function setContextSettings(patch: Partial<ContextSettings>): ContextSettings {
  const s = load();
  if (typeof patch.promptCache === "boolean") s.promptCache = patch.promptCache;
  if (patch.cacheTtl === "1h" || patch.cacheTtl === "5m") s.cacheTtl = patch.cacheTtl;
  if ("compactAtK" in patch) s.compactAtK = clampCompactAtK(patch.compactAtK);
  save();
  return getContextSettings();
}

/**
 * What an agent on this endpoint gets: prompt caching only where the endpoint speaks the Anthropic API (the
 * direct key), and the compaction threshold in tokens (the automatic one depends on whether caching applies).
 */
export function contextFor(anthropicEndpoint: boolean): { promptCache: { ttl: "1h" | "5m" } | false; compactAtTokens: number } {
  const c = getContextSettings();
  const cached = anthropicEndpoint && c.promptCache;
  return {
    promptCache: cached ? { ttl: c.cacheTtl } : false,
    compactAtTokens: (c.compactAtK ?? (cached ? AUTO_COMPACT_AT_K.cached : AUTO_COMPACT_AT_K.uncached)) * 1000,
  };
}

/**
 * Verification commands approved "for this workspace" (absolute path key), or
 * null when none were approved. Read on the first mutation of a chat so a
 * rebuilt agent never re-asks for a folder the user already allowed.
 */
export function getVerifyCommands(workspace: string): VerifyCommandIpc[] | null {
  const map = load().verifyCommandsByWorkspace ?? {};
  const v = map[workspace];
  return Array.isArray(v) && v.length ? v : null;
}

export function setVerifyCommands(workspace: string, commands: VerifyCommandIpc[]): void {
  const map = load().verifyCommandsByWorkspace ?? (load().verifyCommandsByWorkspace = {});
  if (commands.length) map[workspace] = commands;
  else delete map[workspace];
  save();
}

/** Id of the production open in the Production Assistant (null when none). */
export function getActiveProductionId(): string | null {
  return load().activeProductionId ?? null;
}

export function setActiveProductionId(id: string | null): void {
  load().activeProductionId = id;
  save();
}

/** Most recently used folders, most-recent first (deduped, capped). */
export function getRecentWorkspaces(): string[] {
  return load().recentWorkspaces ?? [];
}

/** Push a folder onto the recent list. Called whenever a folder is used. */
export function addRecentWorkspace(dir: string): void {
  const s = load();
  const rest = (s.recentWorkspaces ?? []).filter((p) => p !== dir);
  s.recentWorkspaces = [dir, ...rest].slice(0, MAX_RECENT_WORKSPACES);
  save();
}

/** Production folders MRU (last 10), most-recent first. */
export function getRecentProductions(): string[] {
  return load().recentProductions ?? [];
}

/** Push a production folder onto the production MRU list. */
export function addRecentProduction(dir: string): void {
  const s = load();
  const rest = (s.recentProductions ?? []).filter((p) => p !== dir);
  s.recentProductions = [dir, ...rest].slice(0, MAX_RECENT_PRODUCTIONS);
  save();
}

/** MCP server names whose tools attach only on user request. */
export function getMcpOnDemand(): string[] {
  return load().mcpOnDemand ?? [];
}

export function setMcpOnDemand(names: string[]): void {
  load().mcpOnDemand = names;
  save();
}

/** MCP server names Mograph Suite may use (on demand there too when marked so). */
export function getMcpMograph(): string[] {
  return load().mcpMograph ?? [];
}

export function setMcpMograph(names: string[]): void {
  load().mcpMograph = names;
  save();
}

/** MCP server names 3D Suite (beta) may use (always attached there, whatever "On demand" says). */
export function getMcpModel3d(): string[] {
  return load().mcpModel3d ?? [];
}

export function setMcpModel3d(names: string[]): void {
  load().mcpModel3d = names;
  save();
}

export function getModel3dMode(): "forma" | "tripo" {
  return load().model3dMode === "tripo" ? "tripo" : "forma";
}

export function setModel3dMode(mode: "forma" | "tripo"): void {
  load().model3dMode = mode === "tripo" ? "tripo" : "forma";
  save();
}

/** Which vendor serves image/video generation ("openart" default). */
export function getMediaProvider(): string {
  const v = load().mediaProvider;
  // Legacy `higgsfield` (MCP, removed) reads as its CLI successor.
  if (v === "higgsfield") return "higgsfield-cli";
  return v === "higgsfield-cli" || v === "openart-cli" ? v : "openart";
}

export function setMediaProvider(id: string): void {
  // Accept legacy `higgsfield` writes as the CLI successor.
  const norm = id === "higgsfield" ? "higgsfield-cli" : id;
  load().mediaProvider = norm === "higgsfield-cli" || norm === "openart-cli" ? norm : "openart";
  save();
}

/** Custom path to the `higgsfield` CLI binary, or null to resolve from PATH. */
export function getHiggsfieldCliBinary(): string | null {
  const v = load().higgsfieldCliBinary;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function setHiggsfieldCliBinary(p: string | null): void {
  load().higgsfieldCliBinary = typeof p === "string" && p.trim() ? p.trim() : null;
  save();
}

/** Custom path to the `openart` CLI binary, or null to resolve from PATH. */
export function getOpenArtCliBinary(): string | null {
  const v = load().openartCliBinary;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function setOpenArtCliBinary(p: string | null): void {
  load().openartCliBinary = typeof p === "string" && p.trim() ? p.trim() : null;
  save();
}

/** Dollar value of one Higgsfield credit (Expenses total), or null when unset. */
export function getHiggsfieldCreditUsd(): number | null {
  const v = load().higgsfieldCreditUsd;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Set (or clear, with null) the Higgsfield credit value. Returns normalized. */
export function setHiggsfieldCreditUsd(v: number | null): number | null {
  const next = typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  load().higgsfieldCreditUsd = next;
  save();
  return next;
}

/** UI accent color (hex string). */
export function getAccent(): string {
  return load().accent ?? DEFAULTS.accent;
}

export function setAccent(color: string): void {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return; // hex only — it's injected into CSS
  load().accent = color;
  save();
}

/** UI color theme. Unknown/absent values fall back to the dark default. */
export function getTheme(): UiTheme {
  const t = load().theme;
  return t === "light" || t === "graphite" ? t : "dark";
}

export function setTheme(theme: string): void {
  if (theme !== "dark" && theme !== "light" && theme !== "graphite") return; // allowlist — it's injected into the DOM
  load().theme = theme;
  save();
}

/** UI icon set. Unknown/absent values fall back to the colorful default. */
export function getIconSet(): UiIconSet {
  return load().iconSet === "minimal" ? "minimal" : "colorful";
}

export function setIconSet(iconSet: string): void {
  if (iconSet !== "colorful" && iconSet !== "minimal") return; // allowlist — it's injected into the DOM
  load().iconSet = iconSet;
  save();
}

export function getAudioEditor(): string | null {
  return load().audioEditor ?? null;
}

export function setAudioEditor(p: string | null): void {
  load().audioEditor = typeof p === "string" && p.trim() ? p.trim() : null;
  save();
}

export function getExternalEditor(): string | null {
  return load().externalEditor ?? null;
}

export function setExternalEditor(p: string | null): void {
  const next = typeof p === "string" && p.trim() ? p.trim() : null;
  load().externalEditor = next;
  save();
}

/** Media model ids hidden from the generation dropdowns (see hiddenMediaModels). */
export function getHiddenMediaModels(): string[] {
  return locked("hiddenMediaModels") ?? load().hiddenMediaModels ?? [];
}

export function setHiddenMediaModels(ids: string[]): void {
  if (locked("hiddenMediaModels")) return;
  load().hiddenMediaModels = cleanIdList(ids);
  save();
}

/** Chat/LLM model ids hidden from the LLM pickers (see hiddenLlmModels). */
export function getHiddenLlmModels(): string[] {
  return sanitizeHiddenLlmModels(load().hiddenLlmModels);
}

export function setHiddenLlmModels(ids: string[]): void {
  load().hiddenLlmModels = sanitizeHiddenLlmModels(ids);
  save();
}

/** Manual model kind assignments (see modelKindOverrides). */
export function getModelKindOverrides(): Record<string, "image" | "video"> {
  return locked("modelKindOverrides") ?? load().modelKindOverrides ?? {};
}

export function setModelKindOverrides(overrides: Record<string, unknown>): void {
  if (locked("modelKindOverrides")) return;
  load().modelKindOverrides = cleanKindOverrides(overrides);
  save();
}

/** The dropdowns' remembered last choices (see mediaDefaults). Aspect ratio
 *  is normalized to the shared 16:9 default so every surface seeds 16:9 even
 *  when the remembered choice is absent or empty. */
export function getMediaDefaults(): Record<string, MediaDefaultChoice> {
  const raw = load().mediaDefaults ?? {};
  const out: Record<string, MediaDefaultChoice> = {};
  for (const [ctx, choice] of Object.entries(raw)) {
    out[ctx] = { ...choice, aspectRatio: resolveAspectRatio(choice?.aspectRatio) };
  }
  return out;
}

const MEDIA_DEFAULT_CTXS = new Set(["image", "video", "edit", "reference", "character", "tween", "upscale"]);

/** Merge a patch into one dropdown context's remembered choice. Only the
 *  known contexts are accepted; unknown fields are dropped so a hand-edited
 *  settings.json can't smuggle junk into the renderer. */
export function setMediaDefault(ctx: string, patch: MediaDefaultChoice): void {
  if (!MEDIA_DEFAULT_CTXS.has(ctx) || typeof patch !== "object" || patch === null) return;
  const s = load();
  const cur = s.mediaDefaults?.[ctx] ?? {};
  const next: MediaDefaultChoice = { ...cur };
  if (typeof patch.model === "string") next.model = patch.model;
  if (typeof patch.resolution === "string") next.resolution = patch.resolution;
  if (typeof patch.durationSec === "number" && Number.isFinite(patch.durationSec)) next.durationSec = patch.durationSec;
  if (typeof patch.aspectRatio === "string") next.aspectRatio = patch.aspectRatio;
  s.mediaDefaults = { ...(s.mediaDefaults ?? {}), [ctx]: next };
  save();
}

/** Settings → Default Models: every default saved (media provider → row → model id). */
export function getDefaultMediaModels(): DefaultMediaModels {
  return cleanDefaultMediaModels(load().defaultMediaModels);
}

/** Set one row's default for a media provider. Null (or no usable id) takes it away. */
export function setDefaultMediaModel(provider: string, row: string, model: string | null): void {
  if (!isDefaultModelProvider(provider) || !isDefaultModelRow(row)) return;
  const s = load();
  const all = cleanDefaultMediaModels(s.defaultMediaModels);
  const { [row]: _old, ...rest } = all[provider] ?? {};
  const id = cleanDefaultModelId(model);
  all[provider] = id ? { ...rest, [row]: id } : rest;
  s.defaultMediaModels = cleanDefaultMediaModels(all);
  save();
}

/** The defaults that are still the value the team set (media provider → rows).
 *  Empty where the team's settings do not apply. */
export function getTeamDefaultMediaRows(): Partial<Record<MediaProviderId, DefaultModelRow[]>> {
  const out: Partial<Record<MediaProviderId, DefaultModelRow[]>> = {};
  const teamMedia = makesTeamSettings ? undefined : team?.defaults.mediaModels;
  if (!teamMedia) return out;
  const mine = getDefaultMediaModels();
  for (const provider of DEFAULT_MODEL_PROVIDERS) {
    const rows = DEFAULT_MODEL_ROWS.map((r) => r.id).filter((row) => {
      const theirs = teamMedia[provider]?.[row];
      return !!theirs && theirs === mine[provider]?.[row];
    });
    if (rows.length) out[provider] = rows;
  }
  return out;
}

/** The user's saved media model arrangement (see mediaModelOrder). */
export function getMediaModelOrder(): string[] {
  return locked("mediaModelOrder") ?? load().mediaModelOrder ?? [];
}
export function setMediaModelOrder(ids: string[]): void {
  if (locked("mediaModelOrder")) return;
  load().mediaModelOrder = cleanIdList(ids);
  save();
}

/** Per-parameter placement from the dev Model Customizer (see
 *  modelOptionExposure). Key: `<namespaced model id>::<flag>`. */
export function getModelOptionExposure(): Record<string, "core" | "advanced" | "hidden"> {
  return locked("modelOptionExposure") ?? load().modelOptionExposure ?? {};
}

/** Set (or clear, with null) one parameter's placement. */
export function setModelOptionExposure(key: string, placement: "core" | "advanced" | "hidden" | null): void {
  if (locked("modelOptionExposure")) return;
  const k = typeof key === "string" ? key.trim() : "";
  if (!k || k.length > 512 || k.includes("\0")) return;
  const map = { ...(load().modelOptionExposure ?? {}) };
  if (placement === null) delete map[k];
  else if (placement === "core" || placement === "advanced" || placement === "hidden") map[k] = placement;
  else return;
  load().modelOptionExposure = map;
  save();
}

/** Clear every parameter placement (dev customizer "Reset"). */
export function resetModelOptionExposure(): void {
  if (locked("modelOptionExposure")) return;
  load().modelOptionExposure = {};
  save();
}

/** Per-model surface assignments (see modelSurfaces). Legacy surface keys are
 *  migrated to the collapsed pool keys on read, so an old stored map keeps
 *  working without a destructive rewrite. */
export function getModelSurfaces(): Record<string, ModelSurface[]> {
  const raw = locked("modelSurfaces") ?? load().modelSurfaces ?? {};
  const out: Record<string, ModelSurface[]> = {};
  for (const [id, list] of Object.entries(raw)) {
    const surfaces = normalizeModelSurfaces(list);
    if (surfaces.length) out[id] = surfaces;
  }
  return out;
}

/** Replace the whole surface map (dev customizer writes it wholesale). */
export function setModelSurfaces(map: Record<string, unknown>): void {
  if (locked("modelSurfaces")) return;
  load().modelSurfaces = cleanSurfaceMap(map);
  save();
}

/** Clear every surface assignment (dev customizer "Reset"). */
export function resetModelSurfaces(): void {
  if (locked("modelSurfaces")) return;
  load().modelSurfaces = {};
  save();
}

/** Per-surface parameter defaults (see modelParamDefaults). */
export function getModelParamDefaults(): Record<string, ModelParamDefaultValue> {
  return locked("modelParamDefaults") ?? load().modelParamDefaults ?? {};
}

/** Set (or clear, with null/blank) one `<model>::<surface>::<flag>` default. */
export function setModelParamDefault(key: string, value: ModelParamDefaultValue | null): void {
  if (locked("modelParamDefaults")) return;
  const k = typeof key === "string" ? key.trim() : "";
  if (!k || k.length > 512 || k.includes("\0")) return;
  const map = { ...(load().modelParamDefaults ?? {}) };
  const clean = value === null ? null : cleanParamDefault(value);
  if (clean === null) delete map[k];
  else if (k in map || Object.keys(map).length < 5000) map[k] = clean;
  load().modelParamDefaults = map;
  save();
}

/** Clear every parameter default (dev customizer "Reset"). */
export function resetModelParamDefaults(): void {
  if (locked("modelParamDefaults")) return;
  load().modelParamDefaults = {};
  save();
}

/** The user's prompt-template overrides (settings → Prompts). Absent = built-in. */
export function getPromptTemplates(): Record<string, string> {
  const v = load().promptTemplates;
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

/** Replace the prompt-template overrides. Each value is trimmed; a blank value
 *  (or one equal to the built-in) is dropped so the built-in shows through. */
export function setPromptTemplates(overrides: Record<string, string>): void {
  const clean: Record<string, string> = {};
  if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      const k = typeof key === "string" ? key.trim() : "";
      if (!k || k.length > 64 || k.includes("\0")) continue;
      if (typeof value !== "string") continue;
      const v = value.trim();
      if (!v || v.length > 20000) continue;
      clean[k] = v;
    }
  }
  load().promptTemplates = clean;
  save();
}

/** The user's prompt-snippet library. Never stored = the seeded starter
 *  library (shared/prompt-snippets.ts); a stored array is used as-is. */
export function getPromptSnippets(): PromptSnippet[] {
  return resolvePromptSnippets(load().promptSnippets);
}

/** Replace the snippet library (sanitized main-side; empty = all deleted). */
export function setPromptSnippets(snippets: PromptSnippet[]): void {
  load().promptSnippets = sanitizePromptSnippets(snippets);
  save();
}

/** Append the no-music instruction to video prompts at submit time (default ON). */
export function getAppendNoMusicToVideoPrompts(): boolean {
  return load().appendNoMusicToVideoPrompts !== false;
}

export function setAppendNoMusicToVideoPrompts(on: boolean): void {
  load().appendNoMusicToVideoPrompts = on === true;
  save();
}

/** Dev Mode: verbose human-readable submission logging (see submission-log). */
export function getDevMode(): boolean {
  return load().devMode === true;
}

export function setDevMode(v: boolean): void {
  load().devMode = v === true;
  save();
}

/** Credit-free dry run: build + log the request, throw DryRunError before spend. */
export function getSubmissionDryRun(): boolean {
  return load().submissionDryRun === true;
}

export function setSubmissionDryRun(v: boolean): void {
  load().submissionDryRun = v === true;
  save();
}

/** Last saved main-window geometry, or null on first run. Validates shape
 *  so a hand-edited settings.json can't create an unsized window. */
export function getWindowState(): WindowState | null {
  const w = load().windowState;
  if (!w || typeof w !== "object") return null;
  const width = Math.floor(Number(w.width));
  const height = Math.floor(Number(w.height));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < 720 || height < 500 || width > 7680 || height > 4320) return null;
  const x = w.x === null || w.x === undefined ? null : Math.floor(Number(w.x));
  const y = w.y === null || w.y === undefined ? null : Math.floor(Number(w.y));
  return {
    x: x !== null && Number.isFinite(x) ? x : null,
    y: y !== null && Number.isFinite(y) ? y : null,
    width,
    height,
    isMaximized: w.isMaximized === true,
  };
}

export function setWindowState(state: WindowState): void {
  load().windowState = { ...state };
  save();
}