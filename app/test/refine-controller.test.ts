/**
 * The refinement loop controller (src/main/refine/controller.ts) against a scripted fake backend: a "scene" of three
 * units whose versions the reviser bumps, captures whose picture files carry the scene (so the fake judge can read what
 * it sees), and a fake judge that scores by the scene. Covers acceptance checks 1, 4-13, 17 and 18 in generic form.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTool, ChatMessage, ContentPart, Usage } from "@core";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "refine-ctl-"));
vi.mock("electron", () => ({ app: { getPath: () => tmpRoot } }));

import type { BackendSession, ReviseOutcome, ReviseRequest, RefineBackend } from "../src/main/refine/backend.js";
import { createRefineController, type RefineCard } from "../src/main/refine/controller.js";
import { decodeLoop, type RefineStore } from "../src/main/refine/store.js";
import type { CheckResult, Checkpoint, Evidence, JudgeRubric, LearnedConstraint, RefineBackendKind, RefineEvent, RefineLoop, WorkUnit } from "../src/shared/refine/types.js";

type Scene = Record<string, number>;
const UNITS: WorkUnit[] = [
  { id: "a", label: "unit a", kind: "part", dependsOn: [] },
  { id: "b", label: "unit b", kind: "part", dependsOn: ["a"] },
  { id: "c", label: "unit c", kind: "part", dependsOn: [] },
];
const RUBRIC: JudgeRubric = { categories: [{ id: "brief", label: "Brief", weight: 1, about: "" }, { id: "form", label: "Form", weight: 1, about: "" }], rules: [] };

function memStore(): RefineStore & { docs: Map<string, string> } {
  const docs = new Map<string, string>();
  let constraints: LearnedConstraint[] = [];
  let n = 0;
  const read = (s: string): RefineLoop => decodeLoop(JSON.parse(s) as RefineLoop);
  return {
    docs,
    list: (p) => [...docs.values()].map(read).filter((l) => !p || l.productionId === p),
    load: (id) => (docs.has(id) ? read(docs.get(id)!) : null),
    save: (l) => void docs.set(l.id, JSON.stringify(l)),
    newId: () => `L${++n}`,
    constraints: () => JSON.parse(JSON.stringify(constraints)) as LearnedConstraint[],
    saveConstraints: (list) => void (constraints = JSON.parse(JSON.stringify(list)) as LearnedConstraint[]),
  };
}

/** What a test scripts: how each pass revises, which checks fail, how the judge scores. */
interface Script {
  revise?: (pass: number, scene: Scene, r: ReviseRequest, tools: Record<string, AgentTool>) => Promise<ReviseOutcome | void> | ReviseOutcome | void;
  checks?: (scene: Scene) => CheckResult[];
  /** The judge's category scores for a scene. Default: brief 6 + b's version, form 6 + a's version. */
  score?: (scene: Scene) => Record<string, number>;
  /** The judge's defects for a scene. Default: b is "too short" while its version is under 3. */
  defects?: (scene: Scene) => unknown[];
  /** Whether a scene survived an app restart (resume). */
  survived?: boolean;
  /** The tools the reviser gets (wrapped by the loop's gate). */
  tools?: Record<string, AgentTool>;
  /** Holding the subject fails with these words (the suite busy, Blender closed). */
  openFails?: () => string | null;
  /** Saving a checkpoint fails. */
  checkpointFails?: (id: string) => boolean;
}

function fakeBackend(script: Script) {
  const state = {
    scene: { a: 0, b: 0, c: 0 } as Scene,
    checkpoints: new Map<string, Scene>(),
    calls: { revise: 0, restore: [] as string[], accept: [] as Array<{ cp: string; how: string }>, begin: [] as Array<string | null>, open: 0, release: 0 },
    requests: [] as ReviseRequest[],
  };
  const session = (dir: string): BackendSession => ({
    async begin(o) {
      state.calls.begin.push(o.from ? o.from.checkpoint.dir : null);
      if (o.from) state.scene = { ...state.checkpoints.get(`${o.from.dir}|${o.from.checkpoint.dir}`)! };
      state.checkpoints.set(`${dir}|c0`, { ...state.scene });
      return { dir: "c0", files: [] };
    },
    async attach() {},
    async units() {
      return UNITS;
    },
    async checkpoint(id) {
      if (script.checkpointFails?.(id)) throw new Error(`disk full saving ${id}`);
      state.checkpoints.set(`${dir}|${id}`, { ...state.scene });
      return { dir: id, files: [] };
    },
    async restore(cp: Checkpoint) {
      state.calls.restore.push(cp.dir);
      state.scene = { ...state.checkpoints.get(`${dir}|${cp.dir}`)! };
    },
    async capture(id): Promise<Evidence> {
      fs.mkdirSync(path.join(dir, id), { recursive: true });
      fs.writeFileSync(path.join(dir, id, "front.png"), JSON.stringify(state.scene));
      return { pictures: [{ file: `${id}/front.png`, label: "front" }], fingerprints: Object.fromEntries(Object.entries(state.scene).map(([k, v]) => [k, String(v)])), fingerprint: JSON.stringify(state.scene) };
    },
    async check() {
      return script.checks?.(state.scene) ?? [{ id: "opens", label: "Opens", pass: true, level: "hard", evidence: "ok" }];
    },
    async revise(r) {
      state.calls.revise++;
      state.requests.push(r);
      const tools = r.wrap(script.tools ?? {});
      const out = await script.revise?.(state.calls.revise, state.scene, r, tools);
      return out ?? { ok: true, text: "changed it" };
    },
    async survived() {
      return script.survived ?? false;
    },
    async accept(cp, how) {
      state.calls.accept.push({ cp: cp.dir, how });
      return { target: how === "replace" ? "the original" : "a copy" };
    },
    release() {
      state.calls.release++;
    },
  });
  const backend: RefineBackend = {
    kind: "forma",
    rubric: () => RUBRIC,
    subjectWords: () => "a fake model",
    reviseRules: () => ["Fake rule."],
    builderModel: () => "builder-model",
    replaceWords: () => "the gallery model",
    async open(_loop, dir) {
      const refused = script.openFails?.();
      if (refused) throw new Error(refused);
      state.calls.open++;
      return session(dir);
    },
  };
  return { backend, state };
}

