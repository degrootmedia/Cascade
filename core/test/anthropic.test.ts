/**
 * The Anthropic provider, exercised through the real SDK against a local stub
 * of the Messages API (test/helpers/anthropic-stub.mjs) — real HTTP, real SSE,
 * no key and no network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  AnthropicClient,
  fromAnthropicMessage,
  listAnthropicModels,
  overrideAnthropicEndpoint,
  protocolForBaseUrl,
  recommendedAnthropicModel,
  toAnthropicMessages,
  toAnthropicRequest,
  toAnthropicTools,
  toLlmError,
  toUsage,
  type AnthropicModel,
} from "../src/anthropic.js";
import { costUsd, ratesFor } from "../src/anthropic-rates.js";
import { ChatClient, friendlyApiError } from "../src/chat.js";
import { LlmError } from "../src/llm-error.js";
import { redactSecrets } from "../src/redact.js";
import { Agent } from "../src/agent.js";
import type { AgentEvent, ChatMessage, ToolDefinition } from "../src/types.js";
import { model as stubModel, startAnthropicStub, type AnthropicStub } from "./helpers/anthropic-stub.mjs";

/** Shaped like a real key so the redaction and "never logged" checks mean something. */
const KEY = "sk-ant-api03-TESTKEYdoNotUse0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH-AA";
const SONNET = "claude-sonnet-5-5";

const tool = (name: string, parameters: Record<string, unknown> = { type: "object", properties: {} }): ToolDefinition => ({
  type: "function",
  function: { name, description: `${name} tool`, parameters },
});

const png = "data:image/png;base64,iVBORw0KGgo=";

describe("protocolForBaseUrl", () => {
  it("routes only api.anthropic.com to the Messages API", () => {
    expect(protocolForBaseUrl("https://api.anthropic.com")).toBe("anthropic");
    expect(protocolForBaseUrl("https://API.Anthropic.com/")).toBe("anthropic");
    expect(protocolForBaseUrl("https://gab.ai/v1")).toBe("openai");
    expect(protocolForBaseUrl("https://api.openai.com/v1")).toBe("openai");
    expect(protocolForBaseUrl("https://api.cheaperinference.com/v1")).toBe("openai");
    expect(protocolForBaseUrl("https://api.anthropic.com.evil.example/v1")).toBe("openai");
    expect(protocolForBaseUrl("not a url")).toBe("openai");
  });

  it("refuses a non-loopback endpoint override", () => {
    expect(() => overrideAnthropicEndpoint("https://example.com")).toThrow(/loopback/);
  });
});

