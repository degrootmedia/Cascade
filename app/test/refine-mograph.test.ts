/**
 * The refinement loop's Mograph Suite backend (src/main/refine/backends/mograph.ts) under the real loop controller: a
 * three-shot video with an approved storyboard; the video's own agent and tools as the reviser (a local server plays
 * the model, one scripted patch per pass); a fake stage that draws each frame's visible texts into a small PNG and
 * writes them in a text chunk, so the fake judge can read what it is shown. No real model, no window, no money.
 * Covers acceptance checks 3, 5, 9 and 16 for Mograph, the saved video untouched until Accept, and the agent's tool that
 * opens the loop's setup.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, ContentPart } from "@core";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-refine-mograph-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import * as store from "../src/main/mograph/store.js";
import { REFINE_HOLDS, createMographSessions } from "../src/main/mograph/session.js";
import { renderCheck } from "../src/main/mograph/render.js";
import type { StageDriver } from "../src/main/mograph/stage-window.js";
import { createMographRefineBackend, openSetupEvent } from "../src/main/refine/backends/mograph.js";
import { createRefineController } from "../src/main/refine/controller.js";
import { decodeLoop, type RefineStore } from "../src/main/refine/store.js";
import { liveSpans } from "../src/shared/mograph/span.js";
import { starterSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import type { StoryboardDraft } from "../src/shared/mograph/storyboard.js";
import type { MographEvent } from "../src/shared/mograph/types.js";
import type { Candidate, LearnedConstraint, RefineEvent, RefineLoop } from "../src/shared/refine/types.js";
import { useTestProduction } from "./mograph-test-production.js";

const PROD = useTestProduction(dataDir);
const MODEL = "openai/gpt-test";
const TIMEOUT = 30_000;

// ---- the model: a local server on the OpenAI-compatible wire -------------------------------------------------------

interface Served {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function: { name: string } }>;
}
type Reply = { text?: string; calls?: Array<{ name: string; args: unknown }> };

const served: Served[] = [];
let respond: (body: Served) => Reply = () => ({ text: "Done." });
let server: http.Server;
let baseUrl = "";

function sse(res: http.ServerResponse, reply: Reply): void {
  const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant", content: "" });
  if (reply.text) chunk({ content: reply.text });
  (reply.calls ?? []).forEach((c, index) => chunk({ tool_calls: [{ index, id: `call_${served.length}_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
  chunk({}, reply.calls?.length ? "tool_calls" : "stop");
  res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 500, completion_tokens: 50 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Served & { stream?: boolean };
    if (!body.stream) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stub: only streamed requests" } }));
      return;
    }
    served.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse(res, respond(body));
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
  served.length = 0;
  respond = () => ({ text: "Done." });
});

const fresh = (b: Served): boolean => !b.messages.some((m) => m.role === "assistant");
const userText = (b: Served): string => String(b.messages.find((m) => m.role === "user")?.content ?? "");

/** The reviser: each new conversation is a pass and gets `ops(pass)` as one patch; once its result is back, it answers. */
function reviser(ops: (pass: number) => unknown[]): void {
  let pass = 0;
  respond = (body) => {
    if (!fresh(body)) return { text: `Pass ${pass}: changed what was asked.` };
    pass++;
    return { calls: [{ name: "mograph_patch_spec", args: { ops: ops(pass) } }] };
  };
}

// ---- frames: tiny PNGs that say what they show ---------------------------------------------------------------------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

interface Seen {
  t: number;
  texts: string[];
}
const PW = 32;
const PH = 18;

