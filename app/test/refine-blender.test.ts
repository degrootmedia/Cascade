/**
 * The refinement loop's Blender backend (src/main/refine/backends/blender.ts) end to end: the real McpManager connected
 * to the Blender MCP stand-in (test/fixtures/blender-standin.mjs: an in-memory scene, JSON ".blend" files, Blender MCP's
 * answers and its failures), the real 3D Suite session holding the suite (refineRun with the real core Agent), the real
 * controller, a local server playing the reviser's model, and a fake judge that reads the scene from the pictures.
 * Covers acceptance checks 2, 9, 11, 12, 14 and 15, Chat's Blender tools held while a loop runs, a change by hand
 * between passes, a lost link, and safe mode.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-refine-blender-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  nativeImage: {
    createFromBuffer: (b: Buffer) => {
      const img = { isEmpty: () => b.length === 0, getSize: () => ({ width: 8, height: 8 }), resize: () => img, toDataURL: () => `data:image/png;base64,${b.toString("base64")}` };
      return img;
    },
  },
}));

import type { ChatMessage, ContentPart } from "@core";
import { McpManager } from "../src/main/mcp.js";
import { blenderHold, splitMcpTools } from "../src/main/mcp-tools.js";
import { createModel3dSession } from "../src/main/model3d/session.js";
import { createRefineController, type RefineCard } from "../src/main/refine/controller.js";
import { decodeLoop, type RefineStore } from "../src/main/refine/store.js";
import { BLENDER_VIEWS, SAFE_MODE, blenderUnits, createBlenderRefineBackend, linkLost } from "../src/main/refine/backends/blender.js";
import type { BlenderCheckReport } from "../src/main/refine/backends/blender-py.js";
import type { LearnedConstraint, RefineLoop } from "../src/shared/refine/types.js";
import { P, galleryOf, storeAt } from "./model3d-test-gallery.js";

type Obj = { type: string; loc: number[]; size: number[]; color?: number[]; parent?: string; constraint?: string; nonManifold?: number };
type Objects = Record<string, Obj>;

// ---- the reviser's model ---------------------------------------------------------------------------------------------

type Reply = { text?: string; calls?: Array<{ name: string; args: unknown }> };
const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
let replies: Reply[] = [];
let server: http.Server;
let baseUrl = "";
const usage = { prompt_tokens: 1200, completion_tokens: 80 };

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
    const reply = replies.shift();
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
  fs.mkdirSync(dataDir, { recursive: true });
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const managers: McpManager[] = [];
beforeEach(() => {
  requests.length = 0;
  replies = [];
});
afterEach(async () => {
  for (const m of managers.splice(0)) await m.shutdown();
});

/** The JSON a stand-in picture carries (its tEXt chunk "cascade"). */
function pngText(b: Buffer): Record<string, unknown> | null {
  for (let o = 8; o + 8 <= b.length; ) {
    const len = b.readUInt32BE(o);
    if (b.toString("latin1", o + 4, o + 8) === "tEXt") {
      const data = b.subarray(o + 8, o + 8 + len);
      const z = data.indexOf(0);
      if (data.toString("latin1", 0, z) === "cascade") return JSON.parse(data.toString("latin1", z + 1));
    }
    o += 12 + len;
  }
  return null;
}

function memStore(): RefineStore {
  const docs = new Map<string, string>();
  let constraints: LearnedConstraint[] = [];
  let n = 0;
  const read = (s: string): RefineLoop => decodeLoop(JSON.parse(s) as RefineLoop);
  return {
    list: (p) => [...docs.values()].map(read).filter((l) => !p || l.productionId === p),
    load: (id) => (docs.has(id) ? read(docs.get(id)!) : null),
    save: (l) => void docs.set(l.id, JSON.stringify(l)),
    newId: () => `B${++n}`,
    constraints: () => JSON.parse(JSON.stringify(constraints)) as LearnedConstraint[],
    saveConstraints: (list) => void (constraints = JSON.parse(JSON.stringify(list)) as LearnedConstraint[]),
  };
}