describe("request translation", () => {
  it("hoists the system prompt and maps a full tool round to Messages API blocks", () => {
    const history: ChatMessage[] = [
      { role: "system", content: "You are Cascade." },
      { role: "user", content: "List the folder" },
      {
        role: "assistant",
        content: "Looking.",
        tool_calls: [
          { id: "toolu_1", type: "function", function: { name: "list_directory", arguments: '{"path":"."}' } },
          { id: "toolu_2", type: "function", function: { name: "read_file", arguments: "" } },
        ],
      },
      { role: "tool", tool_call_id: "toolu_1", content: "a.txt" },
      { role: "tool", tool_call_id: "toolu_2", content: "" },
      { role: "user", content: [{ type: "text", text: "Here is the visual output." }, { type: "image_url", image_url: { url: png } }] },
    ];
    const req = toAnthropicRequest(history, [tool("list_directory"), tool("read_file")]);

    expect(req.system).toEqual([{ type: "text", text: "You are Cascade." }]);
    expect(req.tools.map((t) => t.name)).toEqual(["list_directory", "read_file"]);
    expect(req.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "List the folder" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "toolu_1", name: "list_directory", input: { path: "." } },
          { type: "tool_use", id: "toolu_2", name: "read_file", input: {} },
        ],
      },
      {
        // One user turn: both results first, then the follow-up content.
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: "a.txt" },
          { type: "tool_result", tool_use_id: "toolu_2", content: "(no output)" },
          { type: "text", text: "Here is the visual output." },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
        ],
      },
    ]);
  });

  it("builds only system, tools and messages, with nothing cache-related", () => {
    const req = toAnthropicRequest([{ role: "system", content: "s" }, { role: "user", content: "hi" }], [tool("t")]);
    expect(JSON.stringify(req)).not.toContain("cache_control");
    expect(Object.keys(req).sort()).toEqual(["messages", "system", "tools"]);
  });

  it("keeps earlier tool rounds as plain context when the request defines no tools", () => {
    // A chat that used tools and was then switched to "no folder": the API
    // rejects tool blocks in a request that defines no tools.
    const history: ChatMessage[] = [
      { role: "user", content: "what does a.txt say?" },
      { role: "assistant", content: null, tool_calls: [{ id: "toolu_1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] },
      { role: "tool", tool_call_id: "toolu_1", content: "hi there" },
      { role: "assistant", content: "It says hi there." },
      { role: "assistant", content: "Checking the other one.", tool_calls: [{ id: "toolu_2", type: "function", function: { name: "read_file", arguments: '{"path":"b.txt"}' } }] },
      { role: "user", content: "never mind — just summarize" },
    ];
    const req = toAnthropicRequest(history, []);
    expect(req.tools).toEqual([]);
    expect(JSON.stringify(req.messages)).not.toMatch(/tool_use|tool_result/);
    expect(req.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "what does a.txt say?" },
          { type: "text", text: '[Tool result from read_file({"path":"a.txt"})]\nhi there' },
        ],
      },
      // The call with no result leaves nothing behind but the text around it.
      { role: "assistant", content: [{ type: "text", text: "It says hi there." }, { type: "text", text: "Checking the other one." }] },
      { role: "user", content: [{ type: "text", text: "never mind — just summarize" }] },
    ]);
    // With tools defined, the same history keeps its tool blocks.
    expect(JSON.stringify(toAnthropicRequest(history, [tool("read_file")]).messages)).toMatch(/tool_use/);
  });

  it("maps attachments: images and PDFs are sent, unreadable formats become a note", () => {
    const { messages } = toAnthropicMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "see" },
          { type: "image_url", image_url: { url: "data:image/jpg;base64,AAAA" } },
          { type: "image_url", image_url: { url: "data:application/pdf;base64,JVBERi0=" } },
          { type: "image_url", image_url: { url: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsDBA==" } },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
    ]);
    expect(messages[0].content).toEqual([
      { type: "text", text: "see" },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" } },
      { type: "text", text: expect.stringContaining("was left out") },
      { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
    ]);
  });

  it("answers an interrupted tool call with an error result so the history stays valid", () => {
    const out = toAnthropicMessages([
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [{ id: "toolu_1", type: "function", function: { name: "run_command", arguments: "{}" } }] },
      { role: "user", content: "never mind" },
    ]);
    // A repair inside the history renders the same on every request, so it
    // does not stand in the way of replaying thinking.
    expect(out.endsOnFiller).toBe(false);
    expect(out.messages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: expect.stringContaining("interrupted"), is_error: true },
        { type: "text", text: "never mind" },
      ],
    });
  });

  it("repairs ids from other providers and results that have no call", () => {
    const out = toAnthropicMessages([
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call:abc.1", type: "function", function: { name: "a", arguments: "{}" } },
          { id: "", type: "function", function: { name: "b", arguments: "[1]" } },
          { id: "call:abc.1", type: "function", function: { name: "c", arguments: "not json" } },
        ],
      },
      { role: "tool", tool_call_id: "call:abc.1", content: "one" },
      { role: "tool", tool_call_id: "", content: "two" },
      { role: "tool", tool_call_id: "call:abc.1", content: "three" },
      { role: "tool", tool_call_id: "ghost", content: "four" },
    ]);
    const uses = (out.messages[1].content as Array<{ type: string; id?: string; input?: unknown }>).filter((b) => b.type === "tool_use");
    const ids = uses.map((u) => u.id);
    expect(ids).toEqual(["call_abc_1", "call_0_1", "call_abc_1_dup2"]);
    expect(uses.map((u) => u.input)).toEqual([{}, {}, {}]);
    expect(out.messages[2].content).toEqual([
      { type: "tool_result", tool_use_id: "call_abc_1", content: "one" },
      { type: "tool_result", tool_use_id: "call_0_1", content: "two" },
      { type: "tool_result", tool_use_id: "call_abc_1_dup2", content: "three" },
      { type: "text", text: "[Tool result]\nfour" },
    ]);
  });

  it("always starts and ends on a user turn, and drops empty turns", () => {
    const out = toAnthropicMessages([
      { role: "assistant", content: "earlier answer" },
      { role: "user", content: "   " },
      { role: "assistant", content: "" },
      { role: "assistant", content: "more" },
    ]);
    expect(out.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(out.messages[1].content).toEqual([
      { type: "text", text: "earlier answer" },
      { type: "text", text: "more" },
    ]);
    expect(out.messages[2].content).toEqual([{ type: "text", text: "Continue." }]);
    // The closing turn exists only in this request: the reply cannot be replayed after it.
    expect(out.endsOnFiller).toBe(true);
  });

  it("normalizes third-party tool schemas and maps wire names back", () => {
    const { tools, names } = toAnthropicTools([
      tool("openart.generate image", { $schema: "http://json-schema.org/draft-07/schema#", type: "string" }),
      tool("openart.generate image"),
      tool("ok_tool", { type: "object", properties: { a: { type: "string" } }, required: ["a"] }),
    ]);
    expect(tools).toEqual([
      { name: "openart_generate_image", description: "openart.generate image tool", input_schema: { type: "object", properties: {} } },
      { name: "ok_tool", description: "ok_tool tool", input_schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } },
    ]);
    expect(names.get("openart_generate_image")).toBe("openart.generate image");
  });

  it("folds a union at the root of a tool schema into one object, which the API requires", () => {
    const create = { type: "object", properties: { action: { const: "create" }, title: { type: "string" } }, required: ["action", "title"] };
    const remove = { type: "object", properties: { action: { const: "delete" }, id: { type: "string" } }, required: ["action", "id"] };
    const { tools } = toAnthropicTools([
      tool("union", { $schema: "x", oneOf: [create, remove] }),
      tool("mixin", { type: "object", properties: { a: { type: "string" } }, required: ["a"], allOf: [{ properties: { b: { type: "number" } }, required: ["b"] }] }),
    ]);
    expect(tools[0].input_schema).toEqual({
      type: "object",
      properties: {
        // Defined differently per branch: either definition is accepted.
        action: { anyOf: [{ const: "create" }, { const: "delete" }] },
        title: { type: "string" },
        id: { type: "string" },
      },
      // Required only where every branch requires it.
      required: ["action"],
    });
    expect(tools[1].input_schema).toEqual({ type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a", "b"] });
    expect(JSON.stringify(tools.map((t) => Object.keys(t.input_schema)))).not.toMatch(/oneOf|allOf|\$schema/);
  });
});

describe("response translation", () => {
  it("returns text and tool calls in the history format, with the registered tool name", () => {
    const { message, native } = fromAnthropicMessage(
      {
        content: [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "text", text: " \n" },
          { type: "text", text: "On it." },
          { type: "tool_use", id: "toolu_9", name: "openart_generate", input: { prompt: "a cat" } },
        ],
      } as never,
      new Map([["openart_generate", "openart.generate"]])
    );
    expect(message).toEqual({
      role: "assistant",
      content: "On it.",
      tool_calls: [{ id: "toolu_9", type: "function", function: { name: "openart.generate", arguments: '{"prompt":"a cat"}' } }],
    });
    // Whitespace-only text is not replayed; everything else is, verbatim.
    expect(native.map((b) => b.type)).toEqual(["thinking", "text", "tool_use"]);
  });
});

