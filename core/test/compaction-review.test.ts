/**
 * What the independent review of the 2026-12-04 compaction fix found, as tests.
 * Each one failed on the fix as first written.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Agent } from "../src/agent.js";
import {
  EARLIER_MARK,
  NOTES_HEADER,
  OLD_SUMMARY_HEADER,
  STOPPED_NOTE,
  applyCompaction,
  planCompaction,
  restoreUserMessages,
  shorten,
  summaryPrompt,
} from "../src/compact.js";
import { GOAL_CONTINUATION_OPENING } from "../src/goal.js";
import { contentText, type AgentConfig, type AgentEvent, type AgentTool, type ChatMessage } from "../src/types.js";

const BRIEF = "A 10-second video in five shots.\nShot 1: 0:00-0:02 a torn page.\nShot 5: 0:08-0:10 the title card.";
const system: ChatMessage = { role: "system", content: "You make videos." };
const step = (id: string, size: number): ChatMessage[] => [
  { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "render", arguments: `{"note":"${"a".repeat(400)}"}` } }] },
  { role: "tool", tool_call_id: id, content: "r".repeat(size) },
];
const earlier = (text: string): ChatMessage => ({ role: "user", content: `${EARLIER_MARK}\n${text}` });
/** Notes from an earlier compaction, each line tagged so a cut shows. */
const NOTES = Array.from({ length: 50 }, (_, i) => `- step ${i}: changed shots/scene-${i}.json, decided to keep the teal.`).join("\n");
const notesFrom = (body: string): ChatMessage => ({ role: "user", content: `${NOTES_HEADER}\nSome earlier steps were replaced.\n\nNotes:\n${body}` });
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("what earlier compactions recorded", () => {
  it("reaches the summarizer whole, so the next notes can carry it on", () => {
    const history = [system, earlier(BRIEF), ...Array.from({ length: 30 }, (_, i) => earlier(`Revision ${i}: darker.`)), notesFrom(NOTES), { role: "user" as const, content: "Revision 31: slower." }, ...Array.from({ length: 80 }, (_, i) => step(`c${i}`, 1_500)).flat()];
    const plan = planCompaction(history)!;
    expect(plan).not.toBeNull();
    const prompt = contentText(summaryPrompt(plan.toSummarize)[0].content);
    expect(prompt.includes(NOTES), "the earlier notes, whole").toBe(true);
  });

  it("still does when hundreds of the user's messages have piled up, and the prompt stays within its budget", () => {
    const many = Array.from({ length: 700 }, (_, i) => earlier(`Message ${i}: ${"please change the colour of the title card again ".repeat(2)}`));
    const history = [system, ...many, notesFrom(NOTES), { role: "user" as const, content: "Next." }, ...Array.from({ length: 70 }, (_, i) => step(`c${i}`, 2_000)).flat()];
    const plan = planCompaction(history)!;
    const prompt = contentText(summaryPrompt(plan.toSummarize)[0].content);
    expect(prompt.includes(NOTES)).toBe(true);
    expect(prompt.length).toBeLessThan(62_000);
  });

  it("a cut never leaves half an emoji, and never runs past its limit", () => {
    const text = "😀".repeat(5_000);
    for (const limit of [10, 50, 98, 99, 501, 2_001, 9_999]) {
      const cut = shorten(text, limit);
      expect(cut.length, `limit ${limit}`).toBeLessThanOrEqual(limit);
      expect(LONE_SURROGATE.test(cut), `limit ${limit}`).toBe(false);
    }
  });
});

describe("the request being worked on", () => {
  it("does not count toward compaction, since it can't be folded: a long one is compacted once, not every few steps", () => {
    const paste: ChatMessage = { role: "user", content: `Here is the log:\n${"L".repeat(140_000)}` };
    let history: ChatMessage[] = [system, { role: "user", content: BRIEF }, { role: "assistant", content: "Done." }, paste];
    let compactions = 0;
    for (let i = 0; i < 60; i++) {
      if (i % 4 === 0) {
        const plan = planCompaction(history);
        if (plan) {
          compactions++;
          history = applyCompaction(plan, "Notes.");
        }
      }
      history.push(...step(`c${i}`, 3_000));
    }
    expect(compactions).toBeLessThanOrEqual(1);
  });

  it("is a goal's continuation when that started the turn: it stays as it is, and the user's finished request is marked", () => {
    const goOn: ChatMessage = { role: "user", content: `${GOAL_CONTINUATION_OPENING} ship the pricing page.\nPick up where you left off.` };
    const history: ChatMessage[] = [
      system,
      { role: "user", content: "Build the landing page." },
      { role: "assistant", content: "Built it." },
      { role: "user", content: "Make the header blue." },
      { role: "assistant", content: "It is blue." },
      goOn,
      ...Array.from({ length: 14 }, (_, i) => step(`c${i}`, 10_000)).flat(),
    ];
    const plan = planCompaction(history)!;
    expect(plan.kept[plan.kept.length - 1]).toBe(goOn);
    expect(plan.kept.map((m) => String(m.content))).toEqual([`${EARLIER_MARK}\nBuild the landing page.`, `${EARLIER_MARK}\nMake the header blue.`, goOn.content]);
    const notes = String(applyCompaction(plan, "Notes.").find((m) => String(m.content).startsWith(NOTES_HEADER))!.content);
    expect(notes).toContain("The request to work on is the newest one without that mark");
  });
});

