/**
 * The Mograph agent end to end on the OpenAI-compatible wire (the format
 * OpenRouter serves GPT and every non-Claude model in): a local server plays
 * the model, the real core Agent, the real tools, the real store. Proves that
 * a function-calling model reaches a valid, saved spec through the same loop
 * as any other model: a refused invalid spec, a fix pass, and a cost readout
 * taken from the charge the provider reports.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mograph-session-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import { STOPPED_NOTE } from "@core";
import * as store from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import { BOARD_BUSY, createMographSessions } from "../src/main/mograph/session.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { BOARD_SKILLS, approvalMessage, currentRevision, loadStoryboard, storyboardStatusLabel, type StoryboardDraft } from "../src/shared/mograph/storyboard.js";
import { makeReadSkillTool } from "../src/main/skills.js";
import { formatCost, type MographEvent } from "../src/shared/mograph/types.js";
import type { RenderReport } from "../src/shared/mograph/check.js";

/** The production the videos belong to (their files go in its folder). */
const PROD = useTestProduction(dataDir);

interface Call {
  name: string;
  args: unknown;
}
type Reply = { text?: string; calls?: Call[]; usage: Record<string, unknown> };

const requests: Array<{ path: string; auth: string; body: { model: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ type: string; function: { name: string; parameters: unknown } }> } }> = [];
let script: Reply[] = [];
const summaries: string[] = [];
let server: http.Server;
let baseUrl = "";

function sse(res: http.ServerResponse, reply: Reply): void {
  const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant", content: "" });
  if (reply.text) chunk({ content: reply.text });
  (reply.calls ?? []).forEach((c, index) => {
    const args = JSON.stringify(c.args);
    // Arguments arrive in pieces, as they do from a real model.
    chunk({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name: c.name, arguments: args.slice(0, 40) } }] });
    chunk({ tool_calls: [{ index, function: { arguments: args.slice(40) } }] });
  });
  chunk({}, reply.calls?.length ? "tool_calls" : "stop");
  res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage: reply.usage })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!body.stream) {
      // A one-off request (compaction's notes), not one of the agent's steps.
      summaries.push(JSON.stringify(body.messages));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "Built the title card; the artist asked for it darker." } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
      return;
    }
    requests.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body });
    const reply = script.shift();
    if (!reply) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stub: no scripted reply" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse(res, reply);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
  summaries.length = 0;
  script = [];
});

