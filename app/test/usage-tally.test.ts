/**
 * The tally behind Chat's readout and Mograph's cost line: what it shows must be the sum of what the provider
 * reported, field by field.
 */
import { describe, expect, it } from "vitest";
import { addUsage, emptyTally, formatTokens, inputText, moneyText, promptTokens, sumTallies, type UsageReport } from "../src/shared/usage.js";
import { costOf } from "../src/main/mograph/session.js";
import { formatCost } from "../src/shared/mograph/types.js";
import { newGenerationState } from "../src/main/mograph/tools.js";

/** Three Anthropic calls as `toUsage` reports them: prompt_tokens is fresh input + cache reads + cache writes. */
const calls: UsageReport[] = [
  { prompt_tokens: 12_000, completion_tokens: 400, cache_read_input_tokens: 0, cache_creation_input_tokens: 11_500, cost_usd: 0.05 },
  { prompt_tokens: 13_100, completion_tokens: 300, cache_read_input_tokens: 11_500, cache_creation_input_tokens: 1_400, cost_usd: 0.0105 },
  { prompt_tokens: 14_000, completion_tokens: 250, cache_read_input_tokens: 12_900, cache_creation_input_tokens: 900, cost_usd: 0.0089 },
];

describe("the usage tally", () => {
  it("is the sum of what each call reported", () => {
    const t = emptyTally();
    for (const u of calls) addUsage(t, u);
    expect(t.calls).toBe(3);
    expect(t.cacheRead).toBe(11_500 + 12_900);
    expect(t.cacheWrite).toBe(11_500 + 1_400 + 900);
    expect(t.output).toBe(950);
    expect(promptTokens(t)).toBe(12_000 + 13_100 + 14_000);
    expect(t.input).toBe(promptTokens(t) - t.cacheRead - t.cacheWrite);
    expect(t.costUsd).toBeCloseTo(0.05 + 0.0105 + 0.0089, 10);
    expect(t.hasCost).toBe(true);
  });

  it("reads an OpenAI-compatible provider's cached tokens and OpenRouter's charge", () => {
    const t = emptyTally();
    addUsage(t, { prompt_tokens: 1_000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 }, cost: 0.0012 });
    expect(t).toMatchObject({ input: 200, cacheRead: 800, cacheWrite: 0, output: 50, costUsd: 0.0012, hasCost: true });
  });

  it("counts Gab's credits and says when there is no price", () => {
    const t = emptyTally();
    addUsage(t, { prompt_tokens: 10, completion_tokens: 5, credits_used: 2 });
    expect(moneyText(t)).toBe("2 credits");
    expect(moneyText(emptyTally())).toBe("price not reported");
    expect(moneyText(emptyTally(), 0.004)).toBe("about $0.0040 (estimate)");
  });

  it("adds two tallies together", () => {
    const a = emptyTally();
    const b = emptyTally();
    addUsage(a, calls[0]);
    addUsage(b, calls[1]);
    addUsage(b, calls[2]);
    const all = emptyTally();
    for (const u of calls) addUsage(all, u);
    expect(sumTallies(a, b)).toEqual(all);
  });

  it("writes token counts the way the readout shows them", () => {
    expect(formatTokens(8_412)).toBe("8,412");
    expect(formatTokens(48_210)).toBe("48.2k");
    expect(formatTokens(1_210_000)).toBe("1.21M");
    expect(formatTokens(2_000_000)).toBe("2M");
    const t = emptyTally();
    for (const u of calls) addUsage(t, u);
    expect(inputText(t)).toBe("39,100 in (24,400 from cache, 13,800 written to cache)");
    expect(inputText(t, true)).toBe("39.1k in (24.4k from cache, 13.8k written to cache)");
  });
});

describe("Mograph's cost line on the shared tally", () => {
  it("says what was written to the cache only when something was", () => {
    const t = emptyTally();
    for (const u of calls) addUsage(t, u);
    const line = formatCost(costOf(t, newGenerationState(), "anthropic", "claude-sonnet-5-5"));
    expect(line).toBe("$0.07 · 39,100 tokens in (24,400 from cache, 13,800 written to cache), 950 out · 3 model calls · 0 of 3 fix passes · claude-sonnet-5-5");
  });
});
