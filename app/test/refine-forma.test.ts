/**
 * The refinement loop's Forma backend (src/main/refine/backends/forma.ts) end to end: the real McpManager connected to
 * the Forma stand-in in its parts mode (test/fixtures/forma-standin.mjs: a scene of named boxes, real .glb files, Forma's
 * answers), the real 3D Suite session holding the suite (session.ts refineHold, refineRun with the real core Agent), the
 * real controller, a local server playing the reviser's model, and a fake judge that reads the scene from the pictures.
 * Covers acceptance checks 1, 4, 5, 9 and 14, the suite's hold and Stop, and the agent's setup tool.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-refine-forma-${process.pid}-${Date.now()}` };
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
import { BUSY, createModel3dSession } from "../src/main/model3d/session.js";
import { glbStats } from "../src/main/model3d/glb-stats.js";
import { scriptGlbSha, scriptText } from "../src/main/model3d/script.js";
import { glbAgainstScript } from "../src/main/model3d/texturing.js";
import { createRefineController, type RefineCard } from "../src/main/refine/controller.js";
import { decodeLoop, type RefineStore } from "../src/main/refine/store.js";
import { FORMA_VIEWS, createFormaRefineBackend, formaPartLines, lintFindings, partUnits } from "../src/main/refine/backends/forma.js";
import { parseTargetSize, parseTolerance } from "../src/main/refine/backends/model3d-common.js";
import type { Model3dEvent } from "../src/shared/model3d.js";
import type { LearnedConstraint, RefineLoop, RefineSetupPrefill } from "../src/shared/refine/types.js";
import { P, galleryOf, storeAt } from "./model3d-test-gallery.js";
// @ts-expect-error a plain .mjs fixture
import { glbOfBoxes } from "./fixtures/standin-3d.mjs";

type Box = { w: number; d: number; h: number; x: number; y: number; z: number; open?: boolean; color?: number[] };
type Parts = Record<string, Box>;

// ---- the reviser's model, on the OpenAI-compatible wire ------------------------------------------------------------

type Reply = { text?: string; calls?: Array<{ name: string; args: unknown }>; delayMs?: number };
const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = [];
let replies: Reply[] = [];
let server: http.Server;
let baseUrl = "";
let mcp: McpManager;
const callLog = path.join(dataDir, "forma-calls.jsonl");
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
    if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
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
  const configPath = path.join(dataDir, "mcp.json");
  const standin = path.resolve(__dirname, "fixtures/forma-standin.mjs");
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [standin], env: { FORMA_STANDIN_PARTS: "1", CALL_LOG: callLog, STANDIN_CWD: path.join(dataDir, "server-cwd") } } } }));
  mcp = new McpManager(configPath);
  const statuses = await mcp.reload();
  expect(statuses.map((s) => `${s.name} ${s.status} ${s.toolCount}`)).toEqual(["forma connected 4"]);
}, 60_000);

afterAll(async () => {
  await mcp?.shutdown();
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  requests.length = 0;
  replies = [];
  fs.rmSync(callLog, { force: true });
});

const calls = (): Array<{ name: string; args: Record<string, unknown> }> => (fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const run = async (tool: string, args: Record<string, unknown>): Promise<string> => {
  const out = await mcp.getTools()[`forma__${tool}`]!.run(args, dataDir);
  return typeof out === "string" ? out : out.text;
};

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

// ---- the loop's world ------------------------------------------------------------------------------------------------

/** The kettle: a body, a lid on it and a spout on its side (Forma: Z up, metres, boxes centred where they say). */
const KETTLE = ["part body box 0.30 0.30 0.20 at 0 0 0.10", "part lid box 0.20 0.20 0.02 at 0 0 0.21", "part spout box 0.10 0.04 0.04 at 0.20 0 0.12"].join("\n");
const BRIEF = "- a kettle with a long spout\n- a thick lid";

