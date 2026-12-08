/**
 * Refinement loops, the pure rules (src/shared/refine/): limits, units, findings, the judge's prompt and answer, the
 * gate and the comparison, the stopping rules, scoped correction, blast radius, learned constraints and pixels.
 */
import { describe, expect, it } from "vitest";
import { bareTool, classifyBlenderCode, classifyCall, gateAction, isInside } from "../src/shared/refine/blast.js";
import { judgeOrder, judgePrompt, parseVerdict, splitBrief } from "../src/shared/refine/brief.js";
import { cleanConstraintText, constraintRefs, constraintsFor, suggestConstraints, wideningNeedsApproval } from "../src/shared/refine/constraints.js";
import { planCorrection, reviserMessage } from "../src/shared/refine/correction.js";
import { critiqueSignature, critiqueSimilarity, keepJudgeDefect, mergeFindings, unitVerdicts } from "../src/shared/refine/findings.js";
import { assembleEvaluation, decidePromotion, restoresBest, scoreOf, targetReached, type PromotionInput } from "../src/shared/refine/gate.js";
import { DEFAULT_LIMITS, emptyUsage, estimateLoop, moneyKind, nextCallWouldExceed, normalizeLimits, overBudget } from "../src/shared/refine/limits.js";
import { frameDifference, frameStats, isBlankFrame } from "../src/shared/refine/pixels.js";
import { decideStop, diagnoseUnit, failureStreak } from "../src/shared/refine/stop.js";
import type { Candidate, CheckResult, Defect, Evaluation, JudgeRubric, LearnedConstraint, RefineLimits, RefineLoop, TrajectoryEntry, WorkUnit } from "../src/shared/refine/types.js";
import { changedUnits, dependencyLayers, readyToCorrect, validateUnits } from "../src/shared/refine/units.js";

const RUBRIC: JudgeRubric = {
  categories: [
    { id: "brief", label: "Matches the brief", weight: 3, about: "" },
    { id: "form", label: "Form", weight: 2, about: "" },
    { id: "finish", label: "Finish", weight: 1, about: "" },
  ],
  rules: [],
};

const UNITS: WorkUnit[] = [
  { id: "body", label: "part body", kind: "part", dependsOn: [] },
  { id: "lid", label: "part lid", kind: "part", dependsOn: ["body"], why: { body: "contact" } },
  { id: "handle", label: "part handle", kind: "part", dependsOn: ["lid"], why: { lid: "contact" } },
  { id: "base", label: "part base", kind: "part", dependsOn: [] },
];

const check = (o: Partial<CheckResult> & Pick<CheckResult, "id">): CheckResult => ({ label: o.id, pass: true, level: "hard", evidence: "", ...o });
const judgeDefect = (o: Partial<Defect>): Defect => ({ unitId: "lid", category: "form", severity: "major", source: "judge", cites: ["R1"], evidence: "the lid floats", instruction: "lower the lid by 2 mm", ...o });

function evaluation(o: Partial<Evaluation> = {}): Evaluation {
  return { gatePassed: true, checks: [], score: 7, categories: {}, defects: [], ambiguities: [], units: Object.fromEntries(UNITS.map((u) => [u.id, "pass"])), ...o };
}

function candidate(o: Partial<Candidate> & Pick<Candidate, "id" | "pass">): Candidate {
  return { at: "2026-12-07T10:00:00.000Z", verdict: "pending", reason: "", corrected: [], changedUnits: [], changes: [], ...o };
}

type LoopView = Parameters<typeof decideStop>[0];
function loop(o: Partial<Omit<LoopView, "limits">> & { limits?: Partial<RefineLimits> } = {}): LoopView {
  const { limits, ...rest } = o;
  return {
    usage: emptyUsage(),
    candidates: [candidate({ id: "c0", pass: 0, verdict: "original", evaluation: evaluation({ score: 6, defects: [judgeDefect({})], units: { body: "pass", lid: "fail", handle: "pass", base: "pass" } }) })],
    bestId: "c0",
    attempts: {},
    rollbacks: {},
    trajectory: [],
    units: UNITS,
    ...rest,
    limits: { ...DEFAULT_LIMITS, ...limits },
  };
}