/** The user's kettle scene: a body, a lid held to it by a constraint, a spout with a tip parented to it, a camera. */
const KETTLE: Objects = {
  body: { type: "MESH", loc: [0, 0, 0.1], size: [0.3, 0.3, 0.2] },
  lid: { type: "MESH", loc: [0, 0, 0.21], size: [0.2, 0.2, 0.02], constraint: "body" },
  spout: { type: "MESH", loc: [0.2, 0, 0.12], size: [0.1, 0.04, 0.04] },
  "spout-tip": { type: "MESH", loc: [0.26, 0, 0.12], size: [0.02, 0.03, 0.03], parent: "spout" },
  Camera: { type: "CAMERA", loc: [1, -1, 1], size: [0, 0, 0] },
};
const BRIEF = "- a kettle with a long spout\n- keep the body as it is";

const spoutScore = (o: Objects): Record<string, number> => {
  const s = Math.min(10, 5 + (o.spout?.size[0] ?? 0) * 20);
  return { brief: s, form: s, construction: s, finish: s };
};
const spoutShort = (o: Objects): unknown[] => ((o.spout?.size[0] ?? 0) < 0.3 ? [{ unit: "spout", category: "brief", severity: "major", cites: ["R1"], evidence: "the spout is short", instruction: "make the spout longer" }] : []);

function fakeJudge(log: { calls: number }) {
  return async (_model: string, messages: ChatMessage[]) => {
    log.calls++;
    const parts = (messages.find((m) => m.role === "user")?.content ?? []) as ContentPart[];
    const sets: Record<string, Objects> = {};
    let current = "A";
    for (const p of parts) {
      if (p.type === "text" && /^Set [AB]:$/.test(p.text)) current = p.text[4]!;
      if (p.type === "image_url") sets[current] = pngText(Buffer.from(p.image_url.url.split(",")[1]!, "base64"))!.objects as Objects;
    }
    const letter = /Defects are about set ([AB])/.exec(String(messages[0]!.content))?.[1] ?? "A";
    const scores = Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, spoutScore(s)]));
    return { text: JSON.stringify({ scores, defects: spoutShort(sets[letter]!), ambiguities: [] }), usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  };
}

let roots = 0;
async function harness(o: { objects?: Objects; untitled?: boolean; safeMode?: boolean; ask?: (c: RefineCard) => boolean } = {}) {
  const root = path.join(dataDir, `t${++roots}`);
  const scenes = path.join(root, "scenes");
  const production = path.join(root, "production");
  fs.mkdirSync(scenes, { recursive: true });
  const userFile = path.join(scenes, "kettle.blend");
  const userBlend = JSON.stringify({ "blender-standin": 1, scene: "Scene", scaleLength: 1, objects: o.objects ?? KETTLE }, null, 1);
  fs.writeFileSync(userFile, userBlend);
  const sceneFile = path.join(root, "untitled.json");
  fs.writeFileSync(sceneFile, JSON.stringify({ objects: o.objects ?? KETTLE }));
  const callLog = path.join(root, "blender-calls.jsonl");
  const offline = path.join(root, "offline.flag");
  const configPath = path.join(root, "mcp.json");
  const env = {
    CALL_LOG: callLog,
    STANDIN_CWD: path.join(root, "server-cwd"),
    BLENDER_STANDIN_OFFLINE: offline,
    ...(o.untitled ? { BLENDER_STANDIN_SCENE: sceneFile } : { BLENDER_STANDIN_FILE: userFile }),
    ...(o.safeMode ? { BLENDER_MCP_SAFE_MODE: "1" } : {}),
  };
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { Blender: { command: process.execPath, args: [path.resolve(__dirname, "fixtures/blender-standin.mjs")], env } } }));
  const mgr = new McpManager(configPath);
  managers.push(mgr);
  const statuses = await mgr.reload();
  expect(statuses.map((s) => `${s.name} ${s.status}`)).toEqual(["Blender connected"]);

  const store = storeAt(path.join(root, "suite"));
  const session = createModel3dSession({
    gallery: galleryOf(store),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => false,
    modelRates: () => null,
    requestApproval: async () => "allow",
    // As register.ts gives them: the suite's own processes.
    mcpTools: () => ({ tools: mgr.getTools(), lazy: {} }),
    skill: () => "SKILL",
    emit: () => {},
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
  });
  const judgeLog = { calls: 0 };
  const cards: RefineCard[] = [];
  let ctl: ReturnType<typeof createRefineController> | null = null;
  const backend = createBlenderRefineBackend({ suite: session, builderModel: () => "openai/gpt-test", productionDir: () => production, stopLoop: (id) => void ctl?.stop(id), loadTimeoutMs: 10_000, pollMs: 20 });
  ctl = createRefineController({
    store: memStore(),
    backends: { blender: backend },
    complete: fakeJudge(judgeLog),
    rates: () => ({ input: 3, output: 15 }),
    productionDir: () => production,
    ask: async (c) => {
      cards.push(c);
      return o.ask?.(c) ?? false;
    },
    track: () => ({ end: () => {} }),
    emit: () => {},
  });
  const start = (limits: Record<string, unknown> = {}) => ctl!.start({ productionId: P, backend: "blender", subject: { id: "Blender", label: "The open Blender scene" }, brief: BRIEF, limits: { targetScore: 9.5, ...limits } });
  const settled = async (id: string): Promise<RefineLoop> => {
    for (let i = 0; i < 2000; i++) {
      if (!ctl!.running(id) && !session.isBusy()) return ctl!.get(id)!;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the loop did not settle");
  };
  const exec = async (code: string): Promise<string> => {
    const out = await mgr.getTools()["Blender__execute_blender_code"]!.run({ code }, root);
    return typeof out === "string" ? out : out.text;
  };
  /** What Blender holds now. */
  const live = async (): Promise<{ name: string; objects: Array<Obj & { name: string }> }> => {
    const out = await mgr.getTools()["Blender__get_scene_info"]!.run({}, root);
    return JSON.parse(typeof out === "string" ? out : out.text);
  };
  const openFile = async (): Promise<string> => JSON.parse(/CASCADE_JSON:(.*)/.exec(await exec('# cascade: info {}\nimport bpy, json, sys'))![1]!).filepath;
  const calls = (): Array<{ name: string; args: Record<string, unknown> }> => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { root, userFile, userBlend, production, mgr, session, ctl: ctl!, cards, judgeLog, start, settled, exec, live, openFile, calls, offline, loopDir: (id: string) => path.join(production, "refine", id) };
}

