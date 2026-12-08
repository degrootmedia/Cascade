/**
 * A loop's meter: time, tokens, money (reported or estimated), tool calls and paid jobs, added to the loop's own usage
 * (saved with the loop, so nothing resets it). The moment a cap is reached it calls `onCap` once, which aborts the
 * running step; after each model call it also stops the loop before a next call of the same size would go past a cap.
 */
import { addUsage, emptyTally, estimateUsd, type ListRates, type UsageReport } from "../../shared/usage.js";
import { nextCallWouldExceed, overBudget } from "../../shared/refine/limits.js";
import type { RefineLimits, RefineUsage, StopReason } from "../../shared/refine/types.js";

export type CapReason = Extract<StopReason, "time" | "money" | "tokens" | "tool-calls">;

export interface LoopMeter {
  /** Count time from now (the loop runs). */
  start(): void;
  /** Stop counting time (the loop waits for the user, or ended). */
  pause(): void;
  /** One model call (builder or judge). */
  modelCall(u: UsageReport, model: string): void;
  toolCall(): void;
  paidJob(): void;
  /** The cap reached, or null. */
  over(): CapReason | null;
  /** Whether a model call of about this size still fits (the judge asks before it runs). */
  fits(next: { tokens: number; usd: number }): CapReason | null;
  dispose(): void;
}

export interface MeterDeps {
  limits: RefineLimits;
  /** The loop's own usage: changed in place, saved with the loop by the controller. */
  usage: RefineUsage;
  rates(model: string): ListRates | null;
  /** A cap was reached (`projected`: the next call would go past it). Called once. */
  onCap(reason: CapReason, projected: boolean): void;
  /**
   * Something changed. `counted`: a call (model, tool, paid job) was counted, which the controller saves at once, so a
   * crash cannot lose it; otherwise only time went by, which it saves at most every few seconds.
   */
  changed?(counted: boolean): void;
  now?(): number;
  tickMs?: number;
}

const tokensOf = (u: UsageReport): number => (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0);

export function createLoopMeter(deps: MeterDeps): LoopMeter {
  const now = deps.now ?? Date.now;
  const u = deps.usage;
  let since: number | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let capped = false;
  /** The last model call's size: a next one like it must fit. */
  let last: { tokens: number; usd: number } | null = null;

  const cap = (reason: CapReason | null, projected = false): void => {
    if (!reason || capped) return;
    capped = true;
    deps.onCap(reason, projected);
  };
  const tick = (): void => {
    if (since === null) return;
    const t = now();
    u.activeMs += Math.max(0, t - since);
    since = t;
    cap(overBudget(deps.limits, u));
  };

  return {
    start() {
      if (since !== null) return;
      since = now();
      timer = setInterval(() => {
        tick();
        deps.changed?.(false);
      }, deps.tickMs ?? 1000);
    },
    pause() {
      tick();
      since = null;
      if (timer) clearInterval(timer);
      timer = null;
    },
    modelCall(report, model) {
      const tokens = tokensOf(report);
      u.modelCalls += 1;
      u.tokens += tokens;
      u.credits += report.credits_used ?? 0;
      // Exact: what the provider says it charged (OpenRouter's `cost`). Estimated: core's `cost_usd` (Anthropic's
      // published table applied to the call's tokens) or list prices.
      const charged = typeof report.cost === "number" && Number.isFinite(report.cost) ? report.cost : null;
      const priced = charged === null && typeof report.cost_usd === "number" && Number.isFinite(report.cost_usd) ? report.cost_usd : null;
      let usd = 0;
      if (charged !== null) {
        usd = charged;
        u.usdExact += charged;
      } else if (priced !== null) {
        usd = priced;
        u.usdEstimated += priced;
      } else {
        const t = emptyTally();
        addUsage(t, report);
        const est = estimateUsd(t, deps.rates(model));
        if (est === null) u.unpricedCalls += 1;
        else {
          usd = est;
          u.usdEstimated += est;
        }
      }
      last = { tokens, usd };
      tick();
      deps.changed?.(true);
      cap(overBudget(deps.limits, u));
      if (last) cap(nextCallWouldExceed(deps.limits, u, last), true);
    },
    toolCall() {
      u.toolCalls += 1;
      deps.changed?.(true);
      cap(overBudget(deps.limits, u));
    },
    paidJob() {
      u.paidJobs += 1;
      deps.changed?.(true);
    },
    over() {
      tick();
      return overBudget(deps.limits, u);
    },
    fits(next) {
      tick();
      return overBudget(deps.limits, u) ?? nextCallWouldExceed(deps.limits, u, next);
    },
    dispose() {
      this.pause();
    },
  };
}
