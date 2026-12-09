/**
 * The 3D Assistant (beta), 2026-12-06: the real McpManager connected over stdio to a stand-in of Forma's MCP server
 * (test/fixtures/forma-standin.mjs), the real core Agent and the real store; a local server plays the model on the
 * OpenAI-compatible wire.
 *
 * What it must do: give the agent only the servers ticked "3D" (always, whatever "On demand" says), keep every file a
 * tool writes inside its working folder (relative names go there, other paths are refused before anyone is asked),
 * show what the tools wrote as models, and say what each request cost.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-model3d-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  // McpManager makes the chat's thumbnail of a picture a tool returns with this.
  nativeImage: {
    createFromBuffer: (b: Buffer) => {
      const img = { isEmpty: () => b.length === 0, getSize: () => ({ width: 8, height: 8 }), resize: () => img, toDataURL: () => `data:image/png;base64,${b.toString("base64")}` };
      return img;
    },
  },
}));

import type { ApprovalDecision, ApprovalRequest } from "@core";
import { McpManager } from "../src/main/mcp.js";
import { splitMcpTools, type McpToolSet } from "../src/main/mcp-tools.js";
import { confineArgs, confinePath } from "../src/main/model3d/paths.js";
import { NO_TOOLS, createModel3dSession, formaTripo, sessionState, surfaceIntro } from "../src/main/model3d/session.js";
import { P, galleryOf, storeAt } from "./model3d-test-gallery.js";
import type { Model3dView } from "../src/shared/model3d.js";

/** A second production, for the tests of what each production keeps to itself. */
const P2 = "mt0002-otherfilm";
import { registerModel3d } from "../src/main/model3d/register.js";
import { MODEL3D_MAX_PICTURES, groupModels, madeByWords, validPictures, type Model3dEvent, type Model3dFile } from "../src/shared/model3d.js";
import { createSceneScript, scriptText } from "../src/main/model3d/script.js";
import { createModel3dServers } from "../src/main/model3d/servers.js";
import { fitWithin } from "../src/renderer/src/model3d/pictures.js";
import { storedView } from "../src/renderer/src/components/ViewTabs.js";

