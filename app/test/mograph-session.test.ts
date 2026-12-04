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

import * as store from "../src/main/mograph/store.js";
import { createMographSessions } from "../src/main/mograph/session.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import type { MographEvent } from "../src/shared/mograph/types.js";
import type { RenderReport } from "../src/shared/mograph/check.js";

interface Call {
  name: string;
  args: unknown;
}
type Reply = { text?: string; calls?: Call[]; usage: Record<string, unknown> };

const requests: Array<{ path: string; auth: string; body: { model: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ type: string; function: { name: string; parameters: unknown } }> } }> = [];
let script: Reply[] = [];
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

const titleCard = (title: string, x: number): MographSpec => {
  const base = starterSpec(title);
  return {
    ...base,
    approach: { id: "explainer", reason: "A title card: text and a line, no real software to show." },
    elements: base.elements.map((e) => (e.id === "title" ? { ...e, props: { ...e.props, x } } : e)),
  };
};

describe("a GPT-style model over the OpenRouter wire produces a valid spec", () => {
  it("is refused an invalid spec, saves a valid one, fixes what the render check found, and gets a cost readout", async () => {
    const project = store.createProject("Northwind");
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
    expect(system).toContain("You are the Mograph Assistant");
    expect(system).toContain("## 2. Choosing the approach");
    expect(system).not.toMatch(/write_file|run_command|\bgenerate_image/); // none of Chat's tools or instructions
    const toolNames = (first.tools ?? []).map((t) => t.function.name).sort();
    expect(toolNames).toEqual(["mograph_build_explainer", "mograph_get_spec", "mograph_list_assets", "mograph_patch_spec", "mograph_render_check", "mograph_set_spec"]);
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
    const lastItem = saved.display[saved.display.length - 1] as { kind: string; text: string };
    expect(lastItem.kind).toBe("assistant");
    expect(lastItem.text).toBe("Generation cost: $0.06 · 25,300 tokens in (11,000 from cache), 1,380 out · 4 model calls · 1 of 3 fix passes · openai/gpt-test");
    expect(saved.display.some((d) => d.kind === "assistant" && /\*\*Approach:\*\* explainer/.test((d as { text: string }).text))).toBe(true);

    // The saved history carries no screenshots and can be resumed.
    expect(JSON.stringify(saved.history)).not.toMatch(/base64/);
  });

  it("estimates the cost from list prices when the provider reports none, and a second request starts a fresh fix-pass budget", async () => {
    const project = store.createProject("Second");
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
    const project = store.createProject("Switch");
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
    const project = store.createProject("Kites");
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
    const project = store.createProject("Capture");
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

  it("is not left busy when the project cannot be written at the end of a request", async () => {
    const project = store.createProject("Stuck");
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
    const project = store.createProject("No key");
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