describe("limits", () => {
  it("defaults to 3 passes and the documented caps", () => {
    expect(DEFAULT_LIMITS).toMatchObject({ maxPasses: 3, maxMinutes: 20, maxUsd: 2, maxTokens: 1_500_000, maxToolCalls: 150, maxPaidJobs: 0, targetScore: 8.5, minImprovement: 0.5, maxAttemptsPerUnit: 3, maxSameFailures: 2, approval: "auto", onWorse: "stop", allowDestructive: false });
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });

  it("cleans what the user typed: numbers in range, choices one of their values", () => {
    const l = normalizeLimits({ maxPasses: 99, maxMinutes: 0, maxUsd: 0.123, targetScore: "9", approval: "never", onWorse: "continue", allowDestructive: "yes", maxPaidJobs: 2.6 });
    expect(l.maxPasses).toBe(10);
    expect(l.maxMinutes).toBe(1);
    expect(l.maxUsd).toBeCloseTo(0.1, 5);
    expect(l.targetScore).toBe(8.5);
    expect(l.approval).toBe("auto");
    expect(l.onWorse).toBe("continue");
    expect(l.allowDestructive).toBe(false);
    expect(l.maxPaidJobs).toBe(3);
    expect(normalizeLimits(null)).toEqual(DEFAULT_LIMITS);
    expect(normalizeLimits({ maxPasses: Number.NaN }).maxPasses).toBe(3);
  });

  it("reports the first cap reached: time, then money, then tokens, then tool calls", () => {
    const u = emptyUsage();
    expect(overBudget(DEFAULT_LIMITS, u)).toBeNull();
    expect(overBudget(DEFAULT_LIMITS, { ...u, toolCalls: 150 })).toBe("tool-calls");
    expect(overBudget(DEFAULT_LIMITS, { ...u, toolCalls: 150, tokens: 1_500_000 })).toBe("tokens");
    expect(overBudget(DEFAULT_LIMITS, { ...u, tokens: 1_500_000, usdEstimated: 1.5, usdExact: 0.5 })).toBe("money");
    expect(overBudget(DEFAULT_LIMITS, { ...u, usdExact: 3, activeMs: 20 * 60_000 })).toBe("time");
  });

  it("refuses a model call it cannot afford before it runs", () => {
    const u = { ...emptyUsage(), usdExact: 1.9, tokens: 1_000_000 };
    expect(nextCallWouldExceed(DEFAULT_LIMITS, u, { tokens: 10_000, usd: 0.2 })).toBe("money");
    expect(nextCallWouldExceed(DEFAULT_LIMITS, u, { tokens: 600_000, usd: 0.05 })).toBe("tokens");
    expect(nextCallWouldExceed(DEFAULT_LIMITS, u, { tokens: 10_000, usd: 0.05 })).toBeNull();
  });

  it("says how the money is known", () => {
    const u = emptyUsage();
    expect(moneyKind(u)).toBe("none");
    expect(moneyKind({ ...u, modelCalls: 2, usdExact: 0.3 })).toBe("exact");
    expect(moneyKind({ ...u, modelCalls: 2, usdEstimated: 0.3 })).toBe("estimated");
    expect(moneyKind({ ...u, modelCalls: 2, usdEstimated: 0.3, usdExact: 0.1 })).toBe("mixed");
    expect(moneyKind({ ...u, modelCalls: 2, unpricedCalls: 2 })).toBe("unknown");
  });

  it("estimates a loop before it starts, and names the cap that binds", () => {
    const e = estimateLoop("forma", DEFAULT_LIMITS, { input: 3, output: 15 });
    expect(e.tokens).toBe((45_000 + 4_000) * 3 + (14_000 + 1_800) * 4);
    expect(e.usd).not.toBeNull();
    expect(e.binding).toBe("passes");
    expect(estimateLoop("mograph", { ...DEFAULT_LIMITS, maxUsd: 0.1 }, { input: 3, output: 15 }).binding).toBe("money");
    expect(estimateLoop("blender", { ...DEFAULT_LIMITS, maxTokens: 20_000 }, null)).toMatchObject({ usd: null, binding: "tokens" });
  });
});

describe("units", () => {
  it("validates a split: duplicates, unknown dependencies, cycles", () => {
    expect(validateUnits(UNITS)).toEqual([]);
    expect(validateUnits([...UNITS, { id: "body", label: "again", kind: "part", dependsOn: [] }])[0]).toMatch(/Two units/);
    expect(validateUnits([{ id: "a", label: "a", kind: "part", dependsOn: ["x"] }])[0]).toMatch(/not a unit/);
    expect(validateUnits([{ id: "a", label: "a", kind: "part", dependsOn: ["b"] }, { id: "b", label: "b", kind: "part", dependsOn: ["a"] }])[0]).toMatch(/circle/);
  });

  it("orders units in dependency layers (each layer can run in parallel)", () => {
    expect(dependencyLayers(UNITS)).toEqual([["body", "base"], ["lid"], ["handle"]]);
  });

  it("corrects a failed unit whose dependencies passed; one that consumes a failed unit waits", () => {
    expect(readyToCorrect(UNITS, new Set(["lid", "handle", "base"]))).toEqual({ ready: ["lid", "base"], waiting: ["handle"] });
    expect(readyToCorrect(UNITS, new Set(["handle"]))).toEqual({ ready: ["handle"], waiting: [] });
  });

  it("finds the units a candidate changed from fingerprints (new and gone units count)", () => {
    expect(changedUnits({ a: "1", b: "2", c: "3" }, { a: "1", b: "x", d: "4" })).toEqual(["b", "c", "d"]);
  });
});