const skillBody = fs.readFileSync(path.resolve(__dirname, "../surface-skills/mograph/SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");

function harness(reports: RenderReport[], more: Partial<Parameters<typeof createMographSessions>[0]> = {}) {
  const events: MographEvent[] = [];
  let n = 0;
  const sessions = createMographSessions({
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => false,
    modelRates: () => ({ input: 2, output: 8 }),
    requestApproval: async () => "deny" as never,
    emit: (_id, ev) => events.push(ev),
    skill: () => ({ instructions: skillBody, metas: [], readTool: null }),
    listAssets: (id) => store.listAssets(id),
    renderCheck: async () => ({ report: reports[n++] ?? { issues: [], times: [0] }, images: [] }),
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    ...more,
  });
  return { sessions, events };
}

/** A storyboard of one shot: the whole video. */
const oneShot = (ms = 3000, read = "The product's name"): StoryboardDraft => ({ shots: [{ id: "title", startMs: 0, endMs: ms, read }], hookMs: 600, holdMs: 800 });

/** A new project whose one-shot storyboard the user has approved, without a message: the agent may write at once. */
function approvedProject(title: string): store.MographProject {
  const p = store.createProject(PROD, title);
  store.proposeStoryboard(store.loadProject(p.id), oneShot(), "agent");
  store.approveStoryboard(store.loadProject(p.id), 1);
  return store.loadProject(p.id);
}

/** The starter with its title at `x`, and a slow push on the title that ends where the one-shot board's final hold of 0.8 s begins. */
const titleCard = (title: string, x: number): MographSpec => {
  const base = starterSpec(title);
  return {
    ...base,
    approach: { id: "explainer", reason: "A title card: text and a line, no real software to show." },
    elements: base.elements.map((e) => (e.id === "title" ? { ...e, props: { ...e.props, x } } : e)),
    tracks: [...base.tracks, { target: "title", property: "scale", keyframes: [{ t: 600, value: 1 }, { t: 2200, value: 1.03, ease: "inOutSine" }] }],
  };
};

describe("a GPT-style model over the OpenRouter wire produces a valid spec", () => {
  it("is refused an invalid spec, saves a valid one, fixes what the render check found, and gets a cost readout", async () => {
    const project = approvedProject("Northwind");
    const { sessions, events } = harness([
      { issues: ['"title" is outside the 1280x720 frame at 0.6 s.'], times: [0, 600] },
      { issues: [], times: [0, 600] },
    ]);
    script = [
      // 1. A spec that is not valid: a track pointing at an element that does not exist.
      { calls: [{ name: "mograph_set_spec", args: { spec: { ...titleCard("Northwind", 2000), tracks: [{ target: "logo", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 1 }] }] } } }], usage: { prompt_tokens: 5200, completion_tokens: 610, cost: 0.0153 } },
      // 2. Valid, but the title sits off-frame: the render check reports it.
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("Northwind", 2000) } }], usage: { prompt_tokens: 6100, completion_tokens: 640, cost: 0.0173, prompt_tokens_details: { cached_tokens: 5000 } } },
      // 3. Fix pass 1: one value patched.
      { calls: [{ name: "mograph_patch_spec", args: { ops: [{ op: "replace", path: "/elements/0/props/x", value: 140 }] } }], usage: { prompt_tokens: 6900, completion_tokens: 60, cost: 0.0143, prompt_tokens_details: { cached_tokens: 6000 } } },
      // 4. The reply to the artist.
      { text: "**Approach:** explainer, because this is a title card with no real software in it.\n**What it shows:** the name fades up and a line draws under it.\n**Length:** 3 s.", usage: { prompt_tokens: 7100, completion_tokens: 70, cost: 0.0148 } },
    ];

    await sessions.send(project.id, "A 3-second title card for a product called Northwind.");

    // The model was called on the OpenAI-compatible endpoint with the key as a bearer token.
    expect(requests).toHaveLength(4);
    expect(requests.every((r) => r.path === "/api/v1/chat/completions" && r.auth === "Bearer sk-or-test" && r.body.model === "openai/gpt-test")).toBe(true);

    // It was given the Mograph instructions and only the Mograph tools, as plain function schemas.
    const first = requests[0].body;
    const system = String(first.messages[0].content);
    expect(first.messages[0].role).toBe("system");
    expect(system).toContain("You are the Mograph Suite assistant");
    expect(system).toContain("## 2. Choosing the approach");
    expect(system).not.toMatch(/write_file|run_command|\bgenerate_image/); // none of Chat's tools or instructions
    const toolNames = (first.tools ?? []).map((t) => t.function.name).sort();
    expect(toolNames).toEqual(["mograph_build_explainer", "mograph_get_spec", "mograph_list_assets", "mograph_patch_spec", "mograph_propose_storyboard", "mograph_render_check", "mograph_set_spec"]);
    expect((first.tools ?? []).every((t) => t.type === "function" && typeof t.function.parameters === "object")).toBe(true);
    expect(String(first.messages[1].content)).toContain("A 3-second title card for a product called Northwind.");
    expect(String(first.messages[1].content)).toContain("[Project state, added by the app]");

    // The refusal went back to the model as a tool result naming the fault.
    const toolResults = (i: number): string => requests[i].body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
    expect(toolResults(1)).toMatch(/Not saved: the spec is invalid/);
    expect(toolResults(1)).toMatch(/tracks\[0\]\.target "logo" is not an element id/);
    expect(toolResults(2)).toMatch(/Saved \(first version of this request\)/);
    expect(toolResults(2)).toMatch(/outside the 1280x720 frame/);
    expect(toolResults(3)).toMatch(/Saved \(fix pass 1 of 3\)[\s\S]*Render check passed/);

    // What is on disk is a valid spec, with the fix applied and both saves kept as versions.
    const saved = store.loadProject(project.id);
    expect(validateSpec(saved.spec).ok).toBe(true);
    expect(saved.spec.meta.title).toBe("Northwind");
    expect(saved.spec.approach).toEqual({ id: "explainer", reason: "A title card: text and a line, no real software to show." });
    expect(saved.spec.elements[0].props?.x).toBe(140);
    // (The spec that was there before the agent wrote is kept first, so nothing is ever lost.)
    expect(saved.versions.map((v) => [v.source, v.label.replace(/:.*/, "")])).toEqual([["artist", "Starting point"], ["agent", "Agent version"], ["agent", "Agent fix pass 1"]]);

    // The editor was told about each save and each check, in order.
    expect(events.filter((e) => e.type === "check").map((e) => (e.type === "check" ? [e.pass, e.issues.length] : null))).toEqual([[0, 1], [1, 0]]);
    expect(events.filter((e) => e.type === "spec")).toHaveLength(2);
    expect(events[0]).toEqual({ type: "busy", busy: true });
    expect(events[events.length - 1]).toEqual({ type: "busy", busy: false });

    // Cost: the provider's own charge, summed over the four model calls; one fix pass used.
    expect(saved.costs).toHaveLength(1);
    expect(saved.costs[0]).toMatchObject({ provider: "openrouter", model: "openai/gpt-test", modelCalls: 4, inputTokens: 25300, outputTokens: 1380, cachedTokens: 11000, costUsd: 0.0617, fixPasses: 1, issuesLeft: 0 });
    expect(saved.costs[0].estimated).toBeUndefined();
    expect(formatCost(saved.costs[0])).toBe("$0.06 · 25,300 tokens in (11,000 from cache), 1,380 out · 4 model calls · 1 of 3 fix passes · openai/gpt-test");
    // The cost shows once, in the status line under the composer: not in the conversation too.
    expect(saved.display.some((d) => "text" in d && /cost/i.test(d.text))).toBe(false);
    expect(saved.display.some((d) => d.kind === "assistant" && /\*\*Approach:\*\* explainer/.test((d as { text: string }).text))).toBe(true);

    // The saved history carries no screenshots and can be resumed.
    expect(JSON.stringify(saved.history)).not.toMatch(/base64/);
  });

  it("estimates the cost from list prices when the provider reports none, and a second request starts a fresh fix-pass budget", async () => {
    const project = approvedProject("Second");
    const { sessions } = harness([]);
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("One", 140) } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000 } },
      { text: "Done.", usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } },
    ];
    await sessions.send(project.id, "Make a title card.");
    expect(store.loadProject(project.id).costs[0]).toMatchObject({ costUsd: 4.8, estimated: true, fixPasses: 0 });

    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("Two", 140) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } },
      { text: "Done again.", usage: { prompt_tokens: 10, completion_tokens: 10 } },
    ];
    await sessions.send(project.id, "Change the name to Two.");
    const after = store.loadProject(project.id);
    expect(after.spec.meta.title).toBe("Two");
    expect(after.costs).toHaveLength(2);
    expect(after.costs[1].fixPasses).toBe(0);
    // The second request went out with the first one's conversation in front of it.
    expect(requests[2].body.messages.filter((m) => m.role === "user")).toHaveLength(2);
  });

  it("a model changed while a request is running is used from the next request on", async () => {
    const project = approvedProject("Switch");
    let model = "openai/gpt-a";
    const sessions: ReturnType<typeof createMographSessions> = createMographSessions({
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model, baseUrl, helperModel: model, maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "deny" as never,
      emit: () => {},
      skill: () => ({ instructions: skillBody, metas: [], readTool: null }),
      listAssets: () => [],
      // The user picks another model in the middle of the run: Settings tells every surface to reset.
      renderCheck: async () => {
        if (model === "openai/gpt-a") {
          model = "openai/gpt-b";
          sessions.resetAll();
        }
        return { report: { issues: [], times: [0] }, images: [] };
      },
      missingKeyMessage: () => "No key.",
      friendlyError: String,
    });
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("One", 140) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } },
      { text: "Done.", usage: { prompt_tokens: 10, completion_tokens: 10 } },
    ];
    await sessions.send(project.id, "Make a title card.");
    // The running request finishes on the model it started with, and is billed to it.
    expect(requests.map((r) => r.body.model)).toEqual(["openai/gpt-a", "openai/gpt-a"]);
    expect(store.loadProject(project.id).costs[0].model).toBe("openai/gpt-a");
    script = [{ text: "Hello.", usage: { prompt_tokens: 10, completion_tokens: 10 } }];
    await sessions.send(project.id, "Hello?");
    expect(requests[2].body.model).toBe("openai/gpt-b");
    expect(store.loadProject(project.id).costs[1].model).toBe("openai/gpt-b");
  });

  it("makes images with the user's art generator, without asking; Stop ends the wait for them at once", async () => {
    const project = approvedProject("Kites");
    const asked: string[] = [];
    let made: () => void = () => undefined;
    const { sessions } = harness([], {
      requestApproval: async (req) => (asked.push(req.tool), "deny"),
      art: {
        status: () => ({ name: "OpenArt", ready: true }),
        generate: (id, requests, _model, stop) =>
          new Promise((resolve) => {
            stop.addEventListener("abort", () => resolve(requests.map(() => ({ later: true }))));
            made = () => resolve(requests.map((r) => ({ rel: store.writeAsset(id, `${r.name}.png`, Buffer.from("png"), { prompt: r.prompt }) })));
          }),
      },
    });
    const order = { calls: [{ name: "mograph_generate_images", args: { images: [{ prompt: "a red kite", name: "kite" }] } }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.01 } };
    script = [order, { text: "Done.", usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.01 } }];
    const first = sessions.send(project.id, "A kite over a beach.");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await vi.waitFor(() => (made(), expect(requests).toHaveLength(2)));
    await first;
    expect(String(requests[0].body.messages[1].content)).toContain("Art generator: OpenArt, ready to make images.");
    expect(requests[1].body.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(["assets/kite.png  (generated image)"]);
    expect(asked).toEqual([]);
    expect(store.loadProject(project.id).costs[0].images).toEqual({ count: 1, by: "OpenArt" });

    // The generator never answers this time. Without Stop, the project would stay busy.
    made = () => undefined;
    script = [order];
    const second = sessions.send(project.id, "Another one.");
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 50));
    expect(sessions.anyBusy()).toBe(true); // an update waits for it
    sessions.stop(project.id);
    await second;
    expect([sessions.isBusy(project.id), sessions.anyBusy()]).toEqual([false, false]);
    expect(requests).toHaveLength(3); // the model was not called again
    expect(store.loadProject(project.id).costs[1].images).toEqual({ count: 1, by: "OpenArt" }); // paid for all the same
  });

  it("asks before every capture: 'always allow' on one address does not approve the next", async () => {
    const project = store.createProject(PROD, "Capture");
    const asked: string[] = [];
    const captured: string[] = [];
    const sessions = createMographSessions({
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async (req) => {
        asked.push(`${req.tool}: ${req.summary}`);
        return "allow-session";
      },
      emit: () => {},
      skill: () => ({ instructions: skillBody, metas: [], readTool: null }),
      listAssets: () => [],
      renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
      captureUrl: async (_id, a) => {
        captured.push(a.url);
        return { rel: `assets/${a.name}`, name: a.name, kind: "image", bytes: 10, width: a.width, height: a.height };
      },
      missingKeyMessage: () => "No key.",
      friendlyError: String,
    });
    script = [
      { calls: [{ name: "mograph_capture_url", args: { url: "https://example.com/pricing" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } },
      { calls: [{ name: "mograph_capture_url", args: { url: "http://192.168.1.1/admin" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } },
      { text: "Done.", usage: { prompt_tokens: 10, completion_tokens: 10 } },
    ];
    await sessions.send(project.id, "Capture the pricing page.");
    expect(captured).toEqual(["https://example.com/pricing", "http://192.168.1.1/admin"]);
    // The user was shown both addresses: the second was not waved through by the first answer.
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("192.168.1.1");
  });

  it("asks each approval with its project's Stop: Stop denies the one this project waits on, and not another project's (2026-12-06, found by review)", async () => {
    const a = store.createProject(PROD, "Capture A");
    const b = store.createProject(PROD, "Capture B");
    const asked: Array<{ summary: string; signal?: AbortSignal }> = [];
    let wake = (): void => {};
    const sessions = createMographSessions({
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      // The app's approval: open until the user answers, or until the signal it was asked with stops it.
      requestApproval: (req, signal) =>
        new Promise((resolve) => {
          asked.push({ summary: `${req.summary} ${req.detail}`, signal });
          signal?.addEventListener("abort", () => resolve("deny"), { once: true });
          wake();
        }),
      emit: () => {},
      skill: () => ({ instructions: skillBody, metas: [], readTool: null }),
      listAssets: () => [],
      renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
      captureUrl: async () => {
        throw new Error("never approved");
      },
      missingKeyMessage: () => "No key.",
      friendlyError: String,
    });
    const approvalAsked = (): Promise<void> => new Promise((r) => (wake = r));
    const usage = { prompt_tokens: 10, completion_tokens: 10 };
    script = [{ calls: [{ name: "mograph_capture_url", args: { url: "https://example.com/a" } }], usage }];
    let open = approvalAsked();
    const first = sessions.send(a.id, "Capture page A.");
    await open;
    script = [{ calls: [{ name: "mograph_capture_url", args: { url: "https://example.com/b" } }], usage }];
    open = approvalAsked();
    const second = sessions.send(b.id, "Capture page B.");
    await open;
    expect(asked.map((x) => [x.summary.includes("/a") ? "a" : "b", x.signal?.aborted])).toEqual([["a", false], ["b", false]]);
    sessions.stop(a.id);
    await first;
    expect(asked.map((x) => x.signal?.aborted)).toEqual([true, false]);
    expect(sessions.isBusy(b.id)).toBe(true);
    sessions.stop(b.id);
    await second;
    expect(asked.map((x) => x.signal?.aborted)).toEqual([true, true]);
  });

  it("is not left busy when the project cannot be written at the end of a request", async () => {
    const project = store.createProject(PROD, "Stuck");
    const { sessions, events } = harness([]);
    script = [{ text: "Hello.", usage: { prompt_tokens: 10, completion_tokens: 10 } }];
    const realAddCost = store.addCost;
    const spy = vi.spyOn(store, "addCost").mockImplementation(() => {
      throw Object.assign(new Error("EBUSY: file is locked"), { code: "EBUSY" });
    });
    try {
      await sessions.send(project.id, "Hello?").catch(() => undefined);
    } finally {
      spy.mockRestore();
    }
    expect(realAddCost).toBe(store.addCost);
    expect(sessions.isBusy(project.id)).toBe(false);
    expect(events.filter((e) => e.type === "busy").map((e) => (e as { busy: boolean }).busy)).toEqual([true, false]);
  });

  it("says what to do when there is no key, and spends nothing", async () => {
    const project = store.createProject(PROD, "No key");
    const events: MographEvent[] = [];
    const sessions = createMographSessions({
      provider: () => ({ id: "openrouter", apiKey: null, model: "m", baseUrl, helperModel: "m", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "deny" as never,
      emit: (_id, ev) => events.push(ev),
      skill: () => ({ instructions: skillBody, metas: [], readTool: null }),
      listAssets: () => [],
      renderCheck: async () => ({ report: { issues: [], times: [] }, images: [] }),
      missingKeyMessage: () => "Add an API key in Settings, then try again.",
      friendlyError: String,
    });
    await sessions.send(project.id, "Anything.");
    expect(requests).toHaveLength(0);
    const p = store.loadProject(project.id);
    expect(p.display[p.display.length - 1]).toEqual({ kind: "notice", text: "Add an API key in Settings, then try again." });
    expect(p.costs).toEqual([]);
    expect(sessions.isBusy(project.id)).toBe(false);
  });
});

describe("the brief stays with the model for the whole session (2026-12-04)", () => {
  // Five shots in ten seconds; what comes after 0:06 was lost before the fix.
  const BRIEF = `UNDERGROUND - 2D GRUNGE, 10 seconds\n\n${[1, 2, 3, 4, 5].map((n) => `Shot ${n}: 0:0${(n - 1) * 2}-0:${String(n * 2).padStart(2, "0")}\n${"Torn paper, rough ink, dust. ".repeat(10)}`).join("\n\n")}`;
  const usage = { prompt_tokens: 10, completion_tokens: 10 };
  const inJson = (s: string) => JSON.stringify(s).slice(1, -1);
  const sent = (i: number) => JSON.stringify(requests[i].body.messages);
  const onDisk = (id: string) => fs.readFileSync(path.join(dataDir, "mograph-videos", `${id}.json`), "utf8");
  const save = (title: string): Reply => ({ calls: [{ name: "mograph_set_spec", args: { spec: titleCard(title, 140) } }], usage });

  it("is in every request of a long revision session that gets compacted; the chat says what was compacted and the log has the counts", async () => {
    const project = approvedProject("Underground");
    const log: string[] = [];
    const { sessions, events } = harness([], { log: (line) => log.push(line) });
    script = [save("Underground"), { text: "Version 1.", usage }];
    await sessions.send(project.id, BRIEF);
    for (let i = 1; i <= 9; i++) {
      script = [save(`Underground ${i}`), { text: `Version ${i + 1}. ${"What changed and why. ".repeat(800)}`, usage }];
      await sessions.send(project.id, `Revision ${i}: darker.`);
    }

    expect(summaries.length, "the session is long enough to be compacted").toBeGreaterThan(0);
    expect(requests.every((_, i) => sent(i).includes(inJson(BRIEF))), "every request has the whole brief").toBe(true);
    const last = sent(requests.length - 1);
    expect(Array.from({ length: 9 }, (_, i) => last.includes(`Revision ${i + 1}: darker.`))).toEqual(Array(9).fill(true));
    // The notes were not asked to rewrite the brief: it is kept as the user wrote it.
    expect(summaries.every((s) => !s.includes(inJson(BRIEF)) || s.includes("The user's own messages are kept word for word next to your notes"))).toBe(true);

    // The chat shows what happened, with the notes behind it; it is not styled as an error.
    const notice = store.loadProject(project.id).display.find((d) => d.kind === "notice");
    expect(notice).toMatchObject({ kind: "notice", tone: "info", detail: "Built the title card; the artist asked for it darker." });
    expect((notice as { text: string }).text).toMatch(/^To save space, \d+ earlier steps were replaced by notes\. All \d+ of your messages are kept word for word\.$/);
    expect(events.some((e) => e.type === "agent" && e.event.type === "notice" && e.event.tone === "info")).toBe(true);

    // The log: one line per request with what it carried, and one per compaction. Counts only.
    const mine = log.filter((l) => l.startsWith(`[mograph ${project.id}] `));
    expect(mine.filter((l) => l.includes("] request to openai/gpt-test: ")).length).toBe(requests.length);
    expect(mine.filter((l) => l.includes("] compacted ")).length).toBe(summaries.length);
    expect(mine[mine.length - 1]).toMatch(/10 messages from the user \([\d,]+ characters, all whole\); \d+ compaction notes?; 0 pictures or files$/);
    expect(log.some((l) => /Shot|darker|Torn paper/.test(l))).toBe(false);

    // Saved, and still there for a new agent after a restart.
    expect(onDisk(project.id).includes(inJson(BRIEF))).toBe(true);
    const restarted = harness([]);
    script = [{ text: "Here is shot 5 again.", usage }];
    const before = requests.length;
    await restarted.sessions.send(project.id, "What happens in shot 5?");
    expect(sent(before).includes(inJson(BRIEF))).toBe(true);
  });

  it("is saved the moment the request starts, not only when it ends", async () => {
    const project = approvedProject("Early");
    let during = "";
    const { sessions } = harness([], {
      renderCheck: async () => {
        during = onDisk(project.id);
        return { report: { issues: [], times: [0] }, images: [] };
      },
    });
    script = [save("Early"), { text: "Done.", usage }];
    await sessions.send(project.id, BRIEF);
    expect(during.includes(inJson(BRIEF)), "the brief was in the saved history while the request ran").toBe(true);
    // Saved as unfinished, so that is how it reads if the app closes now; the end of the request replaces that.
    const lastOf = (json: string) => (JSON.parse(json) as { history: { role: string; content: unknown }[] }).history.at(-1);
    expect(lastOf(during)).toEqual({ role: "assistant", content: STOPPED_NOTE });
    expect(lastOf(onDisk(project.id))).toMatchObject({ role: "assistant", content: "Done." });
  });

  it("a project compacted by an older version gets the brief back from its chat", async () => {
    const project = store.createProject(PROD, "Old");
    const p = store.loadProject(project.id);
    p.display = [
      { kind: "user", text: BRIEF },
      { kind: "assistant", text: "Here is the first version." },
      { kind: "user", text: "Revision 1: darker." },
      { kind: "assistant", text: "The brief seems to stop after 0:06." },
    ];
    p.history = [
      { role: "user", content: "[Conversation summary — earlier turns were compacted to save context]\nThe user's brief was cut off after shot 3." },
      { role: "assistant", content: "Here is the first version." },
      { role: "user", content: "Revision 1: darker.\n\n[Project state, added by the app]\nCurrent spec: 3 elements" },
      { role: "assistant", content: "The brief seems to stop after 0:06." },
    ];
    store.saveProject(p);
    const log: string[] = [];
    const { sessions } = harness([], { log: (line) => log.push(line) });
    script = [{ text: "Shots 4 and 5 are back in.", usage }];
    await sessions.send(project.id, "Revision 2: add shots 4 and 5.");
    const first = sent(0);
    expect(first.includes(inJson(BRIEF))).toBe(true);
    expect(first.includes("Ignore anything in the notes that says the user's text was cut off")).toBe(true);
    expect(first.split("Revision 1: darker.").length - 1, "a message the history still had is not doubled").toBe(1);
    expect(log.some((l) => l.endsWith("gave the history back the user's messages an earlier compaction removed"))).toBe(true);
    expect(onDisk(project.id).includes(inJson(BRIEF))).toBe(true);
  });
});

describe("storyboard first (Feature #53)", () => {
  const usage = { prompt_tokens: 10, completion_tokens: 10 };
  /** The text of the user message request `i` ended with (the user's words, then the project state). */
  const userText = (i: number): string => String(requests[i].body.messages.filter((m) => m.role === "user").at(-1)?.content);
  /** The newest tool result request `i` carried. */
  const lastTool = (i: number): string => String(requests[i].body.messages.filter((m) => m.role === "tool").at(-1)?.content);
  const boards = (events: MographEvent[]) => events.flatMap((e) => (e.type === "storyboard" ? [e] : []));
  const busyEnds = (events: MographEvent[]): number => events.filter((e) => e.type === "busy" && !e.busy).length;
  const three = (): StoryboardDraft => ({
    shots: [
      { id: "a", startMs: 0, endMs: 1000, read: "A" },
      { id: "b", startMs: 1000, endMs: 2000, read: "B" },
      { id: "c", startMs: 2000, endMs: 3000, read: "C" },
    ],
    hookMs: 600,
    holdMs: 800,
  });
  /** One word per shot (1 s each), each in the folder named by its shot, with the shot's in/out. */
  const shotSpec = (order: string[], colors: Record<string, string> = {}): MographSpec => ({
    ...starterSpec("Shots"),
    approach: { id: "explainer", reason: "One word per shot, built to the storyboard." },
    folders: Object.fromEntries(order.map((id, i) => [id, { ...(i ? { in: i * 1000 } : {}), ...(i < order.length - 1 ? { out: (i + 1) * 1000 } : {}) }])),
    elements: order.map((id) => ({ id, type: "text" as const, text: id.toUpperCase(), folder: id, align: "center" as const, props: { x: 0, y: 310, width: 1280, fontSize: 64, color: colors[id] ?? "#f0f6fc" } })),
    tracks: [],
  });
  /** The project file read again, as after a restart (a later mtime, so the store's cache is not used). */
  const reloaded = (id: string): store.MographProject => {
    const file = path.join(dataDir, "mograph-videos", `${id}.json`);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    return store.loadProject(id);
  };
  /** The skill as the app gives it: the real read_skill, over the bundled surface skills. */
  const reading = { skill: () => ({ instructions: skillBody, metas: [], readTool: makeReadSkillTool(path.resolve(__dirname, "../surface-skills")) }) };
  /** The two motion skills a proposal needs, read one model step each. */
  const readMotion = (): Reply[] => BOARD_SKILLS.map((name) => ({ calls: [{ name: "read_skill", args: { name } }], usage }));
  const MOTION_FIRST = "Not saved: read `motion:motion-graphics` and `motion:motion-design` with read_skill first; the board's style, timing and avoid-list come from them.";

  it("a proposal before the motion skills are read is refused and saves nothing; read, the same proposal goes through (2026-12-06)", async () => {
    const project = store.createProject(PROD, "Unread");
    const { sessions, events } = harness([], reading);
    script = [
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      ...readMotion(),
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      { text: "One shot. It waits for your approval.", usage },
    ];
    await sessions.send(project.id, "A 3-second title card for Unread.");
    expect(requests).toHaveLength(5);
    expect(lastTool(1)).toBe(MOTION_FIRST);
    expect(lastTool(2)).toContain("\n# Motion graphics: from brief to finished video\n");
    expect(lastTool(3)).toContain("\n# Motion design for video\n");
    expect(lastTool(4)).toMatch(/^Storyboard revision 1 saved: 1 shot, 3 s/);
    // The refused proposal saved nothing: one revision, one storyboard event (the saved one).
    const p = store.loadProject(project.id);
    expect([p.storyboard?.status, p.storyboard?.revisions.length, boards(events).length]).toEqual(["proposed", 1, 1]);
    expect(p.display.filter((d) => d.kind === "tool").map((d) => (d.kind === "tool" ? `${d.name} ${d.isError ? "error" : "ok"}` : ""))).toEqual(["mograph_propose_storyboard ok", "read_skill ok", "read_skill ok", "mograph_propose_storyboard ok"]);
  });

  it("the skills read in an earlier request count, also after a restart; a read that failed does not (2026-12-06)", async () => {
    const project = store.createProject(PROD, "Earlier");
    const first = harness([], reading);
    script = [
      { calls: [{ name: "read_skill", args: { name: "motion:motion-graphics" } }], usage },
      { calls: [{ name: "read_skill", args: { name: "motion:motion-desing" } }], usage },
      { text: "I have read about motion graphics. What should the video say?", usage },
    ];
    await first.sessions.send(project.id, "A short video for Earlier. Plan it first.");
    expect(lastTool(2)).toMatch(/^ERROR: skill "motion:motion-desing" not found\./);
    // A restart: a new set of sessions, and the project read from disk.
    reloaded(project.id);
    const second = harness([], reading);
    requests.length = 0;
    script = [
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      { calls: [{ name: "read_skill", args: { name: "motion:motion-design" } }], usage },
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      { text: "It waits for your approval.", usage },
    ];
    await second.sessions.send(project.id, "It says: Earlier, 3 seconds.");
    expect(lastTool(1)).toBe("Not saved: read `motion:motion-design` with read_skill first (`motion:motion-graphics` is read); the board's style, timing and avoid-list come from them.");
    expect(lastTool(3)).toMatch(/^Storyboard revision 1 saved/);
    expect(reloaded(project.id).storyboard?.revisions.length).toBe(1);
  });

  it("a brief on a new project gets a storyboard and no spec: the spec tools are refused until the user approves it", async () => {
    const project = store.createProject(PROD, "Fresh");
    const { sessions, events } = harness([], reading);
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("Fresh", 140) } }], usage },
      ...readMotion(),
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      // A model that does not stop after proposing is refused again.
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("Fresh", 140) } }], usage },
      { text: "One shot, 3 s: the name. Approve it in the Storyboard tab.", usage },
    ];
    await sessions.send(project.id, "A 3-second title card for Fresh.");

    expect(requests).toHaveLength(6);
    expect(userText(0)).toContain("\nStoryboard: none yet.");
    expect(lastTool(1)).toContain("mograph_propose_storyboard");
    expect(lastTool(4)).toMatch(/Storyboard revision 1\b/);
    expect(lastTool(5)).toContain("Storyboard revision 1 waits for the user's approval");

    // Nothing was written to the video: no version, the same rev, the starter spec.
    const p = store.loadProject(project.id);
    expect(p.versions).toEqual([]);
    expect(p.rev).toBe(project.rev);
    expect(p.spec).toEqual(project.spec);
    expect(p.spec).toEqual(starterSpec("Fresh"));
    expect(events.filter((e) => e.type === "spec")).toHaveLength(0);
    // The board waits, and the request has ended: nothing holds the project while the user looks at it.
    expect(p.storyboard?.status).toBe("proposed");
    expect(boards(events)).toEqual([{ type: "storyboard", storyboard: p.storyboard, storyboardNeeded: false }]);
    expect(sessions.isBusy(project.id)).toBe(false);
    expect(events.at(-1)).toEqual({ type: "busy", busy: false });

    // The artist can edit and rename meanwhile, and the board stays as it is.
    store.renameProject(project.id, "Fresh, renamed");
    store.commitSpec(store.loadProject(project.id), { ...p.spec, meta: { ...p.spec.meta, durationMs: 4000 } }, "artist", "");
    expect(store.loadProject(project.id).storyboard).toEqual(p.storyboard);
  });

  it("approve is refused for an old revision and while a request runs; then the app's message starts one build", async () => {
    const project = store.createProject(PROD, "Approve");
    store.proposeStoryboard(store.loadProject(project.id), oneShot(), "agent");
    store.proposeStoryboard(store.loadProject(project.id), oneShot(3000, "The name, bigger"), "agent");
    const { sessions, events } = harness([]);
    expect(() => sessions.approveStoryboard(project.id, 1)).toThrow("The storyboard changed. Look at the new one first.");

    script = [{ text: "It waits for your approval.", usage }];
    const chat = sessions.send(project.id, "Is it ready?");
    expect(() => sessions.approveStoryboard(project.id, 2)).toThrow(BOARD_BUSY);
    expect(() => sessions.reorderStoryboard(project.id, 2, ["title"])).toThrow(BOARD_BUSY);
    expect(() => sessions.discardStoryboardChange(project.id)).toThrow(BOARD_BUSY);
    await chat;
    expect(userText(0)).toContain("\nStoryboard: revision 2 waits for the user's approval");
    expect(store.loadProject(project.id).storyboard?.status).toBe("proposed");

    const expected = approvalMessage(store.loadProject(project.id).storyboard!);
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: titleCard("Approve", 140) } }], usage },
      { text: "Built: the name fades up.", usage },
    ];
    const { storyboard, sent } = sessions.approveStoryboard(project.id, 2);
    expect(sent).toBe(expected);
    expect(sent.startsWith("Storyboard approved.")).toBe(true);
    expect(storyboard.status).toBe("approved");
    expect(sessions.isBusy(project.id), "the build request starts at once").toBe(true);
    await vi.waitFor(() => expect(busyEnds(events)).toBe(2), { timeout: 5000 });

    const p = store.loadProject(project.id);
    // The app's message is the user's turn, in the chat and to the model, with the project state saying approved.
    expect(p.display.filter((d) => d.kind === "user").at(-1)).toEqual({ kind: "user", text: sent });
    expect(userText(1).startsWith(`${sent}\n\n[Project state, added by the app]`)).toBe(true);
    expect(userText(1)).toContain("\nStoryboard: revision 2 approved.");
    // One write builds it.
    expect(p.versions.filter((v) => v.source === "agent").map((v) => v.label)).toEqual(["Agent version"]);
    expect(p.costs.at(-1)).toMatchObject({ fixPasses: 0, issuesLeft: 0 });
    expect(boards(events).at(-1)).toMatchObject({ storyboard: { status: "approved" }, storyboardNeeded: false });
    expect(() => sessions.approveStoryboard(project.id, 2)).toThrow("Nothing to approve.");
  });

  it("a reorder approved: the message lists only the moved shots, and a write that alters a shot it leaves alone is reported", async () => {
    const project = store.createProject(PROD, "Shots");
    store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
    store.approveStoryboard(store.loadProject(project.id), 1);
    store.commitSpec(store.loadProject(project.id), shotSpec(["a", "b", "c"]), "agent", "Agent version");
    // (As the agent's write does when it passes the board checks.)
    store.markBuilt(store.loadProject(project.id), three());
    const rev = store.loadProject(project.id).rev;
    const { sessions, events } = harness([]);

    const moved = sessions.reorderStoryboard(project.id, 1, ["b", "a", "c"]);
    expect(moved.status).toBe("changed");
    expect(currentRevision(moved).shots.map((s) => [s.id, s.startMs, s.endMs])).toEqual([["b", 0, 1000], ["a", 1000, 2000], ["c", 2000, 3000]]);
    expect(requests, "a reorder needs no model call").toHaveLength(0);
    expect(store.loadProject(project.id).rev).toBe(rev);

    script = [
      // a and b swap places, and c is changed too, which the approved change does not ask for.
      { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["b", "a", "c"], { c: "#ff0000" }) } }], usage },
      // Fix pass 1: c as it was.
      { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["b", "a", "c"]) } }], usage },
      { text: "Swapped the first two shots.", usage },
    ];
    const { sent } = sessions.approveStoryboard(project.id, 2);
    const lines = sent.split("\n");
    expect(lines[0]).toBe("Storyboard change approved. Revision 2 changes approved revision 1. Change only these shots and leave the others as they are:");
    expect(lines.slice(1).map((l) => l.replace(/:.*/, ""))).toEqual(["- b", "- a"]);
    await vi.waitFor(() => expect(busyEnds(events)).toBe(1), { timeout: 5000 });

    expect(lastTool(1)).toMatch(/\bshot c\b/);
    expect(lastTool(2)).not.toMatch(/\bshot c\b/);
    expect(lastTool(2)).toMatch(/Saved \(fix pass 1 of 3\)[\s\S]*Render check passed/);
    const checks = events.flatMap((e) => (e.type === "check" ? [e.issues] : []));
    expect(checks.map((issues) => issues.length)).toEqual([1, 0]);
    expect(checks[0][0]).toMatch(/\bshot c\b/);
    expect(store.loadProject(project.id).costs.at(-1)).toMatchObject({ fixPasses: 1, issuesLeft: 0 });
  });

  it("a build that stopped before it wrote anything: the next approval builds the whole board, and no shot is held (review 2026-12-05)", async () => {
    const project = store.createProject(PROD, "Unbuilt");
    store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
    const { sessions, events } = harness([]);
    // The build request answers in words and writes nothing (stopped, failed, or asked a question).
    script = [{ text: "Which font should the words use?", usage }];
    sessions.approveStoryboard(project.id, 1);
    await vi.waitFor(() => expect(busyEnds(events)).toBe(1), { timeout: 5000 });
    const waiting = store.loadProject(project.id).storyboard!;
    expect([waiting.status, waiting.built]).toEqual(["approved", undefined]);
    expect(currentRevision(store.loadProject(project.id).storyboard!).rev).toBe(1);

    // The artist reorders, and approves the new order: there is no video to keep any shot of.
    sessions.reorderStoryboard(project.id, 1, ["b", "a", "c"]);
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["b", "a", "c"]) } }], usage },
      { text: "Built all three shots.", usage },
    ];
    const { sent } = sessions.approveStoryboard(project.id, 2);
    expect(sent).toBe("Storyboard approved. Revision 2: 3 shots, 3 s, the hook by 0.6 s, a final hold of 0.8 s. Build the video from it in one write: one folder per shot named by its id, with the shot's in/out.");
    await vi.waitFor(() => expect(busyEnds(events)).toBe(2), { timeout: 5000 });
    const checks = events.flatMap((e) => (e.type === "check" ? [e.issues] : []));
    expect(checks).toEqual([[]]);
    // Built: the board says so, and a change is measured against it from now on.
    const b = store.loadProject(project.id).storyboard!;
    expect([b.status, b.built?.rev]).toEqual(["approved", 2]);
    expect(boards(events).at(-1)).toMatchObject({ storyboard: { built: { rev: 2 } } });
    expect(() => sessions.approveStoryboard(project.id, 2)).toThrow("Nothing to approve.");
  });

  it("an approved board whose build wrote nothing can be approved again, and that builds it (review 2026-12-05)", async () => {
    const project = store.createProject(PROD, "Again");
    store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
    const { sessions, events } = harness([]);
    script = [{ text: "I could not finish.", usage }];
    const first = sessions.approveStoryboard(project.id, 1).sent;
    await vi.waitFor(() => expect(busyEnds(events)).toBe(1), { timeout: 5000 });
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["a", "b", "c"]) } }], usage },
      { text: "Built.", usage },
    ];
    expect(sessions.approveStoryboard(project.id, 1).sent).toBe(first);
    await vi.waitFor(() => expect(busyEnds(events)).toBe(2), { timeout: 5000 });
    expect(store.loadProject(project.id).storyboard?.built?.rev).toBe(1);
  });

  it("once the video is built to the board, a later request leaves the artist's timing in the timeline alone (review 2026-12-05)", async () => {
    const project = store.createProject(PROD, "Retimed");
    store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
    const { sessions, events } = harness([]);
    script = [
      { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["a", "b", "c"]) } }], usage },
      { text: "Built.", usage },
    ];
    sessions.approveStoryboard(project.id, 1);
    await vi.waitFor(() => expect(busyEnds(events)).toBe(1), { timeout: 5000 });
    // The artist gives shot b more time in the timeline: its folder now starts 0.6 s later.
    const mine = shotSpec(["a", "b", "c"]);
    mine.folders = { a: { out: 1600 }, b: { in: 1600, out: 2000 }, c: { in: 2000 } };
    store.commitSpec(store.loadProject(project.id), mine, "artist", "");
    script = [
      { calls: [{ name: "mograph_patch_spec", args: { ops: [{ op: "replace", path: "/elements/c/props/color", value: "#ff0000" }] } }], usage },
      { text: "C is red.", usage },
    ];
    await sessions.send(project.id, "Make C red.");
    const checks = events.flatMap((e) => (e.type === "check" ? [e.issues] : []));
    expect(checks).toEqual([[], []]);
    expect(store.loadProject(project.id).spec.folders).toEqual(mine.folders);
  });

  it("a discarded change goes back to the approved board, and the board is still there after a restart", () => {
    const project = store.createProject(PROD, "Discard");
    store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
    store.approveStoryboard(store.loadProject(project.id), 1);
    const { sessions, events } = harness([]);
    sessions.reorderStoryboard(project.id, 1, ["c", "b", "a"]);
    const back = sessions.discardStoryboardChange(project.id);
    expect(back.status).toBe("approved");
    expect(currentRevision(back).shots.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(boards(events).map((e) => e.storyboard?.status)).toEqual(["changed", "approved"]);
    expect(requests).toHaveLength(0);

    const opened = reloaded(project.id);
    expect(opened.storyboard).toEqual(back);
    expect(loadStoryboard(JSON.parse(fs.readFileSync(path.join(dataDir, "mograph-videos", `${project.id}.json`), "utf8")).storyboard)).toEqual(back);
  });

  it("Stop while the agent proposes leaves the board proposed and the project free", async () => {
    const project = store.createProject(PROD, "Stopped");
    let stopNow = (): void => undefined;
    const events: MographEvent[] = [];
    const { sessions } = harness([], {
      ...reading,
      emit: (_id, ev) => {
        events.push(ev);
        if (ev.type === "storyboard") stopNow();
      },
    });
    stopNow = () => sessions.stop(project.id);
    script = [
      ...readMotion(),
      { calls: [{ name: "mograph_propose_storyboard", args: oneShot() }], usage },
      { text: "Not reached.", usage },
    ];
    await sessions.send(project.id, "A title card.");
    expect(requests, "the model was not called again").toHaveLength(3);
    const p = store.loadProject(project.id);
    expect(p.storyboard?.status).toBe("proposed");
    expect(p.versions).toEqual([]);
    expect(sessions.isBusy(project.id)).toBe(false);
    expect(events.at(-1)).toEqual({ type: "busy", busy: false });
  });

  it("a video the artist built without a storyboard (no versions) can be changed at once", async () => {
    const project = store.createProject(PROD, "Artist");
    store.commitSpec(store.loadProject(project.id), titleCard("Artist", 140), "artist", "");
    expect(store.loadProject(project.id).versions).toEqual([]);
    const { sessions } = harness([]);
    script = [
      { calls: [{ name: "mograph_patch_spec", args: { ops: [{ op: "replace", path: "/elements/title/text", value: "Changed" }] } }], usage },
      { text: "The title says Changed.", usage },
    ];
    await sessions.send(project.id, "Change the title to Changed.");
    expect(userText(0)).toContain("\nStoryboard: none (this video was made before storyboards).");
    expect(lastTool(1)).toMatch(/^Saved \(first version of this request\)/);
    const p = store.loadProject(project.id);
    expect(p.spec.elements.find((e) => e.id === "title")?.text).toBe("Changed");
    expect(p.storyboard).toBeUndefined();
  });

  describe("what the video is built to: only a write that passes the board checks says so (review 2, 2026-12-05)", () => {
    const checks = (events: MographEvent[]): string[][] => events.flatMap((e) => (e.type === "check" ? [e.issues] : []));
    const reword = (d: StoryboardDraft, id: string, read: string): StoryboardDraft => ({ ...d, shots: d.shots.map((s) => (s.id === id ? { ...s, read } : s)) });

    /** A new project, built to three() by the agent's own write, as the app records a build. */
    async function builtThree(title: string, sessions: ReturnType<typeof harness>["sessions"], events: MographEvent[]): Promise<string> {
      const project = store.createProject(PROD, title);
      store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
      script = [
        { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["a", "b", "c"]) } }], usage },
        { text: "Built.", usage },
      ];
      const ends = busyEnds(events);
      sessions.approveStoryboard(project.id, 1);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(ends + 1), { timeout: 5000 });
      expect(store.loadProject(project.id).storyboard?.built?.rev).toBe(1);
      return project.id;
    }

    /** a and b swapped and approved; the agent's one write also turns c red (a shot the change leaves alone), and the request ends. */
    async function failedSwap(id: string, sessions: ReturnType<typeof harness>["sessions"], events: MographEvent[]): Promise<void> {
      sessions.reorderStoryboard(id, 1, ["b", "a", "c"]);
      script = [
        { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["b", "a", "c"], { c: "#ff0000" }) } }], usage },
        { text: "I have to stop here.", usage },
      ];
      const ends = busyEnds(events);
      sessions.approveStoryboard(id, 2);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(ends + 1), { timeout: 5000 });
      expect(checks(events).at(-1)).toEqual(["This change also altered shot c, which the approved change does not touch. Put it back as it was."]);
    }

    it("a render check alone records no build: a reworded shot approved and only checked is still to be built", async () => {
      const { sessions, events } = harness([]);
      const id = await builtThree("Checked only", sessions, events);
      store.proposeStoryboard(store.loadProject(id), reword(three(), "b", "B, said differently"), "agent");
      script = [
        { calls: [{ name: "mograph_render_check", args: {} }], usage },
        { text: "Let me know.", usage },
      ];
      sessions.approveStoryboard(id, 2);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(2), { timeout: 5000 });
      const p = store.loadProject(id);
      expect(p.versions.filter((v) => v.source === "agent")).toHaveLength(1);
      expect(p.storyboard?.built?.rev).toBe(1);
      expect(storyboardStatusLabel(p.storyboard!)).toBe("Approved (revision 2) · not built yet");
      // Build it is still there, and the next write builds it.
      script = [
        { calls: [{ name: "mograph_patch_spec", args: { ops: [{ op: "replace", path: "/elements/b/text", value: "B, said differently" }] } }], usage },
        { text: "Reworded.", usage },
      ];
      sessions.approveStoryboard(id, 2);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(3), { timeout: 5000 });
      expect(store.loadProject(id).storyboard?.built?.rev).toBe(2);
    });

    it("a change whose write failed its checks leaves the video built to no board: Build it builds the whole board and holds nothing of the failed write", async () => {
      const { sessions, events } = harness([]);
      const id = await builtThree("Failed change", sessions, events);
      await failedSwap(id, sessions, events);
      const failed = store.loadProject(id).storyboard!;
      expect(failed.built).toBeUndefined();
      expect(storyboardStatusLabel(failed)).toBe("Approved (revision 2) · not built yet");
      // The board said so as soon as the write was saved.
      expect(boards(events).at(-1)?.storyboard?.built).toBeUndefined();

      script = [
        { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["b", "a", "c"]) } }], usage },
        { text: "Swapped, and c is as it was.", usage },
      ];
      const { sent } = sessions.approveStoryboard(id, 2);
      expect(sent).toBe("Storyboard approved. Revision 2: 3 shots, 3 s, the hook by 0.6 s, a final hold of 0.8 s. Build the video from it in one write: one folder per shot named by its id, with the shot's in/out.");
      await vi.waitFor(() => expect(busyEnds(events)).toBe(3), { timeout: 5000 });
      expect(checks(events).at(-1)).toEqual([]);
      expect(store.loadProject(id).storyboard?.built?.rev).toBe(2);
    });

    it("after a failed change, going back to the old order is built again, not taken as built", async () => {
      const { sessions, events } = harness([]);
      const id = await builtThree("Back again", sessions, events);
      await failedSwap(id, sessions, events);
      const back = sessions.reorderStoryboard(id, 2, ["a", "b", "c"]);
      expect([back.status, currentRevision(back).rev]).toEqual(["changed", 3]);
      script = [
        { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["a", "b", "c"]) } }], usage },
        { text: "Back to the first order.", usage },
      ];
      const { sent } = sessions.approveStoryboard(id, 3);
      expect(sent).not.toContain("Leave the video as it is");
      expect(sent.startsWith("Storyboard approved. Revision 3:")).toBe(true);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(3), { timeout: 5000 });
      expect(checks(events).at(-1)).toEqual([]);
      expect(store.loadProject(id).storyboard?.built?.rev).toBe(3);
    });

    it("a revision that adds only a note, proposed during the build, is the one the build is recorded for", async () => {
      const project = store.createProject(PROD, "Noted");
      store.proposeStoryboard(store.loadProject(project.id), three(), "agent");
      const { sessions, events } = harness([], reading);
      const unfiled = shotSpec(["a", "b", "c"]);
      unfiled.folders = {};
      script = [
        { calls: [{ name: "mograph_set_spec", args: { spec: unfiled } }], usage },
        ...readMotion(),
        { calls: [{ name: "mograph_propose_storyboard", args: { ...three(), note: "One folder per shot." } }], usage },
        { calls: [{ name: "mograph_set_spec", args: { spec: shotSpec(["a", "b", "c"]) } }], usage },
        { text: "Built.", usage },
      ];
      sessions.approveStoryboard(project.id, 1);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(1), { timeout: 5000 });
      expect(checks(events).map((c) => c.length > 0)).toEqual([true, false]);
      const b = store.loadProject(project.id).storyboard!;
      expect([b.status, b.approved?.rev, b.built?.rev]).toEqual(["approved", 2, 2]);
      expect(storyboardStatusLabel(b)).toBe("Approved (revision 2)");
      expect(() => sessions.approveStoryboard(project.id, 2)).toThrow("Nothing to approve.");
    });

    it("a change not built yet and continued in the chat keeps the shots it leaves alone, as Build it does", async () => {
      const { sessions, events } = harness([]);
      const id = await builtThree("By chat", sessions, events);
      // The artist retimes b and c in the timeline after the build.
      const mine = shotSpec(["a", "b", "c"]);
      mine.folders = { a: { out: 1000 }, b: { in: 1000, out: 1400 }, c: { in: 1400 } };
      store.commitSpec(store.loadProject(id), mine, "artist", "");
      store.proposeStoryboard(store.loadProject(id), reword(three(), "a", "A, said differently"), "agent");
      script = [{ text: "Which words should A use?", usage }];
      sessions.approveStoryboard(id, 2);
      await vi.waitFor(() => expect(busyEnds(events)).toBe(2), { timeout: 5000 });
      expect(store.loadProject(id).storyboard?.built?.rev).toBe(1);
      // The user answers in the chat instead of pressing Build it.
      script = [
        { calls: [{ name: "mograph_patch_spec", args: { ops: [{ op: "replace", path: "/elements/a/text", value: "A2" }] } }], usage },
        { text: "Done.", usage },
      ];
      await sessions.send(id, "Use the words A2.");
      expect(checks(events).at(-1)).toEqual([]);
      const p = store.loadProject(id);
      expect(p.spec.folders).toEqual(mine.folders);
      expect(p.storyboard?.built?.rev).toBe(2);
    });
  });
});