/** A frame: a light block when something is drawn, one flat colour when nothing is; what is drawn, in a text chunk. */
function framePng(seen: Seen): Buffer {
  const row = PW * 4 + 1;
  const raw = Buffer.alloc(row * PH);
  for (let y = 0; y < PH; y++)
    for (let x = 0; x < PW; x++) {
      const i = y * row + 1 + x * 4;
      const lit = seen.texts.length > 0 && x > 8 && x < 24 && y > 5 && y < 12;
      raw[i] = raw[i + 1] = raw[i + 2] = lit ? 240 : 13;
      raw[i + 3] = 255;
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(PW, 0);
  ihdr.writeUInt32BE(PH, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("tEXt", Buffer.from(`frame\0${JSON.stringify(seen)}`, "latin1")), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

function readPng(png: Buffer): { width: number; height: number; rgba: Buffer; seen: Seen } {
  let at = 8;
  let width = 0;
  let height = 0;
  let seen: Seen = { t: -1, texts: [] };
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") idat.push(data);
    else if (type === "tEXt") seen = JSON.parse(data.toString("latin1").split("\0")[1]!) as Seen;
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) raw.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  return { width, height, rgba, seen };
}

/** The stage: loads keep the spec; a frame shows the texts live at the seeked time; measures read the props. */
function fakeStage() {
  let spec: MographSpec | null = null;
  let t = 0;
  /** The seeks of each frame capture (a load at the recorded size starts one). */
  const captures: number[][] = [];
  const on = (s: MographSpec, el: MographElement, at: number): boolean => {
    const span = liveSpans(s).get(el.id)!;
    return at >= span.from && at < span.to;
  };
  const stage: StageDriver = {
    async load(s, _base, output) {
      spec = structuredClone(s);
      if (output) captures.push([]);
      return { ok: true, errors: [], warnings: [] };
    },
    async seek(ms) {
      t = ms;
      captures[captures.length - 1]?.push(ms);
    },
    async screenshotPng() {
      const s = spec!;
      return framePng({ t, texts: s.elements.filter((e) => e.type === "text" && on(s, e, t) && Number(e.props?.opacity ?? 1) > 0.05).map((e) => e.text ?? "") });
    },
    async measure(times) {
      const s = spec!;
      return times.map((at) => ({
        t: at,
        stateHash: String(at),
        elements: s.elements.map((e) => {
          const p = e.props ?? {};
          return { id: e.id, x: Number(p.x ?? 0), y: Number(p.y ?? 0), w: Number(p.width ?? 200), h: Number(p.fontSize ?? 48) * 1.3, opacity: on(s, e, at) ? Number(p.opacity ?? 1) : 0 };
        }),
      }));
    },
  };
  return { stage, captures };
}

// ---- the video, the loop's store, the judge ------------------------------------------------------------------------

const BOARD: StoryboardDraft = {
  shots: [
    { id: "a", startMs: 0, endMs: 1000, read: "Alpha" },
    { id: "b", startMs: 1000, endMs: 2000, read: "Beta" },
    { id: "c", startMs: 2000, endMs: 3000, read: "Gamma" },
  ],
  hookMs: 500,
  holdMs: 800,
};

const words = (id: string, text: string, folder: string): MographElement => ({ id, type: "text", text, folder, props: { x: 200, y: 300, width: 880, fontSize: 48, color: "#f0f6fc" } });

function threeShots(): MographSpec {
  return {
    ...starterSpec("Three shots"),
    approach: { id: "explainer", reason: "Three titled shots." },
    folders: { a: { in: 0, out: 1000 }, b: { in: 1000, out: 2000 }, c: { in: 2000, out: 3000 } },
    elements: [words("a-text", "Alpha", "a"), words("b-text", "Beta", "b"), words("c-text", "Gamma", "c")],
    tracks: [{ target: "c-text", property: "y", keyframes: [{ t: 2000, value: 320 }, { t: 2100, value: 300, ease: "outCubic" }] }],
  };
}

/** A video built to its approved three-shot storyboard. */
function video(): string {
  const p = store.createProject(PROD, "Three shots");
  store.commitSpec(store.loadProject(p.id), threeShots(), "agent", "Agent version");
  store.proposeStoryboard(store.loadProject(p.id), BOARD, "agent");
  store.approveStoryboard(store.loadProject(p.id), 1);
  return p.id;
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
    newId: () => `M${Date.now().toString(36)}${++n}`,
    constraints: () => JSON.parse(JSON.stringify(constraints)) as LearnedConstraint[],
    saveConstraints: (list) => void (constraints = JSON.parse(JSON.stringify(list)) as LearnedConstraint[]),
  };
}

/** "Beta v3" -> 3; the original "Beta" -> 0. */
const betaVersion = (texts: readonly string[]): number => {
  const m = texts.map((t) => /^Beta v(\d+)$/.exec(t)).find(Boolean);
  return m ? Number(m[1]) : 0;
};

/** The judge: reads the texts each set shows, scores every category by them, and always finds shot b's words wanting. */
function fakeJudge(scoreOf: (texts: string[]) => number, log: { calls: number }, categories: string[]) {
  return async (_model: string, messages: ChatMessage[]) => {
    log.calls++;
    const parts = (messages.find((m) => m.role === "user")?.content ?? []) as ContentPart[];
    const sets: Record<string, string[]> = {};
    let current = "";
    for (const p of parts) {
      if (p.type === "text" && /^Set [AB]:$/.test(p.text)) current = p.text[4]!;
      if (p.type === "image_url") (sets[current] ??= []).push(...readPng(Buffer.from(p.image_url.url.split(",")[1]!, "base64")).seen.texts);
    }
    const scores = Object.fromEntries(Object.entries(sets).map(([k, texts]) => [k, Object.fromEntries(categories.map((c) => [c, scoreOf(texts)]))]));
    const defects = [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "Shot b's words are not the final ones.", instruction: "Change the words of b-text." }];
    return { text: JSON.stringify({ scores, defects, ambiguities: [] }), usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  };
}

function sessionDeps(events: MographEvent[], withStage: <T>(fn: (s: StageDriver) => Promise<T>) => Promise<T>, slow?: { ms: number; started(): void }) {
  return {
    provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: MODEL, baseUrl, helperModel: MODEL, maxIterations: 20 }),
    modelHasVision: () => false,
    modelRates: () => ({ input: 2, output: 8 }),
    requestApproval: async () => "deny" as never,
    emit: (_id: string, ev: MographEvent) => void events.push(ev),
    skill: () => ({ instructions: "You make motion-graphics videos by writing a timeline spec.", metas: [], readTool: null }),
    listAssets: (id: string) => store.listAssets(id),
    renderCheck: async (id: string, spec: MographSpec) => {
      // The tools' render check, slow when a test asks (the loop's own captures are not slowed).
      if (slow) {
        slow.started();
        await new Promise((r) => setTimeout(r, slow.ms));
      }
      return withStage(async (s) => ({ report: (await renderCheck(s, spec, store.assetBaseFor(id), false)).report, images: [] }));
    },
    missingKeyMessage: () => "No key.",
    friendlyError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  };
}

