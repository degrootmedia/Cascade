/**
 * A refinement loop's limits: the defaults, cleaning what the user typed, and whether a cap has been reached. Pure: the
 * controller's meter (main/refine/meter.ts) feeds it the usage and acts on the answer.
 */
import type { RefineBackendKind, RefineLimits, RefineUsage, StopReason } from "./types.js";

/** The defaults a new loop starts with (tasks/todo.md, 2026-12-07). Each is editable before Start. */
export const DEFAULT_LIMITS: Readonly<RefineLimits> = Object.freeze({
  maxPasses: 3,
  maxMinutes: 20,
  maxUsd: 2,
  maxTokens: 1_500_000,
  maxToolCalls: 150,
  maxPaidJobs: 0,
  targetScore: 8.5,
  minImprovement: 0.5,
  maxAttemptsPerUnit: 3,
  maxSameFailures: 2,
  approval: "auto",
  onWorse: "stop",
  allowDestructive: false,
});

/** The range each number may take: a typo cannot make a loop that never ends or one that cannot start. */
export const LIMIT_RANGES: Readonly<Record<Exclude<keyof RefineLimits, "approval" | "onWorse" | "allowDestructive">, { min: number; max: number; step: number }>> = Object.freeze({
  maxPasses: { min: 1, max: 10, step: 1 },
  maxMinutes: { min: 1, max: 240, step: 1 },
  maxUsd: { min: 0.05, max: 100, step: 0.05 },
  maxTokens: { min: 20_000, max: 20_000_000, step: 10_000 },
  maxToolCalls: { min: 5, max: 2000, step: 1 },
  maxPaidJobs: { min: 0, max: 50, step: 1 },
  targetScore: { min: 0, max: 10, step: 0.1 },
  minImprovement: { min: 0.05, max: 5, step: 0.05 },
  maxAttemptsPerUnit: { min: 1, max: 5, step: 1 },
  maxSameFailures: { min: 1, max: 5, step: 1 },
});

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Limits from anything (the page's form, a saved loop): every number in range, every choice one of its values. */
export function normalizeLimits(raw: unknown): RefineLimits {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_LIMITS } as RefineLimits;
  for (const [key, range] of Object.entries(LIMIT_RANGES) as Array<[keyof typeof LIMIT_RANGES, { min: number; max: number; step: number }]>) {
    const v = r[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const stepped = range.step >= 1 ? Math.round(v) : Math.round(v / range.step) * range.step;
    out[key] = clamp(Number(stepped.toFixed(4)), range.min, range.max);
  }
  if (r.approval === "auto" || r.approval === "each") out.approval = r.approval;
  if (r.onWorse === "stop" || r.onWorse === "continue") out.onWorse = r.onWorse;
  if (typeof r.allowDestructive === "boolean") out.allowDestructive = r.allowDestructive;
  return out;
}

export const emptyUsage = (): RefineUsage => ({ passes: 0, activeMs: 0, tokens: 0, usdExact: 0, usdEstimated: 0, unpricedCalls: 0, credits: 0, modelCalls: 0, toolCalls: 0, paidJobs: 0 });

/** Money spent, as far as it is known: reported plus estimated. */
export const spentUsd = (u: RefineUsage): number => u.usdExact + u.usdEstimated;

/** How the money figure was arrived at: what the panel says beside it. */
export function moneyKind(u: RefineUsage): "exact" | "estimated" | "mixed" | "unknown" | "none" {
  if (u.modelCalls === 0) return "none";
  const priced = u.modelCalls - u.unpricedCalls;
  if (priced <= 0) return "unknown";
  if (u.unpricedCalls > 0) return "mixed";
  if (u.usdEstimated > 0 && u.usdExact > 0) return "mixed";
  return u.usdEstimated > 0 ? "estimated" : "exact";
}

/**
 * The first cap reached, or null. Checked before every pass and every model call, and after every usage event. Paid
 * jobs are not here: a paid job past its allowance is refused by the tool gate (or asked on a card), it does not end
 * the loop.
 */
export function overBudget(limits: RefineLimits, used: RefineUsage): Extract<StopReason, "time" | "money" | "tokens" | "tool-calls"> | null {
  if (used.activeMs >= limits.maxMinutes * 60_000) return "time";
  if (spentUsd(used) >= limits.maxUsd) return "money";
  if (used.tokens >= limits.maxTokens) return "tokens";
  if (used.toolCalls >= limits.maxToolCalls) return "tool-calls";
  return null;
}

/**
 * Whether the next model call would go past a cap, judged from the last call (its tokens and its price): the loop
 * stops before a call it cannot afford instead of after it. `next`: the expected tokens and money of that call.
 */
export function nextCallWouldExceed(limits: RefineLimits, used: RefineUsage, next: { tokens: number; usd: number }): "money" | "tokens" | null {
  if (spentUsd(used) + next.usd > limits.maxUsd) return "money";
  if (used.tokens + next.tokens > limits.maxTokens) return "tokens";
  return null;
}

/** Whether another tool call is allowed now (the cap counts every call, the loop's own included). */
export const toolCallAllowed = (limits: RefineLimits, used: RefineUsage): boolean => used.toolCalls < limits.maxToolCalls;

/** Whether one more paid job fits in what the user allowed. */
export const paidJobAllowed = (limits: RefineLimits, used: RefineUsage): boolean => used.paidJobs < limits.maxPaidJobs;

/** Rough model use of one pass of each backend, measured on the suites' own requests (tokens in, out, judge calls). */
const PASS_TOKENS: Readonly<Record<RefineBackendKind, { input: number; output: number }>> = {
  forma: { input: 45_000, output: 4_000 },
  blender: { input: 90_000, output: 7_000 },
  mograph: { input: 140_000, output: 10_000 },
};
/** One judge call: the pictures of two candidates, the brief and the rubric, and its JSON answer. */
const JUDGE_TOKENS = { input: 14_000, output: 1_800 };
/** One goal picture in one model call (a picture up to about 1.15 megapixels). */
export const GOAL_PICTURE_TOKENS = 1_600;
/**
 * The reviser's model calls in one pass, about: a goal picture is in its request, so every call of the pass reads it
 * again (prompt caching makes them cheaper, not fewer).
 */
const REVISER_CALLS = 8;

export interface LoopEstimate {
  /** Tokens of the whole loop at its limit (every pass, plus the judge of the starting point and of each pass). */
  tokens: number;
  /** Money at those tokens, or null when the model has no known price. */
  usd: number | null;
  /** The cap that will bind first if every pass runs: what the user reads under the estimate. */
  binding: "passes" | "money" | "tokens";
}

/**
 * What the loop will cost if every pass runs, before it starts. `rates`: the model's list prices in US dollars per
 * million tokens (null: unknown). `goalPictures`: read by every reviser call and every judge call. An estimate only:
 * the panel says so, and the caps are what bind.
 */
export function estimateLoop(backend: RefineBackendKind, limits: RefineLimits, rates: { input: number | null; output: number } | null, goalPictures = 0): LoopEstimate {
  const per = PASS_TOKENS[backend];
  const judges = limits.maxPasses + 1;
  const goal = GOAL_PICTURE_TOKENS * Math.max(0, goalPictures) * (REVISER_CALLS * limits.maxPasses + judges);
  const input = per.input * limits.maxPasses + JUDGE_TOKENS.input * judges + goal;
  const output = per.output * limits.maxPasses + JUDGE_TOKENS.output * judges;
  const tokens = input + output;
  const usd = rates && rates.input !== null ? Math.round(((input * rates.input + output * rates.output) / 1e6) * 100) / 100 : null;
  const binding = usd !== null && usd > limits.maxUsd ? "money" : tokens > limits.maxTokens ? "tokens" : "passes";
  return { tokens, usd, binding };
}