describe("a message's @ tags (2026-12-07, A4)", () => {
  it("the agent hears what each tag is, after the person's words, and a seeing model is shown the tagged pictures; the chat keeps the words as written", async () => {
    const project = store.createProject(PROD, "Tagged");
    const asked: Array<[string, string, boolean]> = [];
    const { sessions } = harness([], {
      modelHasVision: () => true,
      tagged: async (id, text, vision) => {
        asked.push([id, text, vision]);
        return { note: "The production references this message tags:\n- @[Logo] is assets/Logo.png (a picture, 8 x 8), from the production's references.", pictures: [{ dataUrl: "data:image/png;base64,TE9HTw==", name: "Logo.png", mime: "image/png" }] };
      },
    });
    script = [{ text: "Here is a storyboard.", usage: { prompt_tokens: 10, completion_tokens: 10 } }];
    await sessions.send(project.id, "Animate @[Logo] in.");
    expect(asked).toEqual([[project.id, "Animate @[Logo] in.", true]]);
    const parts = requests[0].body.messages[1].content as Array<{ type: string; text?: string }>;
    expect(parts.find((p) => p.type === "text")?.text).toMatch(/^Animate @\[Logo\] in\.\n\nThe production references this message tags:\n- @\[Logo\] is assets\/Logo\.png/);
    const sent = JSON.stringify(parts);
    expect(sent).toContain("data:image/png;base64,TE9HTw==");
    expect(store.loadProject(project.id).display[0]).toEqual({ kind: "user", text: "Animate @[Logo] in." });
    // The picture is not kept in the saved history; the words are.
    const kept = JSON.stringify(store.loadProject(project.id).history);
    expect(kept).not.toContain("TE9HTw==");
    expect(kept).toContain("1 tagged picture shown earlier, not kept");
  });
});