function harness(scoreOf: (texts: string[]) => number, slow?: { ms: number; started(): void }) {
  const { stage, captures } = fakeStage();
  const withStage = <T>(fn: (s: StageDriver) => Promise<T>): Promise<T> => fn(stage);
  const events: MographEvent[] = [];
  const sessions = createMographSessions(sessionDeps(events, withStage, slow));
  const backend = createMographRefineBackend({ withStage, decodePng: (png) => readPng(png), assets: (id) => store.listAssets(id), sessions, builderModel: () => MODEL });
  const judgeLog = { calls: 0 };
  const ctl = createRefineController({
    store: memStore(),
    backends: { mograph: backend },
    complete: fakeJudge(scoreOf, judgeLog, backend.rubric().categories.map((c) => c.id)),
    rates: () => ({ input: 3, output: 15 }),
    productionDir: () => path.join(dataDir, "Test film"),
    ask: async () => true,
    track: () => ({ end: () => undefined }),
    emit: (_e: RefineEvent) => undefined,
  });
  return { ctl, sessions, captures, judgeLog, events };
}

const start = (ctl: ReturnType<typeof harness>["ctl"], id: string, limits: Record<string, unknown> = {}) =>
  ctl.start({ productionId: PROD, backend: "mograph", subject: { id, label: "Three shots" }, brief: "- Shot b says Beta, clearly\n- A calm pace", limits });

