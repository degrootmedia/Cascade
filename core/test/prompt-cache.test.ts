/**
 * Prompt caching on the Anthropic path, proven against the stub's cache (which follows the API's documented
 * rules: breakpoints, a 20-block lookback, a minimum length, and refusing more than four breakpoints or a
 * 1-hour one after a 5-minute one).
 *
 * The property that makes caching pay: every request begins, byte for byte, with what the request before it
 * sent up to its last breakpoint, so all of that is read from the cache. The only allowed exception is a
 * compaction (the history really changed), and the log must say so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent.js";
import { breakpoints, prefixDigest, withCacheBreakpoints } from "../src/anthropic-cache.js";
import { overrideAnthropicEndpoint, toAnthropicMessages, toAnthropicTools, type AnthropicRequest } from "../src/anthropic.js";
import type { AgentConfig, AgentEvent, AgentTool, ChatMessage, ToolDefinition } from "../src/types.js";
import { cacheUnits, startAnthropicStub, type AnthropicStub, type StubMessageReply, type StubRequest } from "./helpers/anthropic-stub.mjs";

const KEY = "sk-ant-api03-TESTKEYdoNotUse0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH-AA";
const SONNET = "claude-sonnet-5-5";
const PIXELS = "B".repeat(4_000);
const PICTURE = `data:image/png;base64,${PIXELS}`;

const def = (name: string): ToolDefinition => ({ type: "function", function: { name, description: `The ${name} tool.`, parameters: { type: "object", properties: {} } } });
const tools: Record<string, AgentTool> = {
  look: { requiresApproval: false, definition: def("look"), run: async () => ({ text: "Three files: brief.md, shot-1.png, notes.txt." }) },
  shot: { requiresApproval: false, definition: def("shot"), run: async () => ({ text: "Rendered.", modelImages: [PICTURE] }) },
  // Large enough that four of them push the history over the compaction budget.
  fetch_page: { requiresApproval: false, definition: def("fetch_page"), run: async () => ({ text: `Page text. ${"Lorem ipsum dolor sit amet. ".repeat(1_300)}` }) },
};

const call = (name: string, n: number): StubMessageReply["blocks"][number] => ({ type: "tool_use", id: `toolu_${name}_${n}`, name, input: {} });
const say = (text: string): StubMessageReply => ({ blocks: [{ type: "text", text }] });

let stub: AnthropicStub;
beforeEach(async () => {
  stub = await startAnthropicStub({ cache: true });
  overrideAnthropicEndpoint(stub.url);
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(async () => {
  overrideAnthropicEndpoint(null);
  vi.restoreAllMocks();
  await stub.close();
});

function makeAgent(config: Partial<AgentConfig>, events: AgentEvent[], log: string[]): Agent {
  return new Agent({
    apiKey: KEY,
    model: SONNET,
    baseUrl: "https://api.anthropic.com",
    surface: { systemPrompt: `You make videos.\n${"Follow the house style for every shot. ".repeat(60)}` },
    extraTools: tools,
    visionEnabled: true,
    // A skill the second request names: loaded as a message after the user's, it leaves the tools and the
    // instructions (the cached start of every request) as they were.
    skillRouting: { skills: [{ label: "house:style" }], load: () => `# house:style\n${"Use warm light and slow fades. ".repeat(80)}` },
    requestApproval: async () => "allow",
    onEvent: (e) => events.push(e),
    log: (line) => log.push(line),
    ...config,
  });
}

/** Agent requests carry tools; the compaction call does not. */
const isAgentTurn = (r: StubRequest) => (r.body?.tools ?? []).length > 0;
/** The index of the last unit that passes `test` (core targets ES2022: no findLastIndex). */
const lastIndex = <T>(list: T[], test: (item: T) => unknown): number => {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i;
  return -1;
};
const lastMark = (r: StubRequest) => lastIndex(cacheUnits(r.body), (u) => u.ttl);
const promptOf = (u: { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }) => u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;

/**
 * A session of eight requests from the user: tool rounds, a tool picture, a Stop, four large tool results, and a
 * last request that starts with a compaction.
 */
async function session(config: Partial<AgentConfig>) {
  const events: AgentEvent[] = [];
  const log: string[] = [];
  const agent = makeAgent(config, events, log);
  // Agent turns get the scripted replies in order; the compaction's call (no tools) gets notes.
  const script: StubMessageReply[] = [];
  stub.respond = (body) => (body.tools?.length ? (script.shift() ?? null) : say("Done: looked at the folder, rendered shot 1, read four pages. Files: brief.md, shot-1.png."));
  const enqueue = (...replies: StubMessageReply[]) => script.push(...replies);

  enqueue({ blocks: [{ type: "text", text: "Looking." }, call("look", 1)] }, { blocks: [call("shot", 2)] }, say("Shot 1 is rendered."));
  await agent.send("Look at the folder and render shot 1.");
  enqueue(say("Shot 1 runs two seconds."));
  await agent.send("How long is shot 1? Use the house:style skill from now on.");
  enqueue({ ...say("This takes a while"), delayMs: 40 });
  const slow = agent.send("Render all five shots.");
  setTimeout(() => agent.stop(), 60);
  await slow;
  enqueue({ blocks: [1, 2, 3, 4].map((n) => call("fetch_page", n)) }, say("Read all four pages."));
  await agent.send("Read the four reference pages.");
  enqueue(say("Shot 2 next."));
  await agent.send("What is next?");
  enqueue(say("Fine."));
  await agent.send("Thanks.");
  enqueue(say("Shot 3 is the photograph."));
  await agent.send("And shot 3?");
  // The four pages are old enough to fold now (the newest 8 messages are kept as they are).
  enqueue(say("Good."));
  await agent.send("Good, carry on.");
  return { events, log, agent };
}

