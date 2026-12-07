/**
 * The Mograph Assistant with the user's MCP servers, as Chat has them (2026-12-06): the real McpManager connected
 * over stdio to a stand-in of the Blender server (test/fixtures/mcp-standin.mjs), the real core Agent, the real
 * store; a local server plays the model on the OpenAI-compatible wire.
 *
 * Settings > MCP servers > "Mograph" decides which servers it gets; "On demand" applies as in Chat; every call asks
 * the user; what a server makes reaches the video only through the project's working folder and
 * mograph_import_file.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mograph-mcp-${process.pid}-${Date.now()}` };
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

import type { AgentTool, ApprovalDecision } from "@core";
import { McpManager } from "../src/main/mcp.js";
import { lazyGroupNotes, splitMcpTools, type McpToolSet } from "../src/main/mcp-tools.js";
import { createMographSessions, surfaceIntro } from "../src/main/mograph/session.js";
import * as store from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import type { MographAsset } from "../src/shared/mograph/types.js";

/** The production the videos belong to (their files go in its folder). */
const PROD = useTestProduction(dataDir);

type Message = { role: string; content: unknown };
const requests: Array<{ messages: Message[]; tools?: Array<{ function: { name: string } }> }> = [];
let script: Array<{ text?: string; calls?: Array<{ name: string; args: unknown }> }> = [];
let server: http.Server;
let baseUrl = "";
let mcp: McpManager;
const callLog = path.join(dataDir, "blender-calls.jsonl");
const usage = { prompt_tokens: 10, completion_tokens: 10 };

/** The Mograph Assistant's opening before MCP servers (it opens the cached part of every request): unchanged without them. */
const INTRO_BEFORE = `You are the Mograph Suite assistant inside Cascade, a desktop app. You make motion-graphics and software demo videos by writing a timeline spec: a JSON document that the app renders to HTML, lets an artist fine-tune in a visual timeline editor, and records to video.

You work only through the mograph_* tools. You cannot write files or run code, and you never output JavaScript: all motion is keyframes in the spec. Always call a tool to change the video; do not paste a spec into the chat instead.`;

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

  // Two servers the user has connected: "Blender", and another the Mograph Assistant is not given.
  fs.mkdirSync(dataDir, { recursive: true });
  const standin = path.resolve(__dirname, "fixtures/mcp-standin.mjs");
  const configPath = path.join(dataDir, "mcp.json");
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { Blender: { command: process.execPath, args: [standin], env: { CALL_LOG: callLog } }, other: { command: process.execPath, args: [standin] } } }));
  mcp = new McpManager(configPath);
  const statuses = await mcp.reload();
  expect(statuses.map((s) => `${s.name} ${s.status} ${s.toolCount}`)).toEqual(["Blender connected 3", "other connected 3"]);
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

const blenderCalls = (): string[] => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { name: string }).name) : []);
const toolNames = (i: number): string[] => (requests[i].tools ?? []).map((t) => t.function.name);
const systemOf = (i: number): string => String(requests[i].messages[0].content);
const lastUserText = (i: number): string => {
  const m = [...requests[i].messages].reverse().find((x) => x.role === "user")!;
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
};
const workOf = (id: string): string => path.join(store.projectDir(id), "work");

function harness(opts: { only: string[]; onDemand?: string[]; vision?: boolean; decide?: (tool: string) => ApprovalDecision; tools?: () => McpToolSet }) {
  const asked: string[] = [];
  const imported: string[] = [];
  const sessions = createMographSessions({
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => opts.vision === true,
    requestApproval: async (req) => {
      asked.push(`${req.tool}: ${req.summary}`);
      return opts.decide?.(req.tool) ?? "allow";
    },
    // As main gives it (index.ts): the connected servers, split by "On demand", only those switched on for Mograph.
    mcpTools: opts.tools ?? (() => splitMcpTools(mcp.getTools(), opts.onDemand ?? [], opts.only)),
    // As register.ts's importWorkFile, without the conversion: the same guard on the path.
    importFile: async (id, file): Promise<MographAsset[]> => {
      const abs = store.workFile(id, file);
      imported.push(abs);
      return [{ rel: `assets/${path.basename(abs)}`, name: path.basename(abs), kind: "model", bytes: fs.statSync(abs).size }];
    },
    emit: () => {},
    skill: () => ({ instructions: "SKILL BODY", metas: [], readTool: null }),
    listAssets: (id) => store.listAssets(id),
    renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
  });
  return { sessions, asked, imported };
}