/** The fake judge: reads the scenes from the pictures (their bytes are the scene's JSON) and scores them. */
function fakeJudge(script: Script, log: { calls: number; prompts: string[] }) {
  return async (_model: string, messages: ChatMessage[]) => {
    log.calls++;
    const parts = (messages.find((m) => m.role === "user")?.content ?? []) as ContentPart[];
    log.prompts.push(parts.filter((p): p is { type: "text"; text: string } => p.type === "text").map((p) => p.text).join("\n"));
    const sets: Record<string, Scene> = {};
    let current = "";
    for (const p of parts) {
      if (p.type === "text" && /^Set [AB]:$/.test(p.text)) current = p.text[4]!;
      if (p.type === "image_url") sets[current] = JSON.parse(Buffer.from(p.image_url.url.split(",")[1]!, "base64").toString("utf8")) as Scene;
    }
    const score = script.score ?? ((s: Scene) => ({ brief: Math.min(10, 6 + s.b!), form: Math.min(10, 6 + s.a!) }));
    const sys = String(messages[0]!.content);
    const candLetter = /Defects are about set ([AB])/.exec(sys)?.[1] ?? "A";
    const cand = sets[candLetter]!;
    const defects = script.defects?.(cand) ?? (cand.b! < 3 ? [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "b is too short", instruction: "lengthen b" }] : []);
    return { text: JSON.stringify({ scores: Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, score(s)])), defects, ambiguities: [] }), usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpRoot, "prod-"));
});
afterEach(() => vi.useRealTimers());

function setup(script: Script, o: { ask?: (c: RefineCard) => boolean | Promise<boolean>; store?: ReturnType<typeof memStore>; kind?: RefineBackendKind } = {}) {
  const { backend, state } = fakeBackend(script);
  const store = o.store ?? memStore();
  const judgeLog = { calls: 0, prompts: [] as string[] };
  const cards: RefineCard[] = [];
  const events: RefineEvent[] = [];
  const jobs: Array<{ ended?: unknown }> = [];
  const ctl = createRefineController({
    store,
    backends: { [o.kind ?? "forma"]: { ...backend, kind: o.kind ?? "forma" } },
    complete: fakeJudge(script, judgeLog),
    rates: () => ({ input: 3, output: 15 }),
    productionDir: () => dir,
    ask: async (c) => {
      cards.push(c);
      return (await o.ask?.(c)) ?? false;
    },
    track: () => {
      const j: { ended?: unknown } = {};
      jobs.push(j);
      return { end: (how) => void (j.ended = how ?? {}) };
    },
    emit: (e) => void events.push(e),
  });
  return { ctl, state, store, judgeLog, cards, events, jobs };
}

