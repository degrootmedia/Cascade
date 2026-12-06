/**
 * Explicit skill routing: a request loads a skill only when it names one, or says one of the trigger phrases of a
 * skill marked for that; the chat and the log say which and why; the skill leaves at the next compaction.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent.js";
import { applyCompaction, planCompaction, summaryPrompt } from "../src/compact.js";
import { SKILL_HEADER, routeSkill, routedSkillOf, type RoutableSkill } from "../src/skill-router.js";
import type { AgentEvent, ChatMessage } from "../src/types.js";

const FILM: RoutableSkill = {
  label: "production:film",
  autoTriggers: ["make a short film", "create a film", "storyboard a script", "animate a script", "use cascade productions", "use the production assistant"],
  notFor: ["motion graphic", "motion graphics", "title card", "logo animation", "explainer"],
};
const SKILLS: RoutableSkill[] = [FILM, { label: "spec:research" }, { label: "web:landing" }];

describe("which skill a request loads", () => {
  it("a short motion graphic loads nothing", () => {
    expect(routeSkill("make a 10-second motion graphic", SKILLS)).toBeNull();
    expect(routeSkill("Make a short film-style motion graphic for the launch", SKILLS)).toBeNull();
    expect(routeSkill("Animate a title card with film grain", SKILLS)).toBeNull();
  });

  it("a film request loads the film skill, and says why", () => {
    expect(routeSkill("Make a short film about a lighthouse keeper", SKILLS)).toEqual({
      skill: "production:film",
      how: "trigger",
      reason: 'your message says "Make a short film"',
    });
    expect(routeSkill("can you storyboard a\nscript I wrote?", SKILLS)?.skill).toBe("production:film");
  });

  it("matches whole words only", () => {
    expect(routeSkill("make a short filmstrip of the logo", SKILLS)).toBeNull();
    expect(routeSkill("recreate a filmic look", SKILLS)).toBeNull();
  });

  it("punctuation after a phrase is not part of it; a phrase the user says no to does not count (review, 2026-12-05)", () => {
    expect(routeSkill("Make a short film: a lighthouse at dusk.", SKILLS)?.skill).toBe("production:film");
    expect(routeSkill("Can you make a short film?", SKILLS)?.skill).toBe("production:film");
    expect(routeSkill("I don't want to make a short film, just a GIF.", SKILLS)).toBeNull();
    expect(routeSkill("Please do not create a film yet.", SKILLS)).toBeNull();
    expect(routeSkill("Never storyboard a script without asking.", SKILLS)).toBeNull();
  });

  it("a question about how to do it is not a request to do it; a request phrased as a question is (second review, 2026-12-05)", () => {
    for (const text of ["How do I make a short film?", "Tell me how to make a short film", "How do I storyboard a script?", "Why can't I use the production assistant?", "What happens when I make a short film?", "Is there a way to animate a script?"]) {
      expect(routeSkill(text, SKILLS), text).toBeNull();
    }
    for (const text of ["Can you make a short film about bees?", "Could you make a short film for my sister?", "Hi! Can you make a short film about bees?", "Thanks. How about this: make a short film about bees."]) {
      expect(routeSkill(text, SKILLS)?.skill, text).toBe("production:film");
    }
  });

  it("a no before an earlier clause does not reach the request; can't and won't are a no (second review, 2026-12-05)", () => {
    for (const text of ["No rush but make a short film about bees", "We don't have much time so make a short film about bees", "There's no script yet so make a short film about bees", "Not the GIF; make a short film instead."]) {
      expect(routeSkill(text, SKILLS)?.skill, text).toBe("production:film");
    }
    for (const text of ["I can't use the production assistant, it crashes", "You won't make a short film of this, will you", "We cannot create a film this week"]) {
      expect(routeSkill(text, SKILLS), text).toBeNull();
    }
  });

  it("a request followed by a bracket or a length still counts (second review, 2026-12-05)", () => {
    for (const text of ["I want to make a short film (about bees)", "make a short film around 30 seconds long", "make a short film roughly a minute long", "make a short film under a minute"]) {
      expect(routeSkill(text, SKILLS)?.skill, text).toBe("production:film");
    }
  });

  it("a phrase that is only the start of a longer name does not count: a film festival is not a film (review, 2026-12-05)", () => {
    expect(routeSkill("Create a film festival flyer for Saturday.", SKILLS)).toBeNull();
    expect(routeSkill("Make a short film review of Alien.", SKILLS)).toBeNull();
    expect(routeSkill("Storyboard a script supervisor's checklist.", SKILLS)).toBeNull();
    // What follows a request for a film: what it is about, who is in it, how long, or nothing.
    for (const text of ["make a short film about a lighthouse", "Make a short film for my sister's birthday", "make a short film, 30 seconds", "make a short film starring my dog", "make a short film 30 seconds long", "Make a short film"]) {
      expect(routeSkill(text, SKILLS)?.skill, text).toBe("production:film");
    }
  });

  it("a skill the message names is loaded, whichever it is", () => {
    // What /film and /research expand to.
    expect(routeSkill("Use the production:film skill: a lighthouse at dusk", SKILLS)).toMatchObject({ skill: "production:film", how: "named" });
    expect(routeSkill("Use the spec:research skill: explore the workspace", SKILLS)).toEqual({
      skill: "spec:research",
      how: "named",
      reason: 'your message names it ("Use the spec:research")',
    });
    expect(routeSkill("please load the landing skill for this", SKILLS)?.skill).toBe("web:landing");
    // Naming wins over a trigger phrase, and a skill that is not listed is nothing.
    expect(routeSkill("Use the web:landing skill, then make a short film", SKILLS)?.skill).toBe("web:landing");
    expect(routeSkill("use the nonexistent:thing skill", SKILLS)).toBeNull();
    // A skill's name in passing is not a request for it.
    expect(routeSkill("the landing page needs research", SKILLS)).toBeNull();
  });

  it("only skills marked for it are loaded by a phrase", () => {
    expect(routeSkill("research the codebase", [{ label: "spec:research" }])).toBeNull();
  });
});

describe("a routed skill in the conversation", () => {
  const state = { sent: [] as string[], summaries: [] as string[] };
  beforeEach(() => {
    state.sent = [];
    state.summaries = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { stream?: boolean; messages: ChatMessage[] };
      if (!body.stream) {
        state.summaries.push(JSON.stringify(body.messages));
        return { ok: true, json: async () => ({ choices: [{ message: { content: "Notes." } }] }) } as unknown as Response;
      }
      state.sent.push(JSON.stringify(body.messages));
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `Answer. ${"x".repeat(6_000)}` }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const BODY = "# production:film\nUse the cascade_* tools for every generation.";
  function makeAgent(events: AgentEvent[], log: string[], routed: string[]) {
    return new Agent({
      apiKey: "k",
      model: "m",
      baseUrl: "https://llm.test/v1",
      surface: { systemPrompt: "You help." },
      compactAtTokens: 5_000,
      skillRouting: { skills: SKILLS, load: (label) => (label === "production:film" ? BODY : null), onRoute: (r) => routed.push(r.skill) },
      requestApproval: async () => "allow",
      onEvent: (e) => events.push(e),
      log: (line) => log.push(line),
    });
  }

  it("comes right after the user's message, is announced, and is not the user's", async () => {
    const events: AgentEvent[] = [];
    const log: string[] = [];
    const routed: string[] = [];
    const agent = makeAgent(events, log, routed);
    await agent.send("Make a short film about a lighthouse keeper.");
    const history = agent.getHistory();
    expect(history[0]).toEqual({ role: "user", content: "Make a short film about a lighthouse keeper." });
    expect(routedSkillOf(history[1])).toBe("production:film");
    expect(String(history[1].content)).toContain(BODY);
    expect(events).toContainEqual({ type: "notice", tone: "info", text: 'Skill: production:film — your message says "Make a short film".' });
    expect(log).toContain(`skill production:film loaded (trigger), ${BODY.length} characters`);
    expect(routed).toEqual(["production:film"]);
    // A motion graphic in the same chat loads nothing more.
    await agent.send("Now make a 10-second motion graphic for the trailer.");
    expect(agent.getHistory().filter((m) => routedSkillOf(m)).length).toBe(1);
    // Asked for again while still in the conversation: not loaded twice.
    await agent.send("And make a short film of the sequel too.");
    expect(agent.getHistory().filter((m) => routedSkillOf(m)).length).toBe(1);
    expect(log.some((l) => l.includes("still in the conversation: not loaded twice"))).toBe(true);
  });

  it("leaves at the next compaction that reaches it: not summarized, and listed as a skill used", async () => {
    const agent = makeAgent([], [], []);
    await agent.send("Make a short film about a lighthouse keeper.");
    for (let i = 0; i < 6; i++) await agent.send(`Question ${i}.`);
    expect(state.summaries.length).toBeGreaterThan(0);
    expect(state.summaries[0]).not.toContain("Use the cascade_* tools for every generation.");
    expect(state.summaries[0]).toContain("the instructions of the skill production:film were loaded here");
    const last = state.sent[state.sent.length - 1];
    expect(last).not.toContain(SKILL_HEADER);
    expect(last).toContain("Skills read:\\n- production:film");
  });

});

describe("a routed skill and compaction (review, 2026-12-05)", () => {
  const BODY = "# production:film\nUse the cascade_* tools for every generation.";
  /** Every streamed request (the agent's steps), as JSON. */
  let steps: string[] = [];
  /** What the model does next, given the request's messages. */
  let next: (messages: ChatMessage[]) => { text?: string; call?: string } = () => ({ text: "ok" });
  beforeEach(() => {
    steps = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { stream?: boolean; messages: ChatMessage[] };
      if (!body.stream) return { ok: true, json: async () => ({ choices: [{ message: { content: "Notes." } }] }) } as unknown as Response;
      steps.push(JSON.stringify(body.messages));
      const step = next(body.messages);
      const delta = step.call
        ? { tool_calls: [{ index: 0, id: `c${steps.length}`, type: "function", function: { name: step.call, arguments: "{}" } }] }
        : { content: step.text };
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: step.call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const agentWith = (log: string[], events: AgentEvent[] = []) =>
    new Agent({
      apiKey: "k",
      model: "m",
      baseUrl: "https://llm.test/v1",
      workspaceRoot: ".",
      surface: { systemPrompt: "You help." },
      compactAtTokens: 5_000,
      extraTools: {
        look: {
          requiresApproval: false,
          definition: { type: "function", function: { name: "look", description: "Look.", parameters: { type: "object", properties: {} } } },
          run: async () => `Seen. ${"y".repeat(6_000)}`,
        },
      },
      skillRouting: { skills: SKILLS, load: (label) => (label === "production:film" ? BODY : null) },
      requestApproval: async () => "allow",
      onEvent: (e) => events.push(e),
      log: (line) => log.push(line),
    });
  const lastUserText = (messages: ChatMessage[]) => String([...messages].reverse().find((m) => m.role === "user" && !routedSkillOf(m))?.content ?? "");

  it("a request that names a skill has it, even when that request's own compaction folds the earlier copy", async () => {
    // Small turns, then one large answer: the first compaction comes at the start of the request naming the skill.
    next = (messages) => {
      const asked = lastUserText(messages);
      if (/short film/.test(asked)) return { text: `Plan. ${"p".repeat(3_000)}` };
      if (/Question 4/.test(asked)) return { text: `Long answer. ${"z".repeat(20_000)}` };
      return { text: "Short answer." };
    };
    const log: string[] = [];
    const agent = agentWith(log);
    await agent.send("Make a short film about a lighthouse keeper.");
    for (let i = 1; i <= 4; i++) await agent.send(`Question ${i}.`);
    expect(log.some((l) => l.startsWith("compacted"))).toBe(false);
    await agent.send("Use the production:film skill for shot 2.");
    expect(log.some((l) => l.startsWith("compacted"))).toBe(true);
    const sent = steps[steps.length - 1];
    expect(sent).toContain(`${SKILL_HEADER}production:film`);
    expect(sent).toContain("Use the cascade_* tools for every generation.");
  });

  it("the request in progress keeps its own skill when its steps pass twice the threshold", async () => {
    // One request: the film skill is routed, then twelve steps of 6,000 characters each.
    next = (messages) => (messages.filter((m) => m.role === "tool").length < 12 ? { call: "look" } : { text: "Done." });
    const log: string[] = [];
    const agent = agentWith(log);
    await agent.send("Make a short film: look at every file, one by one.");
    expect(log.some((l) => l.startsWith("compacted") && l.includes("steps of the request in progress"))).toBe(true);
    for (const sent of steps) expect(sent).toContain(`${SKILL_HEADER}production:film`);
  });

  it("a later request that asks for the skill again keeps the copy it uses past twice the threshold (second review, 2026-12-05)", async () => {
    next = () => ({ text: "Plan." });
    const log: string[] = [];
    const agent = agentWith(log);
    await agent.send("Make a short film about a dog.");
    // The second request finds the first's copy still there (not loaded twice), then runs long enough for the valve.
    const from = steps.length;
    let calls = 0;
    next = () => (calls++ < 12 ? { call: "look" } : { text: "Done." });
    await agent.send("Now make a short film about a cat.");
    expect(log.some((l) => l.includes("not loaded twice"))).toBe(true);
    expect(log.some((l) => l.startsWith("compacted") && l.includes("steps of the request in progress"))).toBe(true);
    for (const sent of steps.slice(from)) expect(sent).toContain(`${SKILL_HEADER}production:film`);
  });
});

describe("the summarizer and a skill's instructions", () => {
  const BODY = "# production:film\nUse the cascade_* tools for every generation.";
  it("the summarizer is never given a skill's instructions", () => {
    const history: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "Make a short film." },
      { role: "user", content: `${SKILL_HEADER}production:film, because x.]\n\n${BODY}` },
      ...Array.from({ length: 10 }, (_, i): ChatMessage[] => [{ role: "user", content: `Q${i}` }, { role: "assistant", content: "a".repeat(3_000) }]).flat(),
    ];
    const plan = planCompaction(history, 10_000)!;
    expect(JSON.stringify(summaryPrompt(plan.toSummarize))).not.toContain("cascade_* tools");
    expect(plan.record.skills).toEqual(["production:film"]);
    expect(applyCompaction(plan, "n").some((m) => routedSkillOf(m))).toBe(false);
  });
});