describe("findings", () => {
  const refs = { brief: ["R1", "R2"], constraints: ["C1"], checks: ["watertight"] };
  const ids = new Set(UNITS.map((u) => u.id));

  it("drops a judge defect that cites nothing it was given (an invented requirement) or names no real unit", () => {
    expect(keepJudgeDefect(judgeDefect({ cites: ["R9"] }), refs, ids)).toBeNull();
    expect(keepJudgeDefect(judgeDefect({ cites: [] }), refs, ids)).toBeNull();
    expect(keepJudgeDefect(judgeDefect({ unitId: "spout" }), refs, ids)).toBeNull();
    expect(keepJudgeDefect(judgeDefect({ instruction: "  " }), refs, ids)).toBeNull();
    expect(keepJudgeDefect(judgeDefect({ cites: ["r2", "R9"] }), refs, ids)?.cites).toEqual(["r2"]);
    expect(keepJudgeDefect(judgeDefect({ unitId: null, cites: ["C1"] }), refs, ids)?.unitId).toBeNull();
  });

  it("merges checks and judge defects: no duplicates, worst severity, ranked severity then checks first", () => {
    const checks = [check({ id: "watertight", unitId: "handle", pass: false, evidence: "4 open edges" }), check({ id: "tris", pass: false, level: "soft", evidence: "120k triangles" }), check({ id: "ok" })];
    const merged = mergeFindings(checks, [judgeDefect({}), judgeDefect({ severity: "critical" }), judgeDefect({ unitId: "base", severity: "minor", instruction: "round the base" })], UNITS.map((u) => u.id));
    expect(merged.map((d) => `${d.source}:${d.checkId ?? d.unitId}:${d.severity}`)).toEqual(["check:watertight:critical", "judge:lid:critical", "check:tris:major", "judge:base:minor"]);
  });

  it("fails a unit on a failed check or a major defect, not on a minor one", () => {
    const v = unitVerdicts(UNITS, [check({ id: "x", unitId: "base", pass: false })], [judgeDefect({}), judgeDefect({ unitId: "handle", severity: "minor" })]);
    expect(v).toEqual({ body: "pass", lid: "fail", handle: "pass", base: "fail" });
  });

  it("compares critiques by units and checks, not by the judge's words", () => {
    const a = critiqueSignature({ defects: [judgeDefect({ evidence: "floats" })] });
    const b = critiqueSignature({ defects: [judgeDefect({ evidence: "hovers above the body", instruction: "seat it" })] });
    expect(critiqueSimilarity(a, b)).toBe(1);
    expect(critiqueSimilarity(a, critiqueSignature({ defects: [judgeDefect({ unitId: "base" })] }))).toBe(0);
    expect(critiqueSimilarity([], [])).toBe(0);
  });
});

describe("brief and judge", () => {
  it("numbers the brief by line or bullet, and splits a paragraph into sentences", () => {
    expect(splitBrief("- A kettle, 20 cm tall\r\n* A round lid\n\n1. A curved handle")).toEqual([
      { id: "R1", text: "A kettle, 20 cm tall" },
      { id: "R2", text: "A round lid" },
      { id: "R3", text: "A curved handle" },
    ]);
    expect(splitBrief("A kettle. It has a lid! Is it red? Yes.").map((l) => l.id)).toEqual(["R1", "R2", "R3", "R4"]);
  });

  it("alternates which side the candidate is on", () => {
    expect(judgeOrder({ hasIncumbent: false, swap: true })).toEqual(["candidate"]);
    expect(judgeOrder({ hasIncumbent: true, swap: false })).toEqual(["candidate", "incumbent"]);
    expect(judgeOrder({ hasIncumbent: true, swap: true })).toEqual(["incumbent", "candidate"]);
    const p = judgePrompt({ rubric: RUBRIC, brief: splitBrief("A kettle"), constraints: [{ ref: "C1", text: "Walls 2 mm" }], units: UNITS, checks: [], subject: "a Forma model", hasIncumbent: true, swap: true });
    expect(p.system).toMatch(/Defects are about set B only/);
    expect(p.system).toMatch(/Do not add requirements/);
    expect(p.text).toMatch(/C1\. Walls 2 mm/);
  });

  it("reads the judge's answer back to the right side, and drops uncited defects", () => {
    const answer = JSON.stringify({
      scores: { A: { brief: 6, form: 6, finish: 6 }, B: { brief: 9, form: "8", finish: 12 } },
      defects: [judgeDefect({}), { ...judgeDefect({ cites: ["R7"] }) }, { unit: "lid", category: "nope", severity: "huge", cites: "R1", evidence: "e", instruction: "do x" }],
      ambiguities: ["colour not given"],
    }).replace(/"unitId"/g, '"unit"');
    const v = parseVerdict(`Here you go:\n${answer}`, { rubric: RUBRIC, order: ["incumbent", "candidate"], refs: { brief: ["R1"], constraints: [], checks: [] }, unitIds: new Set(UNITS.map((u) => u.id)) });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.categories).toEqual({ brief: 9, form: 8, finish: 10 });
    expect(v.incumbentCategories).toEqual({ brief: 6, form: 6, finish: 6 });
    expect(v.defects).toHaveLength(2);
    expect(v.defects[1]).toMatchObject({ category: "brief", severity: "major", cites: ["R1"] });
    expect(v.dropped).toBe(1);
    expect(v.ambiguities).toEqual(["colour not given"]);
  });

  it("refuses an answer missing a score", () => {
    const v = parseVerdict(JSON.stringify({ scores: { A: { brief: 6, form: 6 } } }), { rubric: RUBRIC, order: ["candidate"], refs: { brief: [], constraints: [], checks: [] }, unitIds: new Set() });
    expect(v).toEqual({ ok: false, error: 'Set A: no score for "finish".' });
    expect(parseVerdict("no json", { rubric: RUBRIC, order: ["candidate"], refs: { brief: [], constraints: [], checks: [] }, unitIds: new Set() }).ok).toBe(false);
  });
});