function memStore(): RefineStore {
  const docs = new Map<string, string>();
  let constraints: LearnedConstraint[] = [];
  let n = 0;
  const read = (s: string): RefineLoop => decodeLoop(JSON.parse(s) as RefineLoop);
  return {
    list: (p) => [...docs.values()].map(read).filter((l) => !p || l.productionId === p),
    load: (id) => (docs.has(id) ? read(docs.get(id)!) : null),
    save: (l) => void docs.set(l.id, JSON.stringify(l)),
    newId: () => `F${++n}`,
    constraints: () => JSON.parse(JSON.stringify(constraints)) as LearnedConstraint[],
    saveConstraints: (list) => void (constraints = JSON.parse(JSON.stringify(list)) as LearnedConstraint[]),
  };
}

interface Judge {
  /** Category scores for a scene the judge sees. Default: everything 5 + 20 x the spout's width (0.10 -> 7). */
  score?: (p: Parts) => Record<string, number>;
  /** Defects in a scene. Default: the spout is too short while it is under 0.30 wide. */
  defects?: (p: Parts) => unknown[];
}
const spoutScore = (p: Parts): Record<string, number> => {
  const s = Math.min(10, 5 + (p.spout?.w ?? 0) * 20);
  return { brief: s, form: s, construction: s, finish: s };
};
const spoutShort = (p: Parts): unknown[] => ((p.spout?.w ?? 0) < 0.3 ? [{ unit: "spout", category: "brief", severity: "major", cites: ["R1"], evidence: "the spout is short", instruction: "make the spout longer" }] : []);

function fakeJudge(j: Judge, log: { calls: number; seen: Parts[]; goals: string[][] }) {
  return async (_model: string, messages: ChatMessage[]) => {
    log.calls++;
    const parts = (messages.find((m) => m.role === "user")?.content ?? []) as ContentPart[];
    const sets: Record<string, Parts> = {};
    // The goal's pictures come first, under their own heading (2026-12-08): kept apart from the sets.
    const goal: string[] = [];
    let current = "A";
    for (const p of parts) {
      if (p.type === "text" && p.text === "Goal (not scored):") current = "goal";
      if (p.type === "text" && /^Set [AB]:$/.test(p.text)) current = p.text[4]!;
      if (p.type === "image_url" && current === "goal") goal.push(p.image_url.url);
      else if (p.type === "image_url") sets[current] = (pngText(Buffer.from(p.image_url.url.split(",")[1]!, "base64"))!.parts as Parts) ?? {};
    }
    log.goals.push(goal);
    const letter = /Defects are about set ([AB])/.exec(String(messages[0]!.content))?.[1] ?? "A";
    log.seen.push(sets[letter]!);
    const defects = (j.defects ?? spoutShort)(sets[letter]!);
    const scores = Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, (j.score ?? spoutScore)(s)]));
    return { text: JSON.stringify({ scores, defects, ambiguities: [] }), usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  };
}

