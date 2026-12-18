/**
 * LLM API providers selectable in Settings. The selected one drives chat,
 * titles, the model list, and the production pipeline's LLM calls. Most are
 * OpenAI-compatible endpoints; Anthropic is called directly on its Messages
 * API (`protocol`).
 *
 * This file is the one home for provider differences: everything a new
 * provider needs is data here (endpoint, protocol, default model, optional
 * balance endpoint, key guidance) — cost semantics are derived from each
 * model's own fields by detectCost, never from the provider id.
 */
/** How a provider's balance is denominated when displayed: account credits
 *  (gab) or US dollars (Cheaper Inference). */
export type BalanceUnit = "credits" | "usd";

/**
 * Balance endpoint semantics, when the provider exposes one: a GET under the
 * base URL whose JSON response carries the balance in `field`. Providers
 * without an entry never get a balance request (the UI hides the line).
 */
export interface BalanceSpec {
  /** Path appended to the provider base URL, e.g. "/credits". */
  path: string;
  /** Numeric field in the JSON response carrying the balance. */
  field: string;
  /** Denomination for display ("12 credits" vs "$12.00"). */
  unit: BalanceUnit;
  /** Operator hint appended to the failure log when the fetch is rejected
   *  (e.g. the key scope a balance read requires). */
  errorHint?: string;
}

export interface ApiProvider {
  id: string;
  label: string;
  baseUrl: string;
  /** Model used when the provider has no per-provider model saved yet. */
  defaultModel: string;
  /** Account balance endpoint, when the provider exposes one. */
  balance?: BalanceSpec;
  /**
   * Wire protocol the endpoint speaks. Omitted = OpenAI-compatible chat
   * completions. The core client derives the same fact from the base URL
   * (protocolForBaseUrl); a test keeps the two in agreement.
   */
  protocol?: "openai" | "anthropic";
  /** Short guidance shown under the key field in Settings: where a key for
   *  this provider comes from. */
  keyNote?: string;
  /** Test the key as soon as it is saved and show the result in Settings. */
  validateOnSave?: boolean;
}

/** In alphabetical order by label: Settings lists them in this order. */
export const API_PROVIDERS: ApiProvider[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    // The current Claude Sonnet release, checked against Anthropic's models
    // overview on 2026-12-03. This is only the offline fallback: once the key
    // has listed its models, the newest active Sonnet the Models API reports
    // is the default (settings.getModel), so a later Sonnet needs no edit here.
    defaultModel: "claude-sonnet-5-5",
    protocol: "anthropic",
    keyNote:
      "Any Anthropic Console API key works (platform.claude.com → API keys). Claude Max includes $100/mo of API credits, available Dec 2, 2026 — claim them by linking a Console organization in claude.ai → Settings → Billing, then use a key from that organization.",
    validateOnSave: true,
  },
  {
    id: "cheaperinference",
    label: "Cheaper Inference",
    baseUrl: "https://api.cheaperinference.com/v1",
    defaultModel: "",
    // Wallet balance; `available_usd` is what can be spent right now
    // (balance_usd minus in-flight reservations). Requires the account:read
    // key scope — an inference/usage-only key gets an HTTP 403.
    balance: { path: "/account/balance", field: "available_usd", unit: "usd", errorHint: "the API key needs the account:read scope" },
  },
  {
    id: "gab",
    label: "Gab.ai",
    baseUrl: "https://gab.ai/v1",
    defaultModel: "arya",
    balance: { path: "/credits", field: "total_available", unit: "credits" },
  },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: "" },
  // One key for many vendors' models (GPT, Gemini, Llama and others) over the
  // OpenAI-compatible protocol. Its model list carries prices and tool support
  // in its own field names; normalizeModelList reads them.
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "" },
];

export function getProvider(id: string): ApiProvider | undefined {
  return API_PROVIDERS.find((p) => p.id === id);
}

/**
 * A pasted key as it should be stored: without the whitespace and invisible
 * characters a copy can pick up (a line break, a no-break or zero-width space,
 * a byte-order mark). No provider's key contains any of them, and one left in
 * makes the key impossible to send.
 */
export function cleanApiKey(raw: string): string {
  return raw.replace(/[\s\p{Cc}\p{Cf}]/gu, "");
}

/** Key prefixes that are public vendor markers, not part of the secret.
 *  Longest first. Anything not listed here is treated as secret. */
const PUBLIC_KEY_PREFIXES = ["sk-ant-", "sk-proj-", "sk-"];

/**
 * How a saved API key is shown: never the key. A known public vendor prefix
 * ("sk-ant-") and the last four characters tell two keys apart, which is the
 * same hint the provider's own console shows; everything between is dots. A
 * key too short for that to be safe shows nothing but dots.
 */
export function maskApiKey(key: string): string {
  const k = key.trim();
  const dots = "•".repeat(8);
  if (k.length < 20) return dots;
  const prefix = PUBLIC_KEY_PREFIXES.find((p) => k.startsWith(p)) ?? "";
  return `${prefix}${dots}${k.slice(-4)}`;
}