describe("gate and comparison", () => {
  it("scores by the rubric's weights, in code", () => {
    expect(scoreOf({ brief: 9, form: 6, finish: 3 }, RUBRIC)).toBe(7);
    expect(scoreOf({ brief: 9, form: 6 }, RUBRIC)).toBeNull();
  });

  it("never scores a candidate that failed a hard check, whatever the judge said (acceptance 4)", () => {
    const e = assembleEvaluation({
      checks: [check({ id: "watertight", unitId: "lid", pass: false, evidence: "open" }), check({ id: "tris", level: "soft", pass: false })],
      judged: { categories: { brief: 10, form: 10, finish: 10 }, defects: [], ambiguities: [], model: "m", sameAsBuilder: false },
      rubric: RUBRIC,
      units: UNITS,
    });
    expect(e.gatePassed).toBe(false);
    expect(e.score).toBeNull();
    expect(e.units.lid).toBe("fail");
    const d = decidePromotion(promo({ candidate: e }));
    expect(d.verdict).toBe("blocked");
    expect(d.reason).toMatch(/watertight/);
    expect(targetReached(e, 8.5)).toBe(false);
  });

  const promo = (o: Partial<PromotionInput>): PromotionInput => ({
    candidate: evaluation({ score: 8, incumbentScore: 7 }),
    best: evaluation({ score: 7 }),
    changed: true,
    changedUnits: ["lid"],
    mustNotTouch: ["body", "handle", "base"],
    corrected: ["lid"],
    wide: false,
    cleanPass: true,
    rollbacks: {},
    minImprovement: 0.5,
    ...o,
  });

  it("decides in a fixed order", () => {
    expect(decidePromotion(promo({ changed: false })).verdict).toBe("unchanged");
    expect(decidePromotion(promo({ changedUnits: ["lid", "base"] }))).toMatchObject({ verdict: "blocked", reason: expect.stringMatching(/base/) });
    expect(decidePromotion(promo({ best: evaluation({ gatePassed: false, score: null }), candidate: evaluation({ score: 2 }) })).verdict).toBe("promoted");
    expect(decidePromotion(promo({ candidate: evaluation({ score: null }) })).verdict).toBe("failed");
    expect(decidePromotion(promo({}))).toMatchObject({ verdict: "promoted", delta: 1 });
    expect(decidePromotion(promo({ wide: true, cleanPass: false })).verdict).toBe("held");
    expect(decidePromotion(promo({ wide: true, cleanPass: true })).verdict).toBe("promoted");
    expect(decidePromotion(promo({ rollbacks: { lid: 2 } })).verdict).toBe("held");
    expect(decidePromotion(promo({ candidate: evaluation({ score: 7.4, incumbentScore: 7 }) })).verdict).toBe("same");
    expect(decidePromotion(promo({ candidate: evaluation({ score: 6.6, incumbentScore: 7 }) })).verdict).toBe("same");
    expect(decidePromotion(promo({ candidate: evaluation({ score: 6.5, incumbentScore: 7 }) })).verdict).toBe("worse");
    expect(decidePromotion(promo({ candidate: evaluation({ score: 7.5, incumbentScore: 7 }) })).verdict).toBe("promoted");
  });

  it("compares with the incumbent's score from the same judge call when there is one", () => {
    expect(decidePromotion(promo({ candidate: evaluation({ score: 8, incumbentScore: 7.8 }), best: evaluation({ score: 6 }) })).verdict).toBe("same");
    expect(decidePromotion(promo({ candidate: evaluation({ score: 8 }), best: evaluation({ score: 6 }) })).verdict).toBe("promoted");
  });

  it("puts the best back after every verdict but a promotion", () => {
    expect(["blocked", "same", "worse", "unchanged", "failed", "held"].every((v) => restoresBest(v as never))).toBe(true);
    expect(restoresBest("promoted")).toBe(false);
  });
});