describe("Use production brand (2026-12-07, B2)", () => {
  const brand = { colors: ["#0d1117", "#a371f7"], font: "Inter", styles: [{ name: "Heroic 3D", prompt: "A glossy 3D look." }] };
  const stateSent = (i: number): string => {
    const content = requests[i].body.messages.at(-1)!.content as string | Array<{ type: string; text?: string }>;
    return typeof content === "string" ? content : (content.find((p) => p.type === "text")?.text ?? "");
  };

  it("on by default: each message's state tells the agent the production's palette, font and styles; off, it says so", async () => {
    const project = store.createProject(PROD, "Branded");
    const asked: string[] = [];
    const { sessions } = harness([], {
      brand: (productionId) => {
        asked.push(productionId);
        return brand;
      },
    });
    script = [{ text: "A storyboard.", usage: { prompt_tokens: 10, completion_tokens: 10 } }];
    await sessions.send(project.id, "A title card.");
    expect(asked).toEqual([PROD]);
    expect(stateSent(0)).toContain('Production brand, on for this video: use its colors #0d1117, #a371f7 (backgrounds, text, accents) and its font "Inter"');
    expect(stateSent(0)).toContain('The master, "Heroic 3D": A glossy 3D look.');

    store.setUseBrand(project.id, false);
    script = [{ text: "Fine.", usage: { prompt_tokens: 10, completion_tokens: 10 } }];
    await sessions.send(project.id, "Any colors you like.");
    expect(stateSent(1)).toContain("Production brand: off for this video (the user's choice)");
    expect(stateSent(1)).not.toContain("#a371f7");
  });

  it("the setting is kept with the video, and turning it does not move the video in the production's list", () => {
    const older = store.createProject(PROD, "Older");
    const newer = store.createProject(PROD, "Newer");
    const order = (): string[] => store.listProjects(PROD).filter((m) => m.id === older.id || m.id === newer.id).map((m) => m.title);
    const before = order();
    expect(store.loadProject(older.id).brandOff).toBeUndefined();
    store.setUseBrand(older.id, false);
    expect(store.loadProject(older.id).brandOff).toBe(true);
    expect(order()).toEqual(before);
    store.setUseBrand(older.id, true);
    expect(store.loadProject(older.id).brandOff).toBeUndefined();
  });
});