describe("pictures", () => {
  const pic = (n: number): ChatMessage => ({ role: "user", content: [{ type: "text", text: "Images:" }, ...Array.from({ length: n }, () => ({ type: "image_url" as const, image_url: { url: "data:image/png;base64,AAAA" } }))] });

  it("more than 20 in the history is enough to compact (above 20 the API refuses any over 2000 px)", () => {
    const history: ChatMessage[] = [system, { role: "user", content: BRIEF }, ...Array.from({ length: 11 }, (_, i) => [...step(`c${i}`, 10), pic(2)]).flat()];
    expect(planCompaction(history)).not.toBeNull();
  });
});

describe("older histories and stopped requests", () => {
  it("old notes with a 'Notes:' line of their own are given back whole", () => {
    const old = `The user asked for a 5-shot video. Created shots/main.json; decided on teal.\n\nNotes:\n- shot 3 still needs a logo`;
    const legacy: ChatMessage[] = [{ role: "user", content: `${OLD_SUMMARY_HEADER}\n${old}` }, { role: "assistant", content: "OK." }];
    const notes = String(restoreUserMessages(legacy, [BRIEF])[1].content);
    expect(notes).toContain("Created shots/main.json; decided on teal.");
    expect(notes).toContain("shot 3 still needs a logo");
  });

  it("messages given back are held to the same limits as kept ones", () => {
    const legacy: ChatMessage[] = [{ role: "user", content: `${OLD_SUMMARY_HEADER}\nNotes.` }, { role: "assistant", content: "OK." }];
    const pastes = Array.from({ length: 4 }, (_, i) => `paste ${i} ${"p".repeat(200_000)}`);
    const restored = restoreUserMessages(legacy, pastes);
    const back = restored.filter((m) => String(m.content).startsWith(EARLIER_MARK)).map((m) => String(m.content).length);
    expect(back.length).toBe(4);
    expect(back.reduce((a, b) => a + b, 0)).toBeLessThan(100_000 + 160_000 + 1_000);
  });
});

describe("Stop", () => {
  let summaries = 0;
  beforeEach(() => {
    summaries = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("also stops a compaction: no second, paid try with the main model after the user stopped", async () => {
    const big: AgentTool = {
      requiresApproval: false,
      definition: { type: "function", function: { name: "render", description: "Render", parameters: { type: "object", properties: {} } } },
      run: async () => ({ text: "x".repeat(40_000) }),
    };
    let agent: Agent;
    let calls = 0;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string; signal?: AbortSignal }) => {
      const body = JSON.parse(init.body) as { stream?: boolean };
      if (!body.stream) {
        summaries++;
        agent.stop(); // the user presses Stop while the notes are being written, and the helper fails
        return { ok: false, status: 500, text: async () => "helper failed", json: async () => ({}) } as unknown as Response;
      }
      if (init.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      calls++;
      const delta = calls <= 8 ? { tool_calls: [{ index: 0, id: `call_${calls}`, function: { name: "render", arguments: "{}" } }] } : { content: "Done." };
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
    const events: AgentEvent[] = [];
    const config: AgentConfig = { apiKey: "k", model: "main", helperModel: "helper", baseUrl: "https://llm.test/v1", surface: { systemPrompt: "s" }, extraTools: { render: big }, requestApproval: async () => "allow", onEvent: (e) => events.push(e) };
    agent = new Agent(config);
    await agent.send(BRIEF);
    expect(summaries, "only the helper was asked").toBe(1);
    const history = agent.getHistory();
    expect(history[history.length - 1].content).toBe(STOPPED_NOTE);
    expect(events.some((e) => e.type === "error" && e.message === "Stopped by user.")).toBe(true);
  });
});