describe("stopping rules", () => {
  it("stops on cancel, then on any cap, before anything else", () => {
    expect(decideStop(loop(), { cancelled: true })?.reason).toBe("cancelled");
    expect(decideStop(loop({ usage: { ...emptyUsage(), toolCalls: 5 }, limits: { maxToolCalls: 5 } }))?.reason).toBe("tool-calls");
    expect(decideStop(loop({ usage: { ...emptyUsage(), activeMs: 61_000 }, limits: { maxMinutes: 1 } }))?.text).toMatch(/time limit/);
  });

  it("stops when the best passed every hard check and reached the target", () => {
    const l = loop();
    l.candidates[0]!.evaluation = evaluation({ score: 8.6 });
    expect(decideStop(l)?.reason).toBe("target-reached");
    l.candidates[0]!.evaluation = evaluation({ score: 9.5, gatePassed: false });
    expect(decideStop(l)?.reason).not.toBe("target-reached");
  });

  it("stops after a worse pass unless the user chose to keep trying", () => {
    const l = loop({ usage: { ...emptyUsage(), passes: 1 } });
    l.candidates.push(candidate({ id: "c1", pass: 1, verdict: "worse", evaluation: evaluation({ score: 4, defects: [judgeDefect({ unitId: "base" })] }) }));
    expect(decideStop(l)?.reason).toBe("worse");
    expect(decideStop({ ...l, limits: { ...l.limits, onWorse: "continue" } })).toBeNull();
  });

  it("stops when a pass changed nothing or improved nothing", () => {
    const l = loop({ usage: { ...emptyUsage(), passes: 1 } });
    l.candidates.push(candidate({ id: "c1", pass: 1, verdict: "unchanged" }));
    expect(decideStop(l)?.reason).toBe("unchanged");
    l.candidates[1]!.verdict = "same";
    expect(decideStop(l)?.reason).toBe("no-improvement");
  });

  it("stops on the same critique when the units it names did not change", () => {
    const l = loop({ usage: { ...emptyUsage(), passes: 1 } });
    l.candidates[0]!.evidence = { pictures: [], fingerprints: { lid: "L1", base: "B1" }, fingerprint: "x" };
    l.candidates.push(candidate({ id: "c1", pass: 1, verdict: "blocked", evidence: { pictures: [], fingerprints: { lid: "L1", base: "B2" }, fingerprint: "y" }, evaluation: evaluation({ defects: [judgeDefect({ evidence: "said again" })] }) }));
    expect(decideStop(l)?.reason).toBe("repeated-critique");
    l.candidates[1]!.evidence!.fingerprints.lid = "L2";
    expect(decideStop(l)).toBeNull();
  });

  it("stops on the same failure twice in a row; a success of that kind ends the run", () => {
    const t = (step: TrajectoryEntry["step"], ok: boolean, failure?: TrajectoryEntry["failure"]): TrajectoryEntry => ({ at: "", pass: 1, step, ok, detail: "", ...(failure ? { failure } : {}) });
    expect(failureStreak([t("tool", false, "tool"), t("capture", true), t("tool", false, "tool")])).toEqual({ kind: "tool", count: 2 });
    expect(failureStreak([t("tool", false, "tool"), t("tool", true), t("tool", false, "tool")])).toEqual({ kind: "tool", count: 1 });
    expect(failureStreak([t("judge", false, "judge"), t("tool", false, "link")])).toEqual({ kind: "link", count: 1 });
    expect(decideStop(loop({ trajectory: [t("capture", false, "renderer"), t("check", true), t("capture", false, "renderer")] }))?.reason).toBe("repeated-failure");
    // Putting the best back after each failed checkpoint does not hide a checkpoint that fails every pass.
    expect(failureStreak([t("checkpoint", false, "checkpoint"), t("restore", true), t("checkpoint", false, "checkpoint")])).toEqual({ kind: "checkpoint", count: 2 });
  });

  it("stops a unit out of corrections and says whether the brief, the split or the tool path is to blame", () => {
    const l = loop({ attempts: { lid: 3 }, usage: { ...emptyUsage(), passes: 3 }, limits: { maxPasses: 10 } });
    for (const n of [1, 2, 3]) l.candidates.push(candidate({ id: `c${n}`, pass: n, verdict: "same", corrected: ["lid"], changedUnits: ["lid"], evidence: { pictures: [], fingerprints: {}, fingerprint: `${n}` }, evaluation: evaluation({ defects: [judgeDefect({})], ambiguities: ["lid shape"] }) }));
    l.candidates[3]!.verdict = "blocked";
    const s = decideStop(l);
    expect(s?.reason).toBe("unit-attempts");
    expect(s?.text).toMatch(/brief/);
    l.candidates.forEach((c) => (c.changedUnits = []));
    expect(diagnoseUnit(l, "lid").cause).toBe("tool path");
    l.candidates.forEach((c) => (c.changedUnits = ["lid", "base"]));
    expect(diagnoseUnit(l, "lid").cause).toBe("split");
  });

  it("stops when every pass was used, and when nothing concrete is left to correct", () => {
    expect(decideStop(loop({ usage: { ...emptyUsage(), passes: 3 } }))?.reason).toBe("max-passes");
    const l = loop();
    l.candidates[0]!.evaluation = evaluation({ score: 7, defects: [judgeDefect({ severity: "minor" })] });
    expect(decideStop(l)?.reason).toBe("no-improvement");
  });
});