const code = (lines: string[]): { name: string; args: { code: string } } => ({ name: "Blender__execute_blender_code", args: { code: [...lines, "import bpy"].join("\n") } });
/** One revision: the spout made `w` wide (its tip goes with it), then a word. */
const longer = (w: number): Reply[] => [{ calls: [code([`# SIZE spout ${w} 0.04 0.04`, `# MOVE spout ${0.15 + w / 2} 0 0.12`])] }, { text: "Longer spout." }];
const spoutWidth = async (h: Awaited<ReturnType<typeof harness>>): Promise<number> => (await h.live()).objects.find((x) => x.name === "spout")!.size[0]!;
const objectsIn = (file: string): Objects => JSON.parse(fs.readFileSync(file, "utf8")).objects;

describe("Blender's answers, read by code", () => {
  it("tells a lost link from an error of the script", () => {
    expect(linkLost("Error executing code: Could not connect to Blender at localhost:9876.")).toBe(true);
    expect(linkLost("Error executing code: Communication error with Blender: Connection closed before receiving any data")).toBe(true);
    expect(linkLost("ERROR: Connection to Blender lost: [Errno 32] Broken pipe")).toBe(true);
    expect(linkLost('Error executing code: Communication error with Blender: {"exception_type": "NameError", "traceback": "Traceback (most recent call last):\\n"}')).toBe(false);
    expect(linkLost("Code executed successfully: done")).toBe(false);
  });

  it("makes units of the top-level objects, and leaves out a dependency that would close a circle", () => {
    const unit = (id: string, dependsOn: Record<string, string>) => ({ id, dependsOn }) as BlenderCheckReport["units"][number];
    const units = blenderUnits({ units: [unit("a", { b: "modifier" }), unit("b", { a: "constraint" }), unit("c", { a: "constraint", ghost: "modifier" })] } as BlenderCheckReport);
    expect(units.map((u) => [u.id, u.dependsOn, u.why ?? null])).toEqual([
      ["a", ["b"], { b: "modifier" }],
      ["b", [], null],
      ["c", ["a"], { a: "constraint" }],
    ]);
  });
});

