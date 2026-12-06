/**
 * A response the provider bills is counted even when it ends in an error (review, 2026-12-05): a reply cut off at
 * the output limit, a refusal, an empty reply, a failed notes call, and the failed tries the OpenAI-compatible
 * path retries. The readout adds up the usage events, so each of these must produce one with the API's figures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent.js";
import { ChatClient } from "../src/chat.js";
import { overrideAnthropicEndpoint } from "../src/anthropic.js";
import { LlmError, usagesOf } from "../src/llm-error.js";
import type { AgentEvent, ChatMessage, Usage } from "../src/types.js";
import { startAnthropicStub, type AnthropicStub } from "./helpers/anthropic-stub.mjs";

const KEY = "sk-ant-api03-TESTKEYdoNotUse0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH-AA";
const SONNET = "claude-sonnet-5-5";

beforeEach(() => {
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("on the Anthropic API", () => {
  let stub: AnthropicStub;
  beforeEach(async () => {
    stub = await startAnthropicStub({ cache: true });
    overrideAnthropicEndpoint(stub.url);
  });
  afterEach(async () => {
    overrideAnthropicEndpoint(null);
    await stub.close();
  });

  const agent = (events: AgentEvent[], extra: Record<string, unknown> = {}) =>
    new Agent({
      apiKey: KEY,
      model: SONNET,
      baseUrl: "https://api.anthropic.com",
      surface: { systemPrompt: `You help.\n${"Answer briefly. ".repeat(200)}` },
      promptCache: { ttl: "1h" },
      requestApproval: async () => "allow",
      onEvent: (e) => events.push(e),
      ...extra,
    });
  /** What the stub billed for its n-th Messages request, as the readout must count it. */
  const billed = (n: number, output: number) => {
    const u = stub.messageRequests[n].cacheUsage!;
    return { prompt: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens, output };
  };
  const counted = (u: Usage) => ({ prompt: u.prompt_tokens, read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens, output: u.completion_tokens });

  for (const [stopReason, kind] of [["max_tokens", "cut off at the output limit"], ["refusal", "refused"]] as const) {
    it(`a step ${kind} is counted, with the API's figures and price`, async () => {
      stub.enqueue({ blocks: [{ type: "text", text: "Half an ans" }], stopReason, usage: { output_tokens: 900 } });
      const events: AgentEvent[] = [];
      await agent(events).send("Explain the whole codebase.");
      expect(events.some((e) => e.type === "error")).toBe(true);
      const usage = events.filter((e): e is Extract<AgentEvent, { type: "usage" }> => e.type === "usage");
      expect(usage.map((e) => [e.purpose, e.model])).toEqual([["agent", SONNET]]);
      expect(counted(usage[0].usage)).toEqual(billed(0, 900));
      expect(usage[0].usage.cost_usd).toBeGreaterThan(0);
    });
  }

  it("an empty reply is counted", async () => {
    stub.enqueue({ blocks: [], usage: { output_tokens: 3 } });
    const events: AgentEvent[] = [];
    await agent(events).send("Hello?");
    const usage = events.filter((e): e is Extract<AgentEvent, { type: "usage" }> => e.type === "usage");
    expect(usage.length).toBe(1);
    expect(counted(usage[0].usage)).toEqual(billed(0, 3));
  });

  it("a one-off call that is refused carries what it cost", async () => {
    stub.enqueue({ blocks: [], stopReason: "refusal", usage: { input_tokens: 40, output_tokens: 2 } });
    const client = new ChatClient(KEY, "https://api.anthropic.com");
    const error = await client.completeOnce(SONNET, [{ role: "user", content: "Name this chat." }], 20).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).usage).toMatchObject({ prompt_tokens: 40, completion_tokens: 2 });
  });

  it("a notes call that is refused is counted as compaction", async () => {
    // A long history and a low threshold: the next request starts with a compaction, whose notes call is refused.
    stub.respond = (body) => (body.tools?.length || !/notes/i.test(JSON.stringify(body.messages)) ? { blocks: [{ type: "text", text: "ok" }] } : { blocks: [], stopReason: "refusal", usage: { output_tokens: 4 } });
    const events: AgentEvent[] = [];
    const a = agent(events, { compactAtTokens: 1_000 });
    a.loadHistory(Array.from({ length: 10 }, (_, i): ChatMessage[] => [{ role: "user", content: `Question ${i}.` }, { role: "assistant", content: `Answer ${i}. ${"a".repeat(2_000)}` }]).flat());
    await a.send("Next question.");
    const compaction = events.filter((e): e is Extract<AgentEvent, { type: "usage" }> => e.type === "usage" && e.purpose === "compaction");
    expect(compaction.length).toBe(1);
    expect(compaction[0].usage.completion_tokens).toBe(4);
  });
});