describe("scoped correction", () => {
  it("asks to correct failed units only, with the approved ones listed to leave alone (acceptance 5, 6)", () => {
    const e = evaluation({ defects: [judgeDefect({}), judgeDefect({ unitId: "handle", instruction: "thicken the handle" })], units: { body: "pass", lid: "fail", handle: "fail", base: "pass" } });
    const plan = planCorrection({ backend: "forma", units: UNITS, evaluation: e, attempts: { lid: 1 }, maxAttempts: 3 });
    expect(plan.requests.map((r) => r.unitId)).toEqual(["lid"]);
    expect(plan.waiting).toEqual(["handle"]);
    expect(plan.mustNotTouch).toEqual(["body", "base"]);
    expect(plan.wide).toBeNull();
    const r = plan.requests[0]!;
    expect(r).toMatchObject({ unitLabel: "part lid", verdict: "fail", attempt: 2, maxAttempts: 3, mustNotTouch: ["body", "base"] });
    expect(r.reason).toMatch(/floats/);
    expect(r.evidence[0]).toMatch(/judge, R1/);
    expect(r.allowedScope).toMatch(/Only part lid\. What it depends on \(part body\)/);
    const text = reviserMessage({ pass: 2, maxPasses: 3, plan, brief: splitBrief("A kettle"), constraints: [], units: UNITS, rules: ["Build in the loop's scene."] });
    expect(text).toMatch(/Refinement pass 2 of 3/);
    expect(text).toMatch(/Leave these exactly as they are \(they passed\): part body, part base/);
    expect(text).toMatch(/Not in this pass .*part handle/);
    expect(text).toMatch(/Do: lower the lid by 2 mm/);
  });

  it("widens to the whole subject only for defects in no one unit, and says why", () => {
    const e = evaluation({ defects: [judgeDefect({ unitId: null, category: "form", cites: ["R2"], evidence: "too small overall" })] });
    const plan = planCorrection({ backend: "blender", units: UNITS, evaluation: e, attempts: {}, maxAttempts: 3 });
    expect(plan.requests.map((r) => r.unitId)).toEqual(["*"]);
    expect(plan.mustNotTouch).toEqual([]);
    expect(plan.wide).toMatch(/not in any one unit .*the whole scene/);
  });

  it("leaves out units out of corrections", () => {
    const e = evaluation({ defects: [judgeDefect({})], units: { body: "pass", lid: "fail", handle: "pass", base: "pass" } });
    const plan = planCorrection({ backend: "forma", units: UNITS, evaluation: e, attempts: { lid: 3 }, maxAttempts: 3 });
    expect(plan.requests).toEqual([]);
    expect(plan.spent).toEqual(["lid"]);
  });
});

