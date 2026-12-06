/**
 * Compaction at a set threshold, and what survives it however poor the notes are.
 *
 * The notes come from a cheap model and can leave out anything. What a long session cannot lose is kept by the
 * app instead, next to them: the paths and ids the folded steps used, the unfinished items of the to-do list, the
 * active goal and the skills read. The user's own replies ("option 2") are kept word for word as before.
 * Compaction runs when a request starts, never on the request being worked on, except past twice the threshold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent.js";
import { NOTES_HEADER, RECORD_HEADER, applyCompaction, planCompaction, summaryPrompt } from "../src/compact.js";
import type { AgentConfig, AgentEvent, AgentTool, ChatMessage } from "../src/types.js";

type Reply = { text?: string; calls?: Array<{ name: string; args?: Record<string, unknown> }> };
const state = { sent: [] as string[], summaries: [] as string[], script: [] as Reply[] };

/** A poor summarizer: it remembers nothing that matters. */
const POOR_NOTES = "Worked on the site for a while.";

function endpoint(_url: string, init: { body: string }): Response {
  const body = JSON.parse(init.body) as { stream?: boolean; messages: ChatMessage[] };
  const text = JSON.stringify(body.messages);
  if (!body.stream) {
    state.summaries.push(text);
    return { ok: true, json: async () => ({ choices: [{ message: { content: POOR_NOTES } }] }) } as unknown as Response;
  }
  state.sent.push(text);
  const reply = state.script.shift() ?? { text: "Done." };
  const delta = reply.calls
    ? { tool_calls: reply.calls.map((c, index) => ({ index, id: `call_${state.sent.length}_${index}`, function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) }
    : { content: reply.text };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
      c.close();
    },
  });
  return { ok: true, status: 200, body: stream } as unknown as Response;
}

const tool = (name: string, result: string, requiresApproval = false): AgentTool => ({
  requiresApproval,
  definition: { type: "function", function: { name, description: name, parameters: { type: "object", properties: {} } } },
  run: async () => ({ text: result }),
});
const tools: Record<string, AgentTool> = {
  save_file: tool("save_file", "Saved.", true),
  look: tool("look", `Page. ${"Lorem ipsum dolor sit amet. ".repeat(400)}`),
  skim: tool("skim", `Page. ${"Lorem ipsum dolor sit amet. ".repeat(140)}`),
  todo_write: tool("todo_write", "Updated."),
  goal_set: tool("goal_set", "Goal set."),
  read_skill: tool("read_skill", "Skill: build landing pages with a hero, pricing and a footer."),
};

function makeAgent(config: Partial<AgentConfig>, events: AgentEvent[] = [], log: string[] = []): Agent {
  return new Agent({
    apiKey: "k",
    model: "m",
    baseUrl: "https://llm.test/v1",
    surface: { systemPrompt: "You build websites." },
    extraTools: tools,
    requestApproval: async () => "allow",
    onEvent: (e) => events.push(e),
    log: (line) => log.push(line),
    ...config,
  });
}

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

/** A session that sets a goal, a to-do list, writes two files, reads a skill, asks a question, and then reads a lot. */
async function session(agent: Agent, readingTurns: number) {
  state.script = [
    {
      calls: [
        { name: "goal_set", args: { goal: "Ship the Lighthouse landing page" } },
        { name: "todo_write", args: { items: [{ text: "Write the hero", status: "done" }, { text: "Write the pricing table", status: "running" }, { text: "Deploy to staging", status: "todo" }] } },
        { name: "save_file", args: { path: "site/index.html" } },
        { name: "save_file", args: { path: "site/pricing.html" } },
        { name: "read_skill", args: { name: "web:landing" } },
      ],
    },
    { text: "Which layout for pricing: option 1 (cards) or option 2 (a table)?" },
  ];
  await agent.send("Build the landing page.");
  state.script = [{ text: "A table it is." }];
  await agent.send("option 2");
  for (let i = 1; i <= readingTurns; i++) {
    state.script = [{ calls: [{ name: "look", args: { url: `https://ref.test/page-${i}` } }] }, { text: `Read page ${i}.` }];
    await agent.send(`Read reference page ${i}.`);
  }
}