let roots = 0;
async function harness(o: { judge?: Judge; ask?: (c: RefineCard) => boolean; openSetup?: (s: RefineSetupPrefill) => void; vision?: boolean } = {}) {
  const root = path.join(dataDir, `t${++roots}`);
  const store = storeAt(root);
  const work = path.join(root, "work");
  const production = path.join(root, "production");
  fs.mkdirSync(work, { recursive: true });
  // The gallery model, as 3D Suite leaves it: its .glb, its picture and its script; the scene emptied afterwards.
  await run("tx", { action: "reset" });
  await run("eval", { code: KETTLE });
  await run("export", { path: path.join(work, "kettle.glb"), scene: true });
  await run("export", { path: path.join(work, "kettle.png"), scene: true, view: "iso" });
  fs.writeFileSync(path.join(work, "kettle.forma"), scriptText({ stem: "kettle", files: ["kettle.glb", "kettle.png"], blocks: [KETTLE], unsure: false, partial: false, at: new Date("2026-12-07T10:00:00Z") }));
  await run("tx", { action: "reset" });
  fs.rmSync(callLog, { force: true });

  const events: Model3dEvent[] = [];
  const session = createModel3dSession({
    gallery: galleryOf(store),
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 20 }),
    modelHasVision: () => o.vision ?? false,
    modelRates: () => null,
    requestApproval: async () => "allow",
    // As register.ts gives them: the suite's own processes, not through Chat's split.
    mcpTools: () => ({ tools: mcp.getTools(), lazy: {} }),
    resetScenes: async () => {
      await run("tx", { action: "reset" });
      return ["forma"];
    },
    skill: () => "FORMA SKILL",
    emit: (e) => events.push(e),
    ...(o.openSetup ? { openRefineSetup: o.openSetup } : {}),
    missingKeyMessage: () => "No key.",
    friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
  });
  const judgeLog = { calls: 0, seen: [] as Parts[], goals: [] as string[][] };
  const cards: RefineCard[] = [];
  let ctl: ReturnType<typeof createRefineController> | null = null;
  const backend = createFormaRefineBackend({ suite: session, builderModel: () => "openai/gpt-test", stopLoop: (id) => void ctl?.stop(id) });
  ctl = createRefineController({
    store: memStore(),
    backends: { forma: backend },
    complete: fakeJudge(o.judge ?? {}, judgeLog),
    rates: () => ({ input: 3, output: 15 }),
    productionDir: () => production,
    ask: async (c) => {
      cards.push(c);
      return o.ask?.(c) ?? false;
    },
    track: () => ({ end: () => {} }),
    emit: () => {},
  });
  const start = (limits: Record<string, unknown> = {}, detail?: Record<string, string>) =>
    ctl!.start({ productionId: P, backend: "forma", subject: { id: "kettle", label: "kettle", ...(detail ? { detail } : {}) }, brief: BRIEF, limits: { targetScore: 9.5, ...limits } });
  const settled = async (id: string): Promise<RefineLoop> => {
    for (let i = 0; i < 2000; i++) {
      if (!ctl!.running(id) && !session.isBusy()) return ctl!.get(id)!;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the loop did not settle");
  };
  return { root, work, production, session, events, ctl: ctl!, judgeLog, cards, start, settled, loopDir: (id: string) => path.join(production, "refine", id) };
}

/** One revision as the model makes it: an eval, then a word. */
const revision = (code: string, said = "Done."): Reply[] => [{ calls: [{ name: "forma__eval", args: { code } }] }, { text: said }];
const spoutOf = (w: number): string => `size spout ${w} 0.04 0.04\nmove spout ${0.15 + w / 2} 0 0.12`;

describe("Forma's answers, read by code", () => {
  it("reads each part's WT and NM, and lint findings by part", () => {
    const listed = formaPartLines("OK [3ms] parts=2\n- body: V=8 F=12 WT=ok NM=0 B=0 g=0 vol=0.018 bbox=[-0.15,-0.15,0]..[0.15,0.15,0.2] size=[0.3,0.3,0.2]\n- lid: V=8 F=10 WT=open NM=2 B=0");
    expect([...listed.entries()]).toEqual([
      ["body", { wt: "ok", nm: 0 }],
      ["lid", { wt: "open", nm: 2 }],
    ]);
    expect(lintFindings("OK lint: 0 findings", ["body"])).toEqual([]);
    expect(lintFindings("2 finding(s)\nWARN NEAR_GAP lid: 1 mm gap to body\nINFO CONTACT spout-tip touches spout", ["body", "lid", "spout", "spout-tip"])).toEqual([
      { level: "WARN", code: "NEAR_GAP", part: "lid", text: "WARN NEAR_GAP lid: 1 mm gap to body" },
      { level: "INFO", code: "CONTACT", part: "spout-tip", text: "INFO CONTACT spout-tip touches spout" },
    ]);
  });

  it("measures a .glb by code: parts, triangles, open edges, sizes and stable fingerprints", () => {
    const box = (p: Partial<Box> = {}): Box => ({ w: 0.3, d: 0.2, h: 0.1, x: 0, y: 0, z: 0.05, ...p });
    const a = glbStats(glbOfBoxes([["body", box()], ["lid", box({ z: 0.15, open: true })]]));
    expect(a.parts.map((p) => [p.name, p.triangles, p.degenerate, p.boundaryEdges, p.nonManifoldEdges])).toEqual([
      ["body", 12, 0, 0, 0],
      ["lid", 10, 0, 4, 0],
    ]);
    // Forma's W x D x H is glTF's x, z, y.
    const b = a.parts[0]!.bounds!;
    expect([b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]].map((v) => Math.round(v * 1000) / 1000)).toEqual([0.3, 0.1, 0.2]);
    // The same parts in another order hash the same; moving one changes its print only.
    const swapped = glbStats(glbOfBoxes([["lid", box({ z: 0.15, open: true })], ["body", box()]]));
    expect(swapped.fingerprint).toBe(a.fingerprint);
    const moved = glbStats(glbOfBoxes([["body", box()], ["lid", box({ z: 0.16, open: true })]]));
    expect(moved.parts[0]!.fingerprint).toBe(a.parts[0]!.fingerprint);
    expect(moved.parts[1]!.fingerprint).not.toBe(a.parts[1]!.fingerprint);
    // Touching parts: the smaller depends on the larger.
    expect(partUnits(a).map((u) => [u.id, u.dependsOn, u.why ?? null])).toEqual([
      ["body", [], null],
      ["lid", ["body"], { body: "contact" }],
    ]);
  });

  it("reads a target size and its tolerance", () => {
    expect(parseTargetSize("0.45 x 0.40 x 0.50 m")).toEqual([0.45, 0.4, 0.5]);
    expect(parseTargetSize("45 × 40 × 50 cm")!.map((v) => Math.round(v * 1000) / 1000)).toEqual([0.45, 0.4, 0.5]);
    expect(parseTargetSize("big")).toBeNull();
    expect([parseTolerance("5%"), parseTolerance("2"), parseTolerance("0.1"), parseTolerance(undefined)]).toEqual([0.05, 0.02, 0.1, 0.05]);
  });
});