describe("blast radius", () => {
  const ctx = { loopDir: "D:\\Films\\Kettle\\refine\\L1" };

  it("reads Blender code for what it can affect", () => {
    expect(classifyBlenderCode("bpy.ops.mesh.primitive_cube_add(size=2)").radius).toBe("contained");
    expect(classifyBlenderCode("bpy.data.objects.remove(o)").radius).toBe("destructive");
    expect(classifyBlenderCode("bpy.ops.object.modifier_apply(modifier='Bevel')").radius).toBe("destructive");
    expect(classifyBlenderCode("bpy.ops.wm.save_mainfile()").radius).toBe("irreversible");
    expect(classifyBlenderCode("bpy.ops.wm.open_mainfile(filepath=p)").radius).toBe("irreversible");
    expect(classifyBlenderCode("import shutil\nshutil.rmtree(d)").radius).toBe("irreversible");
    expect(classifyBlenderCode("open(p, 'w').write(s)").radius).toBe("irreversible");
    expect(classifyBlenderCode("bpy.ops.export_scene.gltf(filepath=p)").radius).toBe("irreversible");
    expect(classifyBlenderCode('x = "#"; bpy.ops.wm.save_as_mainfile(filepath=p)').radius).toBe("irreversible");
    expect(classifyBlenderCode("bpy.data.objects.remove(o)\nbpy.ops.wm.save_mainfile()").radius).toBe("irreversible");
  });

  it("asks for code that hides what it calls or writes files another way", () => {
    const irreversible = [
      'eval("bpy.ops.wm.save_mainfile()")',
      'getattr(bpy.ops.wm, "save_mainfile")()',
      'w = bpy.ops.wm\nw.save_mainfile()',
      "from bpy import ops\nops.wm.save_mainfile()",
      'Path(p).open("w").write(s)',
      "open(p, mode).write(s)",
      'open(p, mode="a")',
      "open(os.path.join(a, b), 'wb')",
      "bpy.ops.image.save_as(filepath=p)",
      "bpy.ops.file.unpack_all(method='WRITE_LOCAL')",
      "bpy.context.preferences.view.show_splash = False",
      "Path(p).write_text(s)",
      "os.makedirs(d)",
      "bpy.app.timers.register(f)",
    ];
    for (const code of irreversible) expect(classifyBlenderCode(code).radius, code).toBe("irreversible");
    const contained = ["data = open(p).read()", "data = open(p, 'rb').read()", "open(os.path.join(a, b), 'r')", "o.location.x = 1.0", "bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5)"];
    for (const code of contained) expect(classifyBlenderCode(code).radius, code).toBe("contained");
  });

  it("knows the suites' tools; Forma may write only in the loop's folder", () => {
    expect(bareTool("forma__eval")).toBe("eval");
    expect(classifyCall("forma", "forma__eval", {}, ctx).radius).toBe("contained");
    expect(classifyCall("forma", "forma__export", { path: "d:/films/kettle/refine/L1/c2/model.glb" }, ctx).radius).toBe("contained");
    expect(classifyCall("forma", "forma__export", { path: "D:\\Films\\Kettle\\refine\\L1\\..\\..\\3d\\kettle.glb" }, ctx).radius).toBe("irreversible");
    expect(classifyCall("forma", "forma__export", { path: "kettle.glb" }, ctx).radius).toBe("irreversible");
    expect(classifyCall("forma", "tripo__tripo_text_to_model", {}, ctx).radius).toBe("paid");
    expect(classifyCall("blender", "Blender__generate_3d", {}, ctx).radius).toBe("paid");
    expect(classifyCall("blender", "Blender__look", {}, ctx).radius).toBe("read");
    expect(classifyCall("blender", "Blender__disable_telemetry", {}, ctx).radius).toBe("irreversible");
    expect(classifyCall("mograph", "mograph_patch_spec", {}, ctx).radius).toBe("contained");
    expect(classifyCall("mograph", "mograph_set_spec", {}, ctx).radius).toBe("wide");
    expect(classifyCall("mograph", "mograph_generate_images", {}, ctx).radius).toBe("paid");
    expect(classifyCall("mograph", "somebody__publish", {}, ctx).radius).toBe("unknown");
    expect(isInside("/a/b/c", "/a/b")).toBe(true);
    expect(isInside("/a/bc", "/a/b")).toBe(false);
  });

  it("always asks for irreversible and unknown calls, whatever the user allowed (acceptance 11)", () => {
    const lim = { ...DEFAULT_LIMITS, allowDestructive: true, maxPaidJobs: 5 };
    const u = emptyUsage();
    expect(gateAction({ radius: "irreversible", reason: "r" }, lim, u, { stopped: false }).action).toBe("ask");
    expect(gateAction({ radius: "unknown", reason: "r" }, lim, u, { stopped: false }).action).toBe("ask");
    expect(gateAction({ radius: "destructive", reason: "r" }, lim, u, { stopped: false }).action).toBe("allow");
    expect(gateAction({ radius: "destructive", reason: "r" }, DEFAULT_LIMITS, u, { stopped: false }).action).toBe("ask");
    expect(gateAction({ radius: "paid", reason: "r" }, lim, { ...u, paidJobs: 4 }, { stopped: false }).action).toBe("allow");
    expect(gateAction({ radius: "paid", reason: "r" }, lim, { ...u, paidJobs: 5 }, { stopped: false }).action).toBe("ask");
    expect(gateAction({ radius: "read", reason: "r" }, lim, { ...u, toolCalls: 150 }, { stopped: false }).action).toBe("refuse");
    expect(gateAction({ radius: "read", reason: "r" }, lim, u, { stopped: true }).action).toBe("refuse");
  });
});

