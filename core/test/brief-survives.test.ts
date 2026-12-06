/**
 * The brief a user starts a session with must reach the model for the whole
 * session, whatever compaction does to the turns around it.
 *
 * What happened (2026-12-04): a 1,547 character brief for five shots lost
 * everything after 0:06. Compaction cut each old message to 1,000 characters,
 * had a small model summarize what was left and removed the original. A render
 * screenshot counted at its base64 length, so this happened during the very
 * first request. These tests read what goes out on the wire.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Agent } from "../src/agent.js";
import { overrideAnthropicEndpoint } from "../src/anthropic.js";
import {
  DEFAULT_CHAR_BUDGET,
  EARLIER_MARK,
  NOTES_HEADER,
  OLD_SUMMARY_HEADER,
  SHORTENED_MARK,
  STOPPED_NOTE,
  compactionNotice,
  historySize,
  planCompaction,
  restoreUserMessages,
  stopMessages,
} from "../src/compact.js";
import { toolImageContent, type AgentConfig, type AgentEvent, type AgentTool, type ChatMessage } from "../src/types.js";
import { startAnthropicStub, type AnthropicStub } from "./helpers/anthropic-stub.mjs";

/** Five shots in ten seconds, as long as the real one: shot 4 starts near character 1,000. */
export const BRIEF = `UNDERGROUND - TEST SCRIPT 1: 2D GRUNGE
Motion test - 10 seconds
Style: torn pages from old books, rough hand-drawn ink maps, sepia photographs, paper grain, dust, projector flicker.
Intended path: 2D HTML/DOM animation.

Voiceover (read slow and low, one line across the whole piece):
"Twenty years ago the lights went out. Now we live below, in the tunnels, and the line is all that is left of the city."

Shot 1: 0:00-0:02
A torn page from an old book fills the frame, edges burned, heavy paper grain. One line types itself across it. Dust motes drift. The page trembles slightly, like an old projector.

Shot 2: 0:02-0:04
A hand-drawn map of the line in rough ink slides in over the page. A red route draws itself from the first station. Station names in rough hand lettering. A compass rose spins into place.

Shot 3: 0:04-0:06
A sepia photograph slides in with a projector flicker: a station platform, people huddled around a barrel fire. The photo corners are curled and scorched.

Shot 4: 0:06-0:08
Torn paper collage: a hand-drawn gas mask sketch, a few bullets, a pocket watch. The pieces stagger in and settle with slight parallax. A faint counter tick.

Shot 5: 0:08-0:10
Title card in stencil type stamps onto a grunge paper texture. The subtitle fades in below it: "One way out." Paper dust settles.`;

/** One of the app's render screenshots, as the model gets it: about 250 KB of base64. */
const PIXELS = "A".repeat(250_000);
const SCREENSHOT = `data:image/jpeg;base64,${PIXELS}`;

/** What one request carried, as JSON with the screenshots left out (they are large). */
const wire = (messages: unknown) => JSON.stringify(messages).replaceAll(PIXELS, "<pixels>");
const inJson = (s: string) => JSON.stringify(s).slice(1, -1);
/** Whether a request carried `s` (boolean, so a failure doesn't print the request). */
const carried = (text: string, s: string) => text.includes(inJson(s));

type Reply = { text?: string; call?: string };
const state = { sent: [] as string[], summaries: [] as string[], script: [] as Reply[] };

/** A fair summarizer: it names every shot it was shown, and nothing it was not. */
const summarize = (text: string) => {
  state.summaries.push(text);
  const shots = [...new Set(text.match(/Shot \d/g) ?? [])].join(", ");
  return `Rendered several versions${shots ? ` of ${shots}` : ""}; the last one has no problems.`;
};

/** An OpenAI-compatible endpoint: agent turns stream, summaries (no `stream`) come back whole. */
function endpoint(_url: string, init: { body: string }): Response {
  const body = JSON.parse(init.body) as { stream?: boolean; messages: ChatMessage[] };
  const text = wire(body.messages);
  if (!body.stream) {
    return { ok: true, json: async () => ({ choices: [{ message: { content: summarize(text) } }] }) } as unknown as Response;
  }
  state.sent.push(text);
  const reply = state.script.shift() ?? { text: "Done." };
  const delta = reply.call
    ? { tool_calls: [{ index: 0, id: `call_${state.sent.length}`, function: { name: reply.call, arguments: "{}" } }] }
    : { content: reply.text };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
      c.close();
    },
  });
  return { ok: true, status: 200, body: stream } as unknown as Response;
}