/** Raw /models entry as returned by an OpenAI-compatible endpoint. */
export interface RawModel {
  id: string;
  /** gab.ai-style capability object (capabilities.text / function_calling / ...). */
  capabilities?: Record<string, boolean> | null;
  /** gab.ai credit cost. */
  credit_cost?: { base_cost?: number } | null;
  /** Cheaper Inference-style top-level flags. */
  model_type?: string;
  type?: string;
  supports_vision?: boolean;
  vision?: boolean;
  supports_reasoning?: boolean;
  reasoning?: boolean;
  supports_streaming?: boolean;
  streaming?: boolean;
  /** Cheaper Inference per-million pricing (strings like "0.700000"). */
  pricing?: {
    currency?: string;
    input_per_million?: string;
    output_per_million?: string;
    /** OpenRouter: USD per single token, as strings ("0.000003"). */
    prompt?: string;
    completion?: string;
  } | null;
  /** OpenRouter: what the model accepts, e.g. ["text", "image"]. */
  architecture?: { input_modalities?: string[] } | null;
  /** OpenRouter: request parameters the model supports ("tools", "reasoning", ...). */
  supported_parameters?: string[] | null;
}

/**
 * OpenRouter's own field names (`supported_parameters`, `architecture`,
 * `pricing.prompt` / `.completion`) are read only for OpenRouter. From any
 * other provider they are ignored, so that provider's model list is treated
 * exactly as it was before OpenRouter was added.
 */
function forProvider(m: RawModel, providerId?: string): RawModel {
  if (providerId === "openrouter" || !m) return m;
  const { architecture: _architecture, supported_parameters: _supported, ...rest } = m;
  if (!rest.pricing) return rest;
  const { prompt: _prompt, completion: _completion, ...pricing } = rest.pricing;
  return { ...rest, pricing };
}

/** USD per million tokens from a model's own price fields, when it has them. */
export function tokenRates(raw: RawModel, providerId?: string): { input: number | null; output: number } | null {
  const m = forProvider(raw, providerId);
  const num = (s: string | undefined, scale: number): number | null => {
    const v = parseFloat(s ?? "");
    return Number.isFinite(v) && v >= 0 ? v * scale : null;
  };
  const out = num(m.pricing?.output_per_million, 1) ?? num(m.pricing?.completion, 1e6);
  if (out === null) return null;
  return { input: num(m.pricing?.input_per_million, 1) ?? num(m.pricing?.prompt, 1e6), output: out };
}

/**
 * Pull the model list out of a /models response. OpenAI-compatible endpoints
 * wrap it as { data: [...] }; Cheaper Inference returns { models: [...] };
 * some return a bare array. Returns [] when the shape is unrecognized.
 */
export function extractModelList(json: unknown): RawModel[] {
  if (Array.isArray(json)) return json as RawModel[];
  const obj = json as Record<string, unknown>;
  const data = obj?.data ?? obj?.models;
  return Array.isArray(data) ? (data as RawModel[]) : [];
}

/** The fields of the core's AnthropicModel this file reads — structural, so
 *  shared code (bundled into the renderer too) does not import the core. */
export interface AnthropicModelEntry {
  id: string;
  lifecycle: "active" | "deprecated" | "retired";
  vision: boolean;
  thinking: boolean;
  /** USD per million tokens from the core rates table; null when unlisted. */
  rates: { input: number; output: number } | null;
}

/**
 * Anthropic's Models API entries in the RawModel shape, so the one
 * normalizeModelList / detectCost path prices and ranks them like any other
 * per-token provider. Retired models are left out (requests to them fail).
 */
export function rawModelsFromAnthropic(models: AnthropicModelEntry[]): RawModel[] {
  return models
    .filter((m) => m.lifecycle !== "retired")
    .map((m) => ({
      id: m.id,
      supports_vision: m.vision,
      supports_reasoning: m.thinking,
      pricing: m.rates ? { currency: "USD", input_per_million: String(m.rates.input), output_per_million: String(m.rates.output) } : null,
    }));
}

/** A model is usable by the agent (chat + tool calling) unless a flag
 *  explicitly rules it out. gab.ai advertises capabilities.text /
 *  function_calling / streaming; other providers (e.g. Cheaper Inference)
 *  use different capability keys (vision / video / reasoning / streaming)
 *  and must not be silently dropped. */
function isUsableChatModel(m: RawModel): boolean {
  const caps = m.capabilities;
  // gab.ai-shaped capabilities carry a `text` key — require text + function
  // calling + streaming (the agent needs all three).
  if (caps && "text" in caps) {
    return !!caps.text && !!caps.function_calling && !!caps.streaming;
  }
  // Unknown schema — only exclude on explicit negative signals.
  if (caps?.text === false || caps?.function_calling === false || caps?.streaming === false) return false;
  const type = m.model_type ?? m.type;
  if (type && !["text", "chat", "language", "code"].includes(type)) return false;
  if (m.supports_streaming === false || m.streaming === false) return false;
  // OpenRouter lists what each model supports: the agent needs tool calling.
  if (Array.isArray(m.supported_parameters) && !m.supported_parameters.includes("tools")) return false;
  return true;
}