describe("which servers the Mograph Assistant gets (Settings > MCP servers > Mograph)", () => {
  it("only those switched on for it, in its first request, with the import tool and the working folder", async () => {
    const p = store.createProject(PROD, "Logo");
    const { sessions } = harness({ only: ["Blender"] });
    script = [{ text: "Hi." }];
    await sessions.send(p.id, "Make a title card.");
    const tools = toolNames(0);
    expect(tools).toEqual(expect.arrayContaining(["Blender__export_glb", "Blender__get_scene_info", "Blender__look", "mograph_import_file"]));
    expect(tools.filter((n) => n.startsWith("other__")), "a server not switched on for Mograph").toEqual([]);
    expect(systemOf(0)).toContain("The user has also given you the tools of these MCP servers: Blender.");
    expect(systemOf(0)).toContain("mograph_import_file");
    expect(lastUserText(0)).toContain(`Working folder (for files from other programs, added with mograph_import_file): ${workOf(p.id)}`);
    expect(fs.statSync(workOf(p.id)).isDirectory()).toBe(true);
  });

  it("with none switched on: the instructions, the tools and the project state are as they were before", async () => {
    const p = store.createProject(PROD, "Plain");
    const { sessions } = harness({ only: [] });
    script = [{ text: "Hi." }];
    await sessions.send(p.id, "Make a title card.");
    expect(surfaceIntro([])).toBe(INTRO_BEFORE);
    expect(systemOf(0)).toBe(`${INTRO_BEFORE}\n\nSKILL BODY`);
    expect(toolNames(0).filter((n) => n.includes("__") || n === "mograph_import_file")).toEqual([]);
    expect(lastUserText(0)).not.toContain("Working folder");
    expect(fs.existsSync(workOf(p.id))).toBe(false);
  });

  it("'On demand' as in Chat: the tools come once the user names the server, and not for an asset of that name in the project state", async () => {
    const p = store.createProject(PROD, "On demand");
    store.writeAsset(p.id, "blender.png", Buffer.from("not really a png"));
    const { sessions } = harness({ only: ["Blender"], onDemand: ["Blender"] });
    script = [{ text: "A card." }, { text: "On it." }];
    await sessions.send(p.id, "Make a title card.");
    expect(lastUserText(0), "the trap: the server's name is in what the app adds").toContain("assets/blender.png");
    expect(toolNames(0).filter((n) => n.startsWith("Blender__"))).toEqual([]);
    expect(toolNames(0)).toContain("mograph_import_file");
    expect(systemOf(0)).toContain("Blender (only once the user asks for it by name)");
    expect(systemOf(0), "core's note on optional tools, as in Chat").toContain("- Blender: Activated only on request");
    await sessions.send(p.id, "Use Blender to model the logo.");
    expect(toolNames(1)).toEqual(expect.arrayContaining(["Blender__look", "Blender__export_glb"]));
  });

  it("servers that connect after the agent was built are in the next request after a reset (main resets when MCP has reloaded)", async () => {
    const p = store.createProject(PROD, "Late");
    let set: McpToolSet = { tools: {}, lazy: {} };
    const { sessions } = harness({ only: ["Blender"], tools: () => set });
    script = [{ text: "1" }, { text: "2" }, { text: "3" }];
    await sessions.send(p.id, "One.");
    set = splitMcpTools(mcp.getTools(), [], ["Blender"]);
    await sessions.send(p.id, "Two.");
    expect(toolNames(1).filter((n) => n.startsWith("Blender__")), "the agent keeps the tools it was built with").toEqual([]);
    sessions.resetAll();
    await sessions.send(p.id, "Three.");
    expect(toolNames(2)).toContain("Blender__look");
  });
});