/** A tool that renders the video and shows the model the result. */
const render: AgentTool = {
  requiresApproval: false,
  definition: { type: "function", function: { name: "render", description: "Render the video", parameters: { type: "object", properties: {} } } },
  run: async () => ({ text: "Saved. The render check found no problems.", modelImages: [SCREENSHOT, SCREENSHOT] }),
};

function makeAgent(config: Partial<AgentConfig> = {}, events: AgentEvent[] = [], log: string[] = []): Agent {
  return new Agent({
    apiKey: "k",
    model: "m",
    baseUrl: "https://llm.test/v1",
    surface: { systemPrompt: "You make videos." },
    extraTools: { render },
    visionEnabled: true,
    requestApproval: async () => "allow",
    onEvent: (e) => events.push(e),
    log: (line) => log.push(line),
    ...config,
  });
}

const renders = (n: number): Reply[] => Array.from({ length: n }, () => ({ call: "render" }));
const LONG_REPLY = `${"Notes on what changed. ".repeat(300)}`;

beforeEach(() => {
  state.sent = [];
  state.summaries = [];
  state.script = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => endpoint(url, init));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The Mograph session: the brief, then twelve revisions of five renders each. */
async function revisionSession(agent: Agent, revisions = 12) {
  state.script = [...renders(6), { text: "Version 1." }];
  await agent.send(BRIEF);
  for (let i = 1; i <= revisions; i++) {
    state.script = [...renders(5), { text: `Version ${i + 1}. ${LONG_REPLY}` }];
    await agent.send(`Revision ${i}: make it darker.`);
  }
}

describe("the original brief", () => {
  it("is what the model gets on every call of the first request, screenshots and all", async () => {
    const agent = makeAgent();
    state.script = [...renders(7), { text: "Your video is ready." }];
    await agent.send(BRIEF);
    expect(state.sent.length).toBe(8);
    const without = state.sent.map((text, i) => (carried(text, BRIEF) ? null : i + 1)).filter(Boolean);
    expect(without, "model calls that did not get the whole brief").toEqual([]);
    expect(state.summaries.length, "eight renders are not a long session").toBe(0);
  });

  it("is still there, word for word, at the end of a long revision session", async () => {
    const events: AgentEvent[] = [];
    const log: string[] = [];
    const agent = makeAgent({}, events, log);
    await revisionSession(agent);
    expect(state.summaries.length, "this session must be long enough to be compacted").toBeGreaterThan(0);
    const last = state.sent[state.sent.length - 1];
    expect(carried(last, "Shot 5: 0:08-0:10"), "the last call has the shots after 0:06").toBe(true);
    expect(carried(last, BRIEF), "the last call has the whole brief").toBe(true);
    const lost = Array.from({ length: 12 }, (_, i) => `Revision ${i + 1}: make it darker.`).filter((r) => !carried(last, r));
    expect(lost, "what the user asked for since then").toEqual([]);
    // Every call of the session had it.
    expect(state.sent.filter((text) => !carried(text, BRIEF)).length).toBe(0);

    // The summarizer was not given the brief to rewrite: it saw it only as the user's kept message.
    expect(carried(last, NOTES_HEADER)).toBe(true);
    expect(carried(last, "If the user asks what you still have of this conversation, tell them:")).toBe(true);

    // What compaction did is visible in the chat and in the log.
    const notices = events.filter((e): e is Extract<AgentEvent, { type: "notice" }> => e.type === "notice");
    expect(notices.length).toBe(state.summaries.length);
    expect(notices[0]).toMatchObject({ tone: "info" });
    expect(notices[0].text).toMatch(/^To save space, \d+ earlier steps were replaced by notes\. All \d+ of your messages are kept word for word\./);
    expect(notices[0].detail).toContain("Rendered several versions");
    // The calls that wrote the notes are reported, so their cost is counted.
    expect(events.filter((e) => e.type === "usage" && e.purpose === "compaction" && e.model === "m").length).toBe(state.summaries.length);
    expect(events.filter((e) => e.type === "turn-done").every((e) => e.type === "turn-done" && e.model === "m")).toBe(true);
    expect(log.filter((l) => l.startsWith("compacted ")).length).toBe(state.summaries.length);
    expect(log.filter((l) => l.startsWith("request to m: ")).length).toBe(state.sent.length);
    expect(log[log.length - 1]).toMatch(/13 messages from the user \([\d,]+ characters, all whole\); [1-9]\d* compaction notes?;/);
    // The log has counts, never what anyone wrote.
    expect(log.some((l) => l.includes("Shot") || l.includes("darker") || l.includes("Notes on what changed"))).toBe(false);
  });

  it("survives the same session over the Anthropic API", async () => {
    vi.unstubAllGlobals();
    const stub: AnthropicStub = await startAnthropicStub();
    overrideAnthropicEndpoint(stub.url);
    let calls = 0;
    const requests: string[] = [];
    stub.respond = (body: { messages: unknown[]; tools?: unknown[] }) => {
      const text = wire(body.messages);
      // The agent's calls offer its tools; a summary request has none.
      if (!body.tools?.length) return { blocks: [{ type: "text", text: summarize(text) }] };
      requests.push(text);
      const reply = state.script.shift() ?? { text: "Done." };
      return { blocks: [reply.call ? { type: "tool_use", id: `toolu_${++calls}`, name: reply.call, input: {} } : { type: "text", text: reply.text ?? "" }] };
    };
    try {
      const events: AgentEvent[] = [];
      const agent = makeAgent({ apiKey: "sk-ant-test", model: "claude-sonnet-5-5", baseUrl: "https://api.anthropic.com" }, events);
      await revisionSession(agent, 8);
      expect(events.filter((e) => e.type === "error")).toEqual([]);
      expect(state.summaries.length).toBeGreaterThan(0);
      const last = requests[requests.length - 1];
      expect(carried(last, BRIEF), "the last call has the whole brief").toBe(true);
      expect(Array.from({ length: 8 }, (_, i) => carried(last, `Revision ${i + 1}: make it darker.`))).toEqual(Array(8).fill(true));
      expect(requests.filter((text) => !carried(text, BRIEF)).length).toBe(0);
    } finally {
      overrideAnthropicEndpoint(null);
      await stub.close();
    }
  }, 60_000);
});

describe("Chat has the same compaction", () => {
  it("keeps the first message of a long plain chat, word for word", async () => {
    const agent = makeAgent({ pureChat: true, surface: undefined, extraTools: undefined });
    await agent.send(BRIEF);
    for (let i = 1; i <= 14; i++) {
      state.script = [{ text: `Answer ${i}. ${"A long explanation. ".repeat(500)}` }];
      await agent.send(`Question ${i}: what about shot ${(i % 5) + 1}?`);
    }
    expect(state.summaries.length, "a long chat is compacted").toBeGreaterThan(0);
    const last = state.sent[state.sent.length - 1];
    expect(carried(last, BRIEF)).toBe(true);
    expect(Array.from({ length: 14 }, (_, i) => carried(last, `Question ${i + 1}: what about shot ${((i + 1) % 5) + 1}?`))).toEqual(Array(14).fill(true));
  });

  it("a stopped request is marked as stopped, so the next message is not read as part of it", async () => {
    const agent = makeAgent();
    // The stream fails once the user has pressed Stop.
    vi.stubGlobal("fetch", async () => {
      agent.stop();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    await agent.send(BRIEF);
    const history = agent.getHistory();
    expect(history.map((m) => m.content)).toEqual([BRIEF, STOPPED_NOTE]);
  });

  it("a request stopped while a tool runs gets a result for that call, so the history stays valid", () => {
    const history: ChatMessage[] = [
      { role: "user", content: BRIEF },
      { role: "assistant", content: null, tool_calls: ["a", "b"].map((id) => ({ id, type: "function" as const, function: { name: "render", arguments: "{}" } })) },
      { role: "tool", tool_call_id: "a", content: "Saved." },
    ];
    const added = stopMessages(history);
    expect(added).toEqual([
      { role: "tool", tool_call_id: "b", content: expect.stringContaining("the user stopped the request") },
      { role: "assistant", content: STOPPED_NOTE },
    ]);
    expect(stopMessages([...history, ...added])).toEqual([]);
  });
});

describe("compaction's limits", () => {
  const system: ChatMessage = { role: "system", content: "sys" };
  const step = (i: number, size = 2_000): ChatMessage[] => [
    { role: "assistant", content: null, tool_calls: [{ id: `c${i}`, type: "function", function: { name: "render", arguments: "{}" } }] },
    { role: "tool", tool_call_id: `c${i}`, content: "x".repeat(size) },
  ];

  it("a paste too long to keep whole keeps its beginning and end, marked where text is left out", () => {
    const paste = `START ${"y".repeat(300_000)} END`;
    const history: ChatMessage[] = [system, { role: "user", content: paste }, ...Array.from({ length: 10 }, (_, i) => step(i, 5_000)).flat(), { role: "user", content: "next" }, ...step(99)];
    const plan = planCompaction(history)!;
    const kept = String(plan.kept[0].content);
    expect(kept.startsWith(`${EARLIER_MARK}\nSTART `)).toBe(true);
    expect(kept.endsWith(" END")).toBe(true);
    expect(kept).toContain(SHORTENED_MARK);
    expect(kept.length).toBeLessThan(100_100);
    expect(plan.stats.shortened).toBe(1);
    expect(compactionNotice(plan.stats)).toContain("1 very long one was shortened");
  });

  it("many pictures are compacted before a request carries too many", () => {
    const shot = (i: number): ChatMessage[] => [...step(i, 10), { role: "user", content: toolImageContent([SCREENSHOT.slice(0, 1000)]) }];
    const history: ChatMessage[] = [system, { role: "user", content: BRIEF }, ...Array.from({ length: 55 }, (_, i) => shot(i)).flat()];
    expect(historySize(history)).toBeLessThan(DEFAULT_CHAR_BUDGET);
    expect(planCompaction(history)).not.toBeNull();
  });

  it("one long request is not compacted over and over when there is little left to fold", () => {
    const history: ChatMessage[] = [system, { role: "user", content: "z".repeat(200_000) }, ...Array.from({ length: 6 }, (_, i) => step(i, 100)).flat()];
    expect(planCompaction(history)).toBeNull();
  });
});

describe("a session compacted before the fix", () => {
  // What the metro project held: the summary of a brief cut at 1,000 characters, and the user's later messages.
  const legacy: ChatMessage[] = [
    { role: "user", content: `${OLD_SUMMARY_HEADER}\nThe user's brief was cut off after shot 3 (0:04-0:06); asked them for the rest.` },
    { role: "assistant", content: "The brief appears truncated after 0:06. Could you resend it?" },
    { role: "user", content: "Revision 2: make it darker.\n\n[Project state, added by the app]\nScene: 3 shots" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "render", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "Saved." },
    { role: "user", content: toolImageContent([SCREENSHOT]) },
    { role: "assistant", content: "Darker now." },
  ];
  const said = [BRIEF, "Revision 1: slower.", "Revision 2: make it darker."];

  it("gets back the user's messages the chat still shows, in order, in front of the old notes", () => {
    const restored = restoreUserMessages(legacy, said);
    expect(restored.slice(0, 2)).toEqual([
      { role: "user", content: `${EARLIER_MARK}\n${BRIEF}` },
      { role: "user", content: `${EARLIER_MARK}\nRevision 1: slower.` },
    ]);
    const notes = String(restored[2].content);
    expect(notes.startsWith(NOTES_HEADER)).toBe(true);
    expect(notes).toContain("Their 2 messages are back above, complete.");
    expect(notes).toContain("Ignore anything in the notes that says the user's text was cut off");
    expect(notes).toContain("The user's brief was cut off after shot 3");
    // The rest is as it was; "Revision 2" is not doubled.
    expect(restored.slice(3)).toEqual(legacy.slice(1));
    // It runs once: the history it gives back is left alone.
    expect(restoreUserMessages(restored, said)).toBe(restored);
  });

  it("leaves any other history alone", () => {
    expect(restoreUserMessages([], [BRIEF])).toEqual([]);
    const history: ChatMessage[] = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }];
    expect(restoreUserMessages(history, ["earlier", "hi"])).toBe(history);
  });

  it("then reaches the model with the whole brief", async () => {
    const agent = makeAgent();
    agent.loadHistory(restoreUserMessages(legacy, said));
    await agent.send("Revision 3: and the title bigger.");
    expect(carried(state.sent[0], BRIEF)).toBe(true);
  });
});