describe("prompt caching on the Anthropic path", () => {
  it("marks the last tool and the system block for an hour, and the conversation's end", () => {
    const request: AnthropicRequest = {
      tools: toAnthropicTools([def("b"), def("a")]).tools,
      system: [{ type: "text", text: "Instructions." }],
      messages: toAnthropicMessages([{ role: "user", content: "Hello" }]).messages,
    };
    const before = JSON.stringify(request);
    const marked = withCacheBreakpoints(request, "5m");
    expect(breakpoints(marked)).toEqual(["tools[1] 1h", "system[0] 1h", "messages[0][0] 5m"]);
    // Copies: the request itself, and the blocks it shares with the client's stored replies, are untouched.
    expect(JSON.stringify(request)).toBe(before);
    // The digest of a block does not depend on whether it carries a breakpoint.
    expect(prefixDigest(marked, { turn: 0, block: 0 })).toBe(prefixDigest(request, { turn: 0, block: 0 }));
  });

  it("reads everything the previous request sent from the cache, request after request", async () => {
    const { events, log, agent } = await session({ promptCache: { ttl: "1h" } });
    const sequence = stub.messageRequests.map((r, i) => `${i}: ${(r.body.tools ?? []).length} tools, ${r.body.messages.length} messages, marks ${breakpoints(r.body).join(" ")}`);
    expect(events.filter((e) => e.type === "error").map((e) => (e as { message: string }).message), sequence.join("\n")).toEqual(["Stopped by user."]);

    const all = stub.messageRequests;
    const turns = all.filter(isAgentTurn);
    const summaryAt = all.findIndex((r) => !isAgentTurn(r));
    expect(summaryAt, log.filter((l) => !l.startsWith("cache:")).join("\n")).toBeGreaterThan(0); // the last request compacted first
    const afterCompaction = all.slice(summaryAt + 1).find(isAgentTurn)!;

    for (const r of all) expect(breakpoints(r.body).length).toBeLessThanOrEqual(4);
    // One-off calls (the compaction's notes) are never marked.
    expect(breakpoints(all[summaryAt].body)).toEqual([]);
    for (const r of turns) {
      const marks = breakpoints(r.body);
      expect(marks.slice(0, 2)).toEqual([`tools[${r.body.tools.length - 1}] 1h`, "system[0] 1h"]);
      // The conversation's end is always marked; the previous request's end too, when it is not the same block.
      expect(marks.length).toBeGreaterThanOrEqual(3);
      expect(marks.at(-1)).toMatch(/^messages\[\d+\]\[\d+\] 1h$/);
    }

    for (let i = 1; i < turns.length; i++) {
      const prev = turns[i - 1];
      const cur = turns[i];
      const at = lastMark(prev);
      const same = cacheUnits(cur.body)[at]?.prefix === cacheUnits(prev.body)[at].prefix;
      if (cur === afterCompaction) {
        expect(same).toBe(false);
        // Tools and instructions are the same after a compaction: only the conversation is written again.
        const fixed = lastIndex(cacheUnits(prev.body), (u) => u.where === "system");
        expect(cacheUnits(cur.body)[fixed].prefix).toBe(cacheUnits(prev.body)[fixed].prefix);
        expect(cur.cacheUsage!.cache_read_input_tokens).toBe(cacheUnits(cur.body)[fixed].tokens);
      } else {
        expect(same, `request ${i + 1} begins with what request ${i} sent`).toBe(true);
        // ...so all of it is read from the cache.
        expect(cur.cacheUsage!.cache_read_input_tokens).toBe(cacheUnits(prev.body)[at].tokens);
      }
    }
    expect(log.filter((l) => l.startsWith("cache: the conversation before this request changed"))).toHaveLength(1);

    // Nothing Cascade keeps carries a breakpoint.
    expect(JSON.stringify(agent.getHistory())).not.toContain("cache_control");
    // The routed skill was in the conversation (and went with the compaction).
    expect(turns.some((r) => JSON.stringify(r.body.messages).includes("[Skill loaded by Cascade: house:style"))).toBe(true);
    expect(JSON.stringify(afterCompaction.body.messages)).not.toContain("[Skill loaded by Cascade: house:style");
  });

  it("reports what the API reported: the usage events add up to the stub's own figures", async () => {
    const { events } = await session({ promptCache: { ttl: "1h" } });
    const all = stub.messageRequests;
    const stopped = all.find((r) => JSON.stringify(r.body.messages.at(-1)).includes("Render all five shots"))!;
    const answered = all.filter((r) => r !== stopped);
    const reported = events.flatMap((e) => (e.type === "turn-done" || e.type === "usage" ? [e.usage] : []));
    expect(reported).toHaveLength(answered.length);
    const sum = (f: (u: Record<string, number>) => number, list: Array<Record<string, number>>) => list.reduce((n, u) => n + f(u), 0);
    const stubbed = answered.map((r) => r.cacheUsage! as unknown as Record<string, number>);
    expect(sum((u) => u.prompt_tokens, reported as never)).toBe(sum(promptOf as never, stubbed));
    expect(sum((u) => u.cache_read_input_tokens, reported as never)).toBe(sum((u) => u.cache_read_input_tokens, stubbed));
    expect(sum((u) => u.cache_creation_input_tokens, reported as never)).toBe(sum((u) => u.cache_creation_input_tokens, stubbed));
  });

  it("costs much less than the same session without caching", async () => {
    const cost = (events: AgentEvent[]) => events.reduce((n, e) => n + (e.type === "turn-done" || e.type === "usage" ? (e.usage.cost_usd ?? 0) : 0), 0);
    const cached = await session({ promptCache: { ttl: "1h" } });
    stub.cache = true; // empty again
    const plain = await session({});
    for (const r of stub.messageRequests.slice(-12)) expect(JSON.stringify(r.body)).not.toContain("cache_control");
    const ratio = cost(cached.events) / cost(plain.events);
    expect(ratio).toBeLessThan(0.6);
  });

  it("a rebuilt connection (Chat's Stop, a settings change, a restart) says in the log what it writes again (review, 2026-12-05)", async () => {
    // Replies with thinking: a new connection has not got their stored blocks, so it sends them differently.
    const thought = (text: string): StubMessageReply => ({ blocks: [{ type: "thinking", thinking: "Hmm.", signature: "sig" }, { type: "text", text }] });
    stub.enqueue(thought("One."), thought("Two."), say("Three."));
    const logA: string[] = [];
    const a = makeAgent({ promptCache: { ttl: "1h" } }, [], logA);
    // A new chat's first request is not a rebuilt connection, even with a skill loaded after the user's message.
    await a.send("Use the house:style skill. First.");
    await a.send("Second.");
    const logB: string[] = [];
    const b = makeAgent({ promptCache: { ttl: "1h" } }, [], logB);
    b.loadHistory(a.getHistory());
    await b.send("Third.");
    const [, , third] = stub.messageRequests;
    // The new connection read the tools and instructions but wrote the conversation again, and its log says so.
    expect(third.cacheUsage!.cache_read_input_tokens).toBeGreaterThan(0);
    expect(third.cacheUsage!.cache_creation_input_tokens).toBeGreaterThan(0);
    expect(logA.filter((l) => l.startsWith("cache:"))).toEqual([]);
    expect(logB.filter((l) => l.startsWith("cache:"))).toEqual([
      "cache: the first request of a new connection to Anthropic (after a Stop, a settings change or a restart), in a conversation with 2 earlier replies: the part the API still has cached is read, the rest is written to the cache again",
    ]);
  });

  it("a 5-minute conversation keeps the tools and instructions for an hour", async () => {
    await session({ promptCache: { ttl: "5m" } });
    const marks = breakpoints(stub.messageRequests.find(isAgentTurn)!.body);
    expect(marks.slice(0, 2).every((m) => m.endsWith(" 1h"))).toBe(true);
    expect(marks.slice(2).every((m) => m.endsWith(" 5m"))).toBe(true);
  });
});