describe("rates table", () => {
  it("prices a response from the published rates", () => {
    expect(costUsd(SONNET, { input: 1_000_000, output: 1_000_000 })).toBe(12);
    expect(costUsd("claude-opus-5-5", { input: 50_000, output: 15_000 })).toBe(0.5);
    // The pricing page's own worked example: 10k uncached, 40k cache reads, 15k out on Opus 5.5.
    expect(costUsd("claude-opus-5-5", { input: 10_000, output: 15_000, cacheRead: 40_000 })).toBe(0.348);
    // Cache writes: 1.25x (5 minutes) and 2x (1 hour) the input price.
    expect(costUsd(SONNET, { input: 0, output: 0, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000 })).toBe(2.5 + 4);
  });

  it("applies Haiku 5.5's higher prices only to a prompt over 100,000 tokens", () => {
    expect(costUsd("claude-haiku-5-5", { input: 100_000, output: 1000 })).toBe(0.0105);
    expect(costUsd("claude-haiku-5-5", { input: 60_000, cacheRead: 40_001, output: 1000 })).toBe(0.03450005);
    expect(ratesFor("claude-haiku-5-5")).toEqual({ input: 0.1, output: 0.5, cacheRead: 0.01 });
  });

  it("prices a dated snapshot as its model and never guesses an unknown one", () => {
    expect(ratesFor("claude-haiku-4-5-20251001")).toEqual({ input: 1, output: 5, cacheRead: 0.1 });
    expect(ratesFor("claude-something-9")).toBeNull();
    expect(costUsd("claude-something-9", { input: 10, output: 10 })).toBeNull();
  });

  it("reports the whole prompt, the cache split and the cost for a response", () => {
    const usage = toUsage(SONNET, {
      input_tokens: 1000,
      output_tokens: 500,
      cache_read_input_tokens: 8000,
      cache_creation_input_tokens: 2000,
      cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 },
    } as never);
    expect(usage).toEqual({
      prompt_tokens: 11_000,
      completion_tokens: 500,
      total_tokens: 11_500,
      cache_read_input_tokens: 8000,
      cache_creation_input_tokens: 2000,
      // 1000*2 + 500*10 + 8000*0.10 + 2000*2.50, per million
      cost_usd: 0.0128,
    });
    expect(toUsage("claude-something-9", { input_tokens: 5, output_tokens: 5 } as never).cost_usd).toBeUndefined();
  });
});