type Message = { role: string; content: unknown };
const requests: Array<{ messages: Message[]; tools?: Array<{ function: { name: string } }> }> = [];
let script: Array<{ text?: string; calls?: Array<{ name: string; args: unknown }> }> = [];
let server: http.Server;
let baseUrl = "";
let mcp: McpManager;
const callLog = path.join(dataDir, "forma-calls.jsonl");
/** The user's MCP servers file: Chat's manager and the 3D tab's own servers both start from it. */
const configPath = path.join(dataDir, "mcp.json");
/** The servers' own working folder: where a relative path would land without the guard (never the repository). */
const serverCwd = path.join(dataDir, "server-cwd", "inner");
const usage = { prompt_tokens: 1200, completion_tokens: 80 };

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push(body);
    const reply = script.shift();
    if (!reply) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stub: no scripted reply" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant", content: "" });
    if (reply.text) chunk({ content: reply.text });
    (reply.calls ?? []).forEach((c, index) => chunk({ tool_calls: [{ index, id: `call_${requests.length}_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
    chunk({}, reply.calls?.length ? "tool_calls" : "stop");
    res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  // Two servers the user has connected: "forma", and another the 3D Assistant is not given.
  fs.mkdirSync(dataDir, { recursive: true });
  const standin = path.resolve(__dirname, "fixtures/forma-standin.mjs");
  const env = { CALL_LOG: callLog, STANDIN_CWD: serverCwd };
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [standin], env }, other: { command: process.execPath, args: [standin], env: { STANDIN_CWD: serverCwd } } } }));
  mcp = new McpManager(configPath);
  const statuses = await mcp.reload();
  expect(statuses.map((s) => `${s.name} ${s.status} ${s.toolCount}`)).toEqual(["forma connected 4", "other connected 4"]);
}, 60_000);

afterAll(async () => {
  await mcp?.shutdown();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  requests.length = 0;
  script = [];
  fs.rmSync(callLog, { force: true });
});

const formaCalls = (): Array<{ name: string; args: Record<string, unknown>; pid: number }> => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const toolNames = (i: number): string[] => (requests[i].tools ?? []).map((t) => t.function.name);
const systemOf = (i: number): string => String(requests[i].messages[0].content);
const lastUserText = (i: number): string => {
  const m = [...requests[i].messages].reverse().find((x) => x.role === "user")!;
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
};
const toolResults = (i: number): string[] => requests[i].messages.filter((m) => m.role === "tool").map((m) => String(m.content));

let roots = 0;
function harness(opts: { only?: string[]; onDemand?: string[]; vision?: boolean; decide?: (tool: string) => ApprovalDecision; tools?: () => McpToolSet; skill?: string | null } = {}) {
  const root = path.join(dataDir, `model3d-${++roots}`);
  const store = storeAt(root);
  const asked: Array<{ tool: string; detail: string }> = [];
  const events: Model3dEvent[] = [];
  const logs: string[] = [];
  const session = createModel3dSession({
    gallery: galleryOf(store),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => opts.vision === true,
    modelRates: () => ({ input: 3, output: 15 }),
    requestApproval: async (req) => {
      asked.push({ tool: req.tool, detail: req.detail });
      return opts.decide?.(req.tool) ?? "allow";
    },
    // As main gives it (index.ts): only the servers ticked "3D", with "On demand" not applied.
    mcpTools: opts.tools ?? (() => splitMcpTools(mcp.getTools(), [], opts.only ?? ["forma"])),
    skill: () => (opts.skill === undefined ? "SKILL BODY" : opts.skill),
    emit: (e) => events.push(e),
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
    log: (line) => logs.push(line),
  });
  return { root, store, work: path.join(root, "work"), session, asked, events, logs };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Tabs a test built: their own servers are stopped after it. */
const tabs: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const t of tabs.splice(0)) t.dispose();
});

/** The tab as main wires it (register.ts): its own servers, started from `config`, and its IPC handlers by channel. */
function tab(opts: { config?: string; selected?: () => string[]; vision?: boolean; requestApproval?: (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>; logs?: string[] } = {}) {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const events: Model3dEvent[] = [];
  const root = path.join(dataDir, `register-${++roots}`);
  const host = registerModel3d({
    handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn),
    send: (_ch: string, payload: unknown) => events.push(payload as Model3dEvent),
    root,
    // Two productions: "Test film" (most tests) and "Other film".
    productions: (id: string) => (id === P ? { name: "Test film", folder: path.join(root, "film") } : id === P2 ? { name: "Other film", folder: path.join(root, "other") } : null),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => opts.vision ?? false,
    modelRates: () => null,
    requestApproval: opts.requestApproval ?? (async () => "allow"),
    mcpConfigPath: opts.config ?? configPath,
    selectedServers: opts.selected ?? (() => ["forma"]),
    skill: () => "SKILL BODY",
    mode: () => "forma",
    setMode: () => {},
    // Signed out (nothing stored under authDir): the tab never contacts this address.
    tripo: { authDir: path.join(root, "tripo-auth"), url: "http://127.0.0.1:9/mcp" },
    addToMograph: async () => "assets/none.glb",
    missingKeyMessage: () => "No key.",
    log: (line: string) => opts.logs?.push(line),
  });
  tabs.push(host);
  const call = (channel: string, ...args: unknown[]): unknown => handlers.get(channel)!({}, ...args);
  const idle = async (): Promise<void> => {
    for (let i = 0; i < 500 && host.assistantBusy(); i++) await sleep(10);
  };
  /** A message as a production's page sends it (Test film's by default); resolves when its request has ended. */
  const sendFor = async (productionId: string, text: unknown, pictures?: unknown): Promise<unknown> => {
    const started = await call("model3d:send", productionId, text, pictures);
    if (started) await idle();
    return started;
  };
  const send = (text: unknown, pictures?: unknown): Promise<unknown> => sendFor(P, text, pictures);
  return { host, events, root, work: path.join(root, "film", "3d"), call, send, sendFor, idle };
}

describe("paths a 3D tool writes: inside the working folder only", () => {
  const work = path.resolve(dataDir, "w");
  it("a bare name or a relative path goes into the folder; an absolute path inside it stays", () => {
    expect(confinePath(work, "valve.glb")).toEqual({ ok: true, abs: path.join(work, "valve.glb") });
    expect(confinePath(work, " renders/valve.png ")).toEqual({ ok: true, abs: path.join(work, "renders", "valve.png") });
    expect(confinePath(work, path.join(work, "a.glb"))).toEqual({ ok: true, abs: path.join(work, "a.glb") });
  });
  it("refuses a way out, another folder, the folder itself and an empty name", () => {
    for (const p of ["../valve.glb", "renders/../../x.glb", path.resolve(dataDir, "elsewhere.glb"), path.parse(work).root + "valve.glb", ".", ""]) {
      expect(confinePath(work, p).ok, p).toBe(false);
    }
    expect((confinePath(work, "../x.glb") as { error: string }).error).toContain("outside the 3D working folder");
  });
  it("rewrites out, path and paths, refuses the whole call for one bad entry, and leaves everything else alone", () => {
    const r = confineArgs(work, { code: "a = box(1,1,1)", out: ["a.glb", "a.png"], scene: true, size: 512 });
    expect(r).toEqual({ ok: true, args: { code: "a = box(1,1,1)", out: [path.join(work, "a.glb"), path.join(work, "a.png")], scene: true, size: 512 } });
    expect(confineArgs(work, { path: "b.stl" })).toEqual({ ok: true, args: { path: path.join(work, "b.stl") } });
    expect(confineArgs(work, { paths: ["ok.glb", "../no.glb"] }).ok).toBe(false);
    expect(confineArgs(work, { out: [3] }), "a wrong type is the tool's to reject").toEqual({ ok: true, args: { out: [3] } });
    expect(confineArgs(work, { lint: true })).toEqual({ ok: true, args: { lint: true } });
  });
  if (process.platform === "win32") {
    it("on Windows the folder's name matches in any letter case, as the file system does", () => {
      expect(confinePath(work, work.toUpperCase() + "\\A.GLB").ok).toBe(true);
    });
  }
});

describe("the gallery: files grouped into models", () => {
  const f = (name: string, mtimeMs: number, bytes = 10): Model3dFile => ({ name, ext: name.slice(name.lastIndexOf(".") + 1).toLowerCase(), bytes, mtimeMs });
  it("groups by name, picture first after the model, newest model first, other files left out", () => {
    const models = groupModels([f("valve.png", 5), f("valve.glb", 6), f("door.glb", 9), f("notes.txt", 20), f("valve.svg", 4), f("door.png", 8)]);
    expect(models.map((m) => m.stem)).toEqual(["door", "valve"]);
    expect(models[1].files.map((x) => x.name)).toEqual(["valve.glb", "valve.png", "valve.svg"]);
    expect(models[1].preview).toBe("valve.png");
    expect(models[1].mtimeMs).toBe(6);
  });
  it("a views sheet belongs to its model and is never its picture; alone, it is a model of its own", () => {
    const [valve] = groupModels([f("valve-views.png", 9), f("valve.glb", 5), f("valve.png", 5)]);
    expect(valve.stem).toBe("valve");
    expect(valve.files.map((x) => x.name)).toEqual(["valve.glb", "valve.png", "valve-views.png"]);
    expect(valve.preview).toBe("valve.png");
    const [sheetOnly] = groupModels([f("crate-views.png", 1), f("crate.glb", 1)]);
    expect(sheetOnly.preview, "with no picture of its own, the sheet shows").toBe("crate-views.png");
    expect(groupModels([f("lamp-views.png", 1)]).map((m) => m.stem)).toEqual(["lamp-views"]);
  });
  it("a Tripo model's .webp preview is its picture; its own .png comes first, a views sheet after (2026-12-06)", () => {
    const [chest] = groupModels([f("chest.glb", 3), f("chest.webp", 3)]);
    expect(chest).toMatchObject({ stem: "chest", preview: "chest.webp" });
    expect(chest.files.map((x) => x.name)).toEqual(["chest.glb", "chest.webp"]);
    expect(groupModels([f("chest.webp", 3), f("chest.png", 3), f("chest.glb", 3)])[0].preview).toBe("chest.png");
    expect(groupModels([f("crate-views.png", 1), f("crate.glb", 1), f("crate.webp", 1)])[0].preview).toBe("crate.webp");
  });
  it("a model without a picture has none, and the extensions are read in any case", () => {
    const [m] = groupModels([f("PART.GLB", 1)]);
    expect(m).toMatchObject({ stem: "PART", preview: null });
  });
  it("Tripo's view pictures are one item with their object, front first; a model of that name keeps them (2026-12-06)", () => {
    const [fox] = groupModels([f("fox-back.png", 2), f("fox-front.png", 2), f("fox-right.png", 2), f("fox-left.png", 2)]);
    expect(fox.stem).toBe("fox");
    expect(fox.files.map((x) => x.name)).toEqual(["fox-front.png", "fox-left.png", "fox-right.png", "fox-back.png"]);
    expect(fox.preview).toBe("fox-front.png");
    const [made] = groupModels([f("fox-front.png", 2), f("fox-left.png", 2), f("fox.glb", 3), f("fox.webp", 3)]);
    expect(made.files.map((x) => x.name)).toEqual(["fox.glb", "fox.webp", "fox-front.png", "fox-left.png"]);
    expect(made.preview).toBe("fox.webp");
    // A model of its own that only ends like a view keeps its name.
    expect(groupModels([f("door-back.glb", 1), f("door-back.png", 1)]).map((m) => m.stem)).toEqual(["door-back"]);
  });
  it("says who made each model from the gallery's records; one with a Forma script beside it reads as Forma's (2026-12-06)", () => {
    const records = { chest: { by: "tripo" as const, op: "text_to_model", for: { projectId: "p", projectName: "Cave" }, at: "2026-12-06T21:00:00.000Z" } };
    const models = groupModels([f("chest.glb", 3), f("valve.glb", 2), f("valve.forma", 2), f("old.glb", 1)], records);
    expect(models.map((m) => [m.stem, m.made])).toEqual([
      ["chest", records.chest],
      ["valve", { by: "forma" }],
      ["old", undefined],
    ]);
    expect(madeByWords(records.chest)).toBe("Tripo (text to model)");
    expect(madeByWords({ by: "forma" })).toBe("Forma");
  });
});

describe("the saved view", () => {
  it("of the old 3D and Mograph tabs opens the Production Assistant, where their suites now are", () => {
    expect(storedView("model3d")).toBe("prod");
    expect(storedView("mograph")).toBe("prod");
    expect(storedView("bogus")).toBe("home");
  });
});

describe("which tools the 3D Assistant has", () => {
  it("with no server ticked 3D: no model call, and the chat says how to set Forma up", async () => {
    const { session, store, events } = harness({ only: [] });
    await session.send(P, "Model a valve.");
    expect(requests).toHaveLength(0);
    expect(store.load().display.at(-1)).toEqual({ kind: "notice", text: NO_TOOLS });
    // Busy at once (the tab's servers may still be starting), then the notice.
    // Busy for this production (every production's suite hears whose request it is), then free.
    expect(events).toEqual([{ type: "busy", busy: true, owner: { productionId: P, productionName: "Test film" } }, { type: "notice", productionId: P, text: NO_TOOLS }, { type: "busy", busy: false, owner: null }]);
  });

  it("only the servers ticked 3D, in its first request; 'On demand' does not hold them back here", async () => {
    // As if "forma" were marked On demand in Chat: main still passes it, and the session attaches both halves.
    const { session, work } = harness({ tools: () => splitMcpTools(mcp.getTools(), ["forma"], ["forma"]) });
    script = [{ text: "Hello." }];
    await session.send(P, "Model a valve.");
    // The app's own tools come with them: the saved scripts read back, and Add UVs (2026-12-08).
    expect(toolNames(0).sort()).toEqual(["forma__eval", "forma__export", "forma__inspect", "forma__tx", "model3d_add_uvs", "model3d_read_script"]);
    // Not signed in to Tripo here: the instructions say texturing needs the sign-in (Forma mode, 2026-12-06 Tripo batch).
    expect(systemOf(0)).toBe(`${surfaceIntro(["forma"], work)}\n\n${formaTripo(false)}\n\nSKILL BODY`);
    expect(systemOf(0)).toContain(`every file a tool writes goes in the 3D working folder, ${work}`);
    expect(lastUserText(0)).toContain("[Project state, added by the app]\nThe gallery is empty.");
  });

  it("without the skill file it stops with a sentence, not with a half-instructed agent", async () => {
    const { session, store } = harness({ skill: null });
    await session.send(P, "Model a valve.");
    expect(requests).toHaveLength(0);
    expect(store.load().display.at(-1)).toMatchObject({ kind: "notice", text: "The 3D skill file for Forma is missing from this installation." });
  });
});

describe("modeling: files, approvals, the gallery and the cost", () => {
  it("a model written by bare names lands in the working folder, the user approves the real paths, the gallery and the model see the result", async () => {
    const { session, work, asked, events, store } = harness({ vision: true });
    script = [{ calls: [{ name: "forma__eval", args: { code: "valve = cyl(0.2, 0.05)", out: ["metro-valve.glb", "metro-valve.png"], scene: true } }] }, { text: "A valve, 0.4 m across." }];
    await session.send(P, "Model a metro valve.");
    const [call] = formaCalls();
    expect(call.args.out).toEqual([path.join(work, "metro-valve.glb"), path.join(work, "metro-valve.png")]);
    expect(fs.existsSync(path.join(work, "metro-valve.glb"))).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0].tool).toBe("forma__eval");
    expect(asked[0].detail, "the approval shows where the files will go").toContain(JSON.stringify(path.join(work, "metro-valve.glb")).slice(1, -1));
    const modelsEvents = events.filter((e): e is Extract<Model3dEvent, { type: "models" }> => e.type === "models");
    expect(modelsEvents.length).toBeGreaterThan(0);
    expect(modelsEvents.at(-1)!.models.map((m) => [m.stem, m.preview, m.files.map((f) => f.ext)])).toEqual([["metro-valve", "metro-valve.png", ["glb", "png", "forma"]]]);
    // The preview reaches a model that can see, and is not kept in the saved history.
    expect(JSON.stringify(requests[1].messages)).toContain("data:image/png;base64,");
    expect(JSON.stringify(store.load().history)).not.toContain("data:image/png;base64,");
    // Core saved the chat's copy of the picture beside the working folder, not in it (not a model of the gallery).
    expect(fs.readdirSync(work).sort()).toEqual(["metro-valve.forma", "metro-valve.glb", "metro-valve.png"]);
    expect(fs.readdirSync(path.join(path.dirname(work), "cascade-images"))).toHaveLength(1);
  });

  it("a path outside the folder is refused before the user is asked, and never reaches the server", async () => {
    const { session, asked } = harness();
    const outside = path.join(dataDir, "outside.glb");
    script = [{ calls: [{ name: "forma__export", args: { path: outside } }, { name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["fine.png", "../escape.glb"] } }] }, { text: "Could not." }];
    await session.send(P, "Save it to my desktop.");
    expect(asked).toEqual([]);
    expect(formaCalls()).toEqual([]);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.existsSync(path.join(serverCwd, "..", "escape.glb")), "where the unguarded relative path would land").toBe(false);
    const results = toolResults(1);
    expect(results).toHaveLength(2);
    for (const r of results) expect(r).toContain("outside the 3D working folder");
  });

  it("a call the user denies never reaches the server", async () => {
    const { session } = harness({ decide: () => "deny" });
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["a.glb"] } }] }, { text: "Stopped." }];
    await session.send(P, "Model a cube.");
    expect(formaCalls()).toEqual([]);
  });

  it("a strict eval the tool rolls back reaches the model as an error, and nothing is written", async () => {
    const { session, work } = harness();
    script = [{ calls: [{ name: "forma__eval", args: { code: "EMPTY", out: ["bad.glb"] } }] }, { text: "The cut removed everything." }];
    await session.send(P, "Cut the cube away entirely.");
    expect(toolResults(1)[0]).toContain("invariant violation");
    expect(fs.existsSync(path.join(work, "bad.glb"))).toBe(false);
  });

  it("each request ends with its cost: in the saved costs and as an event (the status line shows it, not the chat); the next message lists the gallery", async () => {
    const { session, store, events } = harness();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["crate.glb", "crate.png"] } }] }, { text: "A crate." }, { text: "It is 1 m." }];
    await session.send(P, "Model a crate.");
    const saved = store.load();
    expect(saved.costs).toHaveLength(1);
    expect(saved.costs[0]).toMatchObject({ modelCalls: 2, inputTokens: 2400, outputTokens: 160, toolCalls: 1, estimated: true });
    expect(saved.display.at(-1)).toEqual({ kind: "assistant", text: "A crate." });
    expect(events.filter((e) => e.type === "cost")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "busy", busy: false, owner: null });
    await session.send(P, "How big is it?");
    expect(lastUserText(2)).toContain("Models in the gallery, newest first: crate (glb, png, forma).");
  });

  it("a new chat empties the conversation and keeps the models; the next request starts without the old history", async () => {
    const { session, store, work } = harness();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["box.glb"] } }] }, { text: "Done." }, { text: "Fresh." }];
    await session.send(P, "Model a box.");
    session.clear(P);
    expect(store.load().display).toEqual([]);
    expect(store.load().history).toEqual([]);
    expect(fs.existsSync(path.join(work, "box.glb"))).toBe(true);
    await session.send(P, "Hello again.");
    expect(requests[2].messages.filter((m) => m.role === "user")).toHaveLength(1);
  });

  it("the conversation survives a restart: a new session on the same folder picks up the history", async () => {
    const first = harness();
    script = [{ text: "Noted: a valve." }, { text: "Yes, the valve." }];
    await first.session.send(P, "Remember: a valve.");
    const again = createModel3dSession({
      gallery: galleryOf(storeAt(first.root)),
      provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
      modelHasVision: () => false,
      requestApproval: async () => "allow",
      mcpTools: () => splitMcpTools(mcp.getTools(), [], ["forma"]),
      skill: () => "SKILL BODY",
      emit: () => {},
      missingKeyMessage: () => "No key.",
      friendlyError: (e) => String(e),
    });
    await again.send(P, "What was it?");
    expect(JSON.stringify(requests[1].messages)).toContain("Remember: a valve.");
  });
});

describe("review fixes (2026-12-06)", () => {
  it("a long script does not push the files out of the approval: MCP cuts its detail at 2,000 characters, so the paths come first", async () => {
    const { session, work, asked } = harness();
    const code = `units("mm")\n${Array.from({ length: 120 }, (_, i) => `r${i} = cyl(5, 4, at=(${i * 20}, 0, 0))`).join("\n")}`;
    expect(code.length).toBeGreaterThan(2500);
    script = [{ calls: [{ name: "forma__eval", args: { code, out: ["long-door.glb", "long-door.png"], scene: true } }] }, { text: "Done." }];
    await session.send(P, "Model a door with many rivets.");
    expect(asked).toHaveLength(1);
    expect(asked[0].detail.length).toBeLessThanOrEqual(2000);
    expect(asked[0].detail).toContain(JSON.stringify(path.join(work, "long-door.glb")).slice(1, -1));
    expect(asked[0].detail.indexOf('"out"')).toBeLessThan(asked[0].detail.indexOf('"code"'));
    // The server still gets every argument.
    expect(formaCalls()[0].args.code).toBe(code);
  });

  it("a save that fails mid-request does not break the conversation: the tool runs, the request ends, the next one works", async () => {
    const { session, store, work } = harness();
    const save = store.save.bind(store);
    let failures = 0;
    store.save = (next) => {
      // Fail the writes made while a tool call waits for its result.
      if (next.display.some((d) => d.kind === "tool" && d.result === undefined)) {
        failures += 1;
        throw new Error("EBUSY: the file is locked");
      }
      save(next);
    };
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["locked.glb"] } }] }, { text: "Saved." }, { text: "Still here." }];
    await session.send(P, "Model a box.");
    expect(failures).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(work, "locked.glb"))).toBe(true);
    const history = store.load().history as Array<{ role: string }>;
    expect(history.filter((m) => m.role === "tool")).toHaveLength(1);
    await session.send(P, "And now?");
    expect(requests).toHaveLength(3);
    expect(store.load().display.at(-1)).toEqual({ kind: "assistant", text: "Still here." });
  });

  it("Stop denies the approval its request waits on, through the request's own signal (2026-12-06: no longer every surface's); closing the window stops a running request and leaves an idle one alone", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let waiting = false;
    const t = tab({
      // The app's card: open until the user answers, or until the signal it was asked with stops it.
      requestApproval: (_req, signal) =>
        new Promise<ApprovalDecision>((r) => {
          waiting = true;
          signals.push(signal);
          signal?.addEventListener(
            "abort",
            () => {
              waiting = false;
              r("deny");
            },
            { once: true }
          );
        }),
    });
    const approvalWaits = async (): Promise<void> => {
      for (let i = 0; i < 500 && !waiting; i++) await sleep(10);
      expect(waiting, "the approval is waiting").toBe(true);
    };
    t.host.dispose();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["held.glb"] } }] }, { text: "Stopped." }];
    expect(await t.call("model3d:send", P, "Model a box.")).toBe(true);
    await approvalWaits();
    expect(signals[0]?.aborted).toBe(false);
    t.call("model3d:stop");
    expect(signals[0]?.aborted, "Stop withdrew the card of its own request").toBe(true);
    await t.idle();
    expect(t.host.assistantBusy(), "the request ended").toBe(false);
    expect(formaCalls().filter((c) => c.name === "eval"), "the call the user never approved did not run").toEqual([]);
    // Closing the window while a call waits for approval: the same, and the request ends.
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1,1,1)", out: ["held2.glb"] } }] }, { text: "Stopped." }];
    expect(await t.call("model3d:send", P, "Model another box.")).toBe(true);
    await approvalWaits();
    expect(signals[1]).not.toBe(signals[0]);
    t.host.dispose();
    expect(signals[1]?.aborted).toBe(true);
    await t.idle();
    expect(t.host.assistantBusy()).toBe(false);
    expect(formaCalls().filter((c) => c.name === "eval")).toEqual([]);
  }, 30_000);

  it("Stop while the tab's servers are still starting ends the request when they are up, without a model call", async () => {
    const t = tab();
    script = [{ text: "Should not be asked." }];
    expect(await t.call("model3d:send", P, "Model a box.")).toBe(true);
    expect(t.host.assistantBusy(), "busy at once, while the servers start").toBe(true);
    t.call("model3d:stop");
    await t.idle();
    expect(requests).toHaveLength(0);
    expect(t.events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", productionId: P, text: "Stopped." }]);
  }, 30_000);
});

describe("each production's 3D Suite (2026-12-07)", () => {
  const open = async (t: ReturnType<typeof tab>, productionId: string): Promise<Model3dView> => (await t.call("model3d:open", productionId)) as Model3dView;
  const said = (v: Model3dView): string[] => v.display.flatMap((d) => (d.kind === "user" ? [d.text] : []));

  it("has its own gallery in the production's folder, served by the production's host, and its own chat in app data", async () => {
    const t = tab();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)", out: ["crate.glb", "crate.png"], scene: true } }] }, { text: "A crate." }];
    await t.send("Model a crate.");
    const film = await open(t, P);
    expect(film.work).toBe(path.join(t.root, "film", "3d"));
    expect(film.mediaBase).toBe(`cascade-media://${P}/3d/`);
    expect(fs.existsSync(path.join(t.root, "film", "3d", "crate.glb"))).toBe(true);
    expect(film.models.map((m) => m.stem)).toEqual(["crate"]);
    // The chat is in app data, beside Tripo's sign-in: nothing of it in the production's folder.
    expect(fs.existsSync(path.join(t.root, `${P}.json`))).toBe(true);
    expect(fs.readdirSync(path.join(t.root, "film", "3d")).sort()).toEqual(["crate.forma", "crate.glb", "crate.png"]);
    // The other production sees none of it.
    const other = await open(t, P2);
    expect(other.work).toBe(path.join(t.root, "other", "3d"));
    expect(other.models).toEqual([]);
    expect(other.display).toEqual([]);
    // A production that is gone has no 3D Suite.
    await expect(async () => t.call("model3d:open", "mt0009-gone")).rejects.toThrow(/production is gone/);
  }, 30_000);

  it("a message of another production starts from that production's history, on an emptied scene", async () => {
    const t = tab();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)" } }] }, { text: "One box." }];
    await t.send("Test film: a box.");
    const resets = (): number => formaCalls().filter((c) => c.name === "tx" && c.args.action === "reset").length;
    const before = resets();
    script = [{ text: "Hello, Other film." }];
    await t.sendFor(P2, "Other film: hello.");
    // Its own history only, and the scene Test film built was emptied first, so this chat is told it is empty.
    const users = requests[2].messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content));
    expect(users).toHaveLength(1);
    expect(users[0]).toContain("Other film: hello.");
    expect(resets()).toBe(before + 1);
    expect(lastUserText(2)).toContain("The 3D scene of forma is empty");
    expect(said(await open(t, P))).toEqual(["Test film: a box."]);
    expect(said(await open(t, P2))).toEqual(["Other film: hello."]);
    // Back to Test film: its own history again (its scene is gone, and the message says so).
    script = [{ text: "Back." }];
    await t.send("Test film again.");
    expect(JSON.stringify(requests[3].messages)).toContain("Test film: a box.");
    expect(JSON.stringify(requests[3].messages)).not.toContain("Other film: hello.");
  }, 30_000);

  it("runs one request at a time for every production: the other suites hear whose it is, cannot send, and can stop it", async () => {
    let release: ((d: ApprovalDecision) => void) | null = null;
    const t = tab({ requestApproval: () => new Promise<ApprovalDecision>((r) => (release = r)) });
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)", out: ["held.glb"] } }] }, { text: "Stopped." }];
    expect(await t.call("model3d:send", P, "Model a box.")).toBe(true);
    for (let i = 0; i < 500 && !release; i++) await sleep(10);
    expect(t.events.find((e) => e.type === "busy" && e.busy)).toEqual({ type: "busy", busy: true, owner: { productionId: P, productionName: "Test film" } });
    const other = await open(t, P2);
    expect(other.busy).toBe(true);
    expect(other.owner).toEqual({ productionId: P, productionName: "Test film" });
    expect(await t.call("model3d:send", P2, "Me too.")).toBe(false);
    // Every agent event names its production: the other suite leaves them out.
    expect(t.events.filter((e) => e.type === "agent").every((e) => (e as { productionId: string }).productionId === P)).toBe(true);
    t.call("model3d:stop");
    release!("deny");
    await t.idle();
    expect((await open(t, P2)).owner).toBeNull();
  }, 30_000);

  it("a production archived or deleted takes its chat along; its folder stays", async () => {
    const t = tab();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)", out: ["kept.glb"], scene: true } }] }, { text: "Kept." }];
    await t.send("Model a box.");
    script = [{ text: "Hi." }];
    await t.sendFor(P2, "Hi.");
    t.host.productionRemoved(P, "archive");
    expect(fs.existsSync(path.join(t.root, `${P}.json`))).toBe(false);
    expect(fs.existsSync(path.join(t.root, "archive", `${P}.json`))).toBe(true);
    expect(fs.existsSync(path.join(t.root, "film", "3d", "kept.glb"))).toBe(true);
    t.host.productionRemoved(P2, "delete");
    expect(fs.existsSync(path.join(t.root, `${P2}.json`))).toBe(false);
    expect(fs.existsSync(path.join(t.root, "archive", `${P2}.json`))).toBe(false);
  }, 30_000);
});