describe("what a compaction keeps however poor its notes", () => {
  it("paths, ids, unfinished to-dos, the goal, the skills and the user's choice reach the model after three compactions", async () => {
    const events: AgentEvent[] = [];
    // 5,000 tokens: about 20,000 characters, so the reading compacts again and again.
    const agent = makeAgent({ compactAtTokens: 5_000 }, events);
    await session(agent, 12);
    expect(state.summaries.length, "compacted at least three times").toBeGreaterThanOrEqual(3);

    const last = state.sent[state.sent.length - 1];
    // The first steps were folded long ago, into notes that say nothing about them.
    expect(last).not.toContain("call_1_2");
    expect(last).toContain(POOR_NOTES);
    for (const kept of ["site/index.html", "site/pricing.html", "web:landing", "Ship the Lighthouse landing page", "Write the pricing table", "Deploy to staging", "option 2", "https://ref.test/page-1"]) {
      expect(last, kept).toContain(kept);
    }
    // Finished to-do items are not pending work.
    expect(last).not.toMatch(/Write the hero/);
    // One set of notes, its record carried forward each time.
    expect(last.split(NOTES_HEADER).length - 1).toBe(1);
    expect(last.split(RECORD_HEADER).length - 1).toBe(1);
  });

  it("asks for notes under fixed headings", () => {
    const prompt = JSON.stringify(summaryPrompt([{ role: "assistant", content: "Did things." }]));
    for (const heading of ["Done:", "Decisions:", "Files and ids:", "Problems and fixes:", "Unfinished:"]) expect(prompt).toContain(heading);
  });
});

describe("when compaction runs", () => {
  it("compacts at the threshold it is given, in tokens", async () => {
    const small = makeAgent({ compactAtTokens: 5_000 });
    await session(small, 4);
    expect(state.summaries.length).toBeGreaterThan(0);
    state.summaries = [];
    // The same session at the default threshold (30,000 tokens) is not compacted.
    const large = makeAgent({});
    await session(large, 4);
    expect(state.summaries).toEqual([]);
  });

  it("does not fold the steps of the request being worked on until they pass twice the threshold", async () => {
    const events: AgentEvent[] = [];
    const log: string[] = [];
    const agent = makeAgent({ compactAtTokens: 5_000 }, events, log);
    await session(agent, 0);
    const before = state.sent.length;
    // One long request of twelve steps, each adding about 4,000 characters (a fifth of the threshold).
    state.script = [...Array.from({ length: 12 }, (_, i) => ({ calls: [{ name: "skim", args: { url: `https://ref.test/long-${i}` } }] })), { text: "Read them all." }];
    await agent.send("Read the twelve pages, one by one.");
    // Past the threshold at its sixth step, it is not compacted there; it is once its steps pass twice the
    // threshold (40,000 characters, at the tenth), and only then.
    const compactedAt = state.sent.findIndex((text, i) => i >= before && text.includes(NOTES_HEADER)) - before;
    expect(compactedAt).toBeGreaterThanOrEqual(10);
    expect(state.summaries.length).toBe(1);
    // The chat says the request's own steps were folded.
    const notice = events.find((e): e is Extract<AgentEvent, { type: "notice" }> => e.type === "notice" && e.tone === "info");
    expect(notice?.text).toMatch(/Of the replaced steps, \d+ (was a step|were steps) of the request in progress/);
    expect(log.some((l) => /^compacted .*of them steps of the request in progress/.test(l))).toBe(true);
    // The request itself is kept as it is.
    expect(state.sent[state.sent.length - 1]).toContain("Read the twelve pages, one by one.");
  });
});