describe("on an OpenAI-compatible API", () => {
  /** Streams that end with a usage chunk; an empty one (no content) is a failed generation the client retries. */
  function serve(replies: Array<{ text: string; prompt: number; completion: number }>) {
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      const r = replies[Math.min(n++, replies.length - 1)];
      const chunks = [
        ...(r.text ? [{ choices: [{ delta: { content: r.text }, finish_reason: "stop" }] }] : []),
        { choices: [], usage: { prompt_tokens: r.prompt, completion_tokens: r.completion, credits_used: 1 } },
      ];
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`${chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("")}data: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
  }
  const client = () => new ChatClient("k", "https://llm.test/v1", { retryDelayMs: 1 });

  it("a reply after an empty, retried one carries the failed try on its own (second review: one call each)", async () => {
    serve([{ text: "", prompt: 100, completion: 0 }, { text: "Hello.", prompt: 120, completion: 5 }]);
    const { usage, failed } = await client().complete("m", [{ role: "user", content: "Hi" }], [], () => {});
    expect(usage).toMatchObject({ prompt_tokens: 120, completion_tokens: 5, credits_used: 1 });
    expect(failed).toEqual([expect.objectContaining({ prompt_tokens: 100, completion_tokens: 0, credits_used: 1 })]);
  });

  it("when every try is empty, the error carries each try", async () => {
    serve([{ text: "", prompt: 100, completion: 1 }]);
    const error = await client().complete("m", [{ role: "user", content: "Hi" }], [], () => {}).catch((e: unknown) => e);
    expect(usagesOf(error)).toEqual([0, 1, 2].map(() => expect.objectContaining({ prompt_tokens: 100, completion_tokens: 1, credits_used: 1 })));
  });

  it("the agent counts every try as a call, and the last request's size is the last try's", async () => {
    serve([{ text: "", prompt: 100, completion: 0 }, { text: "Hello.", prompt: 120, completion: 5 }]);
    const events: AgentEvent[] = [];
    const log: string[] = [];
    const agent = new Agent({ apiKey: "k", model: "m", baseUrl: "https://llm.test/v1", surface: { systemPrompt: "s" }, requestApproval: async () => "allow", onEvent: (e) => events.push(e), log: (l) => log.push(l) });
    (agent as unknown as { client: ChatClient }).client = client(); // the same client, retrying without the wait
    await agent.send("Hi");
    const counted = events.flatMap((e) => (e.type === "usage" || e.type === "turn-done" ? [[e.type, e.usage.prompt_tokens]] : []));
    expect(counted).toEqual([["usage", 100], ["turn-done", 120]]);
  });
});

describe("counted once", () => {
  it("a notes call that fails as the user presses Stop is counted once, as compaction", async () => {
    const events: AgentEvent[] = [];
    const a = new Agent({ apiKey: "k", model: "m", baseUrl: "https://llm.test/v1", surface: { systemPrompt: "s" }, compactAtTokens: 1_000, requestApproval: async () => "allow", onEvent: (e) => events.push(e) });
    a.loadHistory(Array.from({ length: 10 }, (_, i): ChatMessage[] => [{ role: "user", content: `Q${i}` }, { role: "assistant", content: "a".repeat(2_000) }]).flat());
    (a as unknown as { client: { completeOnce: () => Promise<never> } }).client.completeOnce = async () => {
      a.stop();
      throw new LlmError("refusal", "declined", "", { prompt_tokens: 5_000, completion_tokens: 4 });
    };
    await a.send("Next.");
    expect(events.flatMap((e) => (e.type === "usage" ? [[e.purpose, e.usage.prompt_tokens]] : []))).toEqual([["compaction", 5_000]]);
  });
});