describe("what the model is told with each message", () => {
  it("lists at most 30 models, newest first, and says how many more there are", () => {
    const models = groupModels(Array.from({ length: 32 }, (_, i) => ({ name: `m${i}.glb`, ext: "glb", bytes: 1, mtimeMs: i })));
    const text = sessionState(models);
    expect(text).toContain("m31 (glb); m30 (glb)");
    expect(text).toContain("and 2 older.");
    expect(text).not.toContain("m1 (glb)");
  });
});

/** The evaluations a saved script holds, in order (the app's own `#:` lines left out). */
const blocksIn = (file: string): string[] =>
  fs
    .readFileSync(file, "utf8")
    .split(/^#: --- evaluation \d+ of \d+ ---\n/m)
    .slice(1)
    .map((b) => b.trim());

describe("the scene's script: Forma's state stack, as probed on forma-3d 0.4.5", () => {
  it("keeps each eval that changed the scene, in order; an eval Forma rolled back is left out; one whose file write failed is kept and marked unsure", () => {
    const s = createSceneScript();
    s.evaluated('units("mm")\na = box(1, 1, 1)', true, "OK parts=1");
    s.evaluated("b = box(10,10,10) | cut(box(20,20,20))", false, "ERROR: ERR: line 1: invariant violation on 'b': empty result");
    s.evaluated("c = box(0, 1, 1)", false, "ERROR: ERR: line 1: box(): box requires positive dimensions");
    s.evaluated("", false, "ERROR: ERR: missing 'code' string");
    expect(s.blocks()).toEqual(['units("mm")\na = box(1, 1, 1)']);
    expect(s.unsure()).toBe(false);
    // Forma ran the script, then could not open the file: the parts are in the scene.
    s.evaluated("d = box(2, 2, 2)", false, "ERROR: ERR: ENOENT: no such file or directory, open 'C:\\x\\d.glb'");
    expect(s.blocks()).toEqual(['units("mm")\na = box(1, 1, 1)', "d = box(2, 2, 2)"]);
    expect(s.unsure()).toBe(true);
  });

  it("undo, checkpoint, rollback and reset do what they do in Forma; a tx Forma refused changes nothing", () => {
    const s = createSceneScript();
    s.evaluated("a = 1", true, "OK");
    s.evaluated("b = 2", true, "OK");
    s.transacted("checkpoint", "two", true);
    s.evaluated("c = 3", true, "OK");
    s.transacted("rollback", "two", true);
    expect(s.blocks()).toEqual(["a = 1", "b = 2"]);
    // Undo goes back through the rollback, then one eval at a time.
    s.transacted("undo", "default", true);
    expect(s.blocks()).toEqual(["a = 1", "b = 2", "c = 3"]);
    s.transacted("undo", "default", true);
    s.transacted("undo", "default", true);
    expect(s.blocks()).toEqual(["a = 1"]);
    s.transacted("undo", "default", false); // "ERR: nothing to undo" and the like
    s.transacted("rollback", "nowhere", false); // "ERR: unknown checkpoint"
    expect(s.blocks()).toEqual(["a = 1"]);
    s.transacted("reset", "default", true);
    expect(s.blocks()).toEqual([]);
    // Reset also forgets the checkpoints: Forma refuses this rollback, and if it did not, the scene would be unknown.
    s.evaluated("e = 5", true, "OK");
    s.transacted("rollback", "two", true);
    expect(s.blocks()).toEqual(["e = 5"]);
    expect(s.unsure()).toBe(true);
  });

  it("the saved text: the app's notes, then each evaluation; a script read back loses the notes, so they never nest", () => {
    const text = scriptText({ stem: "valve", files: ["valve.glb", "valve.png"], blocks: ['units("mm")\na = box(1, 1, 1)', "b = cyl(1, 2)  # the stem"], unsure: false, partial: false, at: new Date("2026-12-06T13:42:09Z") });
    expect(text).toBe(
      [
        "#: valve: the Forma-Pipe script of valve.glb, valve.png, saved by Cascade's 3D Suite (2026-12-06 13:42 UTC).",
        "#: Rebuild: forma-3d eval --scene --out valve.glb valve.forma",
        "#: The evaluations that built the scene, in order: a later one may change or delete a part of an earlier one.",
        "",
        "#: --- evaluation 1 of 2 ---",
        'units("mm")',
        "a = box(1, 1, 1)",
        "",
        "#: --- evaluation 2 of 2 ---",
        "b = cyl(1, 2)  # the stem",
        "",
      ].join("\n")
    );
    const again = createSceneScript();
    again.evaluated(`${text}c = box(3, 3, 3)`, true, "OK");
    expect(again.blocks()).toEqual(['units("mm")\na = box(1, 1, 1)\n\nb = cyl(1, 2)  # the stem\nc = box(3, 3, 3)']);
    const noted = scriptText({ stem: "v", files: ["v.glb"], blocks: ["a = 1"], unsure: true, partial: true, at: new Date(0) });
    expect(noted).toContain("#: Note: the model was written without scene: true, so it holds one part only");
    expect(noted).toContain("#: Note: a call failed in a way the app could not follow");
  });
});

describe("each model's script beside it (2026-12-06)", () => {
  it("a model written by eval or export gets <name>.forma: the evals that built the scene, in order, without the rolled-back or undone ones", async () => {
    const { session, work, events } = harness();
    script = [
      { calls: [{ name: "forma__tx", args: { action: "reset" } }] },
      { calls: [{ name: "forma__eval", args: { code: 'units("mm")\nbody = box(100, 100, 50)' } }] },
      { calls: [{ name: "forma__eval", args: { code: "lid = EMPTY" } }] },
      { calls: [{ name: "forma__eval", args: { code: "lid = box(100, 100, 5, z0=50)" } }] },
      { calls: [{ name: "forma__eval", args: { code: "lid = lid | scale(2)" } }] },
      { calls: [{ name: "forma__tx", args: { action: "undo" } }] },
      { calls: [{ name: "forma__eval", args: { code: "knob = cyl(5, 10, z0=55)", out: ["crate.glb", "crate.png"], scene: true, view: "iso" } }] },
      { calls: [{ name: "forma__export", args: { paths: ["crate-print.stl"], scene: true } }] },
      { calls: [{ name: "forma__export", args: { path: "crate-side.png", scene: true, view: "right" } }] },
      { calls: [{ name: "forma__export", args: { path: "crate-lid.glb", part: "lid" } }] },
      { text: "A crate." },
    ];
    await session.send(P, "Model a crate.");
    const built = ['units("mm")\nbody = box(100, 100, 50)', "lid = box(100, 100, 5, z0=50)", "knob = cyl(5, 10, z0=55)"];
    expect(blocksIn(path.join(work, "crate.forma"))).toEqual(built);
    expect(fs.readFileSync(path.join(work, "crate.forma"), "utf8")).toMatch(/^#: crate: the Forma-Pipe script of crate\.glb, crate\.png, saved by/);
    expect(blocksIn(path.join(work, "crate-print.forma"))).toEqual(built);
    // A picture alone is not a model: no script beside it.
    expect(fs.existsSync(path.join(work, "crate-side.forma"))).toBe(false);
    // One part alone (no scene: true): the script still builds the whole scene, and says so.
    expect(blocksIn(path.join(work, "crate-lid.forma"))).toEqual(built);
    expect(fs.readFileSync(path.join(work, "crate-lid.forma"), "utf8")).toContain("#: Note: the model was written without scene: true, so it holds one part only");
    expect(fs.readFileSync(path.join(work, "crate.forma"), "utf8")).not.toContain("#: Note:");
    const gallery = events.filter((e): e is Extract<Model3dEvent, { type: "models" }> => e.type === "models").at(-1)!.models;
    expect(gallery.find((m) => m.stem === "crate")?.files.map((f) => f.ext)).toEqual(["glb", "png", "forma"]);
  });

  it("no script for a model whose scene the app did not see being built: it would be wrong, so the log says why instead", async () => {
    const { session, work, logs } = harness();
    script = [{ calls: [{ name: "forma__export", args: { path: "found.glb", scene: true } }] }, { text: "Exported what was there." }];
    await session.send(P, "Export the scene.");
    expect(fs.existsSync(path.join(work, "found.glb"))).toBe(true);
    expect(fs.existsSync(path.join(work, "found.forma"))).toBe(false);
    expect(logs.join("\n")).toContain("no script for found.glb: the app did not see how this scene was built");
  });

  it("an eval whose file could not be written is kept (the scene changed), and the next script says it may differ", async () => {
    const { session, work } = harness();
    script = [
      { calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1) # NOWRITE", out: ["first.glb"] } }] },
      { calls: [{ name: "forma__eval", args: { code: "b = box(2, 2, 2)", out: ["second.glb"], scene: true } }] },
      { text: "Done." },
    ];
    await session.send(P, "Two boxes.");
    expect(fs.existsSync(path.join(work, "first.forma"))).toBe(false);
    expect(blocksIn(path.join(work, "second.forma"))).toEqual(["a = box(1, 1, 1) # NOWRITE", "b = box(2, 2, 2)"]);
    expect(fs.readFileSync(path.join(work, "second.forma"), "utf8")).toContain("#: Note: a call failed in a way the app could not follow");
  });

  it("the script follows the scene, not the conversation: clearing the chat alone keeps it; a scene said to be empty starts it again (the tab's servers say so, below)", async () => {
    const { session, work } = harness();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)" } }] }, { text: "One." }];
    await session.send(P, "A box.");
    session.clear(P);
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2, 2, 2)", out: ["two.glb"], scene: true } }] }, { text: "Two." }];
    await session.send(P, "Another.");
    expect(blocksIn(path.join(work, "two.forma"))).toEqual(["a = box(1, 1, 1)", "b = box(2, 2, 2)"]);
    session.forgetScenes(["other"]);
    script = [{ calls: [{ name: "forma__eval", args: { code: "b2 = box(2, 2, 2)", out: ["two-b.glb"], scene: true } }] }, { text: "Still." }];
    await session.send(P, "And one more.");
    expect(blocksIn(path.join(work, "two-b.forma")), "another server's scene: forma's script stays").toHaveLength(3);
    session.forgetScenes(["forma"]);
    script = [{ calls: [{ name: "forma__eval", args: { code: "c = box(3, 3, 3)", out: ["three.glb"], scene: true } }] }, { text: "Three." }];
    await session.send(P, "A third.");
    expect(blocksIn(path.join(work, "three.forma"))).toEqual(["c = box(3, 3, 3)"]);
  });

  it("model3d_read_script gives a saved script back without asking, by the model's name in any form, and nothing outside the gallery", async () => {
    const { session, work, root, asked } = harness();
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, "valve.forma"), "#: valve\na = box(1, 1, 1)\n");
    fs.writeFileSync(path.join(root, "secret.forma"), "not for the model");
    const read = (name: string) => ({ name: "model3d_read_script", args: { name } });
    script = [{ calls: [read("valve"), read("valve.glb"), read("valve.forma"), read("lamp"), read("../secret"), read(path.join(root, "secret"))] }, { text: "Read." }];
    await session.send(P, "Change the valve.");
    expect(asked).toEqual([]);
    const results = toolResults(1);
    expect(results.slice(0, 3)).toEqual(Array(3).fill("#: valve\na = box(1, 1, 1)\n"));
    expect(results[3]).toMatch(/^ERROR: there is no saved script "lamp\.forma" in the gallery/);
    for (const r of results.slice(4)) {
      expect(r).toMatch(/^ERROR: there is no saved script/);
      expect(r).not.toContain("not for the model");
    }
  });

  it("the round trip: a script read back and evaluated again, then changed, saves a new script that rebuilds both steps without the old notes", async () => {
    const { session, work } = harness();
    script = [
      { calls: [{ name: "forma__eval", args: { code: 'units("mm")\nwheel = torus(110, 12)' } }] },
      { calls: [{ name: "forma__eval", args: { code: "stem = cyl(10, 110, z0=55)", out: ["valve.glb", "valve.png"], scene: true } }] },
      { text: "A valve." },
    ];
    await session.send(P, "Model a valve.");
    session.clear(P);
    // What the skill tells the agent to do in a new chat: read, reset, evaluate the script as it is, change, export.
    const saved = fs.readFileSync(path.join(work, "valve.forma"), "utf8");
    script = [
      { calls: [{ name: "model3d_read_script", args: { name: "valve" } }] },
      { calls: [{ name: "forma__tx", args: { action: "reset" } }] },
      { calls: [{ name: "forma__eval", args: { code: saved } }] },
      { calls: [{ name: "forma__eval", args: { code: "stem = cyl(10, 140, z0=55)", out: ["valve-v2.glb", "valve-v2.png"], scene: true } }] },
      { text: "A taller stem." },
    ];
    await session.send(P, "Make the stem taller, as a variant.");
    const v2 = path.join(work, "valve-v2.forma");
    expect(blocksIn(v2)).toEqual(['units("mm")\nwheel = torus(110, 12)\n\nstem = cyl(10, 110, z0=55)', "stem = cyl(10, 140, z0=55)"]);
    expect(fs.readFileSync(v2, "utf8").match(/^#: \S+: the Forma-Pipe script/gm), "one header, the new model's").toEqual(["#: valve-v2: the Forma-Pipe script"]);
    // The first model's script is left as it was.
    expect(fs.readFileSync(path.join(work, "valve.forma"), "utf8")).toBe(saved);
  });
});