describe("a Forma refinement loop", () => {
  it("runs exactly the passes allowed on a copy, and the gallery model is untouched (acceptance 1)", async () => {
    const h = await harness();
    const before = fs.readFileSync(path.join(h.work, "kettle.glb"));
    replies = [...revision(spoutOf(0.13), "Longer spout."), ...revision(spoutOf(0.16), "Longer again."), ...revision(spoutOf(0.19), "And again.")];
    const loop = await h.start({ maxPasses: 3 });
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("max-passes");
    expect(done.usage.passes).toBe(3);
    expect(done.candidates.map((c) => `${c.id} ${c.verdict}`)).toEqual(["c0 original", "c1 promoted", "c2 promoted", "c3 promoted"]);
    expect(done.bestId).toBe("c3");
    // Only the spout was corrected, each time, and only the spout changed.
    expect(done.candidates.slice(1).map((c) => [c.corrected, c.changedUnits])).toEqual([
      [["spout"], ["spout"]],
      [["spout"], ["spout"]],
      [["spout"], ["spout"]],
    ]);
    expect(replies).toEqual([]);
    expect(requests).toHaveLength(6);
    // Each pass's model calls were metered once each.
    expect(done.usage.tokens).toBeGreaterThanOrEqual(6 * (usage.prompt_tokens + usage.completion_tokens));
    // The gallery's .glb was never written; each candidate has its own files.
    expect(fs.readFileSync(path.join(h.work, "kettle.glb")).equals(before)).toBe(true);
    for (const id of ["c0", "c1", "c2", "c3"]) for (const f of ["kettle.glb", "kettle.forma", "kettle.png"]) expect(fs.existsSync(path.join(h.loopDir(loop.id), id, f))).toBe(true);
    // The reviser's exports never reached the gallery: Forma wrote only into the loop's folder and the gallery's.
    for (const c of calls().filter((c) => c.name === "export")) expect(path.resolve(String(c.args.path)).startsWith(path.resolve(h.loopDir(loop.id)))).toBe(true);
    // The suite is free again, its bar gone, and the scene emptied for the chat.
    expect(h.session.isBusy()).toBe(false);
    expect(h.events.filter((e) => e.type === "external").at(-1)).toEqual({ type: "external", external: null });
    expect(h.events.some((e) => e.type === "external" && e.external?.from === "Refinement loop · kettle")).toBe(true);
    expect(calls().at(-1)).toMatchObject({ name: "tx", args: { action: "reset" } });
  }, 60_000);

  it("never promotes a candidate that fails a hard check, however well the judge would score it (acceptance 4)", async () => {
    // The judge loves an open spout; the watertight check does not.
    const h = await harness({ judge: { score: (p) => (p.spout?.open ? { brief: 10, form: 10, construction: 10, finish: 10 } : spoutScore(p)) } });
    replies = revision("part spout box 0.20 0.04 0.04 at 0.25 0 0.12 open", "Opened it up.");
    const loop = await h.start({ maxPasses: 1 });
    const done = await h.settled(loop.id);
    const c1 = done.candidates[1]!;
    expect(c1.verdict).toBe("blocked");
    expect(c1.evaluation!.gatePassed).toBe(false);
    expect(c1.evaluation!.checks.find((c) => c.id === "watertight" && c.unitId === "spout")).toMatchObject({ pass: false, level: "hard", actual: "WT=open NM=0" });
    expect(c1.reason).toMatch(/hard check failed/i);
    // Judged once: the starting point. The blocked candidate was never shown to the judge.
    expect(h.judgeLog.calls).toBe(1);
    expect(done.bestId).toBe("c0");
    expect(done.currentId).toBe("c0");
  }, 60_000);

  it("corrects only the failed part, and blocks a pass that changes an approved one (acceptance 5)", async () => {
    const thinLid = (p: Parts): unknown[] => ((p.lid?.h ?? 0) < 0.04 ? [{ unit: "lid", category: "brief", severity: "major", cites: ["R2"], evidence: "the lid is thin", instruction: "make the lid thicker" }] : []);
    const lidScore = (p: Parts): Record<string, number> => {
      const s = (p.lid?.h ?? 0) >= 0.04 ? 9 : 7;
      return { brief: s, form: s, construction: s, finish: s };
    };
    const h = await harness({ judge: { defects: thinLid, score: lidScore } });
    replies = [
      // Pass 1 thickens the lid but also grows the body, which had passed.
      ...revision("size lid 0.20 0.20 0.04\nmove lid 0 0 0.22\nsize body 0.32 0.30 0.20", "Thicker lid, bigger body."),
      // Pass 2 thickens the lid only.
      ...revision("size lid 0.20 0.20 0.04\nmove lid 0 0 0.22", "Thicker lid."),
    ];
    const loop = await h.start({ maxPasses: 2 });
    const done = await h.settled(loop.id);
    const asked = requests.filter((r) => r.messages.length === 2).map((r) => String(r.messages[1]!.content));
    expect(asked).toHaveLength(2);
    for (const m of asked) {
      expect(m).toMatch(/lid/);
      expect(m).toMatch(/body/);
    }
    const [, c1, c2] = done.candidates;
    expect(c1!.corrected).toEqual(["lid"]);
    expect(c1!.verdict).toBe("blocked");
    expect(c1!.evaluation!.checks.find((c) => c.id === "approved-unchanged" && c.unitId === "body")).toMatchObject({ pass: false, level: "hard" });
    expect(c2!.corrected).toEqual(["lid"]);
    expect(c2!.changedUnits).toEqual(["lid"]);
    expect(c2!.verdict).toBe("promoted");
    expect(done.bestId).toBe("c2");
  }, 60_000);

  it("puts the best back after a worse pass, and stops (acceptance 9)", async () => {
    const h = await harness();
    replies = revision(spoutOf(0.05), "Shorter spout.");
    const loop = await h.start({ maxPasses: 3 });
    const done = await h.settled(loop.id);
    expect(done.candidates[1]!.verdict).toBe("worse");
    expect(done.stopReason).toBe("worse");
    expect(done.bestId).toBe("c0");
    expect(done.currentId).toBe("c0");
    // The scene was rebuilt from the best's own script before the suite was let go.
    const evals = calls().filter((c) => c.name === "eval");
    expect(String(evals.at(-1)!.args.code)).toBe(fs.readFileSync(path.join(h.loopDir(loop.id), "c0", "kettle.forma"), "utf8"));
    expect(done.trajectory.some((t) => t.step === "restore" && t.ok && /c0/.test(t.detail))).toBe(true);
  }, 60_000);

  it("captures four fixed views each pass and checks the geometry and the export (acceptance 14)", async () => {
    const h = await harness();
    // The spout ends 1 mm short of the body: lint's NEAR_GAP, a soft failure of the spout.
    replies = revision("size spout 0.13 0.04 0.04\nmove spout 0.216 0 0.12", "Longer spout.");
    const loop = await h.start({ maxPasses: 1 }, { size: "0.40 x 0.30 x 0.22 m", tolerance: "5%" });
    const done = await h.settled(loop.id);
    const dir = h.loopDir(loop.id);
    for (const c of done.candidates) {
      expect(c.evidence!.pictures.map((p) => p.label)).toEqual(FORMA_VIEWS.map((v) => v.label));
      const shown = c.evidence!.pictures.map((p) => pngText(fs.readFileSync(path.join(dir, p.file)))!);
      expect(shown.map((s) => [s.view, s.size])).toEqual(FORMA_VIEWS.map((v) => [v.view, 768]));
      expect(Object.keys(c.evidence!.fingerprints).sort()).toEqual(["body", "lid", "spout"]);
    }
    const c0 = done.candidates[0]!.evaluation!.checks;
    const ids = [...new Set(c0.map((c) => c.id))];
    expect(ids).toEqual(expect.arrayContaining(["glb-parses", "watertight", "degenerate", "lint", "triangle-budget", "target-size", "textures", "replay", "mograph-import"]));
    expect(c0.filter((c) => !c.pass)).toEqual([]);
    expect(c0.find((c) => c.id === "replay")!.evidence).toBe("The replay wrote the same .glb.");
    expect(c0.find((c) => c.id === "triangle-budget")!.actual).toBe("36");
    const c1 = done.candidates[1]!.evaluation!.checks;
    expect(c1.find((c) => c.id === "lint" && c.unitId === "spout")).toMatchObject({ pass: false, level: "soft" });
    expect(c1.find((c) => c.id === "lint" && c.unitId === "spout")!.evidence).toMatch(/NEAR_GAP/);
    // Wider than the target allows (0.431 m against 0.40 m, 5%): the target size fails, hard.
    expect(c1.find((c) => c.id === "target-size")).toMatchObject({ pass: false, level: "hard" });
    expect(done.candidates[1]!.verdict).toBe("blocked");
    // The units came from the .glb: the lid and the spout sit on the body.
    expect(done.units.map((u) => [u.id, u.dependsOn])).toEqual([
      ["body", []],
      ["lid", ["body"]],
      ["spout", ["body"]],
    ]);
  }, 60_000);

  it("holds 3D Suite while it runs: the chat and a second loop are refused, and the suite's Stop stops it", async () => {
    const h = await harness();
    // The model takes its time over the first pass.
    replies = [{ delayMs: 1500, calls: [{ name: "forma__eval", args: { code: spoutOf(0.13) } }] }, { text: "Done." }];
    const loop = await h.start({ maxPasses: 3 });
    for (let i = 0; i < 500 && requests.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    await expect(h.session.send(P, "make a chair")).rejects.toThrow(BUSY);
    await expect(h.start({ maxPasses: 1 })).rejects.toThrow(/already open/);
    h.session.stop();
    const done = await h.settled(loop.id);
    expect(done.stopReason).toBe("cancelled");
    expect(done.bestId).toBe("c0");
    expect(h.session.isBusy()).toBe(false);
  }, 60_000);

  it("accepts a candidate beside the gallery model under a new name, or over it", async () => {
    const h = await harness({ ask: () => true });
    replies = revision(spoutOf(0.13), "Longer spout.");
    const loop = await h.start({ maxPasses: 1 });
    await h.settled(loop.id);
    const kept = await h.ctl.accept(loop.id, "c1", "new");
    expect(kept.accepted).toMatchObject({ candidateId: "c1", how: "new", target: "kettle-refined" });
    expect(fs.readFileSync(path.join(h.work, "kettle-refined.glb")).equals(fs.readFileSync(path.join(h.loopDir(loop.id), "c1", "kettle.glb")))).toBe(true);
    expect(fs.readFileSync(path.join(h.work, "kettle-refined.forma"), "utf8")).toMatch(/^#: kettle-refined: /);
    expect(h.session.models(P).find((m) => m.stem === "kettle-refined")?.made?.by).toBe("forma");
    // Over it: the gallery model is as it was when the loop began, so its card is the only question.
    const over = await h.ctl.accept(loop.id, "c1", "replace");
    expect(over.accepted).toMatchObject({ candidateId: "c1", how: "replace", target: "kettle" });
    expect(fs.readFileSync(path.join(h.work, "kettle.glb")).equals(fs.readFileSync(path.join(h.loopDir(loop.id), "c1", "kettle.glb")))).toBe(true);
  }, 60_000);

  it("carries its goal pictures (2026-12-08): copied into its folder at Start, shown to the reviser on every call, first in every judge call; a Continue keeps them when the reference is gone", async () => {
    const h = await harness({ vision: true });
    const ref = path.join(h.production, "references", "kettle-goal.png");
    fs.mkdirSync(path.dirname(ref), { recursive: true });
    fs.copyFileSync(path.join(h.work, "kettle.png"), ref);
    const goalUrl = `data:image/png;base64,${fs.readFileSync(ref).toString("base64")}`;
    replies = [...revision(spoutOf(0.13), "Longer spout."), ...revision(spoutOf(0.16), "Longer again.")];
    const loop = await h.ctl.start({ productionId: P, backend: "forma", subject: { id: "kettle", label: "kettle" }, brief: BRIEF, limits: { targetScore: 9.5, maxPasses: 2 }, goal: [{ name: "Kettle goal", file: ref }] });
    const done = await h.settled(loop.id);
    expect(done.usage.passes).toBe(2);
    expect(done.goal).toEqual({ pictures: [{ name: "Kettle goal", file: "goal/1-kettle-goal.png" }] });
    expect(fs.readFileSync(path.join(h.loopDir(loop.id), "goal", "1-kettle-goal.png")).equals(fs.readFileSync(ref))).toBe(true);
    expect(done.trajectory[0]!.detail).toContain("1 goal picture.");
    // Every model call of every revision has the request with the picture and the line saying what it is for.
    expect(requests).toHaveLength(4);
    for (const r of requests) {
      const asked = r.messages.filter((m) => m.role === "user" && Array.isArray(m.content)) as Array<{ content: ContentPart[] }>;
      const withGoal = asked.find((m) => m.content.some((p) => p.type === "text" && p.text.includes("Goal pictures, attached to this message: “Kettle goal”")));
      expect(withGoal, "the revision request carries the goal").toBeTruthy();
      expect(withGoal!.content.filter((p) => p.type === "image_url").map((p) => (p as { image_url: { url: string } }).image_url.url)).toEqual([goalUrl]);
    }
    // Every judge call (the start, each pass) has the goal first, then the sets.
    expect(h.judgeLog.goals).toHaveLength(3);
    for (const g of h.judgeLog.goals) expect(g).toEqual([goalUrl]);
    // The reference is deleted; a Continue still has the goal, copied into its own folder.
    fs.rmSync(ref);
    requests.length = 0;
    replies = revision(spoutOf(0.19), "And again.");
    const next = await h.ctl.continueLoop(done.id, { maxPasses: 1 }, undefined, done.bestId);
    const after = await h.settled(next.id);
    expect(after.goal).toEqual({ pictures: [{ name: "Kettle goal", file: "goal/1-kettle-goal.png" }] });
    expect(fs.existsSync(path.join(h.loopDir(next.id), "goal", "1-kettle-goal.png"))).toBe(true);
    expect(JSON.stringify(requests[0]!.messages)).toContain(goalUrl.slice(0, 200));
    expect(h.judgeLog.goals.at(-1)).toEqual([goalUrl]);
  }, 60_000);

  it("does not replace a gallery model that changed after the loop began", async () => {
    const h = await harness({ ask: () => true });
    replies = revision(spoutOf(0.13), "Longer spout.");
    const loop = await h.start({ maxPasses: 1 });
    await h.settled(loop.id);
    // The user changes the kettle in the gallery after the loop ended (a chat in 3D Suite rebuilt it).
    const later = Buffer.concat([fs.readFileSync(path.join(h.work, "kettle.glb")), Buffer.from("  ")]);
    fs.writeFileSync(path.join(h.work, "kettle.glb"), later);
    await expect(h.ctl.accept(loop.id, "c1", "replace")).rejects.toThrow(/changed in the gallery after this loop began/);
    expect(fs.readFileSync(path.join(h.work, "kettle.glb")).equals(later)).toBe(true);
  }, 60_000);

  it("refuses a model changed outside Cascade (its script would undo that change); a checkpoint's script records its .glb (2026-12-08)", async () => {
    const h = await harness({ ask: () => true });
    // A checkpoint's script names the .glb it goes with: after an Accept the gallery's script still knows its .glb.
    replies = revision(spoutOf(0.13), "Longer spout.");
    const loop = await h.start({ maxPasses: 1 });
    await h.settled(loop.id);
    const c1 = path.join(h.loopDir(loop.id), "c1");
    expect(scriptGlbSha(fs.readFileSync(path.join(c1, "kettle.forma"), "utf8"))).toBe(createHash("sha256").update(fs.readFileSync(path.join(c1, "kettle.glb"))).digest("hex"));
    await h.ctl.accept(loop.id, "c1", "replace");
    expect(glbAgainstScript(h.work, "kettle").outside).toBeNull();
    // Exported over it from Blender: a new loop stops before its first pass, saying why, and the .glb stays.
    const blender = glbOfBoxes([["body", { w: 0.3, d: 0.2, h: 0.2, x: 0, y: 0, z: 0.1 }]]);
    fs.writeFileSync(path.join(h.work, "kettle.glb"), blender);
    const again = await h.start({ maxPasses: 1 });
    const done = await h.settled(again.id);
    expect(done.status).toBe("stopped");
    expect(done.stopText).toContain(
      "kettle.glb was changed outside Cascade (written by cascade 3d stand-in) after its Forma script was saved, so rebuilding it from the script would undo that change: a Forma loop rebuilds from the script, so it cannot refine this model."
    );
    expect(done.candidates ?? []).toEqual([]);
    expect(fs.readFileSync(path.join(h.work, "kettle.glb")).equals(blender)).toBe(true);
    expect(h.session.isBusy()).toBe(false);
  }, 60_000);

  it("refuses a subject that is not a gallery model's name", async () => {
    const h = await harness();
    const startAs = (id: string) => h.ctl.start({ productionId: P, backend: "forma", subject: { id, label: id }, brief: BRIEF });
    await expect(startAs("../../outside")).rejects.toThrow();
    await expect(startAs("ghost")).rejects.toThrow(/not a model in this production's 3D gallery/);
    // The suite it held for a moment is let go (its release is asynchronous).
    for (let i = 0; i < 100 && h.session.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(h.session.isBusy()).toBe(false);
    expect(h.ctl.list(P)).toEqual([]);
  }, 60_000);
});

describe("3D Suite's agent opens a loop's setup, filled in", () => {
  it("for a gallery model with a script; never for one without", async () => {
    const opened: RefineSetupPrefill[] = [];
    const h = await harness({ openSetup: (s) => opened.push(s) });
    fs.writeFileSync(path.join(h.work, "chair.glb"), glbOfBoxes([["seat", { w: 0.4, d: 0.4, h: 0.05, x: 0, y: 0, z: 0.45 }]]));
    replies = [
      { calls: [{ name: "model3d_refine_setup", args: { backend: "forma", name: "kettle", brief: "- a long spout", passes: 4, size: "0.4 x 0.3 x 0.22 m" } }] },
      { calls: [{ name: "model3d_refine_setup", args: { backend: "forma", name: "chair", brief: "- a chair" } }] },
      { text: "The setup is open: press Start when it looks right." },
    ];
    await h.session.send(P, "keep improving the kettle");
    expect(requests[0]!.tools!.map((t) => t.function.name)).toContain("model3d_refine_setup");
    expect(opened).toEqual([{ productionId: P, backend: "forma", brief: "- a long spout", limits: { maxPasses: 4 }, subject: { id: "kettle", label: "kettle", detail: { size: "0.4 x 0.3 x 0.22 m" } } }]);
    const answers = requests[2]!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(answers[0]).toMatch(/nothing has run yet/);
    expect(answers[1]).toMatch(/no saved Forma script/);
  }, 60_000);
});