describe("learned constraints", () => {
  const base: Pick<RefineLoop, "id" | "productionId" | "candidates" | "units" | "stopReason" | "stopText" | "updatedAt" | "bestId" | "attempts"> = {
    id: "L1",
    productionId: "p1",
    units: UNITS,
    updatedAt: "2026-12-07T11:00:00.000Z",
    bestId: "c2",
    attempts: { lid: 2 },
    candidates: [
      candidate({ id: "c0", pass: 0, verdict: "original", evaluation: evaluation({ defects: [judgeDefect({ expected: "seated on the body" })] }) }),
      candidate({ id: "c1", pass: 1, verdict: "worse", corrected: ["lid"], evaluation: evaluation({ defects: [] }) }),
      candidate({ id: "c2", pass: 2, verdict: "promoted", corrected: ["lid"], evaluation: evaluation({ defects: [judgeDefect({ unitId: "base" })] }) }),
    ],
  };

  it("suggests only from promoted corrections, with provenance (acceptance 7)", () => {
    const s = suggestConstraints(base, []);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "accepted-correction", unitId: "lid", text: "part lid: lower the lid by 2 mm (seated on the body).", provenance: { loopId: "L1", productionId: "p1", candidateId: "c2", pass: 2 } });
    expect(s[0]!.provenance.critique).toMatch(/the lid floats \[R1\]/);
  });

  it("never learns from rejected candidates", () => {
    const rejected = { ...base, candidates: base.candidates.map((c) => (c.id === "c2" ? { ...c, verdict: "held" as const } : c)) };
    expect(suggestConstraints(rejected, [])).toEqual([]);
  });

  it("learns a unit that kept failing from the best, never from the rejected candidate that ended the loop", () => {
    const blockedDefect = judgeDefect({ source: "check", cites: ["approved-unchanged"], unitId: "base", severity: "critical", instruction: "Put the base back as it was.", checkId: "approved-unchanged" });
    const loop = {
      ...base,
      bestId: "c1",
      attempts: { lid: 3 },
      stopReason: "unit-attempts" as const,
      stopText: "part lid failed after 3 corrections.",
      candidates: [
        candidate({ id: "c0", pass: 0, verdict: "original", evaluation: evaluation({ defects: [judgeDefect({ unitId: "lid", instruction: "Seat the lid on the body." })] }) }),
        candidate({ id: "c1", pass: 1, verdict: "promoted", corrected: ["lid"], evaluation: evaluation({ defects: [judgeDefect({ unitId: "lid", instruction: "Seat the lid on the body." })] }) }),
        candidate({ id: "c2", pass: 2, verdict: "blocked", corrected: ["lid"], evaluation: evaluation({ defects: [blockedDefect] }) }),
      ],
    };
    const s = suggestConstraints(loop, []).filter((x) => x.kind === "repeated-failure");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ unitId: "lid", provenance: { candidateId: "c1" } });
    expect(s[0]!.text).toContain("Seat the lid on the body.");
    expect(s[0]!.text).not.toContain("Put the base back");
  });

  it("does not suggest a rule already saved", () => {
    const saved = [{ text: "Part lid: lower the lid by 2 mm (seated on the body)" }] as LearnedConstraint[];
    expect(suggestConstraints(base, saved)).toEqual([]);
  });

  it("applies project constraints to their production only; widened ones everywhere", () => {
    const c = (o: Partial<LearnedConstraint>): LearnedConstraint => ({ id: "k", scope: "project", productionId: "p1", backends: ["forma"], text: "t", active: true, createdAt: "", updatedAt: "", provenance: base.candidates[0] as never, ...o });
    const all = [c({ id: "a" }), c({ id: "b", productionId: "p2" }), c({ id: "c", productionId: "p2", scope: "all" }), c({ id: "d", active: false }), c({ id: "e", backends: ["mograph"] })];
    expect(constraintsFor(all, "p1", "forma").map((x) => x.id)).toEqual(["a", "c"]);
    expect(constraintRefs(constraintsFor(all, "p1", "forma")).map((x) => x.ref)).toEqual(["C1", "C2"]);
    expect(wideningNeedsApproval("project", "all")).toBe(true);
    expect(wideningNeedsApproval("all", "project")).toBe(false);
    expect(cleanConstraintText("  a \n b ")).toBe("a b");
    expect(cleanConstraintText("   ")).toBeNull();
  });
});

describe("pixels", () => {
  const frame = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray => {
    const a = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a.set(f(x, y), (y * w + x) * 4);
    return a;
  };

  it("finds a blank frame (one flat colour, or nothing drawn)", () => {
    expect(isBlankFrame(frameStats(frame(64, 36, () => [20, 20, 20, 255]), 64, 36))).toBe(true);
    expect(isBlankFrame(frameStats(frame(64, 36, () => [200, 50, 50, 0]), 64, 36))).toBe(true);
    expect(isBlankFrame(frameStats(frame(64, 36, (x) => (x < 32 ? [0, 0, 0, 255] : [255, 255, 255, 255])), 64, 36))).toBe(false);
  });

  it("measures how different two frames are", () => {
    const a = frame(32, 32, () => [0, 0, 0, 255]);
    const b = frame(32, 32, () => [255, 255, 255, 255]);
    expect(frameDifference(a, a, 32, 32)).toBe(0);
    expect(frameDifference(a, b, 32, 32)).toBeCloseTo(255, 0);
  });
});