describe("AnthropicClient against the stub API", () => {
  let stub: AnthropicStub;
  beforeEach(async () => {
    stub = await startAnthropicStub();
  });
  afterEach(async () => {
    overrideAnthropicEndpoint(null);
    vi.restoreAllMocks();
    await stub.close();
  });

  it("streams a text turn and returns token counts with the cost", async () => {
    stub.enqueue({ blocks: [{ type: "text", text: "Hello there" }], usage: { input_tokens: 25, output_tokens: 12 } });
    const deltas: string[] = [];
    const client = new AnthropicClient(KEY, stub.url);
    const { message, usage } = await client.complete(SONNET, [{ role: "system", content: "sys" }, { role: "user", content: "hi" }], [], (t) => deltas.push(t));

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe("Hello there");
    expect(message).toEqual({ role: "assistant", content: "Hello there" });
    expect(usage).toMatchObject({ prompt_tokens: 25, completion_tokens: 12, total_tokens: 37, cost_usd: 0.00017 });

    const sent = stub.messageRequests[0];
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.headers["anthropic-version"]).toBeTruthy();
    expect(sent.body).toMatchObject({ model: SONNET, stream: true, system: [{ type: "text", text: "sys" }] });
    // Exactly these fields go out: no tools, thinking, effort, sampling
    // (temperature / top_p / top_k), tool_choice or cache settings.
    expect(Object.keys(sent.body).sort()).toEqual(["max_tokens", "messages", "model", "stream", "system"]);
    expect(JSON.stringify(sent.body)).not.toContain("cache_control");
  });

  it("returns a tool call with JSON arguments and the registered tool name", async () => {
    stub.enqueue({ blocks: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "toolu_a", name: "mcp_search", input: { q: "cats" } }] });
    const client = new AnthropicClient(KEY, stub.url);
    const { message } = await client.complete(SONNET, [{ role: "user", content: "find cats" }], [tool("mcp.search")], () => {});
    expect(message.tool_calls).toEqual([{ id: "toolu_a", type: "function", function: { name: "mcp.search", arguments: '{"q":"cats"}' } }]);
    expect(stub.messageRequests[0].body.tools).toEqual([{ name: "mcp_search", description: "mcp.search tool", input_schema: { type: "object", properties: {} } }]);
    expect(Object.keys(stub.messageRequests[0].body).sort()).toEqual(["max_tokens", "messages", "model", "stream", "tools"]);
  });

  it("sends a chat's earlier tool rounds as text once it has no tools", async () => {
    stub.enqueue({ blocks: [{ type: "text", text: "Summary." }] });
    const history: ChatMessage[] = [
      { role: "user", content: "read a.txt" },
      { role: "assistant", content: null, tool_calls: [{ id: "toolu_1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] },
      { role: "tool", tool_call_id: "toolu_1", content: "hi there" },
      { role: "assistant", content: "It says hi there." },
      { role: "user", content: "summarize that" },
    ];
    const { message } = await new AnthropicClient(KEY, stub.url).complete(SONNET, history, [], () => {});
    expect(message.content).toBe("Summary.");
    const body = stub.messageRequests[0].body;
    expect(body.tools).toBeUndefined();
    expect(JSON.stringify(body.messages)).not.toMatch(/tool_use|tool_result/);
    expect(JSON.stringify(body.messages)).toContain("hi there");
  });

  it("replays thinking verbatim while the history only grows, and drops it when the history is rewritten", async () => {
    const thinking = { type: "thinking" as const, thinking: "", signature: "sig-turn-1" };
    stub.enqueue(
      { blocks: [thinking, { type: "tool_use", id: "toolu_a", name: "read_file", input: { path: "a.txt" } }] },
      { blocks: [{ type: "text", text: "It says hi." }] },
      { blocks: [{ type: "text", text: "Still here." }] }
    );
    const client = new AnthropicClient(KEY, stub.url);
    const tools = [tool("read_file")];
    const history: ChatMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "read a.txt" }];

    const first = await client.complete(SONNET, history, tools, () => {});
    history.push(first.message, { role: "tool", tool_call_id: "toolu_a", content: "hi" });
    const second = await client.complete(SONNET, history, tools, () => {});
    history.push(second.message, { role: "user", content: "thanks" });

    // Appended-only: the assistant turn goes back exactly as the API produced it.
    const replayed = stub.messageRequests[1].body.messages[1];
    expect(replayed.role).toBe("assistant");
    expect(replayed.content[0]).toEqual(thinking);
    expect(replayed.content[1]).toMatchObject({ type: "tool_use", id: "toolu_a", name: "read_file", input: { path: "a.txt" } });
    // The stored history never holds the thinking block.
    expect(JSON.stringify(history)).not.toContain("sig-turn-1");

    // Compaction-style rewrite: an earlier message is replaced, later ones kept.
    const rewritten: ChatMessage[] = [history[0], { role: "user", content: "[summary] user asked to read a.txt" }, ...history.slice(2)];
    await client.complete(SONNET, rewritten, tools, () => {});
    const third = JSON.stringify(stub.messageRequests[2].body.messages);
    expect(third).not.toContain("thinking");
    expect(third).toContain("toolu_a"); // the tool call itself survives
  });

  it("drops stored thinking when the tool set changes", async () => {
    stub.enqueue(
      { blocks: [{ type: "thinking", thinking: "", signature: "sig-x" }, { type: "text", text: "one" }] },
      { blocks: [{ type: "text", text: "two" }] }
    );
    const client = new AnthropicClient(KEY, stub.url);
    const history: ChatMessage[] = [{ role: "user", content: "a" }];
    const first = await client.complete(SONNET, history, [tool("a")], () => {});
    history.push(first.message, { role: "user", content: "b" });
    await client.complete(SONNET, history, [tool("a"), tool("openart__generate")], () => {});
    expect(JSON.stringify(stub.messageRequests[1].body.messages)).not.toContain("sig-x");
  });

  // 3D Suite's Forma/Tripo toggle (2026-12-08): a chat made a model with a Tripo tool, then the toggle went to Forma,
  // whose requests no longer define that tool. The round stays a matched tool_use/tool_result pair, and the stored
  // thinking goes (the documented rule for a changed tool set: earlier thinking blocks are no longer valid).
  it("keeps a tool round whose tool the request no longer defines as a matched pair, and drops the stored thinking", async () => {
    stub.enqueue(
      { blocks: [{ type: "thinking", thinking: "", signature: "sig-tripo" }, { type: "tool_use", id: "toolu_t", name: "tripo_image_to_model", input: { name: "dummy" } }] },
      { blocks: [{ type: "text", text: "Made dummy.glb." }] },
      { blocks: [{ type: "text", text: "Built with Forma." }] }
    );
    const client = new AnthropicClient(KEY, stub.url);
    const history: ChatMessage[] = [{ role: "user", content: "make a dummy" }];
    const tripoTools = [tool("tripo_image_to_model"), tool("tripo_texture_model")];
    const first = await client.complete(SONNET, history, tripoTools, () => {});
    history.push(first.message, { role: "tool", tool_call_id: "toolu_t", content: "Made dummy.glb with Tripo Studio." });
    const second = await client.complete(SONNET, history, tripoTools, () => {});
    history.push(second.message, { role: "user", content: "now build it with Forma" });

    await client.complete(SONNET, history, [tool("forma__eval"), tool("tripo_texture_model"), tool("model3d_add_uvs")], () => {});
    const body = stub.messageRequests[2].body;
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(["forma__eval", "tripo_texture_model", "model3d_add_uvs"]);
    const blocks = body.messages.flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []));
    expect(blocks.filter((b: { type: string }) => b.type === "tool_use")).toEqual([{ type: "tool_use", id: "toolu_t", name: "tripo_image_to_model", input: { name: "dummy" } }]);
    expect(blocks.filter((b: { type: string }) => b.type === "tool_result").map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(["toolu_t"]);
    expect(JSON.stringify(body.messages)).not.toContain("sig-tripo");
  });

  it("recovers from a rejected thinking block by stripping all of them and retrying once", async () => {
    stub.enqueue({ blocks: [{ type: "thinking", thinking: "", signature: "sig-stale" }, { type: "text", text: "one" }] });
    const client = new AnthropicClient(KEY, stub.url);
    const history: ChatMessage[] = [{ role: "user", content: "a" }];
    const first = await client.complete(SONNET, history, [], () => {});
    history.push(first.message, { role: "user", content: "b" });

    stub.respond = (body) =>
      JSON.stringify(body.messages).includes("sig-stale")
        ? { status: 400, error: { type: "invalid_request_error", message: "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation." } }
        : { blocks: [{ type: "text", text: "two" }] };
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const second = await client.complete(SONNET, history, [], () => {});
    expect(second.message.content).toBe("two");
    expect(stub.messageRequests).toHaveLength(3);
    expect(JSON.stringify(stub.messageRequests[2].body.messages)).not.toContain("thinking");
    // The retry is on record, with the request it answers and without the key.
    expect(warned).toHaveBeenCalledTimes(1);
    expect(String(warned.mock.calls[0][0])).toMatch(/thinking was rejected \(status=400 .*request_id=req_stub\)/);
    expect(JSON.stringify(warned.mock.calls)).not.toContain(KEY);
  });

  /** A client one turn into a conversation whose reply carried a thinking block. */
  const afterThinkingTurn = async () => {
    stub.enqueue({ blocks: [{ type: "thinking", thinking: "", signature: "sig-kept" }, { type: "text", text: "one" }] });
    const client = new AnthropicClient(KEY, stub.url);
    const history: ChatMessage[] = [{ role: "user", content: "a" }];
    const first = await client.complete(SONNET, history, [], () => {});
    history.push(first.message, { role: "user", content: "b" });
    return { client, history };
  };

  it("does not strip thinking and retry for a 400 that is about something else", async () => {
    const { client, history } = await afterThinkingTurn();
    stub.enqueue(
      { status: 400, error: { type: "invalid_request_error", message: "input length and `max_tokens` exceed context limit: 990000 + 64000 > 1000000" } },
      { blocks: [{ type: "text", text: "three" }] }
    );
    const e = await client.complete(SONNET, history, [], () => {}).then(
      () => null,
      (err: unknown) => err as LlmError
    );
    expect(e?.kind).toBe("context");
    expect(stub.messageRequests).toHaveLength(2); // sent once, not twice
    // The stored thinking survived the failure and is replayed on the next request.
    await client.complete(SONNET, history, [], () => {});
    expect(JSON.stringify(stub.messageRequests[2].body.messages)).toContain("sig-kept");
  });

  it("gives up after one retry when the request is still rejected", async () => {
    const { client, history } = await afterThinkingTurn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stub.respond = () => ({ status: 400, error: { type: "invalid_request_error", message: "messages.1.content.0: Invalid `signature` in `thinking` block." } });
    const e = await client.complete(SONNET, history, [], () => {}).then(
      () => null,
      (err: unknown) => err as LlmError
    );
    expect(e?.kind).toBe("request");
    expect(stub.messageRequests).toHaveLength(3); // the first turn, the rejected request, one retry
  });

  it("keeps replaying thinking in a chat whose history needed a repair", async () => {
    // An interrupted tool round earlier in the chat is patched the same way on
    // every request, so it must not switch thinking replay off for good.
    const thinking = { type: "thinking" as const, thinking: "", signature: "sig-after-repair" };
    stub.enqueue({ blocks: [thinking, { type: "tool_use", id: "toolu_b", name: "read_file", input: { path: "a.txt" } }] }, { blocks: [{ type: "text", text: "done" }] });
    const client = new AnthropicClient(KEY, stub.url);
    const tools = [tool("read_file")];
    const history: ChatMessage[] = [
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [{ id: "toolu_a", type: "function", function: { name: "read_file", arguments: "{}" } }] },
      { role: "user", content: "that one hung — read a.txt instead" },
    ];
    const first = await client.complete(SONNET, history, tools, () => {});
    history.push(first.message, { role: "tool", tool_call_id: "toolu_b", content: "hi" });
    await client.complete(SONNET, history, tools, () => {});

    const [one, two] = stub.messageRequests.map((r) => r.body.messages);
    expect(JSON.stringify(one)).toContain("interrupted"); // the repair is in the request
    expect(two.slice(0, one.length)).toEqual(one); // and renders the same the second time
    const replayed = two[one.length];
    expect(replayed.role).toBe("assistant");
    expect(replayed.content[0]).toEqual(thinking);
    expect(replayed.content[1]).toMatchObject({ type: "tool_use", id: "toolu_b", name: "read_file", input: { path: "a.txt" } });
  });

  it("does not keep a reply's thinking when the request had to end on a filler turn", async () => {
    stub.enqueue({ blocks: [{ type: "thinking", thinking: "", signature: "sig-after-filler" }, { type: "text", text: "more" }] }, { blocks: [{ type: "text", text: "ok" }] });
    const client = new AnthropicClient(KEY, stub.url);
    const history: ChatMessage[] = [{ role: "user", content: "a" }, { role: "assistant", content: "restored answer" }];
    const first = await client.complete(SONNET, history, [], () => {});
    history.push(first.message, { role: "user", content: "b" });
    await client.complete(SONNET, history, [], () => {});
    expect(JSON.stringify(stub.messageRequests[1].body.messages)).not.toContain("sig-after-filler");
  });

  it("takes nothing from the environment: not the credential, the host, extra headers or log level", async () => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "Authorization: Bearer token-from-the-environment\nX-Injected: yes");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-key-from-the-environment-000000");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "auth-token-from-the-environment");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    const logged = (["log", "info", "debug", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    try {
      stub.enqueue({ blocks: [{ type: "text", text: "ok" }] });
      await new AnthropicClient(KEY, stub.url).complete(SONNET, [{ role: "user", content: "hi" }], [], () => {});
      await listAnthropicModels(KEY, stub.url);

      expect(stub.requests).toHaveLength(2); // both reached the endpoint that was passed in
      for (const sent of stub.requests) {
        expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
        expect(sent.headers["x-injected"]).toBeUndefined();
        expect(JSON.stringify(sent.headers)).not.toContain("from-the-environment");
      }
      // The variable is left as it was found, for whatever else reads it.
      expect(process.env.ANTHROPIC_CUSTOM_HEADERS).toContain("X-Injected");
      // Debug logging would print request details; it stays off.
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("completeOnce returns text and usage, with headroom for thinking and no tools", async () => {
    stub.enqueue({ blocks: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "Road Trip Seats" }], usage: { input_tokens: 40, output_tokens: 9 }, model: "claude-haiku-5-5" });
    const client = new AnthropicClient(KEY, stub.url);
    const { text, usage } = await client.completeOnce("claude-haiku-5-5", [{ role: "user", content: "Name this chat" }], 20);
    expect(text).toBe("Road Trip Seats");
    expect(usage).toMatchObject({ prompt_tokens: 40, completion_tokens: 9, cost_usd: 0.0000085 });
    expect(stub.messageRequests[0].body.max_tokens).toBe(20 + 4096);
    expect(stub.messageRequests[0].body.tools).toBeUndefined();
  });

  it("uses the model's real output ceiling once the Models API has reported it", async () => {
    // Ids no other test lists, so the result does not depend on test order.
    stub.models = [
      stubModel("claude-ceiling-large", "Large", "sonnet", "2026-01-01T00:00:00Z", { max_tokens: 128_000 }),
      stubModel("claude-ceiling-small", "Small", "haiku", "2026-01-01T00:00:00Z", { max_tokens: 8_192 }),
    ];
    await listAnthropicModels(KEY, stub.url);
    const client = new AnthropicClient(KEY, stub.url);
    for (const id of ["claude-ceiling-unlisted", "claude-ceiling-large", "claude-ceiling-small"]) {
      stub.enqueue({ blocks: [{ type: "text", text: "a" }] });
      await client.complete(id, [{ role: "user", content: "hi" }], [], () => {});
    }
    // Unknown model: a safe default. Known: the turn budget, capped at the model's own limit.
    expect(stub.messageRequests.map((r) => r.body.max_tokens)).toEqual([32_000, 64_000, 8_192]);

    stub.enqueue({ blocks: [{ type: "text", text: "a" }] });
    await client.completeOnce("claude-ceiling-small", [{ role: "user", content: "hi" }], 6000);
    expect(stub.messageRequests[3].body.max_tokens).toBe(8_192); // 6000 + headroom would exceed it
  });

  it("lets a later feature attach cache breakpoints without changing the translation", async () => {
    stub.enqueue({ blocks: [{ type: "text", text: "ok" }] });
    const client = new AnthropicClient(KEY, stub.url, {
      shapeRequest: (r) => ({ ...r, system: r.system.map((b, i) => (i === r.system.length - 1 ? { ...b, cache_control: { type: "ephemeral" as const } } : b)) }),
    });
    await client.complete(SONNET, [{ role: "system", content: "big stable prompt" }, { role: "user", content: "hi" }], [], () => {});
    expect(stub.messageRequests[0].body.system).toEqual([{ type: "text", text: "big stable prompt", cache_control: { type: "ephemeral" } }]);
  });

  describe("failures, in the user's terms", () => {
    const run = (client = new AnthropicClient(KEY, stub.url)) => client.complete(SONNET, [{ role: "user", content: "hi" }], [], () => {});
    const failure = async (p: Promise<unknown>): Promise<LlmError> => {
      const e = await p.then(
        () => null,
        (err: unknown) => err
      );
      expect(e).toBeInstanceOf(LlmError);
      return e as LlmError;
    };

    it("invalid key", async () => {
      stub.enqueue({ status: 401, error: { type: "authentication_error", message: "invalid x-api-key" } });
      const e = await failure(run());
      expect(e.kind).toBe("auth");
      expect(e.message).toMatch(/API key was rejected/);
      expect(e.message).toMatch(/Settings/);
      expect(e.detail).toBe("status=401 type=authentication_error request_id=req_stub");
    });

    it("no credits, whether it arrives as 402 or as the documented 400", async () => {
      stub.enqueue(
        { status: 402, error: { type: "billing_error", message: "payment required" } },
        { status: 400, error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }
      );
      for (let i = 0; i < 2; i++) {
        const e = await failure(run());
        expect(e.kind).toBe("credits");
        expect(e.message).toMatch(/no API credits left/);
      }
    });

    it("spend limit reached (quota), by its error code", async () => {
      stub.enqueue({ status: 429, error: { type: "rate_limit_error", message: "You have reached your API usage limits", details: { error_code: "enforced_spend_limit_reached" } } });
      const e = await failure(run());
      expect(e.kind).toBe("quota");
      expect(e.message).toMatch(/spend limit/);
    });

    it("rate limited", async () => {
      stub.enqueue({ status: 429, error: { type: "rate_limit_error", message: "This request would exceed your organization's rate limit of 30,000 input tokens per minute" } });
      const e = await failure(run());
      expect(e.kind).toBe("rate-limit");
      expect(e.message).toMatch(/rate limiting/);
    });

    it("no network", async () => {
      const dead = await startAnthropicStub();
      const url = dead.url;
      await dead.close();
      const e = await failure(run(new AnthropicClient(KEY, url)));
      expect(e.kind).toBe("network");
      expect(e.message).toMatch(/internet connection/);
    }, 20_000);

    it("model not available to the key names the model", async () => {
      stub.enqueue({ status: 404, error: { type: "not_found_error", message: "model: claude-sonnet-5-5" } });
      const e = await failure(run());
      expect(e.kind).toBe("model");
      expect(e.message).toContain(`"${SONNET}"`);
    });

    it("never shows a raw error dump, an HTTP status, or the key", async () => {
      const replies = [
        { status: 401, error: { type: "authentication_error", message: `invalid x-api-key: ${KEY}` } },
        { status: 403, error: { type: "permission_error", message: "nope" } },
        { status: 400, error: { type: "invalid_request_error", message: `messages.0: bad thing for key ${KEY}` } },
        { status: 500, error: { type: "api_error", message: "Internal server error" } },
        { status: 529, error: { type: "overloaded_error", message: "Overloaded" } },
      ];
      for (const reply of replies) {
        stub.enqueue(reply);
        const e = await failure(run());
        const shown = friendlyApiError(e);
        expect(shown).toBe(e.message);
        expect(shown).not.toMatch(/HTTP \d|\{|request_id|_error/);
        expect(shown + e.detail).not.toContain(KEY);
      }
    });

    it("surfaces a mid-stream failure after the text already shown, without retrying", async () => {
      stub.enqueue({ blocks: [{ type: "text", text: "Partial ans" }], failWith: { type: "overloaded_error", message: "Overloaded" } });
      const deltas: string[] = [];
      const e = await failure(new AnthropicClient(KEY, stub.url).complete(SONNET, [{ role: "user", content: "hi" }], [], (t) => deltas.push(t)));
      expect(deltas.join("")).toBe("Partial ans");
      expect(e.kind).toBe("overloaded");
      expect(stub.messageRequests).toHaveLength(1);
    });

    it("surfaces a dropped connection mid-stream as a network problem", async () => {
      stub.enqueue({ blocks: [{ type: "text", text: "Partial" }], failWith: "drop" });
      const e = await failure(run());
      expect(e.kind).toBe("network");
      expect(stub.messageRequests).toHaveLength(1);
    });

    it("lets the SDK retry a failure that happened before any output", async () => {
      stub.enqueue({ status: 529, error: { type: "overloaded_error", message: "Overloaded" }, retry: true }, { blocks: [{ type: "text", text: "second try" }] });
      const { message } = await new AnthropicClient(KEY, stub.url).complete(SONNET, [{ role: "user", content: "hi" }], [], () => {});
      expect(message.content).toBe("second try");
      expect(stub.messageRequests).toHaveLength(2);
    });

    it("treats a refusal, a cut-off response and an empty one as failed turns", async () => {
      stub.enqueue(
        { blocks: [], stopReason: "refusal", stopDetails: { type: "refusal", category: "cyber", explanation: null } },
        { blocks: [{ type: "tool_use", id: "toolu_a", name: "write_file", input: { path: "a" } }], stopReason: "max_tokens" },
        { blocks: [{ type: "thinking", thinking: "", signature: "s" }] }
      );
      expect((await failure(run())).kind).toBe("refusal");
      const cut = await failure(new AnthropicClient(KEY, stub.url).complete(SONNET, [{ role: "user", content: "hi" }], [tool("write_file")], () => {}));
      expect(cut.kind).toBe("truncated");
      expect(cut.message).toMatch(/token limit/);
      expect((await failure(run())).kind).toBe("server");
    });

    it("reports a stop by the user as an interruption", async () => {
      stub.enqueue({ blocks: [{ type: "text", text: "slow answer" }], delayMs: 200 });
      const abort = new AbortController();
      const p = new AnthropicClient(KEY, stub.url).complete(SONNET, [{ role: "user", content: "hi" }], [], () => abort.abort(), abort.signal);
      expect((await failure(p)).kind).toBe("aborted");
    });

    it("classifies errors that are not HTTP responses", () => {
      expect(toLlmError(new TypeError("fetch failed")).kind).toBe("network");
      expect(toLlmError(new Error("boom")).kind).toBe("server");
      const known = new LlmError("auth", "x");
      expect(toLlmError(known)).toBe(known);
    });

    it("keeps what caused a connection failure for the log, and never the key", () => {
      const refused = toLlmError(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:9") }));
      expect(refused.kind).toBe("network");
      expect(refused.detail).toContain("ECONNREFUSED");
      // A key is masked even when it is glued to the text before it.
      expect(redactSecrets("header_sk-ant-shortkey0123456789 rejected")).toBe("header_[REDACTED] rejected");

      // Errors raised below the API (the HTTP layer can quote a header value).
      const thrown = [
        new TypeError(`Headers.append: "Bearer ${KEY}" is an invalid header value.`),
        new Error(`bad request for x-api-key:${KEY}`),
        new TypeError("fetch failed", { cause: new Error(`proxy refused header_${KEY}`) }),
      ];
      for (const err of thrown) {
        const e = toLlmError(err);
        expect(e.message + e.detail).not.toContain(KEY);
        expect(e.message + e.detail).not.toContain(KEY.slice(7, 40));
        expect(e.message).not.toMatch(/Headers|TypeError|x-api-key/);
      }
    });

    it("reports a key that cannot be sent as a key problem, without making a request", async () => {
      // A zero-width space picked up with a paste; a non-Latin letter; nothing at all.
      for (const bad of [`${KEY}​`, "sk-ant-api03-ключ-0123456789abcdefghij", `${KEY} extra`]) {
        const e = await failure(run(new AnthropicClient(bad, stub.url)));
        expect(e.kind).toBe("auth");
        expect(e.message).toMatch(/contains a character a key can't have/);
        expect(e.message).toMatch(/Settings → Providers/);
        expect(e.message + e.detail).not.toContain(bad.slice(0, 20));
        expect((await failure(new AnthropicClient(bad, stub.url).completeOnce(SONNET, [{ role: "user", content: "hi" }]))).kind).toBe("auth");
        expect((await failure(listAnthropicModels(bad, stub.url))).kind).toBe("auth");
      }
      const none = await failure(run(new AnthropicClient("", stub.url)));
      expect(none.kind).toBe("auth");
      expect(none.message).toMatch(/No Anthropic API key is saved/);
      expect(stub.requests).toHaveLength(0);
    });

    it("says so when a one-shot request does not fit the model's context window", async () => {
      stub.enqueue({ blocks: [], stopReason: "model_context_window_exceeded" });
      const e = await failure(new AnthropicClient(KEY, stub.url).completeOnce(SONNET, [{ role: "user", content: "a very long script" }]));
      expect(e.kind).toBe("context");
      expect(e.message).toMatch(/too long for the selected model/);
    });
  });

  describe("model catalogue", () => {
    it("lists every page with vision, line and list price", async () => {
      const paged = await startAnthropicStub({ pageSize: 2 });
      try {
        const models = await listAnthropicModels(KEY, paged.url);
        expect(models.map((m) => m.id)).toEqual(["claude-fable-5-2", "claude-haiku-5-5", SONNET, "claude-opus-5-5", "claude-sonnet-5", "claude-haiku-4-5"]);
        expect(paged.requests.filter((r) => r.path === "/v1/models")).toHaveLength(3);
        expect(models.find((m) => m.id === SONNET)).toEqual({
          id: SONNET,
          displayName: "Claude Sonnet 5.5",
          createdAt: "2026-09-28T00:00:00Z",
          line: "sonnet",
          lifecycle: "active",
          vision: true,
          thinking: true,
          rates: { input: 2, output: 10, cacheRead: 0.1 },
        });
      } finally {
        await paged.close();
      }
    });

    it("recommends the newest active Sonnet, whatever its id", () => {
      const m = (id: string, line: string | null, createdAt: string, lifecycle: AnthropicModel["lifecycle"] = "active"): AnthropicModel => ({
        id,
        displayName: id,
        createdAt,
        line,
        lifecycle,
        vision: true,
        thinking: true,
        rates: null,
      });
      expect(
        recommendedAnthropicModel([
          m("claude-fable-5-2", "fable", "2026-11-09T00:00:00Z"),
          m("claude-sonnet-5", "sonnet", "2026-05-12T00:00:00Z"),
          m("claude-sonnet-5-5", "sonnet", "2026-09-28T00:00:00Z"),
          m("claude-sonnet-4-6", "sonnet", "2027-01-01T00:00:00Z", "deprecated"),
        ])
      ).toBe("claude-sonnet-5-5");
      expect(recommendedAnthropicModel([m("claude-sonnet-6", "sonnet", "2027-03-01T00:00:00Z"), m("claude-sonnet-5-5", "sonnet", "2026-09-28T00:00:00Z")])).toBe("claude-sonnet-6");
      expect(recommendedAnthropicModel([m("claude-opus-5-5", "opus", "2026-09-21T00:00:00Z")])).toBeNull();
    });

    it("reads the line off the id only when the API does not report one", async () => {
      const legacy = stubModel("claude-sonnet-5-5", "Claude Sonnet 5.5", "sonnet", "2026-09-28T00:00:00Z");
      delete legacy.line;
      const noLine = await startAnthropicStub({ models: [legacy, stubModel("claude-custom", "Custom", null, "2026-01-01T00:00:00Z")] });
      try {
        const models = await listAnthropicModels(KEY, noLine.url);
        expect(models.map((m) => m.line)).toEqual(["sonnet", null]);
      } finally {
        await noLine.close();
      }
    });

    it("reports a rejected key in plain words", async () => {
      const guarded = await startAnthropicStub({ validKey: "the-right-key" });
      try {
        const e = await listAnthropicModels(KEY, guarded.url).then(
          () => null,
          (err: unknown) => err
        );
        expect(e).toBeInstanceOf(LlmError);
        expect((e as LlmError).kind).toBe("auth");
      } finally {
        await guarded.close();
      }
    });

    it("does not blame the selected model when the list itself is missing", async () => {
      const e = await listAnthropicModels(KEY, `${stub.url}/moved`).then(
        () => null,
        (err: unknown) => err as LlmError
      );
      expect(e?.kind).toBe("server");
      expect(e?.message).toMatch(/model list isn't available/);
      expect(e?.detail).toContain("status=404");
    });
  });

  describe("through ChatClient and the agent loop", () => {
    it("ChatClient serves an Anthropic endpoint with the Messages API and leaves the others alone", async () => {
      overrideAnthropicEndpoint(stub.url);
      stub.enqueue({ blocks: [{ type: "text", text: "from anthropic" }] });
      const viaAnthropic = await new ChatClient(KEY, "https://api.anthropic.com").complete(SONNET, [{ role: "user", content: "hi" }], [], () => {});
      expect(viaAnthropic.message.content).toBe("from anthropic");
      expect(stub.messageRequests).toHaveLength(1);

      const calls: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        calls.push(url);
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"from gab"}}]}\n'));
            c.close();
          },
        });
        return { ok: true, body } as unknown as Response;
      });
      try {
        const viaGab = await new ChatClient("gab-key", "https://gab.ai/v1").complete("arya", [{ role: "user", content: "hi" }], [], () => {});
        expect(viaGab.message.content).toBe("from gab");
        expect(calls).toEqual(["https://gab.ai/v1/chat/completions"]);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(stub.messageRequests).toHaveLength(1);
    });

    it("the agent completes a full turn with a real tool call on Anthropic alone", async () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-anthropic-"));
      fs.writeFileSync(path.join(workspace, "notes.txt"), "the launch code is tangerine\n", "utf8");
      overrideAnthropicEndpoint(stub.url);
      // Every outbound request of the turn, whoever makes it.
      const contacted: string[] = [];
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
        const [input] = args;
        contacted.push(input instanceof Request ? input.url : String(input));
        return realFetch(...args);
      });
      const logged: string[] = [];
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
      }
      stub.enqueue(
        {
          blocks: [
            { type: "thinking", thinking: "", signature: "sig-agent" },
            { type: "text", text: "Let me read it." },
            { type: "tool_use", id: "toolu_read", name: "read_file", input: { path: "notes.txt" } },
          ],
          usage: { input_tokens: 900, output_tokens: 40 },
        },
        { blocks: [{ type: "text", text: "The launch code is tangerine." }], usage: { input_tokens: 980, output_tokens: 12 } }
      );

      const events: AgentEvent[] = [];
      try {
        const agent = new Agent({
          apiKey: KEY,
          model: SONNET,
          baseUrl: "https://api.anthropic.com",
          workspaceRoot: workspace,
          requestApproval: async () => "deny",
          onEvent: (e) => events.push(e),
        });
        await agent.send("What is the launch code in notes.txt?");

        const of = <T extends AgentEvent["type"]>(type: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);
        expect(of("error")).toEqual([]);
        expect(of("tool-start").map((e) => e.call)).toEqual([{ name: "read_file", args: { path: "notes.txt" } }]);
        expect(of("tool-result")[0]).toMatchObject({ name: "read_file", isError: false });
        expect(of("tool-result")[0].result).toContain("tangerine");
        expect(of("text-delta").map((e) => e.text).join("")).toBe("Let me read it.The launch code is tangerine.");
        expect(of("agent-done")[0].finalText).toBe("The launch code is tangerine.");
        // Token counts and cost on every response.
        expect(of("turn-done").map((e) => e.usage)).toEqual([
          expect.objectContaining({ prompt_tokens: 900, completion_tokens: 40, cost_usd: 0.0022 }),
          expect.objectContaining({ prompt_tokens: 980, completion_tokens: 12, cost_usd: 0.00208 }),
        ]);

        // The second request carried the tool round in Messages API form.
        const second = stub.messageRequests[1].body;
        expect(second.tools.map((t: { name: string }) => t.name)).toContain("read_file");
        expect(second.messages[1].content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig-agent" });
        expect(second.messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_read" });
        expect(second.messages[2].content[0].content).toContain("tangerine");

        // History stays in the provider-neutral format (a chat survives a provider switch).
        const history = agent.getHistory();
        expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
        expect(history[1].tool_calls?.[0]).toEqual({ id: "toolu_read", type: "function", function: { name: "read_file", arguments: '{"path":"notes.txt"}' } });
        expect(JSON.stringify(history)).not.toContain("sig-agent");

        // Only the Anthropic endpoint was contacted, and the key went nowhere else.
        expect(contacted).toEqual([`${stub.url}/v1/messages`, `${stub.url}/v1/messages`]);
        expect(stub.messageRequests.every((r) => r.headers.authorization === `Bearer ${KEY}`)).toBe(true);
        expect(logged.join("\n")).not.toContain(KEY);
        expect(logged.join("\n")).not.toContain("TESTKEY");
      } finally {
        vi.unstubAllGlobals();
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("an agent turn that fails on Anthropic ends with the plain error, like any provider", async () => {
      overrideAnthropicEndpoint(stub.url);
      stub.enqueue({ status: 401, error: { type: "authentication_error", message: "invalid x-api-key" } });
      const logged: string[] = [];
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : String(a))).join(" ")));
      }
      const events: AgentEvent[] = [];
      const agent = new Agent({ apiKey: KEY, model: SONNET, baseUrl: "https://api.anthropic.com", pureChat: true, requestApproval: async () => "deny", onEvent: (e) => events.push(e) });
      await agent.send("hi");
      expect(events.filter((e) => e.type === "error")).toEqual([
        { type: "error", message: "Your Anthropic API key was rejected. It may be mistyped, revoked or expired — replace it in Settings → Providers." },
      ]);
      expect(logged.join("\n")).toContain("status=401");
      expect(logged.join("\n")).not.toContain(KEY);
    });
  });
});