describe("caching is only for the Anthropic API", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("an OpenAI-compatible provider never gets cache fields, even with caching on", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hi." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
    const events: AgentEvent[] = [];
    const agent = makeAgent({ baseUrl: "https://gab.ai/v1", model: "m", promptCache: { ttl: "1h" } }, events, []);
    await agent.send("Hello");
    await agent.send("Again");
    expect(bodies).toHaveLength(2);
    for (const b of bodies) expect(b).not.toContain("cache_control");
  });
});

/** The history is never marked, so a test of `getHistory` alone could miss a marker left on a stored reply. */
describe("stored replies stay unmarked", () => {
  it("a reply's own blocks, sent again, carry a breakpoint only where this request puts one", async () => {
    const events: AgentEvent[] = [];
    const agent = makeAgent({ promptCache: { ttl: "1h" } }, events, []);
    stub.enqueue({ blocks: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "Looking." }, call("look", 1)] }, say("Done."));
    await agent.send("Look.");
    stub.enqueue(say("Yes."));
    await agent.send("Sure?");
    const [first, second, third] = stub.messageRequests;
    // The reply's text block was the tail of no request, so it never carries a breakpoint.
    const assistant = (r: StubRequest) => r.body.messages.find((m: ChatMessage) => m.role === "assistant");
    expect(first.body.messages).toHaveLength(1);
    expect(JSON.stringify(assistant(second))).not.toContain("cache_control");
    expect(JSON.stringify(assistant(third))).not.toContain("cache_control");
    expect(breakpoints(third.body)).toHaveLength(4);
  });
});