describe("the record carried forward", () => {
  it("is parsed back from the notes and merged with what the next compaction folds", () => {
    const call = (id: string, name: string, args: Record<string, unknown>): ChatMessage => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    const answer = (id: string): ChatMessage => ({ role: "tool", tool_call_id: id, content: "ok" });
    const filler = (i: number): ChatMessage[] => [{ role: "user", content: `Step ${i}.` }, { role: "assistant", content: "x".repeat(4_000) }];
    let history: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "Start." },
      call("a", "save_file", { path: "a.txt", shotId: "sh_1" }),
      answer("a"),
      ...Array.from({ length: 8 }, (_, i) => filler(i)).flat(),
    ];
    const first = planCompaction(history, 10_000)!;
    expect(first.record.used).toEqual([
      { value: "a.txt", tools: ["save_file"] },
      { value: "sh_1", tools: ["save_file"] },
    ]);
    // The notes say nothing; the next compaction finds the record in them, and adds what it folds.
    history = [...applyCompaction(first, "nothing"), call("b", "save_file", { path: "b.txt" }), answer("b"), ...Array.from({ length: 8 }, (_, i) => filler(10 + i)).flat()];
    const second = planCompaction(history, 10_000)!;
    expect(second.record.used.map((u) => u.value)).toEqual(["a.txt", "sh_1", "b.txt"]);
    expect(JSON.stringify(applyCompaction(second, "nothing"))).toContain("- a.txt (save_file)");
  });

  it("keeps the paths and ids inside nested arguments (Mograph's spec tools) and the goal's production (review, 2026-12-05)", () => {
    const call = (id: string, name: string, args: Record<string, unknown>): ChatMessage => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    const answer = (id: string): ChatMessage => ({ role: "tool", tool_call_id: id, content: "ok" });
    const filler = (i: number): ChatMessage[] => [{ role: "user", content: `Step ${i}.` }, { role: "assistant", content: "x".repeat(4_000) }];
    const history: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "Start." },
      call("a", "mograph_set_spec", { spec: { elements: [{ id: "hero-title", text: "Metro 2033" }, { id: "logo", src: "assets/logo.png" }] } }),
      answer("a"),
      call("b", "mograph_patch_spec", { ops: [{ op: "replace", path: "/elements/1/src", value: "assets/logo-dark.png" }] }),
      answer("b"),
      call("c", "goal_set", { goal: "Ship the trailer", productionId: "prod_42" }),
      answer("c"),
      call("d", "todo_write", { items: [{ id: "1", text: "Render", status: "todo" }] }),
      answer("d"),
      // Second review (2026-12-05): file paths in a list under a key that names no path.
      call("e", "mograph_generate_images", { images: [{ prompt: "a cat", references: ["assets/photo-of-cat.jpg"] }] }),
      answer("e"),
      call("f", "cascade_generate_video", { shotId: "s1", references: ["C:/films/spot/boards/s1.png"] }),
      answer("f"),
      ...Array.from({ length: 8 }, (_, i) => filler(i)).flat(),
    ];
    const used = planCompaction(history, 10_000)!.record.used;
    const values = used.map((u) => u.value);
    expect(values).toEqual(expect.arrayContaining(["hero-title", "logo", "assets/logo.png", "assets/logo-dark.png", "prod_42", "assets/photo-of-cat.jpg", "s1", "C:/films/spot/boards/s1.png"]));
    expect(values).not.toContain("a cat");
    expect(used.find((u) => u.value === "prod_42")?.tools).toEqual(["goal_set"]);
    expect(used.find((u) => u.value === "assets/logo-dark.png")?.tools).toEqual(["mograph_patch_spec"]);
    // Not paths: the goal's own words, element text, and the to-do list's item numbers (the list is kept on its own).
    expect(values).not.toContain("Ship the trailer");
    expect(values).not.toContain("Metro 2033");
    expect(values).not.toContain("1");
  });
});