/** Wait until the loop is no longer running (stopped, waiting, accepted). */
async function settled(ctl: Pick<ReturnType<typeof setup>["ctl"], "running" | "get">, id: string): Promise<RefineLoop> {
  for (let i = 0; i < 400; i++) {
    if (!ctl.running(id)) return ctl.get(id)!;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("the loop did not settle");
}

const start = (ctl: ReturnType<typeof setup>["ctl"], limits: Record<string, unknown> = {}, backend: RefineBackendKind = "forma") =>
  ctl.start({ productionId: "p1", backend, subject: { id: "kettle", label: "kettle" }, brief: "- b is long\n- a is solid", limits });

const bump = (unit: string) => (_n: number, scene: Scene) => {
  scene[unit] = (scene[unit] ?? 0) + 1;
};

describe("refinement controller", () => {
  it("stops after exactly the passes allowed, and never runs a fourth (acceptance 1, 18)", async () => {
    const t = setup({ revise: bump("b"), score: (s) => ({ brief: 3 + s.b!, form: 3 }), defects: () => [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "short", instruction: "lengthen b" }] });
    const loop = await settled(t.ctl, (await start(t.ctl)).id);
    expect(loop.status).toBe("stopped");
    expect(loop.stopReason).toBe("max-passes");
    expect(loop.usage.passes).toBe(3);
    expect(t.state.calls.revise).toBe(3);
    expect(loop.candidates.map((c) => `${c.id}:${c.verdict}`)).toEqual(["c0:original", "c1:promoted", "c2:promoted", "c3:promoted"]);
    expect(loop.bestId).toBe("c3");
    expect(t.jobs[0]!.ended).toEqual({});
    expect(t.state.calls.release).toBe(1);
  });

  it("never promotes a candidate that failed a hard check, whatever the judge says (acceptance 4)", async () => {
    const t = setup({
      revise: bump("b"),
      checks: (s) => [{ id: "watertight", label: "Watertight", unitId: "b", pass: s.b === 0, level: "hard", evidence: s.b === 0 ? "ok" : "open edges" }],
      // The judge would give every candidate 10: the starting point gets 6, under the target.
      score: (s) => (s.b === 0 ? { brief: 6, form: 6 } : { brief: 10, form: 10 }),
      defects: () => [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "short", instruction: "lengthen b" }],
    });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 2 })).id);
    expect(loop.candidates.slice(1).every((c) => c.verdict === "blocked")).toBe(true);
    expect(loop.candidates[1]!.evaluation!.score).toBeNull();
    expect(loop.bestId).toBe("c0");
    expect(t.state.scene).toEqual({ a: 0, b: 0, c: 0 });
  });

  it("corrects only the failed unit, and blocks a pass that changes an approved one (acceptance 5, 6)", async () => {
    const t = setup({
      revise: (n, s) => {
        s.b! += 1;
        if (n === 2) s.c! += 1;
      },
      score: (s) => ({ brief: 4 + s.b! * 2, form: 6 }),
      defects: (s) => (s.b! < 3 ? [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "b is too short", expected: "long", instruction: "lengthen b by 2 cm" }] : []),
    });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 2 })).id);
    const first = t.state.requests[0]!;
    expect(first.corrected).toEqual(["b"]);
    expect(first.mustNotTouch).toEqual(["a", "c"]);
    expect(first.message).toMatch(/unit b \(unit b\), correction 1 of 3/);
    expect(first.message).toMatch(/Why: b is too short \(expected long\)/);
    expect(first.message).toMatch(/Scope: Only unit b\. What it depends on \(unit a\) stays as it is\./);
    expect(first.message).toMatch(/Leave these exactly as they are \(they passed\): unit a, unit c/);
    expect(loop.candidates[2]).toMatchObject({ verdict: "blocked", reason: expect.stringMatching(/unit c/) });
    expect(loop.bestId).toBe("c1");
    expect(t.state.scene).toEqual({ a: 0, b: 1, c: 0 });
    expect(loop.rollbacks).toEqual({ b: 1 });
  });

  it("puts the best back after a worse pass and stops (acceptance 9); keeps trying when asked to", async () => {
    const score = (s: Scene) => ({ brief: s.b === 1 ? 8 : s.b === 2 ? 5 : 6, form: 6 });
    const t = setup({ revise: bump("b"), score });
    const loop = await settled(t.ctl, (await start(t.ctl)).id);
    expect(loop.candidates.map((c) => c.verdict)).toEqual(["original", "promoted", "worse"]);
    expect(loop.stopReason).toBe("worse");
    expect(t.state.calls.restore).toEqual(["c1"]);
    expect(t.state.scene).toEqual({ a: 0, b: 1, c: 0 });

    // Each later pass makes something new (b = 3, then 4), each worse than b = 1.
    const u = setup({ revise: (n, s) => void (s.b = n === 1 ? 1 : n + 1), score: (s: Scene) => ({ brief: s.b === 1 ? 8 : 5, form: 6 }) });
    const l2 = await settled(u.ctl, (await start(u.ctl, { onWorse: "continue" })).id);
    expect(l2.candidates.map((c) => c.verdict)).toEqual(["original", "promoted", "worse", "worse"]);
    expect(l2.stopReason).toBe("max-passes");
    expect(u.state.scene).toEqual({ a: 0, b: 1, c: 0 });
  });

  it("stops when a pass changes nothing (acceptance 10)", async () => {
    const t = setup({ revise: () => undefined });
    const loop = await settled(t.ctl, (await start(t.ctl)).id);
    expect(loop.candidates[1]!.verdict).toBe("unchanged");
    expect(loop.stopReason).toBe("unchanged");
    expect(t.judgeLog.calls).toBe(1);
  });

  it("stops at a low tool-call cap in the middle of a pass, and keeps the best (acceptance 8)", async () => {
    let runs = 0;
    const tool: AgentTool = { definition: { name: "forma__eval", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: true, run: async () => `ok ${++runs}` };
    const t = setup({
      tools: { forma__eval: tool },
      revise: async (_n, s, r, tools) => {
        s.b! += 1;
        for (let i = 0; i < 10; i++) {
          if (r.signal.aborted) break;
          const refusal = tools.forma__eval!.refuse?.({}, "");
          if (refusal) return { ok: false, text: refusal };
          await tools.forma__eval!.run({ code: `x${i}` }, "");
        }
        return { ok: true, text: "done" };
      },
    });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxToolCalls: 5 })).id);
    expect(loop.stopReason).toBe("tool-calls");
    expect(runs).toBe(5);
    expect(loop.usage.toolCalls).toBe(5);
    expect(t.state.calls.revise).toBe(1);
    expect(loop.candidates[1]!.verdict).toBe("failed");
    expect(t.state.scene).toEqual({ a: 0, b: 0, c: 0 });
  });

  it("stops before a model call would go past the money cap", async () => {
    const t = setup({ revise: (_n, s, r) => {
      s.b! += 1;
      // OpenRouter's own charge: exact.
      r.onUsage({ prompt_tokens: 10, completion_tokens: 10, cost: 0.12 } as Usage, "builder-model");
    } });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxUsd: 0.2 })).id);
    expect(loop.stopReason).toBe("money");
    expect(loop.stopText).toMatch(/before a next model call would go past its limit/);
    expect(loop.usage.usdExact).toBeCloseTo(0.12, 5);
    expect(loop.usage.usdEstimated).toBeCloseTo(0.006, 5);
    expect(t.judgeLog.calls).toBe(1);
  });

  it("counts core's cost_usd (Anthropic's published table) as estimated, not as reported by the provider", async () => {
    const t = setup({ revise: (_n, s, r) => {
      s.b! += 1;
      r.onUsage({ prompt_tokens: 10, completion_tokens: 10, cost_usd: 0.12 }, "builder-model");
    } });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxUsd: 0.2 })).id);
    expect(loop.stopReason).toBe("money");
    expect(loop.usage.usdExact).toBe(0);
    expect(loop.usage.usdEstimated).toBeCloseTo(0.126, 5);
    expect(t.judgeLog.calls).toBe(1);
  });

  it("does not even judge the starting point when one judge call would go past the money cap", async () => {
    const t = setup({ revise: bump("b") });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxUsd: 0.05 })).id);
    expect(loop.stopReason).toBe("money");
    expect(t.judgeLog.calls).toBe(0);
    expect(t.state.calls.revise).toBe(0);
  });

  it("asks for an irreversible call every time, and does not run it when declined (acceptance 11)", async () => {
    let ran = 0;
    const exportTool: AgentTool = { definition: { name: "forma__export", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: false, run: async () => (ran++, "written") };
    const answers = [false, true];
    const t = setup(
      {
        tools: { forma__export: exportTool },
        revise: async (_n, s, _r, tools) => {
          s.b! += 1;
          const a = await tools.forma__export!.run({ path: "C:/Users/me/gallery/kettle.glb" }, "");
          const b = await tools.forma__export!.run({ path: "C:/Users/me/gallery/kettle.glb" }, "");
          return { ok: true, text: `${a} / ${b}` };
        },
      },
      { ask: () => answers.shift() ?? false },
    );
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    expect(t.cards).toHaveLength(2);
    expect(t.cards[0]!.why).toMatch(/outside the loop's folder/);
    expect(ran).toBe(1);
    expect(loop.trajectory.filter((e) => e.step === "approval").map((e) => e.ok)).toEqual([false, true]);
    expect(t.state.requests[0]!.wrap).toBeTypeOf("function");
  });

  it("never starts the same paid job twice (acceptance 18)", async () => {
    let jobs = 0;
    const paid: AgentTool = { definition: { name: "tripo_text_to_model", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: true, run: async () => `task ${++jobs}` };
    const t = setup({
      tools: { tripo_text_to_model: paid },
      revise: async (_n, s, _r, tools) => {
        s.b! += 1;
        const a = await tools.tripo_text_to_model!.run({ prompt: "kettle" }, "");
        const b = await tools.tripo_text_to_model!.run({ prompt: "kettle" }, "");
        return { ok: true, text: `${a} ${b}` };
      },
    });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1, maxPaidJobs: 2 })).id);
    expect(jobs).toBe(1);
    expect(loop.usage.paidJobs).toBe(1);
    expect(loop.paidCalls).toHaveLength(1);
    expect(t.cards).toHaveLength(0);
  });

  it("Stop during a revision keeps the best and puts the working copy back (acceptance 12)", async () => {
    let release!: () => void;
    const t = setup({
      revise: (_n, s, r) =>
        new Promise<ReviseOutcome>((resolve) => {
          s.b! += 5;
          release = () => resolve({ ok: true, text: "late" });
          r.signal.addEventListener("abort", () => resolve({ ok: false, text: "stopped" }));
        }),
    });
    const { id } = await start(t.ctl);
    for (let i = 0; i < 200 && t.state.calls.revise === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const loop = await t.ctl.stop(id);
    expect(release).toBeTypeOf("function");
    expect(loop!.status).toBe("stopped");
    expect(loop!.stopReason).toBe("cancelled");
    expect(loop!.candidates[1]!.verdict).toBe("failed");
    expect(t.state.scene).toEqual({ a: 0, b: 0, c: 0 });
    expect(t.state.calls.restore).toEqual(["c0"]);
    expect(t.jobs[0]!.ended).toEqual({ stopped: true });
  });

  it("a reload finds everything, and a restart resumes without running the revision again (acceptance 13, 18)", async () => {
    const store = memStore();
    let release!: () => void;
    const t = setup({ revise: (_n, s) => new Promise<void>((resolve) => ((s.b! += 1), (release = resolve))) }, { store });
    const { id } = await start(t.ctl);
    for (let i = 0; i < 200 && t.state.calls.revise === 0; i++) await new Promise((r) => setTimeout(r, 5));
    // The app "closes" here: a new controller on the same store, as after a restart.
    const saved = store.load(id)!;
    expect(saved.step).toMatchObject({ name: "revise", pass: 1, corrected: ["b"] });
    const u = setup({ revise: bump("b"), survived: true }, { store });
    u.state.scene = { a: 0, b: 1, c: 0 };
    u.state.checkpoints = t.state.checkpoints;
    u.ctl.markInterrupted();
    expect(u.ctl.get(id)!.status).toBe("interrupted");
    expect(u.ctl.get(id)!.usage.passes).toBe(1);
    await u.ctl.resume(id);
    const loop = await settled(u.ctl, id);
    expect(loop.candidates[1]!.verdict).toBe("promoted");
    expect(loop.usage.passes).toBe(3);
    expect(u.state.calls.revise).toBe(2);
    expect(loop.trajectory.some((e) => e.step === "resume")).toBe(true);
    release();
  });

  it("a revision lost in a restart fails its pass, which still counts", async () => {
    const store = memStore();
    const t = setup({ revise: () => new Promise<void>(() => undefined) }, { store });
    const { id } = await start(t.ctl);
    for (let i = 0; i < 200 && t.state.calls.revise === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const u = setup({ revise: bump("b"), survived: false }, { store });
    u.state.checkpoints = t.state.checkpoints;
    u.ctl.markInterrupted();
    await u.ctl.resume(id);
    const loop = await settled(u.ctl, id);
    expect(loop.candidates[1]).toMatchObject({ verdict: "failed", reason: expect.stringMatching(/still counts/) });
    expect(loop.usage.passes).toBe(3);
    expect(u.state.calls.revise).toBe(2);
  });

  it("pauses before each pass when asked to, and goes on when approved", async () => {
    const t = setup({ revise: bump("b") });
    const { id } = await start(t.ctl, { approval: "each", maxPasses: 1 });
    let loop = await settled(t.ctl, id);
    expect(loop.status).toBe("waiting");
    expect(loop.pending?.kind).toBe("approve-pass");
    expect(t.state.calls.revise).toBe(0);
    await t.ctl.approvePass(id);
    loop = await settled(t.ctl, id);
    expect(t.state.calls.revise).toBe(1);
    expect(loop.status).toBe("stopped");
  });

  it("restores any checkpoint, accepts only with a card for replace, continues as a new bounded loop (acceptance 17)", async () => {
    const t = setup({ revise: bump("b"), score: (s) => ({ brief: 4 + s.b!, form: 4 }) }, { ask: () => true });
    const first = await settled(t.ctl, (await start(t.ctl, { maxPasses: 2 })).id);
    expect(first.bestId).toBe("c2");
    await t.ctl.restore(first.id, "c1");
    expect(t.state.scene).toEqual({ a: 0, b: 1, c: 0 });
    expect(t.ctl.get(first.id)!.currentId).toBe("c1");
    const accepted = await t.ctl.accept(first.id, "c2", "replace");
    expect(t.cards.at(-1)!.title).toMatch(/Replace the gallery model/);
    expect(accepted.status).toBe("accepted");
    expect(accepted.accepted).toMatchObject({ candidateId: "c2", how: "replace" });
    expect(t.state.calls.accept).toEqual([{ cp: "c2", how: "replace" }]);
    const next = await t.ctl.continueLoop(first.id, { maxPasses: 1 });
    const done = await settled(t.ctl, next.id);
    expect(done.continuedFrom).toBe(first.id);
    expect(done.usage.passes).toBe(1);
    expect(t.state.calls.begin.at(-1)).toBe("c2");
  });

  it("declining the replace card writes nothing", async () => {
    const t = setup({ revise: bump("b") }, { ask: () => false });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    const after = await t.ctl.accept(loop.id, loop.bestId, "replace");
    expect(after.status).toBe("stopped");
    expect(t.state.calls.accept).toEqual([]);
  });

  it("learns only from promoted corrections, for this production, and widening asks (acceptance 7)", async () => {
    const t = setup({ revise: bump("b"), score: (s) => ({ brief: 4 + s.b! * 2, form: 6 }), defects: (s) => (s.b! < 1 ? [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "b is too short", instruction: "lengthen b by 2 cm" }] : []) }, { ask: () => true });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    expect(loop.suggestions).toHaveLength(1);
    expect(loop.suggestions[0]).toMatchObject({ kind: "accepted-correction", text: "unit b: lengthen b by 2 cm.", provenance: { loopId: loop.id, candidateId: "c1" } });
    const rule = t.ctl.saveSuggestion(loop.id, loop.suggestions[0]!.id, "Unit b is always at least 2 cm long.");
    expect(rule).toMatchObject({ scope: "project", productionId: "p1", backends: ["forma"], active: true });
    // A later loop in the same production follows it (judge and reviser both see C1); another production does not.
    const next = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    expect(next.constraints).toEqual([{ id: rule.id, ref: "C1", text: "Unit b is always at least 2 cm long." }]);
    expect(t.judgeLog.prompts.at(-1)).toMatch(/C1\. Unit b is always at least 2 cm long\./);
    const other = await settled(t.ctl, (await t.ctl.start({ productionId: "p2", backend: "forma", subject: { id: "x", label: "x" }, brief: "x", limits: { maxPasses: 1 } })).id);
    expect(other.constraints).toEqual([]);
    // Widening asks; editing and disabling do not.
    await t.ctl.setConstraintScope(rule.id, "all");
    expect(t.cards.at(-1)!.title).toMatch(/every production/);
    expect(t.ctl.constraints()[0]).toMatchObject({ scope: "all", widenedAt: expect.any(String) });
    t.ctl.updateConstraint(rule.id, { active: false });
    expect(t.ctl.constraints()[0]!.active).toBe(false);
    t.ctl.deleteConstraint(rule.id);
    expect(t.ctl.constraints()).toEqual([]);
  });

  it("a declined widening keeps the rule to its production", async () => {
    const t = setup({ revise: bump("b"), defects: (s) => (s.b! < 1 ? [{ unit: "b", category: "brief", severity: "major", cites: ["R1"], evidence: "short", instruction: "lengthen b" }] : []) }, { ask: () => false });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    const rule = t.ctl.saveSuggestion(loop.id, loop.suggestions[0]!.id);
    await t.ctl.setConstraintScope(rule.id, "all");
    expect(t.ctl.constraints()[0]!.scope).toBe("project");
  });

  it("stops on a tool that keeps failing, in the middle of the pass", async () => {
    let calls = 0;
    const broken: AgentTool = { definition: { name: "forma__eval", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: false, run: async () => { calls++; throw new Error("server gone"); } };
    const t = setup({
      tools: { forma__eval: broken },
      revise: async (_n, s, r, tools) => {
        s.b! += 1;
        for (let i = 0; i < 6 && !r.signal.aborted; i++) await tools.forma__eval!.run({ code: `${i}` }, "").catch(() => "");
        return { ok: false, text: "gave up" };
      },
    });
    const loop = await settled(t.ctl, (await start(t.ctl)).id);
    expect(loop.stopReason).toBe("repeated-failure");
    expect(loop.stopText).toMatch(/a tool call failed 2 times in a row/);
    expect(calls).toBe(2);
    expect(t.state.scene).toEqual({ a: 0, b: 0, c: 0 });
  });

  it("stops on a judge that keeps failing", async () => {
    // A judge that answers garbage: the starting point is tried twice (each with one repair), then the loop stops.
    const ctl = createRefineController({
      store: memStore(),
      backends: { forma: fakeBackend({}).backend },
      complete: async () => ({ text: "not json", usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      rates: () => null,
      productionDir: () => dir,
      ask: async () => false,
      track: () => ({ end: () => undefined }),
      emit: () => undefined,
    });
    const loop = await settled(ctl, (await ctl.start({ productionId: "p1", backend: "forma", subject: { id: "k", label: "k" }, brief: "b" })).id);
    expect(loop.stopReason).toBe("repeated-failure");
    expect(loop.stopText).toMatch(/the judge could not give a usable answer 2 times in a row/);
    expect(loop.usage.modelCalls).toBe(4);
    expect(loop.usage.unpricedCalls).toBe(4);
    expect(loop.usage.passes).toBe(0);
  });

  it("a judge model the host refuses (not one the team allows) never starts a loop: nothing is built, judged or saved", async () => {
    const store = memStore();
    let calls = 0;
    const ctl = createRefineController({
      store,
      backends: { forma: fakeBackend({}).backend },
      complete: async () => (calls++, { text: "{}", usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      refusesModel: (model) => (model === "big-model" ? "big-model is not one of the models your team has chosen." : null),
      rates: () => null,
      productionDir: () => dir,
      ask: async () => false,
      track: () => ({ end: () => undefined }),
      emit: () => undefined,
    });
    const asked = { productionId: "p1", backend: "forma" as const, subject: { id: "k", label: "k" }, brief: "b" };
    await expect(ctl.start({ ...asked, judgeModel: "big-model" })).rejects.toThrow("big-model is not one of the models your team has chosen.");
    expect(calls).toBe(0);
    expect(ctl.list("p1")).toEqual([]);
    // A model it does not refuse starts as ever.
    const loop = await ctl.start({ ...asked, judgeModel: "small-model" });
    expect(loop.judge.model).toBe("small-model");
    await ctl.stop(loop.id);
  });

  it("refuses a second loop on the same subject while one is open", async () => {
    const t = setup({ revise: (_n, _s, r) => new Promise<void>((resolve) => r.signal.addEventListener("abort", () => resolve())) });
    const first = await start(t.ctl);
    await expect(start(t.ctl)).rejects.toThrow(/already open/);
    await t.ctl.stop(first.id);
  });

  it("the gate itself refuses calls past the tool-call cap, from a reviser that never looks at Stop", async () => {
    let runs = 0;
    let refusals = 0;
    const tool: AgentTool = { definition: { name: "forma__eval", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: true, run: async () => `ok ${++runs}` };
    const t = setup({
      tools: { forma__eval: tool },
      revise: async (_n, s, _r, tools) => {
        s.b! += 1;
        // No check of the signal, no use of refuse(): every call goes straight to run().
        for (let i = 0; i < 12; i++) {
          const out = String(await tools.forma__eval!.run({ code: `x${i}` }, ""));
          if (/^Not run/.test(out)) refusals++;
        }
        return { ok: true, text: "done" };
      },
    });
    // 5 is the lowest cap the limits allow.
    const loop = await settled(t.ctl, (await start(t.ctl, { maxToolCalls: 5 })).id);
    expect(runs).toBe(5);
    expect(refusals).toBe(7);
    expect(loop.usage.toolCalls).toBe(5);
    expect(loop.stopReason).toBe("tool-calls");
  });

  it("tells paid calls apart by every argument, nested ones too, and saves each before it starts", async () => {
    let jobs = 0;
    const store = memStore();
    const seenOnDisk: number[] = [];
    let loopId = "";
    const paid: AgentTool = {
      definition: { name: "mograph_generate_images", description: "", parameters: { type: "object", properties: {} } } as never,
      requiresApproval: true,
      run: async () => {
        // The loop on disk already has this job when it starts: a crash now cannot start it again after Resume.
        seenOnDisk.push(store.load(loopId)!.paidCalls.length);
        return `images ${++jobs}`;
      },
    };
    const t = setup(
      {
        tools: { mograph_generate_images: paid },
        revise: async (_n, s, _r, tools) => {
          s.b! += 1;
          const first = await tools.mograph_generate_images!.run({ images: [{ prompt: "a kettle", size: "1:1" }] }, "");
          await tools.mograph_generate_images!.run({ images: [{ prompt: "a teapot", size: "1:1" }] }, "");
          // The same request with its keys in another order is a repeat: the first answer, no new job.
          const again = await tools.mograph_generate_images!.run({ images: [{ size: "1:1", prompt: "a kettle" }] }, "");
          expect(again).toBe(first);
          return { ok: true, text: "made two" };
        },
      },
      { store, kind: "mograph" }
    );
    const loop0 = await start(t.ctl, { maxPasses: 1, maxPaidJobs: 5 }, "mograph");
    loopId = loop0.id;
    const done = await settled(t.ctl, loop0.id);
    expect(jobs).toBe(2);
    expect(done.usage.paidJobs).toBe(2);
    expect(done.paidCalls).toHaveLength(2);
    expect(seenOnDisk).toEqual([1, 2]);
    expect(t.cards).toHaveLength(0);
  });

  it("Accept refuses a candidate that was never checked", async () => {
    const t = setup({ revise: (_n, s, r) => new Promise<void>((resolve) => ((s.b! += 1), r.signal.addEventListener("abort", () => resolve()))) }, { ask: () => true });
    const { id } = await start(t.ctl);
    for (let i = 0; i < 200 && t.state.calls.revise === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const stopped = (await t.ctl.stop(id))!;
    expect(stopped.candidates[1]!.evaluation).toBeUndefined();
    // Give it a checkpoint, as a capture cut short by Stop would.
    const doc = t.store.load(id)!;
    doc.candidates[1]!.checkpoint = { dir: "c1", files: [] };
    t.store.save(doc);
    await expect(t.ctl.accept(id, "c1", "new")).rejects.toThrow(/never checked/);
    await expect(t.ctl.continueLoop(id, {}, undefined, "c1")).rejects.toThrow(/not checked/);
    expect(t.state.calls.accept).toEqual([]);
  });

  it("a paused loop whose subject cannot be held now goes on waiting; Restore waits until the loop ends", async () => {
    let busy: string | null = null;
    const t = setup({ revise: bump("b"), openFails: () => busy });
    const { id } = await start(t.ctl, { approval: "each", maxPasses: 2 });
    const waiting = await settled(t.ctl, id);
    expect(waiting.status).toBe("waiting");
    await expect(t.ctl.restore(id, "c0")).rejects.toThrow(/Stop the loop first/);
    busy = "3D Suite is still working on the last request.";
    await expect(t.ctl.approvePass(id)).rejects.toThrow(/still working/);
    expect(t.ctl.get(id)!.status).toBe("waiting");
    expect(t.ctl.get(id)!.pending?.kind).toBe("approve-pass");
    busy = null;
    await t.ctl.approvePass(id);
    expect((await settled(t.ctl, id)).usage.passes).toBe(1);
  });

  it("one action at a time: Stop and a second Accept wait while an Accept card is open", async () => {
    let answer!: (yes: boolean) => void;
    const t = setup({ revise: bump("b") }, { ask: () => new Promise<boolean>((r) => (answer = r)) });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 1 })).id);
    const accepting = t.ctl.accept(loop.id, loop.bestId, "replace");
    await new Promise((r) => setTimeout(r, 5));
    await expect(t.ctl.accept(loop.id, "c0", "new")).rejects.toThrow(/still under way/);
    await expect(t.ctl.restore(loop.id, "c0")).rejects.toThrow(/still under way/);
    answer(true);
    const done = await accepting;
    expect(done.status).toBe("accepted");
    expect(t.state.calls.accept).toEqual([{ cp: loop.bestId, how: "replace" }]);
  });

  it("a checkpoint that fails every pass stops the loop as a repeated failure", async () => {
    const t = setup({ revise: bump("b"), checkpointFails: (id) => id !== "c0" });
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 5 })).id);
    expect(loop.stopReason).toBe("repeated-failure");
    expect(loop.stopText).toMatch(/saving or restoring a checkpoint failed 2 times in a row/);
    expect(loop.usage.passes).toBe(2);
  });

  it("a whole-video tool makes a one-unit pass wide: better but unclean, it waits for you", async () => {
    let tries = 0;
    const wideTool: AgentTool = { definition: { name: "mograph_set_spec", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: true, run: async () => (++tries === 1 ? "ERROR: the spec did not validate" : "Saved.") };
    const t = setup(
      {
        tools: { mograph_set_spec: wideTool },
        revise: async (_n, s, _r, tools) => {
          await tools.mograph_set_spec!.run({ spec: { b: 1 } }, "");
          await tools.mograph_set_spec!.run({ spec: { b: 1, fixed: true } }, "");
          s.b! += 1;
        },
      },
      { kind: "mograph" }
    );
    const loop = await settled(t.ctl, (await start(t.ctl, { maxPasses: 2 }, "mograph")).id);
    expect(loop.candidates[1]!.corrected).toEqual(["b"]);
    expect(loop.candidates[1]!.wide).toMatch(/whole video in one call/);
    expect(loop.candidates[1]!.verdict).toBe("held");
    expect(loop.status).toBe("waiting");
    expect(loop.bestId).toBe("c0");
  });

  it("a restart keeps every counter: tokens, money, tool calls and passes", async () => {
    const store = memStore();
    let tool = 0;
    const counted: AgentTool = { definition: { name: "forma__eval", description: "", parameters: { type: "object", properties: {} } } as never, requiresApproval: true, run: async () => `ok ${++tool}` };
    const t = setup(
      {
        tools: { forma__eval: counted },
        revise: async (_n, s, r, tools) => {
          await tools.forma__eval!.run({ code: "a" }, "");
          r.onUsage({ prompt_tokens: 5000, completion_tokens: 500 }, "builder-model");
          s.b! += 1;
          // Then the app "closes" in the middle of the pass.
          await new Promise<void>(() => undefined);
        },
      },
      { store }
    );
    const { id } = await start(t.ctl);
    for (let i = 0; i < 200 && tool === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    // What is on disk the moment the app "closes": every counted call is saved at once (no 3-second wait).
    const before = store.load(id)!.usage;
    expect(before.toolCalls).toBe(1);
    expect(before.tokens).toBe(1200 + 5500);
    expect(before.usdEstimated).toBeGreaterThan(0);
    const u = setup({ revise: bump("b"), survived: false }, { store });
    u.state.checkpoints = t.state.checkpoints;
    u.ctl.markInterrupted();
    const after = u.ctl.get(id)!.usage;
    expect(after).toEqual(before);
    await u.ctl.resume(id);
    const done = await settled(u.ctl, id);
    expect(done.usage.toolCalls).toBeGreaterThanOrEqual(before.toolCalls);
    expect(done.usage.tokens).toBeGreaterThan(before.tokens);
    expect(done.usage.usdEstimated).toBeGreaterThan(before.usdEstimated);
    expect(done.usage.passes).toBe(3);
  });
});