function formatUsd(x: number): string {
  return `$${x.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * How a provider bills a model, detected from the raw model entry's own
 * fields — adding a provider never means touching this function unless it
 * invents a brand-new billing shape.
 */
export type CostKind =
  | "per-message" // flat rate per request (gab's credit_cost)
  | "per-token" // USD per million tokens (usage-dependent, not per request)
  | "unknown"; // no recognizable pricing fields

/** Relative cost rank across the provider's model list, computed after
 *  normalization. Drives the "cheapest → priciest" indication for providers
 *  that don't bill a flat per-message rate. */
export type CostTier = "cheapest" | "mid" | "priciest" | null;

interface DetectedCost {
  kind: CostKind;
  /** Numeric sort key (cheapest-first); MAX_SAFE_INTEGER when unknown. */
  baseCost: number;
  costLabel: string;
  costTitle: string;
}

/** Derive cost semantics + display strings from a model's cost fields.
 *  Per-message credits (credit_cost.base_cost) show exact badges; per-token
 *  USD (pricing.*_per_million) can't price a message exactly, so the UI shows
 *  relative tiers with the exact rates in the tooltip. */
function detectCost(m: RawModel): DetectedCost {
  // Flat per-message credits.
  if (m.credit_cost && typeof m.credit_cost.base_cost === "number") {
    const c = m.credit_cost.base_cost;
    return { kind: "per-message", baseCost: c, costLabel: String(c), costTitle: `${c} credits per message` };
  }
  // Per-token USD per million.
  const rates = tokenRates(m, "openrouter"); // `m` has already been through forProvider
  if (rates) {
    const out = rates.output;
    const inUsd = rates.input !== null ? formatUsd(rates.input) : "?";
    return {
      kind: "per-token",
      baseCost: out,
      costLabel: `${formatUsd(out)}/1M`,
      costTitle: `in ${inUsd} / out ${formatUsd(out)} per 1M tokens`,
    };
  }
  // gab.ai: an absent credit cost means the cheapest tier (e.g. arya).
  if (m.capabilities && "text" in m.capabilities) {
    return { kind: "per-message", baseCost: 1, costLabel: "1", costTitle: "1 credit per message" };
  }
  return { kind: "unknown", baseCost: Number.MAX_SAFE_INTEGER, costLabel: "—", costTitle: "Price unavailable" };
}

/** Rank a normalized model list by known cost: bottom third cheapest, top
 *  third priciest, middle mid. Unpriced models keep a null tier (they can't
 *  be ranked), and a list without at least two distinct costs gets no tiers. */
function assignCostTiers(list: Array<{ costKind: CostKind; baseCost: number; costTier: CostTier }>): void {
  const priced = list.filter((m) => m.costKind !== "unknown");
  const distinct = new Set(priced.map((m) => m.baseCost));
  if (distinct.size < 2) return;
  const sorted = [...priced].sort((a, b) => a.baseCost - b.baseCost);
  const cut = Math.max(1, Math.round(sorted.length / 3));
  sorted.forEach((m, i) => {
    m.costTier = i < cut ? "cheapest" : i >= sorted.length - cut ? "priciest" : "mid";
  });
}

/**
 * Normalize a /models response into ModelInfo. Gab advertises text /
 * function_calling / streaming capabilities; OpenAI-compatible providers
 * (e.g. Cheaper Inference) usually don't send a capabilities object at all —
 * treat those as fully capable rather than silently filtering them all out.
 */
export function normalizeModelList(data: RawModel[], providerId?: string): Array<{
  id: string;
  thinking: boolean;
  vision: boolean;
  baseCost: number;
  costLabel: string;
  costTitle: string;
  costKind: CostKind;
  costTier: CostTier;
}> {
  const out = (data ?? []).map((m) => forProvider(m, providerId)).filter(isUsableChatModel).map((m) => {
    const cost = detectCost(m);
    return {
      id: m.id,
      thinking: !!m.capabilities?.thinking || !!m.capabilities?.reasoning || !!m.supports_reasoning || !!m.reasoning || !!m.supported_parameters?.includes("reasoning"),
      vision: !!m.capabilities?.image_input || !!m.capabilities?.vision || !!m.supports_vision || !!m.vision || !!m.architecture?.input_modalities?.includes("image"),
      baseCost: cost.baseCost,
      costLabel: cost.costLabel,
      costTitle: cost.costTitle,
      costKind: cost.kind,
      costTier: null as CostTier,
    };
  });
  assignCostTiers(out);
  return out;
}