describe("using a server's tools", () => {
  it("asks before each call, and a call the user denies never reaches the server; a picture lands in the working folder and reaches a model that can see, not the saved history", async () => {
    const p = store.createProject(PROD, "Look");
    const { sessions, asked } = harness({ only: ["Blender"], vision: true, decide: (tool) => (tool === "Blender__get_scene_info" ? "deny" : "allow") });
    script = [{ calls: [{ name: "Blender__get_scene_info", args: {} }] }, { calls: [{ name: "Blender__look", args: {} }] }, { text: "A red square." }];
    await sessions.send(p.id, "What does the scene look like?");
    expect(asked).toEqual(["Blender__get_scene_info: Blender: get_scene_info", "Blender__look: Blender: look"]);
    expect(blenderCalls()).toEqual(["look"]);
    const saved = fs.readdirSync(path.join(workOf(p.id), "cascade-images"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^mcp-.*\.png$/);
    const sent = JSON.stringify(requests[2].messages);
    expect(sent).toContain(`Image saved to cascade-images/${saved[0]} in the working folder.`);
    expect(sent).toContain("data:image/png;base64,");
    expect(JSON.stringify(store.loadProject(p.id).history)).not.toContain("data:image/png;base64,");
    const card = store.loadProject(p.id).display.find((d) => d.kind === "tool" && d.name === "Blender__look") as { images?: string[] } | undefined;
    expect(card?.images?.[0], "the chat shows the picture on the tool's card").toMatch(/^data:image\/png;base64,/);
  });

  it("a model that cannot see gets the words only", async () => {
    const p = store.createProject(PROD, "Blind");
    const { sessions } = harness({ only: ["Blender"], vision: false });
    script = [{ calls: [{ name: "Blender__look", args: {} }] }, { text: "Saved." }];
    await sessions.send(p.id, "Look at the scene.");
    expect(JSON.stringify(requests[1].messages)).not.toContain("data:image/png;base64,");
  });

  it("a file the server saved in the working folder comes in with mograph_import_file; nothing outside the folder does", async () => {
    const p = store.createProject(PROD, "Import");
    const work = store.workDir(p.id);
    const secret = path.join(dataDir, "secret.glb");
    fs.writeFileSync(secret, "not the project's");
    const { sessions, asked, imported } = harness({ only: ["Blender"], decide: () => "allow-group-session" });
    script = [
      { calls: [{ name: "Blender__export_glb", args: { filepath: path.join(work, "logo.glb") } }] },
      {
        calls: [
          { name: "mograph_import_file", args: { path: "logo.glb" } },
          { name: "mograph_import_file", args: { path: secret } },
          // work/ is <data>/Test film/mograph/Import/work: four levels up is the file outside.
          { name: "mograph_import_file", args: { path: "../../../../secret.glb" } },
          { name: "mograph_import_file", args: { path: "missing.glb" } },
        ],
      },
      { text: "The logo is in the assets." },
    ];
    await sessions.send(p.id, "Model a logo in Blender and add it.");
    expect(asked, "the export asks; the import does not").toEqual(["Blender__export_glb: Blender: export_glb"]);
    expect(imported).toEqual([fs.realpathSync(path.join(work, "logo.glb"))]);
    const results = requests[2].messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(results[1]).toContain("Added to the assets:\nassets/logo.glb");
    expect(results[2]).toContain("Nothing was added: only files in the working folder");
    expect(results[3]).toContain("Nothing was added: only files in the working folder");
    expect(results[4]).toContain('Nothing was added: there is no file "missing.glb" in the working folder');
  });
});

describe("store.workFile: only the project's working folder", () => {
  it("takes a relative or absolute path inside it, and refuses a folder, a missing file and a way out through a link", () => {
    const p = store.createProject(PROD, "Guard");
    const work = store.workDir(p.id);
    fs.writeFileSync(path.join(work, "a.png"), "x");
    fs.mkdirSync(path.join(work, "renders"));
    expect(store.workFile(p.id, "a.png")).toBe(fs.realpathSync(path.join(work, "a.png")));
    expect(store.workFile(p.id, path.join(work, "a.png"))).toBe(fs.realpathSync(path.join(work, "a.png")));
    expect(() => store.workFile(p.id, "renders")).toThrow(/is a folder/);
    expect(() => store.workFile(p.id, "b.png")).toThrow(/there is no file/);
    expect(() => store.workFile(p.id, "..")).toThrow(/not in it/);
    const outside = path.join(dataDir, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.png"), "x");
    // A junction needs no rights on Windows; elsewhere a directory link.
    fs.symlinkSync(outside, path.join(work, "link"), process.platform === "win32" ? "junction" : "dir");
    expect(() => store.workFile(p.id, "link/secret.png")).toThrow(/not in it/);
  });
});

describe("splitMcpTools: one split for Chat and the Mograph Assistant", () => {
  const tool = (name: string): AgentTool => ({ definition: { type: "function", function: { name, description: "", parameters: {} } }, requiresApproval: true, run: async () => "" });
  const all = Object.fromEntries(["Blender__look", "openart__generate", "My_Server__x", "first_party"].map((n) => [n, tool(n)]));

  it("Chat (every server): 'On demand' servers wait, the rest go in every request", () => {
    const set = splitMcpTools(all, ["openart"]);
    expect(Object.keys(set.tools)).toEqual(["Blender__look", "My_Server__x", "first_party"]);
    expect(Object.keys(set.lazy)).toEqual(["openart__generate"]);
    expect(lazyGroupNotes(set.lazy)).toEqual([{ name: "openart", hint: "Activated only on request — ask by name to use this toolset." }]);
  });

  it("matches a server by the name its tools carry (a space becomes an underscore)", () => {
    expect(Object.keys(splitMcpTools(all, ["My Server"]).lazy)).toEqual(["My_Server__x"]);
    expect(Object.keys(splitMcpTools(all, [], ["My Server"]).tools)).toEqual(["My_Server__x"]);
  });

  it("the Mograph Assistant: only the servers switched on for it, none of the app's own", () => {
    expect(splitMcpTools(all, ["Blender"], ["Blender"])).toEqual({ tools: {}, lazy: { Blender__look: all.Blender__look } });
    expect(splitMcpTools(all, [], [])).toEqual({ tools: {}, lazy: {} });
  });
});
