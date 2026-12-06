/**
 * Chat's cost readout: the line under each reply and the chat's total are the sums of what the provider
 * reported for each call, and "Show details" shows each call's own figures.
 */
import { describe, expect, it } from "vitest";
import { ReplyCalls, addToChat, estimateCalls } from "../src/main/chat-usage.js";
import { applyEvent } from "../src/shared/chat-events.js";
import { callDetail, chatLine, emptyTally, promptTokens, replyLine, tallyOf, type CallUsage } from "../src/shared/usage.js";

/** A reply as Anthropic reports it: two steps (the second reading the first from the cache) and compaction's notes. */
const reply: CallUsage[] = [
  { purpose: "compaction", model: "claude-haiku-5-5", usage: { prompt_tokens: 9_000, completion_tokens: 600, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cost_usd: 0.0012 } },
  { purpose: "agent", model: "claude-sonnet-5-5", usage: { prompt_tokens: 24_000, completion_tokens: 300, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 3_800, cost_usd: 0.0222 } },
  { purpose: "agent", model: "claude-sonnet-5-5", usage: { prompt_tokens: 24_500, completion_tokens: 212, cache_read_input_tokens: 23_800, cache_creation_input_tokens: 600, cost_usd: 0.0062 } },
];

describe("the line under a reply", () => {
  it("adds up the reply's calls as the provider reported them", () => {
    const t = tallyOf(reply);
    expect(promptTokens(t)).toBe(9_000 + 24_000 + 24_500);
    expect(t.cacheRead).toBe(43_800);
    expect(t.cacheWrite).toBe(4_400);
    expect(t.output).toBe(1_112);
    expect(replyLine(t, null)).toBe("This reply: 57,500 in (43,800 from cache, 4,400 written to cache) · 1,112 out · $0.03 · 3 calls");
  });

  it("shows each call's own figures behind Show details", () => {
    expect(reply.map(callDetail)).toEqual([
      "1. compaction notes, claude-haiku-5-5: input 9,000 · output 600 · $0.0012",
      "2. step, claude-sonnet-5-5: input 200 · cache read 20,000 · cache write 3,800 · output 300 · $0.02",
      "3. step, claude-sonnet-5-5: input 100 · cache read 23,800 · cache write 600 · output 212 · $0.0062",
    ]);
  });

  it("says a price is an estimate when the provider reports none", () => {
    const calls: CallUsage[] = [{ purpose: "agent", model: "m", usage: { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 } }];
    const estimate = estimateCalls(calls, () => ({ input: 1.5, output: 6 }));
    expect(estimate).toBe(9);
    expect(replyLine(tallyOf(calls), estimate)).toBe("This reply: 2,000,000 in · 1,000,000 out · about $9.00 (estimate) · 1 call");
    // Priced by the provider: no estimate.
    expect(estimateCalls(reply, () => ({ input: 2, output: 10 }))).toBeNull();
  });

  it("is added to the transcript as the reply ends, and the chat's total does not touch it", () => {
    const chat = addToChat({ total: emptyTally(), estimateUsd: 0, since: null }, reply, null);
    const items = applyEvent([{ kind: "assistant", text: "Done." }], { type: "turn-usage", calls: reply, estimateUsd: null, chat });
    expect(items.at(-1)).toEqual({ kind: "usage", calls: reply, estimateUsd: null });
    expect(applyEvent(items, { type: "chat-usage", chat })).toBe(items);
  });
});

describe("the chat's total", () => {
  it("adds every reply and the title call", () => {
    const calls = new ReplyCalls();
    for (const c of reply) calls.add("chat-1", c.purpose, c.model, c.usage);
    calls.add("chat-2", "agent", "m", { prompt_tokens: 5 });
    const first = calls.take("chat-1");
    expect(first).toEqual(reply);
    expect(calls.take("chat-1")).toEqual([]);
    let chat = addToChat({ total: emptyTally(), estimateUsd: 0, since: null }, first, null);
    const title: CallUsage = { purpose: "title", model: "claude-haiku-5-5", usage: { prompt_tokens: 400, completion_tokens: 6, cost_usd: 0.00007 } };
    chat = addToChat(chat, [title], null);
    expect(chat.total).toEqual(tallyOf([...reply, title]));
    expect(chatLine(chat)).toBe("This chat: $0.03 · 57.9k in (43.8k from cache, 4,400 written to cache) · 1,118 out");
  });

  it("of a chat older than the readout says since when it counts", () => {
    const chat = addToChat(undefined, reply, null, new Date("2026-12-05T09:00:00Z"));
    expect(chat.since).toBe("2026-12-05T09:00:00.000Z");
    expect(chatLine(chat)).toMatch(/^This chat \(since Dec 5\): \$0\.03 · /);
  });
});
