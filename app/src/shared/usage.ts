/**
 * Token use and cost of model calls, added up one way everywhere: Chat's readout and Mograph's cost line.
 *
 * Each call's figures are the provider's own, as it reported them:
 *  - Anthropic: tokens sent fresh, read from the prompt cache and written to it (`prompt_tokens` is all three
 *    together), and `cost_usd` from Cascade's table of Anthropic's prices;
 *  - OpenAI-compatible providers: `prompt_tokens` with any cached part in `prompt_tokens_details.cached_tokens`,
 *    and OpenRouter's own charge as `cost`, in US dollars;
 *  - Gab: `credits_used`.
 */

/** One call's usage as a provider reports it (the fields Cascade reads). */
export interface UsageReport {
  prompt_tokens?: number;
  completion_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cost_usd?: number;
  credits_used?: number;
  /** OpenRouter: what the call was charged, in US dollars. */
  cost?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown };
}

export interface UsageTally {
  calls: number;
  /** Input tokens sent fresh: neither read from the prompt cache nor written to it. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  costUsd: number;
  /** Whether any call reported a cost (or was priced from Cascade's price table). */
  hasCost: boolean;
  credits: number;
}

export const emptyTally = (): UsageTally => ({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0, hasCost: false, credits: 0 });

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** The price a call reported, in US dollars, or null. */
export function reportedCost(u: UsageReport): number | null {
  return typeof u.cost_usd === "number" ? u.cost_usd : typeof u.cost === "number" ? u.cost : null;
}

/** Add one call's usage to `tally` (changed in place). */
export function addUsage(tally: UsageTally, u: UsageReport): void {
  const read = count(u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens);
  const write = count(u.cache_creation_input_tokens);
  tally.calls += 1;
  tally.input += Math.max(0, count(u.prompt_tokens) - read - write);
  tally.cacheRead += read;
  tally.cacheWrite += write;
  tally.output += count(u.completion_tokens);
  tally.credits += count(u.credits_used);
  const cost = reportedCost(u);
  if (cost !== null) {
    tally.costUsd += cost;
    tally.hasCost = true;
  }
}

/** Two tallies added together, as a new one. */
export function sumTallies(a: UsageTally, b: UsageTally): UsageTally {
  return {
    calls: a.calls + b.calls,
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
    costUsd: a.costUsd + b.costUsd,
    hasCost: a.hasCost || b.hasCost,
    credits: a.credits + b.credits,
  };
}

/** Every input token, however it was billed: what `prompt_tokens` adds up to. */
export const promptTokens = (t: UsageTally): number => t.input + t.cacheRead + t.cacheWrite;

/** US dollars as the readouts show them: four decimals under a cent. */
export const formatUsd = (usd: number): string => `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;

/** A token count, short: 8,412 / 48.2k / 1.21M. */
export function formatTokens(n: number): string {
  if (n < 10_000) return n.toLocaleString("en-US");
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/0$/, "").replace(/\.0$/, "")}M`;
}

/** What the calls cost, as words: the reported price, an estimate from list prices, credits, or why there is none. */
export function moneyText(t: UsageTally, estimateUsd?: number | null): string {
  if (t.hasCost) return formatUsd(t.costUsd);
  if (typeof estimateUsd === "number") return `about ${formatUsd(estimateUsd)} (estimate)`;
  if (t.credits > 0) return `${t.credits.toLocaleString("en-US")} credit${t.credits === 1 ? "" : "s"}`;
  return "price not reported";
}

/** Input tokens and where they came from: "48,210 in (45,120 from cache, 2,310 written to cache)". */
export function inputText(t: UsageTally, short = false): string {
  const n = short ? formatTokens : (v: number) => v.toLocaleString("en-US");
  const parts = [t.cacheRead ? `${n(t.cacheRead)} from cache` : "", t.cacheWrite ? `${n(t.cacheWrite)} written to cache` : ""].filter(Boolean);
  return `${n(promptTokens(t))} in${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

/** A model's list prices, US dollars per million tokens (input unknown: null). */
export interface ListRates {
  input: number | null;
  output: number;
}

/** What the calls would cost at list prices, when none of them reported a price and the prices are known. */
export function estimateUsd(t: UsageTally, rates: ListRates | null | undefined): number | null {
  if (t.hasCost || !rates || rates.input === null) return null;
  return (promptTokens(t) * rates.input + t.output * rates.output) / 1e6;
}

/** What a model call was for. */
export type CallPurpose = "agent" | "compaction" | "title";

/** One model call as the provider reported it. */
export interface CallUsage {
  purpose: CallPurpose;
  model: string;
  usage: UsageReport;
}

/** All of a chat's model calls so far: the agent's, compaction's and the title's. */
export interface ChatUsageTotal {
  total: UsageTally;
  /** List-price estimates of calls that reported no price, added up. */
  estimateUsd: number;
  /** When counting began, for a chat older than the readout; null when it has counted from the start. */
  since: string | null;
}

export const tallyOf = (calls: CallUsage[]): UsageTally => {
  const t = emptyTally();
  for (const c of calls) addUsage(t, c.usage);
  return t;
};

const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** The line under a reply: "This reply: 48,210 in (45,120 from cache) · 512 out · $0.0123 · 4 calls". */
export function replyLine(t: UsageTally, estimate: number | null): string {
  return `This reply: ${inputText(t)} · ${t.output.toLocaleString("en-US")} out · ${moneyText(t, estimate)} · ${plural(t.calls, "call")}`;
}

/** The chat's total, short: "This chat: $0.42 · 1.21M in (1.13M from cache) · 18.2k out". */
export function chatLine(c: ChatUsageTotal): string {
  const since = c.since ? ` (since ${new Date(c.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })})` : "";
  return `This chat${since}: ${moneyText(c.total, c.estimateUsd || null)} · ${inputText(c.total, true)} · ${formatTokens(c.total.output)} out`;
}

const PURPOSE: Record<CallPurpose, string> = { agent: "step", compaction: "compaction notes", title: "chat title" };

/** One call's figures as the provider reported them, for "Show details". */
export function callDetail(c: CallUsage, i: number): string {
  const u = c.usage;
  const read = count(u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens);
  const write = count(u.cache_creation_input_tokens);
  const fresh = Math.max(0, count(u.prompt_tokens) - read - write);
  const cost = reportedCost(u);
  const fields = [
    `input ${fresh.toLocaleString("en-US")}`,
    read ? `cache read ${read.toLocaleString("en-US")}` : "",
    write ? `cache write ${write.toLocaleString("en-US")}` : "",
    `output ${count(u.completion_tokens).toLocaleString("en-US")}`,
    cost !== null ? formatUsd(cost) : u.credits_used ? plural(count(u.credits_used), "credit") : "",
  ].filter(Boolean);
  return `${i + 1}. ${PURPOSE[c.purpose]}, ${c.model}: ${fields.join(" · ")}`;
}