describe("pictures for reference (2026-12-06)", () => {
  // A 1 x 1 PNG: not the stand-in's preview, so the two can be told apart.
  const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const PREVIEW_BYTES = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4o6GBFTEMLQkAe3tLAfuiUfAAAAAASUVORK5CYII=";
  const photo = { dataUrl: PHOTO, name: "photo.png", mime: "image/png" };
  const userParts = (i: number): Array<{ type: string; text?: string; image_url?: { url: string } }> => {
    const m = requests[i].messages.find((x) => x.role === "user" && Array.isArray(x.content))!;
    return m.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
  };

  it("reach the model in the user's message and show in the chat; they stay in the saved history for later requests, the tools' previews do not", async () => {
    const { session, store } = harness({ vision: true });
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)", out: ["ref.glb", "ref.png"], scene: true } }] }, { text: "Like the photo." }, { text: "Still like it." }];
    await session.send(P, "Model this.", [photo]);
    const parts = userParts(0);
    expect(parts[0].text).toMatch(/^Model this\.\n\n\[Project state, added by the app\]/);
    expect(parts.slice(1)).toEqual([{ type: "image_url", image_url: { url: PHOTO } }]);
    expect(store.load().display[0]).toEqual({ kind: "user", text: "Model this.", attachments: [photo] });
    const history = JSON.stringify(store.load().history);
    expect(history).toContain(PHOTO);
    expect(history).not.toContain(PREVIEW_BYTES);
    await session.send(P, "Is it right?");
    expect(JSON.stringify(requests[2].messages), "the next request still has the reference").toContain(PHOTO);
  });

  it("main takes only pictures: at most six PNG, JPEG, WebP or GIF data URLs whose type matches; anything else refuses the message", () => {
    expect(validPictures(undefined)).toEqual([]);
    expect(validPictures([photo])).toEqual([photo]);
    expect(validPictures(Array(MODEL3D_MAX_PICTURES).fill(photo))).toHaveLength(6);
    expect(validPictures(Array(MODEL3D_MAX_PICTURES + 1).fill(photo))).toBeNull();
    expect(validPictures("photo.png")).toBeNull();
    expect(validPictures([{ ...photo, mime: "image/svg+xml", dataUrl: "data:image/svg+xml;base64,PHN2Zy8+" }])).toBeNull();
    expect(validPictures([{ ...photo, mime: "image/jpeg" }]), "the data does not say what the type says").toBeNull();
    expect(validPictures([{ ...photo, dataUrl: "file:///C:/secret.png" }])).toBeNull();
    expect(validPictures([{ name: "x.png", mime: "image/png" }])).toBeNull();
  });

  it("the renderer shrinks a picture to 1568 px on its long side and never enlarges one", () => {
    expect(fitWithin(4032, 3024, 1568)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(1000, 3000, 1568)).toEqual({ width: 523, height: 1568 });
    expect(fitWithin(800, 600, 1568)).toEqual({ width: 800, height: 600 });
  });

  it("the send handler: a picture with no words goes with a line saying what it is; a bad picture or no message refuses it", async () => {
    const t = tab({ vision: true });
    expect(await t.send("Like this.", [{ ...photo, mime: "image/svg+xml" }])).toBe(false);
    expect(await t.send("   ", [])).toBe(false);
    expect(requests).toHaveLength(0);
    script = [{ text: "Noted." }];
    expect(await t.send("", [photo])).toBe(true);
    expect(userParts(0)[0].text).toMatch(/^Use the attached pictures as reference\./);
    expect(userParts(0)[1]).toEqual({ type: "image_url", image_url: { url: PHOTO } });
  });
});

