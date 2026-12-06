/**
 * Chat's cost readout: the model calls made for each chat's current reply (the agent's steps and compaction's
 * notes), and the chat's running total, which also counts the call that names the chat. Each call is kept as
 * the provider reported it, so the readout can show the API's own figures next to the sums.
 */
import { addUsage, emptyTally, estimateUsd, sumTallies, tallyOf, type CallPurpose, type CallUsage, type ChatUsageTotal, type ListRates, type UsageReport } from "../shared/usage.js";

/** The calls of each chat's reply in progress. */
export class ReplyCalls {
  private calls = new Map<string, CallUsage[]>();

  add(chatId: string, purpose: CallPurpose, model: string, usage: UsageReport): void {
    const list = this.calls.get(chatId) ?? [];
    list.push({ purpose, model, usage });
    this.calls.set(chatId, list);
  }

  /** The reply ended: its calls, taken off the list (empty when it made none). */
  take(chatId: string): CallUsage[] {
    const list = this.calls.get(chatId) ?? [];
    this.calls.delete(chatId);
    return list;
  }
}

/** List-price estimate of the calls that reported no price (each at its own model's prices), or null. */
export function estimateCalls(calls: CallUsage[], rates: (model: string) => ListRates | null | undefined): number | null {
  let sum = 0;
  let any = false;
  for (const c of calls) {
    const t = emptyTally();
    addUsage(t, c.usage);
    const e = estimateUsd(t, rates(c.model));
    if (e !== null) {
      sum += e;
      any = true;
    }
  }
  return any ? sum : null;
}

/**
 * The chat's total with `calls` added. A new chat starts with a total of zero; one without a total is older than
 * the readout, so its total says since when it counts and does not read as the whole chat's.
 */
export function addToChat(prev: ChatUsageTotal | undefined, calls: CallUsage[], estimate: number | null, now = new Date()): ChatUsageTotal {
  const base: ChatUsageTotal = prev ?? { total: emptyTally(), estimateUsd: 0, since: now.toISOString() };
  return { total: sumTallies(base.total, tallyOf(calls)), estimateUsd: base.estimateUsd + (estimate ?? 0), since: base.since };
}
