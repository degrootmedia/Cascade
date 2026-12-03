/**
 * Anthropic's published API rates — the ONE table every Anthropic price in
 * Cascade comes from (per-turn `cost_usd`, the model picker's cost labels).
 * Nothing else may hardcode a rate.
 *
 * Source: https://platform.claude.com/docs/en/about-claude/pricing
 * (model pricing table, verified 2026-12-03). USD per million tokens, standard
 * global routing. Not modelled, because Cascade never requests them: the Batch
 * API discount, fast mode, and the US-only data-residency multiplier.
 */

/** USD per million tokens. */
export interface ModelRates {
  input: number;
  output: number;
  /** Cache hits and refreshes. The multiple of `input` varies by model, so it
   *  is listed rather than derived. */
  cacheRead: number;
}

/** Cache writes are a fixed multiple of the base input price on every model. */
export const CACHE_WRITE_5M_MULTIPLIER = 1.25;
export const CACHE_WRITE_1H_MULTIPLIER = 2;

interface RateEntry extends ModelRates {
  /** Models priced by prompt length: a request whose whole prompt (input +
   *  cache reads + cache writes) is over `above` tokens pays `rates`. */
  longPrompt?: { above: number; rates: ModelRates };
}

const RATES: Record<string, RateEntry> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    longPrompt: { above: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};

/** Token counts for one response, as the Messages API reports them. */
export interface TokenCounts {
  /** Uncached input tokens. */
  input: number;
  output: number;
  cacheRead?: number;
  /** Tokens written to the 5-minute cache. */
  cacheWrite5m?: number;
  /** Tokens written to the 1-hour cache. */
  cacheWrite1h?: number;
}

function entryFor(model: string): RateEntry | null {
  // A dated snapshot id (claude-haiku-4-5-20251001) is priced as its model.
  return RATES[model] ?? RATES[model.replace(/-\d{8}$/, "")] ?? null;
}

/**
 * The rates a request on `model` pays, or null for a model that is not in the
 * table — an unknown model is never priced by guesswork. `promptTokens` (the
 * whole prompt: input + cache reads + cache writes) selects the long-prompt
 * tier on models that have one; omit it for the base (list) price.
 */
export function ratesFor(model: string, promptTokens = 0): ModelRates | null {
  const entry = entryFor(model);
  if (!entry) return null;
  const tier = entry.longPrompt && promptTokens > entry.longPrompt.above ? entry.longPrompt.rates : entry;
  return { input: tier.input, output: tier.output, cacheRead: tier.cacheRead };
}

/** Cost in USD of one response, or null when the model has no published rate here. */
export function costUsd(model: string, t: TokenCounts): number | null {
  const cacheRead = t.cacheRead ?? 0;
  const write5m = t.cacheWrite5m ?? 0;
  const write1h = t.cacheWrite1h ?? 0;
  const rates = ratesFor(model, t.input + cacheRead + write5m + write1h);
  if (!rates) return null;
  const perMillion =
    t.input * rates.input +
    t.output * rates.output +
    cacheRead * rates.cacheRead +
    write5m * rates.input * CACHE_WRITE_5M_MULTIPLIER +
    write1h * rates.input * CACHE_WRITE_1H_MULTIPLIER;
  // Round away binary-float noise (0.30000000000000004) without losing sub-cent precision.
  return Math.round((perMillion / 1_000_000) * 1e8) / 1e8;
}