// The tests that start the tab's own servers wait for real processes: 30 s, not 5, so a busy machine (the full suite
// runs files side by side) does not fail them.
describe("the 3D tab's own Forma process (2026-12-06)", () => {
  /** A copy of the user's MCP servers file that a test may change; `edit` rewrites one server's entry. */
  function ownConfig() {
    const file = path.join(dataDir, `mcp-3d-${++roots}.json`);
    fs.copyFileSync(configPath, file);
    const edit = (name: string, change: (entry: Record<string, unknown>) => void): void => {
      const all = JSON.parse(fs.readFileSync(file, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
      change(all.mcpServers[name]);
      fs.writeFileSync(file, JSON.stringify(all));
    };
    return { file, edit };
  }
  const evalPids = (): number[] => [...new Set(formaCalls().filter((c) => c.name === "eval").map((c) => c.pid))];

  it("starts when the tab is first used, not with the app; only the servers ticked 3D; processes apart from Chat's", async () => {
    const t = tab();
    // What main does after its own MCP reload at startup: the tab's servers do not start for it.
    t.host.serversChanged();
    await sleep(300);
    expect(t.events.filter((e) => e.type === "servers").at(-1)).toEqual({ type: "servers", servers: [{ name: "forma", connected: false, toolCount: 0 }] });
    // Opening the tab starts them; the page hears when they are up.
    t.call("model3d:open", P);
    for (let i = 0; i < 300 && !t.events.some((e) => e.type === "servers" && e.servers[0]?.connected); i++) await sleep(10);
    // Found by its tools: the stand-in has Forma's four, so the page knows it is a Forma server.
    expect(t.events.filter((e) => e.type === "servers").at(-1)).toEqual({ type: "servers", servers: [{ name: "forma", connected: true, toolCount: 4, kind: "forma" }] });
    // A call from Chat and one from the tab land in two different processes of the same server.
    await mcp.getTools()["forma__eval"].run({ code: "chat = box(1, 1, 1)" }, "");
    script = [{ calls: [{ name: "forma__eval", args: { code: "tab = box(1, 1, 1)" } }] }, { text: "Done." }];
    await t.send("A box.");
    const [chat, ours] = formaCalls().filter((c) => c.name === "eval");
    expect(chat.args.code).toBe("chat = box(1, 1, 1)");
    expect(ours.args.code).toBe("tab = box(1, 1, 1)");
    expect(ours.pid).not.toBe(chat.pid);
    // "other" is connected in Chat but not ticked 3D: the tab has none of its tools.
    expect(toolNames(0).filter((n) => n.includes("__")).sort()).toEqual(["forma__eval", "forma__export", "forma__inspect", "forma__tx"]);
  }, 30_000);

  it("New chat empties the tab's scene (in the tab's process only), its script starts again, and each message says what the scene holds", async () => {
    const t = tab();
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)" } }] }, { text: "One." }, { text: "Still one." }];
    await t.send("A box.");
    expect(lastUserText(0)).toContain("The 3D scene of forma is empty: to change a model of the gallery, rebuild it from its script first.");
    await t.send("Is it there?");
    expect(lastUserText(2)).toContain("The 3D scene of forma holds what 1 evaluation in this chat built.");
    const [tabPid] = evalPids();
    await t.call("model3d:clear", P);
    expect(formaCalls().filter((c) => c.name === "tx")).toEqual([{ name: "tx", args: { action: "reset" }, pid: tabPid }]);
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2, 2, 2)", out: ["two.glb"], scene: true } }] }, { text: "Two." }];
    await t.send("Another.");
    expect(lastUserText(3)).toContain("The 3D scene of forma is empty");
    expect(blocksIn(path.join(t.work, "two.forma"))).toEqual(["b = box(2, 2, 2)"]);
  }, 30_000);

  it("starts again only when a ticked server's entry or the ticks change, or one failed; each start empties the scenes", async () => {
    const { file, edit } = ownConfig();
    let selected = ["forma"];
    let resets = 0;
    const servers = createModel3dServers({ configPath: file, selected: () => selected, reset: () => (resets += 1), changed: () => {} });
    tabs.push({ dispose: () => void servers.shutdown() });
    const pid = async (): Promise<number> => {
      await servers.tools()["forma__inspect"].run({}, "");
      return formaCalls().at(-1)!.pid;
    };
    await servers.sync();
    expect(servers.tools(), "not started by a sync").toEqual({});
    await servers.ready();
    expect(resets).toBe(1);
    const first = await pid();
    await servers.ready();
    edit("other", (e) => (e.env = { ...(e.env as object), EXTRA: "1" }));
    await servers.sync();
    expect([await pid(), resets], "an untouched entry and an unrelated edit: the same process").toEqual([first, 1]);
    edit("forma", (e) => (e.env = { ...(e.env as object), EXTRA: "1" }));
    await servers.sync();
    const second = await pid();
    expect([second === first, resets], "forma's entry changed: started again").toEqual([false, 2]);
    selected = ["forma", "other"];
    await servers.sync();
    expect(resets).toBe(3);
    expect(Object.keys(servers.tools()).filter((n) => n.startsWith("other__"))).toHaveLength(4);
    // A ticked server that cannot start says why; the next use tries again.
    edit("other", (e) => (e.command = path.join(dataDir, "no-such-program.exe")));
    await servers.sync();
    expect(servers.servers().map((s) => [s.name, s.connected, !!s.error])).toEqual([["forma", true, false], ["other", false, true]]);
    await servers.ready();
    expect(resets, "tried again").toBe(5);
    selected = ["forma", "gone"];
    await servers.sync();
    expect(servers.servers()[1]).toEqual({ name: "gone", connected: false, toolCount: 0, error: "not in the MCP servers list" });
    // Stopped (the window closed): no tools, and the next use starts a new process.
    const third = await pid();
    await servers.shutdown();
    expect(servers.tools()).toEqual({});
    const alive = (p: number): boolean => {
      try {
        process.kill(p, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 200 && alive(third); i++) await sleep(10);
    expect(alive(third), "the process ended").toBe(false);
    await servers.ready();
    expect(await pid()).not.toBe(third);
  }, 30_000);

  it("its servers start only after what has to be done first (Cascade fetching the Forma it names)", async () => {
    const { file, edit } = ownConfig();
    // A Forma whose file is not there until it has been fetched: started any earlier, it could not start.
    const late = path.join(dataDir, `forma-fetched-${roots}.mjs`);
    edit("forma", (e) => (e.args = [late]));
    let fetched: () => void = () => {};
    const before = new Promise<void>((done) => (fetched = done));
    const servers = createModel3dServers({ configPath: file, selected: () => ["forma"], reset: () => {}, changed: () => {}, before: () => before });
    tabs.push({ dispose: () => void servers.shutdown() });
    const started = formaCalls().length;
    let ready = false;
    const up = servers.ready().then(() => (ready = true));
    await sleep(300);
    expect([ready, servers.tools()], "nothing is ready while Forma is being fetched").toEqual([false, {}]);
    fs.writeFileSync(late, `import ${JSON.stringify(pathToFileURL(path.resolve(__dirname, "fixtures/forma-standin.mjs")).href)};\n`);
    fetched();
    await up;
    expect(servers.servers().map((s) => [s.name, s.connected, !!s.error]), "it was started once its file was there, and not before").toEqual([["forma", true, false]]);
    await servers.tools()["forma__inspect"].run({}, "");
    expect(formaCalls().length).toBe(started + 1);
  }, 30_000);

  it("through the tab: a restart of its servers starts the scripts again; an edit of another server leaves the scene and the script alone", async () => {
    const { file, edit } = ownConfig();
    const t = tab({ config: file });
    script = [{ calls: [{ name: "forma__eval", args: { code: "a = box(1, 1, 1)" } }] }, { text: "One." }];
    await t.send("A box.");
    edit("other", (e) => (e.args = [...(e.args as string[]), "--unused"]));
    t.host.serversChanged();
    script = [{ calls: [{ name: "forma__eval", args: { code: "b = box(2, 2, 2)", out: ["kept.glb"], scene: true } }] }, { text: "Kept." }];
    await t.send("Add a box.");
    expect(blocksIn(path.join(t.work, "kept.forma"))).toEqual(["a = box(1, 1, 1)", "b = box(2, 2, 2)"]);
    expect(evalPids()).toHaveLength(1);
    edit("forma", (e) => (e.args = [...(e.args as string[]), "--unused"]));
    t.host.serversChanged();
    script = [{ calls: [{ name: "forma__eval", args: { code: "c = box(3, 3, 3)", out: ["fresh.glb"], scene: true } }] }, { text: "Fresh." }];
    await t.send("A new one.");
    expect(blocksIn(path.join(t.work, "fresh.forma"))).toEqual(["c = box(3, 3, 3)"]);
    expect(evalPids(), "a new process").toHaveLength(2);
    expect(lastUserText(4)).toContain("The 3D scene of forma is empty");
  }, 30_000);
});