describe("a Blender refinement loop", () => {
  it("runs exactly the passes allowed on a working copy; the user's .blend is never written, and c0 and the best stay restorable (acceptance 2, 15)", async () => {
    const h = await harness({ ask: () => true });
    replies = [...longer(0.13), ...longer(0.16), ...longer(0.19)];
    const loop = await h.start({ maxPasses: 3 });
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("max-passes");
    expect(done.candidates.map((c) => `${c.id} ${c.verdict}`)).toEqual(["c0 original", "c1 promoted", "c2 promoted", "c3 promoted"]);
    expect(done.candidates.slice(1).map((c) => c.changedUnits)).toEqual([["spout"], ["spout"], ["spout"]]);
    expect(replies).toEqual([]);
    const dir = h.loopDir(loop.id);
    for (const f of ["c0.blend", "c1.blend", "c2.blend", "c3.blend", "working.blend", "blender.json"]) expect(fs.existsSync(path.join(dir, f))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "blender.json"), "utf8"))).toMatchObject({ original: h.userFile, scene: "Scene", dirty: false });
    // Blender works on the loop's copy, which holds the best; the user's own file is as it was.
    expect(await h.openFile()).toBe(path.join(dir, "working.blend"));
    expect(await spoutWidth(h)).toBe(0.19);
    expect(fs.readFileSync(h.userFile, "utf8")).toBe(h.userBlend);
    // The starting point, restored.
    await h.ctl.restore(loop.id, "c0");
    expect(await spoutWidth(h)).toBe(0.1);
    expect(objectsIn(path.join(dir, "working.blend"))).toEqual(objectsIn(path.join(dir, "c0.blend")));
    expect(fs.readFileSync(h.userFile, "utf8")).toBe(h.userBlend);
    // The best, saved beside the user's file under a new name: still not the user's file.
    const saved = await h.ctl.accept(loop.id, "c3", "new");
    expect(saved.accepted!.target).toBe(path.join(path.dirname(h.userFile), "kettle-refined.blend"));
    expect(objectsIn(saved.accepted!.target)).toEqual(objectsIn(path.join(dir, "c3.blend")));
    expect(fs.readFileSync(h.userFile, "utf8")).toBe(h.userBlend);
    // Only "replace", behind its card, writes the user's file.
    const replaced = await h.ctl.accept(loop.id, "c3", "replace");
    expect(h.cards.map((c) => c.title)).toEqual([`Replace your Blender file ${h.userFile}?`]);
    expect(replaced.accepted).toMatchObject({ how: "replace", target: h.userFile });
    expect(objectsIn(h.userFile)).toEqual(objectsIn(path.join(dir, "c3.blend")));
    expect(await h.openFile()).toBe(h.userFile);
  }, 60_000);

  it("puts the best back after a worse pass (acceptance 9)", async () => {
    const h = await harness();
    replies = longer(0.05);
    const loop = await h.start({ maxPasses: 3 });
    const done = await h.settled(loop.id);
    expect(done.candidates[1]!.verdict).toBe("worse");
    expect(done.stopReason).toBe("worse");
    expect(done.currentId).toBe("c0");
    expect(await spoutWidth(h)).toBe(0.1);
    expect(objectsIn(path.join(h.loopDir(loop.id), "working.blend"))).toEqual(objectsIn(path.join(h.loopDir(loop.id), "c0.blend")));
  }, 60_000);

  it("asks before Python that deletes objects or saves over a file, and runs neither when declined (acceptance 11)", async () => {
    const h = await harness({ ask: () => false });
    replies = [
      { calls: [code(["# DELETE lid", "bpy.data.objects.remove(bpy.data.objects['lid'])"])] },
      { calls: [code([`bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(h.userFile)})`])] },
      { text: "Both were declined, so I changed nothing." },
    ];
    const loop = await h.start({ maxPasses: 2 });
    const done = await h.settled(loop.id);
    expect(h.cards.map((c) => c.why)).toEqual(["The code deletes objects or data.", "The code saves a file or the preferences."]);
    // Neither reached Blender (the loop's own scripts save copies with save_as_mainfile(filepath=PATH, copy=True)).
    const ran = h.calls().filter((c) => c.name === "execute_blender_code").map((c) => String(c.args.code));
    expect(ran.some((c) => c.includes("DELETE lid") || c.includes(`save_as_mainfile(filepath=${JSON.stringify(h.userFile)})`))).toBe(false);
    expect(ran.filter((c) => c.includes("save_as_mainfile(filepath=")).every((c) => c.startsWith("# cascade: save-copy "))).toBe(true);
    expect((await h.live()).objects.map((x) => x.name)).toContain("lid");
    expect(fs.readFileSync(h.userFile, "utf8")).toBe(h.userBlend);
    expect(done.candidates[1]!.verdict).toBe("unchanged");
    expect(done.trajectory.filter((t) => t.step === "approval").map((t) => t.ok)).toEqual([false, false]);
  }, 60_000);

  it("Stop during a slow Blender call keeps the best and puts the working copy back; Chat's Blender tools wait meanwhile (acceptance 12)", async () => {
    const h = await harness();
    const chat = splitMcpTools(h.mgr.getTools(), [], ["Blender"]).tools["Blender__execute_blender_code"]!;
    expect(chat.refuse?.({ code: "print(1)" }, h.root) ?? null).toBeNull();
    replies = [{ calls: [code(["# SLOW 1500", "# MOVE spout 0.5 0 0.12"])] }, { text: "Moved it." }];
    const loop = await h.start({ maxPasses: 3 });
    for (let i = 0; i < 1000 && !h.calls().some((c) => String(c.args.code ?? "").includes("SLOW")); i++) await new Promise((r) => setTimeout(r, 10));
    // While the loop holds Blender, Chat's (and Mograph's) Blender tools are refused, in words.
    expect(blenderHold()).toMatch(/refinement loop/);
    expect(chat.refuse?.({ code: "print(1)" }, h.root)).toMatch(/refinement loop is working in Blender/);
    const t0 = Date.now();
    const stopped = await h.ctl.stop(loop.id);
    expect(stopped!.stopReason).toBe("cancelled");
    expect(stopped!.bestId).toBe("c0");
    expect(stopped!.candidates[1]!.verdict).toBe("failed");
    // The slow call finished in Blender before the working copy was put back: the spout is where c0 has it.
    const done = await h.settled(loop.id);
    expect(done.currentId).toBe("c0");
    expect((await h.live()).objects.find((x) => x.name === "spout")!.loc).toEqual([0.2, 0, 0.12]);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(blenderHold()).toBeNull();
    expect(chat.refuse?.({ code: "print(1)" }, h.root) ?? null).toBeNull();
  }, 60_000);

  it("captures one fixed picture from four sides each pass, and checks the saved copy, the objects and the scene (acceptance 14)", async () => {
    const objects: Objects = { ...KETTLE, lid: { ...KETTLE.lid!, constraint: "ghost" }, spout: { ...KETTLE.spout!, nonManifold: 2 } };
    const h = await harness({ objects });
    replies = longer(0.13);
    const loop = await h.start({ maxPasses: 1 });
    const done = await h.settled(loop.id);
    const dir = h.loopDir(loop.id);
    for (const c of done.candidates) {
      expect(c.evidence!.pictures).toEqual([{ file: `${c.id}/views.png`, label: "front, right, top and three-quarter" }]);
      expect(pngText(fs.readFileSync(path.join(dir, c.id, "views.png")))).toMatchObject({ mode: "angles", views: [...BLENDER_VIEWS], shading: "material", max_size: 768 });
      expect(Object.keys(c.evidence!.fingerprints).sort()).toEqual(["Camera", "body", "lid", "spout"]);
    }
    expect(done.units.map((u) => [u.id, u.dependsOn])).toEqual([
      ["Camera", []],
      ["body", []],
      ["lid", []],
      ["spout", []],
    ]);
    const checks = done.candidates[0]!.evaluation!.checks;
    expect(checks.find((c) => c.id === "blender-reopens")).toMatchObject({ pass: true, level: "hard", evidence: "All 5 objects are in it." });
    expect(checks.find((c) => c.id === "blender-missing-images")!.pass).toBe(true);
    expect(checks.find((c) => c.id === "blender-constraints" && c.unitId === "lid")).toMatchObject({ pass: false, level: "hard" });
    expect(checks.find((c) => c.id === "blender-non-manifold" && c.unitId === "spout")).toMatchObject({ pass: false, level: "soft" });
    expect(checks.filter((c) => c.unitId === "Camera").map((c) => c.id)).toEqual(["blender-constraints"]);
    expect(checks.find((c) => c.id === "blender-units")!.pass).toBe(true);
    expect(checks.find((c) => c.id === "blender-triangles")!.evidence).toBe("48 triangles after modifiers.");
    // A constraint that names an object of another unit makes a dependency.
    const linked = await harness();
    replies = [{ text: "Nothing to do." }];
    const l2 = await linked.start({ maxPasses: 1 });
    const d2 = await linked.settled(l2.id);
    expect(d2.units.find((u) => u.id === "lid")).toMatchObject({ dependsOn: ["body"], why: { body: "constraint" } });
  }, 60_000);

  it("stops when the scene was changed by hand between passes", async () => {
    const h = await harness();
    const loop = await h.start({ maxPasses: 3, approval: "each" });
    const waiting = await h.settled(loop.id);
    expect(waiting.status).toBe("waiting");
    // The user moves the body in Blender (the loop is waiting, so Blender is not held).
    expect(await h.exec("# MOVE body 0 0 0.3\nimport bpy")).toMatch(/^Code executed successfully/);
    await h.ctl.approvePass(loop.id);
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("outside-change");
    expect(done.stopText).toMatch(/body changed/);
    expect(done.usage.passes).toBe(0);
  }, 60_000);

  it("a script's own error without a traceback goes back to the reviser while Blender still answers", async () => {
    const h = await harness();
    replies = [{ calls: [code(["RAISE_PLAIN"])] }, { calls: [code(["RAISE_PLAIN"])] }, ...longer(0.13)];
    const loop = await h.start({ maxPasses: 1 });
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("max-passes");
    const tools = done.trajectory.filter((t) => t.step === "tool");
    expect(tools.slice(0, 2).map((t) => [t.ok, t.failure ?? null])).toEqual([
      [false, null],
      [false, null],
    ]);
    expect(done.trajectory.some((t) => t.failure === "link")).toBe(false);
    // An unclean pass: promoted only because it is one unit (a wide one would wait for you).
    expect(done.candidates[1]!.verdict).toBe("promoted");
  }, 60_000);

  it("counts the loop's own Blender calls toward the tool-call cap", async () => {
    const h = await harness();
    replies = longer(0.13);
    const loop = await h.start({ maxPasses: 1 });
    const done = await h.settled(loop.id);
    const reviser = done.trajectory.filter((t) => t.step === "tool").length;
    expect(reviser).toBe(1);
    // Saving c0, loading the working copy (once, however long it takes), checks, looks, checkpoints: all counted.
    expect(done.usage.toolCalls).toBeGreaterThan(reviser + 5);
  }, 60_000);

  it("does not save over the user's .blend when it changed after the loop began", async () => {
    const h = await harness({ ask: () => true });
    replies = longer(0.13);
    const loop = await h.start({ maxPasses: 1 });
    await h.settled(loop.id);
    // The user saves their own file again (another tool, another loop's Accept).
    const later = JSON.stringify({ ...JSON.parse(h.userBlend), note: "saved later" });
    fs.writeFileSync(h.userFile, later);
    await expect(h.ctl.accept(loop.id, "c1", "replace")).rejects.toThrow(/changed after this loop began/);
    expect(fs.readFileSync(h.userFile, "utf8")).toBe(later);
    // Save as new still works.
    const saved = await h.ctl.accept(loop.id, "c1", "new");
    expect(saved.status).toBe("accepted");
  }, 60_000);

  it("counts a lost link as a failure: two in a row stop the loop", async () => {
    const h = await harness();
    replies = [{ calls: [code(["EXIT"])] }, { calls: [code(["# MOVE spout 0.3 0 0.12"])] }, { text: "Gone." }];
    const loop = await h.start({ maxPasses: 3 });
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("repeated-failure");
    expect(done.trajectory.filter((t) => t.step === "tool" && t.failure === "link")).toHaveLength(2);
  }, 60_000);

  it("refuses to start when Blender is not reachable, or when Blender MCP runs in safe mode", async () => {
    const off = await harness();
    fs.writeFileSync(off.offline, "");
    await expect(off.start()).rejects.toThrow(/Blender is not reachable/);
    expect(off.session.isBusy()).toBe(false);
    expect(blenderHold()).toBeNull();
    const safe = await harness({ safeMode: true });
    await expect(safe.start()).rejects.toThrow(SAFE_MODE);
    expect(blenderHold()).toBeNull();
  }, 60_000);

  it("an untitled scene works too, and its Accept saves a new file in the production's 3D folder", async () => {
    const h = await harness({ untitled: true, ask: () => true });
    replies = longer(0.13);
    const loop = await h.start({ maxPasses: 1 });
    const done = await h.settled(loop.id);
    expect(done.bestId).toBe("c1");
    const accepted = await h.ctl.accept(loop.id, "c1", "replace");
    expect(accepted.accepted!.target).toBe(path.join(h.root, "suite", "work", "scene-refined.blend"));
    expect(objectsIn(accepted.accepted!.target)).toEqual(objectsIn(path.join(h.loopDir(loop.id), "c1.blend")));
  }, 60_000);
});