async function settled(ctl: ReturnType<typeof harness>["ctl"], id: string): Promise<RefineLoop> {
  for (let i = 0; i < 2000; i++) {
    if (!ctl.running(id)) return ctl.get(id)!;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the loop did not settle");
}

const loopFile = (loop: RefineLoop, file: string): string => path.join(dataDir, "Test film", "refine", loop.id, file);
const specIn = (loop: RefineLoop, file: string): MographSpec => JSON.parse(fs.readFileSync(loopFile(loop, file), "utf8")) as MographSpec;
const textOf = (spec: MographSpec, id: string): string | undefined => spec.elements.find((e) => e.id === id)?.text;
const failed = (c: Candidate): string[] => c.evaluation!.checks.filter((k) => !k.pass).map((k) => `${k.id}:${k.level}:${k.unitId ?? "*"}`);

describe("refinement loop: Mograph Suite backend", () => {
  it(
    "runs exactly the passes allowed, each through the video's own agent on the working copy (acceptance 3)",
    async () => {
      const id = video();
      const t = harness((texts) => 5 + betaVersion(texts));
      reviser((pass) => [{ op: "replace", path: "/elements/b-text/text", value: `Beta v${pass}` }]);
      const loop = await settled(t.ctl, (await start(t.ctl, id, { maxPasses: 3 })).id);

      expect(loop.status).toBe("stopped");
      expect(loop.stopReason).toBe("max-passes");
      expect(loop.usage.passes).toBe(3);
      expect(served.filter(fresh)).toHaveLength(3);
      // The shots of the approved board are the units, each cutting from the one before.
      expect(loop.units.map((u) => `${u.id}:${u.kind}:${u.dependsOn.join(",")}`)).toEqual(["a:shot:", "b:shot:a", "c:shot:b"]);
      expect(loop.units[1]!.why).toEqual({ a: "cut" });
      expect(failed(loop.candidates[0]!)).toEqual([]);
      expect(loop.candidates.map((c) => `${c.id}:${c.verdict}`)).toEqual(["c0:original", "c1:promoted", "c2:promoted", "c3:promoted"]);
      // The reviser has the spec tools, never the storyboard's nor the loop's own.
      const tools = served[0]!.tools!.map((x) => x.function.name);
      expect(tools).toContain("mograph_patch_spec");
      expect(tools).not.toContain("mograph_propose_storyboard");
      expect(tools).not.toContain("mograph_open_refinement");
      // Every model call is counted once: the reviser's (the stub served them) and the judge's.
      expect(t.judgeLog.calls).toBe(4);
      expect(loop.usage.modelCalls).toBe(served.length + t.judgeLog.calls);
      // The working copy holds the best; the video is free again.
      expect(textOf(specIn(loop, "working.json"), "b-text")).toBe("Beta v3");
      expect(t.sessions.isBusy(id)).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "corrects only the failed shot; a pass that changes an approved shot is told so and blocked (acceptance 5)",
    async () => {
      const id = video();
      const t = harness((texts) => 5 + betaVersion(texts));
      reviser((pass) => [{ op: "replace", path: "/elements/b-text/text", value: `Beta v${pass}` }, ...(pass === 2 ? [{ op: "replace", path: "/elements/a-text/text", value: "Alpha, changed" }] : [])]);
      const loop = await settled(t.ctl, (await start(t.ctl, id, { maxPasses: 2 })).id);

      const first = served.filter(fresh)[0]!;
      expect(userText(first)).toMatch(/Leave these exactly as they are \(they passed\): Shot 1: Alpha, Shot 3: Gamma/);
      // The approved shots are the request's scope: the write that changed shot a was reported to the agent at once.
      const toolResults = served.flatMap((b) => b.messages.filter((m) => m.role === "tool").map((m) => String(m.content)));
      expect(toolResults.some((r) => r.includes("This change also altered shot a"))).toBe(true);
      expect(toolResults.some((r) => r.includes("also altered shot c"))).toBe(false);

      const [c0, c1, c2] = loop.candidates;
      expect(c1!.verdict).toBe("promoted");
      expect(c1!.corrected).toEqual(["b"]);
      expect(c1!.changedUnits).toEqual(["b"]);
      expect(c1!.evidence!.fingerprints.a).toBe(c0!.evidence!.fingerprints.a);
      expect(c1!.evidence!.fingerprints.c).toBe(c0!.evidence!.fingerprints.c);
      expect(c2!.verdict).toBe("blocked");
      expect(failed(c2!)).toContain("approved-unchanged:hard:a");
      expect(c2!.evidence!.fingerprints.a).not.toBe(c0!.evidence!.fingerprints.a);
      expect(loop.bestId).toBe("c1");
      const working = specIn(loop, "working.json");
      expect(textOf(working, "a-text")).toBe("Alpha");
      expect(textOf(working, "b-text")).toBe("Beta v1");
    },
    TIMEOUT,
  );

  it(
    "Stop during a slow render check returns at once; what the tool was doing never lands after the best is put back (acceptance 12)",
    async () => {
      const id = video();
      let rendering = 0;
      const t = harness((texts) => 5 + betaVersion(texts), { ms: 2500, started: () => void rendering++ });
      reviser((pass) => [{ op: "replace", path: "/elements/b-text/text", value: `Beta v${pass}` }]);
      const loop = await start(t.ctl, id, { maxPasses: 2 });
      for (let i = 0; i < 1000 && rendering === 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(rendering).toBe(1);
      const t0 = Date.now();
      const stopped = (await t.ctl.stop(loop.id))!;
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(stopped.stopReason).toBe("cancelled");
      expect(stopped.bestId).toBe("c0");
      expect(specIn(stopped, "working.json")).toEqual(specIn(stopped, "c0.json"));
      expect(t.sessions.isBusy(id)).toBe(false);
      // The slow check ends after the Stop: still nothing written over the best, and the video's own spec untouched.
      await new Promise((r) => setTimeout(r, 2800));
      expect(specIn(stopped, "working.json")).toEqual(specIn(stopped, "c0.json"));
      expect(textOf(store.loadProject(id).spec, "b-text")).toBe("Beta");
    },
    TIMEOUT,
  );

  it(
    "puts the best draft back after a worse revision and stops (acceptance 9)",
    async () => {
      const id = video();
      const t = harness((texts) => ({ 0: 6, 1: 8, 2: 5 })[betaVersion(texts)] ?? 6);
      reviser((pass) => [{ op: "replace", path: "/elements/b-text/text", value: `Beta v${pass}` }]);
      const loop = await settled(t.ctl, (await start(t.ctl, id)).id);

      expect(loop.candidates.map((c) => c.verdict)).toEqual(["original", "promoted", "worse"]);
      expect(loop.stopReason).toBe("worse");
      expect(loop.bestId).toBe("c1");
      expect(specIn(loop, "working.json")).toEqual(specIn(loop, "c1.json"));
      // The worse one is kept as its checkpoint, for the history.
      expect(textOf(specIn(loop, "c2.json"), "b-text")).toBe("Beta v2");
      expect(textOf(store.loadProject(id).spec, "b-text")).toBe("Beta");
    },
    TIMEOUT,
  );

  it(
    "captures the same frames every pass, and its checks fire by code (acceptance 16)",
    async () => {
      const id = video();
      const t = harness(() => 6);
      reviser((pass) =>
        pass === 1
          ? [{ op: "add", path: "/elements/b-text/props/opacity", value: 0 }]
          : pass === 2
            ? [{ op: "replace", path: "/meta/durationMs", value: 4000 }]
            : [{ op: "replace", path: "/elements/b-text/props/x", value: 10 }],
      );
      const loop = await settled(t.ctl, (await start(t.ctl, id, { maxPasses: 3 })).id);

      expect(loop.usage.passes).toBe(3);
      // Fixed at the start: the hook, the last frame, each shot early, middle and late; the same seeks every capture.
      expect(t.captures).toHaveLength(4);
      expect(t.captures[0]).toEqual([100, 500, 900, 1100, 1500, 1900, 2100, 2500, 2900, 2966.6666666666665]);
      for (const c of t.captures) expect(c).toEqual(t.captures[0]);
      const labels = loop.candidates.map((c) => c.evidence!.pictures.map((p) => p.label));
      for (const l of labels) expect(l).toEqual(labels[0]);
      expect(labels[0]).toContain("0.50 s · Shot 1: Alpha (hook)");
      expect(labels[0]![labels[0]!.length - 1]).toMatch(/\(last frame\)$/);

      const [c0, c1, c2, c3] = loop.candidates;
      expect(failed(c0!)).toEqual([]);
      // Shot b made invisible: the render check and the frames both say so, in shot b.
      expect(c1!.verdict).toBe("blocked");
      expect(failed(c1!)).toEqual(expect.arrayContaining(["render-never-visible:hard:b", "blank-frame:hard:b"]));
      // The length changed: the loop's own rule and the storyboard's both fail.
      expect(c2!.verdict).toBe("blocked");
      expect(failed(c2!)).toEqual(expect.arrayContaining(["duration:hard:*", "board-length:hard:c"]));
      expect(c2!.evaluation!.checks.find((k) => k.id === "duration")).toMatchObject({ expected: "3.00 s", actual: "4.00 s" });
      // A text moved to the frame's edge: reported (soft), not a block.
      expect(failed(c3!)).toEqual(["title-safe:soft:b"]);
      expect(c3!.evaluation!.gatePassed).toBe(true);
      expect(c3!.changes.join(" ")).toMatch(/b-text \(x\)/);
    },
    TIMEOUT,
  );

  it(
    "leaves the saved video alone until Accept, which saves the result as a new version",
    async () => {
      const id = video();
      // (A copy: the store hands out its own cached project.)
      const before = structuredClone(store.loadProject(id));
      const t = harness((texts) => 5 + betaVersion(texts));
      reviser(() => [{ op: "replace", path: "/elements/b-text/text", value: "Beta v1" }]);
      const started = await start(t.ctl, id, { maxPasses: 1 });
      // Held while the loop runs: the video counts as busy, and a request is refused with the reason.
      expect(t.sessions.isBusy(id)).toBe(true);
      await expect(t.sessions.send(id, "Make it red")).rejects.toThrow(REFINE_HOLDS);
      const loop = await settled(t.ctl, started.id);

      expect(loop.bestId).toBe("c1");
      const after = store.loadProject(id);
      expect(after.spec).toEqual(before.spec);
      expect(after.rev).toBe(before.rev);
      expect(after.versions).toHaveLength(before.versions.length);
      expect(t.sessions.isBusy(id)).toBe(false);
      expect(t.events.filter((e) => e.type === "spec")).toEqual([]);

      const accepted = await t.ctl.accept(loop.id, "c1", "replace");
      expect(accepted.status).toBe("accepted");
      expect(accepted.accepted).toMatchObject({ how: "replace", target: '"Three shots", as a new version (Revert goes back)' });
      const now = store.loadProject(id);
      expect(now.versions).toHaveLength(before.versions.length + 1);
      expect(now.versions[now.versions.length - 1]!.label).toBe("Refinement loop (c1)");
      expect(textOf(now.spec, "b-text")).toBe("Beta v1");
      expect(now.title).toBe("Three shots");
      expect(t.events.some((e) => e.type === "spec" && e.source === "agent")).toBe(true);
      expect(t.sessions.isBusy(id)).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "the agent's tool opens the loop's setup, filled in, and starts nothing",
    async () => {
      const id = video();
      const opened: RefineEvent[] = [];
      const events: MographEvent[] = [];
      const { stage } = fakeStage();
      const sessions = createMographSessions({
        ...sessionDeps(events, (fn) => fn(stage)),
        openRefinement: (projectId, o) => opened.push(openSetupEvent(store.loadProject(projectId), o)),
      });
      respond = (body) => (body.messages.some((m) => m.role === "tool") ? { text: "The setup is open: check it and start it there." } : { calls: [{ name: "mograph_open_refinement", args: { brief: "- Shot b says Beta\n- A calm pace", passes: 4 } }] });
      const end = await sessions.send(id, "Keep improving this until shot b reads right.");

      expect(end.error).toBeNull();
      expect(served[0]!.tools!.map((x) => x.function.name)).toContain("mograph_open_refinement");
      expect(opened).toEqual([{ type: "open-setup", setup: { productionId: PROD, backend: "mograph", subject: { id, label: "Three shots" }, brief: "- Shot b says Beta\n- A calm pace", limits: { maxPasses: 4 } } }]);
      // Nothing started: the video was never held, and nothing of it changed.
      expect(sessions.isBusy(id)).toBe(false);
      expect(events.some((e) => e.type === "progress" && e.text)).toBe(false);
      expect(textOf(store.loadProject(id).spec, "b-text")).toBe("Beta");
    },
    TIMEOUT,
  );
});
