// @vitest-environment jsdom
/**
 * The refinement loop panel (tasks/todo.md, Refinement loops, R6), with a stand-in `window.cascade` whose answers are
 * built the way main's handlers build them (the estimate from the real `estimateLoop`, loops shaped as the controller
 * saves them):
 *   - setup: the defaults and their ranges, the estimate and how each cost is known, "the judge is the builder's own
 *     model" note, Start refused with its reason, Start sending the edited limits;
 *   - a running loop: pass n of max, elapsed time, money with how it is known, the newest candidate, progress lines,
 *     Stop; waiting (Run next pass, Use it / Keep the best) and interrupted (Resume);
 *   - history: every candidate, the best and the starting point labelled, worse and blocked kept; Restore, Accept
 *     (replace / new) and Continue with a new loop call main;
 *   - learned rules: suggestions saved, edited then saved, dismissed; saved rules edited, switched off, deleted, used
 *     in every production and back;
 *   - live: a "loop" event replaces the loop, an "open-setup" event opens the setup pre-filled;
 *   - where it is mounted: Mograph Suite's Refine tab (and a Generations row's job), 3D Suite's Forma model panel and
 *     the Blender scene card.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RefineEstimateRequest, RefineStartRequest } from "../src/shared/ipc.js";
import { DEFAULT_LIMITS, emptyUsage, estimateLoop, normalizeLimits } from "../src/shared/refine/limits.js";
import type { Candidate, CheckResult, Defect, Evaluation, LearnedConstraint, RefineEvent, RefineLimits, RefineLoop } from "../src/shared/refine/types.js";
import { COST_HOW_WORDS, COST_KINDS, MONEY_KIND_WORDS, STOP_WORDS, VERDICT_WORDS } from "../src/shared/refine/words.js";
import { formatTokens } from "../src/shared/usage.js";
import { RefinePanel } from "../src/renderer/src/components/refine/RefinePanel.js";
import { askedBrief, defaultBrief, refinePictureUrl } from "../src/renderer/src/components/refine/refine-format.js";
import { jobSuite, mographTab } from "../src/renderer/src/components/production/queue-format.js";
import { Model3dWorkspace } from "../src/renderer/src/model3d/Model3dWorkspace.js";
import { MographWorkspace } from "../src/renderer/src/mograph/MographWorkspace.js";
import { starterSpec } from "../src/shared/mograph/spec.js";
import type { MographEventIpc, MographProjectView } from "../src/shared/mograph/types.js";
import type { Model3dAsk, Model3dModel, Model3dView } from "../src/shared/model3d.js";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";

const confirms = vi.hoisted(() => ({ asked: [] as string[], answer: true }));
vi.mock("../src/renderer/src/components/ConfirmDialog.js", () => ({
  confirmDestructive: async (o: { title: string }) => {
    confirms.asked.push(o.title);
    return confirms.answer;
  },
}));
vi.mock("../src/renderer/src/mograph/StageView.js", () => ({ StageView: () => null }));
class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;

// ---- fixtures ---------------------------------------------------------------------------------------------------------

const AT = "2026-12-07T10:00:00.000Z";
const later = (s: number): string => new Date(Date.parse(AT) + s * 1000).toISOString();
const BUILDER = "anthropic/claude-sonnet";
const RATES = { input: 3, output: 15 };

const check = (id: string, pass: boolean, unitId?: string, label = id): CheckResult => ({ id, label, ...(unitId ? { unitId } : {}), pass, level: "hard", evidence: pass ? "ok" : "12 open edges" });
const lidFloats: Defect = { unitId: "lid", category: "fit", severity: "major", source: "judge", cites: ["R1"], evidence: "The lid floats 4 mm above the body.", instruction: "Lower the lid onto the rim." };
const evaluation = (score: number | null, over: Partial<Evaluation> = {}): Evaluation => ({ gatePassed: true, checks: [check("glb-parses", true, undefined, "The GLB opens"), check("watertight", true, "body", "Closed solid")], score, categories: {}, defects: [], ambiguities: [], units: {}, ...over });
const pics = (id: string) => ({ pictures: [{ file: `${id}/front.png`, label: "front" }, { file: `${id}/top.png`, label: "top" }], fingerprints: {}, fingerprint: id });
const cand = (id: string, pass: number, verdict: Candidate["verdict"], over: Partial<Candidate> = {}): Candidate => ({ id, pass, at: later(pass * 60), checkpoint: { dir: id, files: [] }, evidence: pics(id), verdict, reason: "", corrected: [], changedUnits: [], changes: [], ...over });

function loopOf(over: Partial<RefineLoop> = {}): RefineLoop {
  return {
    id: "loop-1",
    productionId: "prod-1",
    backend: "forma",
    subject: { id: "kettle", label: "kettle" },
    brief: "A copper kettle, 24 cm tall.",
    limits: { ...DEFAULT_LIMITS },
    usage: emptyUsage(),
    status: "running",
    createdAt: AT,
    updatedAt: AT,
    units: [
      { id: "body", label: "part body", kind: "part", dependsOn: [] },
      { id: "lid", label: "part lid", kind: "part", dependsOn: ["body"], why: { body: "contact" } },
    ],
    attempts: {},
    rollbacks: {},
    candidates: [],
    bestId: "c0",
    currentId: "c0",
    judge: { model: BUILDER, sameAsBuilder: true },
    constraints: [],
    trajectory: [],
    paidCalls: [],
    suggestions: [],
    ...over,
  };
}

/** A loop that ran its three passes: c1 better, c2 worse, c3 blocked by a check. */
function finished(over: Partial<RefineLoop> = {}): RefineLoop {
  return loopOf({
    status: "stopped",
    stopReason: "max-passes",
    stopText: "It used all 3 passes; the best is pass 1.",
    updatedAt: later(600),
    usage: { ...emptyUsage(), passes: 3, activeMs: 412_000, tokens: 182_000, usdExact: 0.31, modelCalls: 7, toolCalls: 41 },
    bestId: "c1",
    currentId: "c1",
    candidates: [
      cand("c0", 0, "original", { reason: "The starting point.", evaluation: evaluation(6, { defects: [lidFloats] }) }),
      cand("c1", 1, "promoted", { reason: "Better by 1.00 points.", corrected: ["lid"], changedUnits: ["lid"], changes: ["part lid: moved down 4 mm"], evaluation: evaluation(7, { incumbentScore: 6 }) }),
      cand("c2", 2, "worse", { reason: "Worse by 0.80 points; the best was put back.", corrected: ["body"], evaluation: evaluation(6.2, { incumbentScore: 7 }) }),
      cand("c3", 3, "blocked", { reason: "A hard check failed: Closed solid (part body).", corrected: ["body"], evaluation: evaluation(null, { gatePassed: false, checks: [check("glb-parses", true, undefined, "The GLB opens"), check("watertight", false, "body", "Closed solid")] }) }),
    ],
    suggestions: [{ id: "s1", text: "part lid: Lower the lid onto the rim.", kind: "accepted-correction", unitId: "lid", provenance: { loopId: "loop-1", productionId: "prod-1", candidateId: "c1", pass: 1, critique: "The lid floats 4 mm above the body. [R1]", at: later(60) } }],
    ...over,
  });
}

const rule = (id: string, over: Partial<LearnedConstraint> = {}): LearnedConstraint => ({
  id,
  scope: "project",
  productionId: "prod-1",
  backends: ["forma"],
  text: `Rule ${id}`,
  active: true,
  createdAt: AT,
  updatedAt: AT,
  provenance: { loopId: "loop-0", productionId: "prod-1", candidateId: "c2", pass: 2, critique: "The spout was too thin.", at: AT },
  ...over,
});

// ---- the stand-in main ------------------------------------------------------------------------------------------------

let host: HTMLElement;
let root: Root;
let calls: Array<[string, ...unknown[]]>;
let loops: RefineLoop[];
let rules: LearnedConstraint[];
let listeners: Array<(e: RefineEvent) => void>;
let sees: (model: string) => boolean;
let mographListeners: Array<(e: MographEventIpc) => void>;

function installCascade(extra: Record<string, unknown> = {}): void {
  const answer = (id: string, change: (l: RefineLoop) => RefineLoop): RefineLoop => {
    const i = loops.findIndex((l) => l.id === id);
    loops[i] = change(loops[i]!);
    return loops[i]!;
  };
  (window as unknown as { cascade: unknown }).cascade = {
    listRefineLoops: async (pid: string) => loops.filter((l) => l.productionId === pid),
    getRefineLoop: async (id: string) => loops.find((l) => l.id === id) ?? null,
    // As register.ts: the limits normalized, the builder's rates, the judge the builder's unless one is named.
    estimateRefineLoop: async (req: RefineEstimateRequest) => {
      calls.push(["estimate", req]);
      const limits = normalizeLimits({ ...req.limits });
      const judge = req.judgeModel?.trim() || BUILDER;
      return { estimate: estimateLoop(req.backend, limits, RATES, req.goalPictures ?? 0), limits, builder: BUILDER, judge, sameAsBuilder: judge === BUILDER, judgeSees: sees(judge), builderSees: sees(BUILDER) };
    },
    startRefineLoop: async (req: RefineStartRequest) => {
      calls.push(["start", req]);
      const made = loopOf({ id: "loop-new", backend: req.backend, subject: req.subject, brief: req.brief, limits: normalizeLimits({ ...req.limits }), createdAt: later(900), updatedAt: later(900), judge: { model: req.judgeModel ?? BUILDER, sameAsBuilder: !req.judgeModel || req.judgeModel === BUILDER } });
      loops.push(made);
      return made;
    },
    stopRefineLoop: async (id: string) => {
      calls.push(["stop", id]);
      return answer(id, (l) => ({ ...l, status: "stopped", stopReason: "cancelled", stopText: "Stopped by you. The best so far is kept.", pending: undefined, updatedAt: later(700) }));
    },
    approveRefinePass: async (id: string) => {
      calls.push(["approve", id]);
      return answer(id, (l) => ({ ...l, status: "running", pending: undefined, updatedAt: later(700) }));
    },
    resolveRefineHeld: async (id: string, use: boolean) => {
      calls.push(["held", id, use]);
      return answer(id, (l) => ({ ...l, status: "running", pending: undefined, updatedAt: later(700) }));
    },
    resumeRefineLoop: async (id: string) => {
      calls.push(["resume", id]);
      return answer(id, (l) => ({ ...l, status: "running", updatedAt: later(700) }));
    },
    restoreRefineCandidate: async (id: string, cid: string) => {
      calls.push(["restore", id, cid]);
      return answer(id, (l) => ({ ...l, currentId: cid, updatedAt: later(700) }));
    },
    acceptRefineCandidate: async (id: string, cid: string, how: "replace" | "new") => {
      calls.push(["accept", id, cid, how]);
      return answer(id, (l) => ({ ...l, status: "accepted", currentId: cid, accepted: { candidateId: cid, at: later(700), how, target: how === "replace" ? "kettle" : "kettle-2" }, updatedAt: later(700) }));
    },
    continueRefineLoop: async (id: string, limits?: Partial<RefineLimits>, brief?: string, candidateId?: string) => {
      calls.push(["continue", id, limits, brief, candidateId]);
      const old = loops.find((l) => l.id === id)!;
      const made = loopOf({ id: "loop-next", continuedFrom: id, brief: brief ?? old.brief, limits: normalizeLimits({ ...old.limits, ...limits }), createdAt: later(950), updatedAt: later(950) });
      loops.push(made);
      return made;
    },
    listRefineConstraints: async () => rules,
    saveRefineSuggestion: async (loopId: string, sid: string, text?: string) => {
      calls.push(["saveSuggestion", loopId, sid, text]);
      const s = loops.find((l) => l.id === loopId)!.suggestions.find((x) => x.id === sid)!;
      rules = [...rules, rule(`k-${sid}`, { text: text ?? s.text, provenance: s.provenance })];
      answer(loopId, (l) => ({ ...l, suggestions: l.suggestions.filter((x) => x.id !== sid) }));
      return rules;
    },
    dismissRefineSuggestion: async (loopId: string, sid: string) => {
      calls.push(["dismissSuggestion", loopId, sid]);
      return answer(loopId, (l) => ({ ...l, suggestions: l.suggestions.filter((x) => x.id !== sid), updatedAt: later(800) }));
    },
    updateRefineConstraint: async (id: string, patch: { text?: string; active?: boolean }) => {
      calls.push(["updateConstraint", id, patch]);
      rules = rules.map((c) => (c.id === id ? { ...c, ...patch } : c));
      return rules;
    },
    deleteRefineConstraint: async (id: string) => {
      calls.push(["deleteConstraint", id]);
      rules = rules.filter((c) => c.id !== id);
      return rules;
    },
    setRefineConstraintScope: async (id: string, scope: "project" | "all") => {
      calls.push(["scope", id, scope]);
      rules = rules.map((c) => (c.id === id ? { ...c, scope } : c));
      return rules;
    },
    onRefineEvent: (cb: (e: RefineEvent) => void) => {
      listeners.push(cb);
      return () => void (listeners = listeners.filter((l) => l !== cb));
    },
    listModels: async () => ({ ok: true, models: [{ id: BUILDER, vision: true }, { id: "text-only", vision: false }, { id: "openai/gpt-vision", vision: true }] }),
    ...extra,
  };
}

beforeEach(() => {
  calls = [];
  loops = [];
  rules = [];
  listeners = [];
  mographListeners = [];
  sees = () => true;
  confirms.asked = [];
  confirms.answer = true;
  installCascade();
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

// ---- page helpers -----------------------------------------------------------------------------------------------------

const $ = <T extends Element = HTMLElement>(sel: string, inside: ParentNode = host): T | null => inside.querySelector<T>(sel);
const tid = <T extends Element = HTMLElement>(id: string, inside: ParentNode = host): T | null => $<T>(`[data-testid="${id}"]`, inside);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function click(el: Element | null): Promise<void> {
  expect(el, "the element to click").not.toBeNull();
  await act(async () => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await settle();
}
async function type(el: HTMLElement | null, text: string): Promise<void> {
  expect(el, "the field to type in").not.toBeNull();
  await act(async () => {
    if (el!.tagName === "INPUT" || el!.tagName === "TEXTAREA") {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    } else {
      // A prompt box (contenteditable): its words, the caret at their end, then the input event it listens for.
      el!.textContent = text;
      const r = document.createRange();
      if (el!.firstChild) r.setStart(el!.firstChild, text.length);
      else r.setStart(el!, 0);
      r.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(r);
    }
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
/** The loop's brief: a prompt box with the @ menu (2026-12-08), inside the field's wrapper. */
const briefBox = (): HTMLElement | null => $<HTMLElement>('[data-testid="refine-brief"] [role="textbox"]');
const briefText = (): string | null | undefined => briefBox()?.textContent;
const emit = (e: RefineEvent): Promise<void> => act(async () => listeners.forEach((l) => l(e)));
const buttonNamed = (text: string, inside: ParentNode = host): HTMLButtonElement | undefined => [...inside.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
const limitInput = (key: string) => tid<HTMLInputElement>(`refine-limit-${key}`);

async function mountPanel(props: Partial<Parameters<typeof RefinePanel>[0]> = {}): Promise<void> {
  await act(async () => root.render(createElement(RefinePanel, { productionId: "prod-1", backend: "forma", subject: { id: "kettle", label: "kettle" }, defaultBrief: defaultBrief("forma", "kettle"), ...props })));
  await settle();
}

// ---- the tests --------------------------------------------------------------------------------------------------------

describe("setup", () => {
  it("opens with the defaults, the estimate, how each cost is known, and says the judge grades its own work", async () => {
    await mountPanel();
    expect(tid("refine-intro")!.textContent).toContain("It works on a copy");
    await click(tid("refine-setup-open"));
    expect(briefText()).toBe(defaultBrief("forma", "kettle"));
    expect(tid("refine-setup-subject")!.textContent).toBe("Forma model: kettle");
    // Every number at its default, with its range on the field.
    for (const key of ["maxPasses", "maxMinutes", "maxUsd", "maxTokens", "maxToolCalls", "maxPaidJobs", "targetScore", "minImprovement", "maxAttemptsPerUnit", "maxSameFailures"] as const) {
      expect(limitInput(key)!.value, key).toBe(String(DEFAULT_LIMITS[key]));
    }
    expect(limitInput("maxPasses")!.min).toBe("1");
    expect(limitInput("maxPasses")!.max).toBe("10");
    expect(tid<HTMLInputElement>("refine-approval-auto")!.checked).toBe(true);
    expect(tid<HTMLInputElement>("refine-worse-stop")!.checked).toBe(true);
    // Not a Blender loop: no switch for deleting objects.
    expect(tid("refine-destructive")).toBeNull();
    // The estimate is main's, for these limits and no judge named.
    const asked = calls.filter((c) => c[0] === "estimate").pop()![1] as RefineEstimateRequest;
    expect(asked).toEqual({ productionId: "prod-1", backend: "forma", limits: { ...DEFAULT_LIMITS } });
    const e = estimateLoop("forma", { ...DEFAULT_LIMITS }, RATES);
    const est = tid("refine-estimate")!.textContent!;
    expect(est).toContain(`If every pass runs: about ${formatTokens(e.tokens)} tokens, about $${e.usd!.toFixed(2)}`);
    expect(tid("refine-binding")!.textContent).toBe("All 3 passes fit within the money and token limits.");
    expect(tid("refine-same-judge")!.textContent).toBe("The judge is the builder's own model, so it grades its own work.");
    for (const k of COST_KINDS) expect(est).toContain(`${k.what}${COST_HOW_WORDS[k.how]}`);
    // Start says what it approves.
    expect(tid("refine-start")!.textContent).toBe("Start: 3 passes, up to $2.00");
    expect(tid<HTMLButtonElement>("refine-start")!.disabled).toBe(false);
    // The judge's list offers only models that see pictures.
    expect([...host.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"))).toEqual([BUILDER, "openai/gpt-vision"]);
  });

  it("Start sends the brief, the edited limits and the judge, then shows the new loop running", async () => {
    await mountPanel();
    await click(tid("refine-setup-open"));
    await type(briefBox(), "A copper kettle, 24 cm tall, with a bent spout.");
    await type(limitInput("maxPasses"), "5");
    await type(limitInput("maxUsd"), "4.5");
    await type(limitInput("maxPaidJobs"), "2");
    await click(tid("refine-approval-each"));
    await click(tid("refine-worse-continue"));
    await type(tid("refine-judge"), "openai/gpt-vision");
    // A judge other than the builder: no "grades its own work" note.
    expect(tid("refine-same-judge")).toBeNull();
    expect(tid("refine-start")!.textContent).toBe("Start: 5 passes, up to $4.50");
    await click(tid("refine-start"));
    const req = calls.find((c) => c[0] === "start")![1] as RefineStartRequest;
    expect(req).toEqual({
      productionId: "prod-1",
      backend: "forma",
      subject: { id: "kettle", label: "kettle" },
      brief: "A copper kettle, 24 cm tall, with a bent spout.",
      limits: { ...DEFAULT_LIMITS, maxPasses: 5, maxUsd: 4.5, maxPaidJobs: 2, approval: "each", onWorse: "continue" },
      judgeModel: "openai/gpt-vision",
    });
    expect(tid("refine-setup")).toBeNull();
    expect(tid("refine-loop")!.dataset.status).toBe("running");
    expect(tid("refine-judge-line")!.textContent).toBe("Judge: openai/gpt-vision");
  });

  it("Start is refused, with its reason, for an empty brief, a limit out of range or a judge that cannot see", async () => {
    sees = (m) => m !== "text-only";
    await mountPanel();
    await click(tid("refine-setup-open"));
    const start = () => tid<HTMLButtonElement>("refine-start")!;
    await type(briefBox(), "   ");
    expect(start().disabled).toBe(true);
    expect(tid("refine-blocked")!.textContent).toBe("Write what the result should be first (the brief).");
    await type(briefBox(), "A kettle.");
    await type(limitInput("maxPasses"), "40");
    expect(start().disabled).toBe(true);
    expect(tid("refine-blocked")!.textContent).toBe("Passes: between 1 and 10.");
    expect(limitInput("maxPasses")!.getAttribute("aria-invalid")).toBe("true");
    await type(limitInput("maxPasses"), "2");
    await type(tid("refine-judge"), "text-only");
    expect(start().disabled).toBe(true);
    expect(tid("refine-blocked")!.textContent).toBe("The judge's model (text-only) cannot see pictures: pick one that can.");
    await type(tid("refine-judge"), "");
    expect(start().disabled).toBe(false);
    expect(start().title).toContain("At most 2 passes, 20 min, $2.00");
  });

  it("says when the money limit is likely to stop the loop first, and a Blender loop has the switch for deleting objects", async () => {
    await mountPanel({ backend: "blender", subject: { id: "blender-scene", label: "Blender scene" }, defaultBrief: defaultBrief("blender", "Blender scene") });
    await click(tid("refine-setup-open"));
    await type(limitInput("maxUsd"), "0.5");
    expect(tid("refine-binding")!.textContent).toBe("The money limit ($0.50) is likely to stop it before every pass runs.");
    await click(tid("refine-destructive"));
    await click(tid("refine-start"));
    const req = calls.find((c) => c[0] === "start")![1] as RefineStartRequest;
    expect(req.limits).toMatchObject({ maxUsd: 0.5, allowDestructive: true });
    expect(req.subject).toEqual({ id: "blender-scene", label: "Blender scene" });
  });

  it("shows main's refusal to start (the subject is busy) and stays open", async () => {
    installCascade({
      startRefineLoop: async () => {
        throw new Error("Error invoking remote method 'refine:start': Error: 3D Suite is working for Metro: try again when it is done.");
      },
    });
    await mountPanel();
    await click(tid("refine-setup-open"));
    await click(tid("refine-start"));
    expect(tid("refine-setup-error")!.textContent).toBe("3D Suite is working for Metro: try again when it is done.");
    expect(tid("refine-setup")).not.toBeNull();
  });
});

describe("a loop as it runs", () => {
  it("shows the pass, the time, the money and how it is known, the newest candidate, progress lines, and Stop stops it", async () => {
    loops = [
      loopOf({
        usage: { ...emptyUsage(), passes: 1, activeMs: 65_000, tokens: 48_000, usdEstimated: 0.42, modelCalls: 3, toolCalls: 12 },
        candidates: [cand("c0", 0, "original", { evaluation: evaluation(6, { defects: [lidFloats] }) }), cand("c1", 1, "pending", { reason: "Being made.", corrected: ["lid"], evidence: undefined, checkpoint: undefined })],
      }),
    ];
    await mountPanel();
    expect(tid("refine-status")!.textContent).toBe("Running");
    expect(tid("refine-pass")!.textContent).toBe("Pass 1 of 3");
    expect(tid("refine-elapsed")!.textContent).toBe("1:05 of 20 min");
    expect(tid("refine-money")!.textContent).toBe(`$0.42 of $2.00 (${MONEY_KIND_WORDS.estimated})`);
    expect(tid("refine-tokens")!.textContent).toBe("48k of 1.5M");
    expect(tid("refine-tools")!.textContent).toBe("12 of 150");
    expect(tid("refine-correcting")!.textContent).toBe("Correcting: part lid");
    // While the pass is made, the critique it acts on (the best's first).
    expect(tid("refine-critique")!.textContent).toContain("part lid: The lid floats 4 mm above the body.");
    expect(tid("refine-critique")!.textContent).toContain("Fix: Lower the lid onto the rim.");
    expect(tid("refine-judge-line")!.textContent).toBe(`Judge: ${BUILDER} (the builder's own model)`);
    // No actions on candidates while it runs.
    expect(tid("refine-restore")).toBeNull();

    await emit({ type: "progress", loopId: "loop-1", line: "Forma: eval (part lid)" });
    await emit({ type: "progress", loopId: "loop-other", line: "not this loop" });
    expect(tid("refine-progress")!.textContent).toBe("Forma: eval (part lid)");

    // The candidate comes back judged: its checks, its score against the best, its own critique, what changed.
    const judged = loopOf({
      updatedAt: later(30),
      usage: { ...emptyUsage(), passes: 1, activeMs: 95_000, tokens: 60_000, usdExact: 0.2, usdEstimated: 0.3, modelCalls: 4, toolCalls: 15 },
      candidates: [
        cand("c0", 0, "original", { evaluation: evaluation(6, { defects: [lidFloats] }) }),
        cand("c1", 1, "promoted", { reason: "Better by 1.20 points.", corrected: ["lid"], changes: ["part lid: moved down 4 mm"], evaluation: evaluation(7.2, { incumbentScore: 6, defects: [{ ...lidFloats, evidence: "The lid sits 1 mm off centre.", instruction: "Centre the lid." }] }) }),
      ],
      bestId: "c1",
      currentId: "c1",
    });
    await emit({ type: "loop", loop: judged });
    expect(tid("refine-checks")!.textContent).toBe("Checks: 2 passed, 0 failed");
    expect(tid("refine-score")!.textContent).toBe("Score 7.2 of 10 (+1.20 against the best)");
    expect(tid("refine-critique")!.textContent).toContain("The lid sits 1 mm off centre.");
    expect(tid("refine-changes")!.textContent).toBe("part lid: moved down 4 mm");
    expect(tid("refine-money")!.textContent).toBe(`$0.50 of $2.00 (${MONEY_KIND_WORDS.mixed})`);
    expect(tid("refine-elapsed")!.textContent).toBe("1:35 of 20 min");

    await click(tid("refine-stop"));
    expect(calls).toContainEqual(["stop", "loop-1"]);
    expect(tid("refine-loop")!.dataset.status).toBe("stopped");
    expect(tid("refine-stop-reason")!.textContent).toBe(`${STOP_WORDS.cancelled}. Stopped by you. The best so far is kept.`);
  });

  it("the time ticks while it runs", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      vi.setSystemTime(new Date(AT));
      loops = [loopOf({ usage: { ...emptyUsage(), activeMs: 10_000 } })];
      await act(async () => root.render(createElement(RefinePanel, { productionId: "prod-1", backend: "forma", subject: { id: "kettle", label: "kettle" }, defaultBrief: "x" })));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(tid("refine-elapsed")).not.toBeNull());
      expect(tid("refine-elapsed")!.textContent).toBe("0:10 of 20 min");
      await act(async () => void vi.advanceTimersByTime(3000));
      expect(tid("refine-elapsed")!.textContent).toBe("0:13 of 20 min");
      // A saved figure a moment behind what was shown does not take the clock back.
      await act(async () => listeners.forEach((l) => l({ type: "loop", loop: loopOf({ updatedAt: later(3), usage: { ...emptyUsage(), activeMs: 12_500 } }) })));
      expect(tid("refine-elapsed")!.textContent).toBe("0:13 of 20 min");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waiting before a pass: Run next pass approves it; Stop ends it", async () => {
    loops = [loopOf({ status: "waiting", pending: { kind: "approve-pass", text: "The starting point is evaluated. Run pass 1 of 3?" }, candidates: [cand("c0", 0, "original", { evaluation: evaluation(6) })] })];
    await mountPanel();
    expect(tid("refine-status")!.textContent).toBe("Waiting for you");
    expect(tid("refine-waiting")!.textContent).toContain("The starting point is evaluated. Run pass 1 of 3?");
    await click(tid("refine-approve"));
    expect(calls).toContainEqual(["approve", "loop-1"]);
    expect(tid("refine-loop")!.dataset.status).toBe("running");
  });

  it("a better candidate that waits: Use it and Keep the best answer it", async () => {
    const held = () => loopOf({ status: "waiting", pending: { kind: "held-candidate", candidateId: "c1", text: "Better (+0.80), but the correction reached past one part; it waits for you." }, candidates: [cand("c0", 0, "original"), cand("c1", 1, "held")] });
    loops = [held()];
    await mountPanel();
    expect(tid("refine-waiting")!.textContent).toContain("it waits for you.");
    expect(tid("refine-stop")).not.toBeNull();
    await click(tid("refine-held-use"));
    expect(calls).toContainEqual(["held", "loop-1", true]);
    await act(async () => root.unmount());
    root = createRoot(host);
    loops = [held()];
    await mountPanel();
    await click(tid("refine-held-keep"));
    expect(calls).toContainEqual(["held", "loop-1", false]);
  });

  it("interrupted: Resume carries on; Accept is offered, Restore and Continue wait until the loop ends", async () => {
    loops = [loopOf({ status: "interrupted", stopText: "The app closed while it ran. Resume carries on with what is left of its budget.", candidates: [cand("c0", 0, "original", { evaluation: evaluation(6) })] })];
    await mountPanel();
    expect(tid("refine-interrupted")!.textContent).toContain("Resume carries on with what is left of its budget.");
    expect(tid<HTMLButtonElement>("refine-restore")!.disabled).toBe(true);
    expect(tid<HTMLButtonElement>("refine-restore")!.title).toBe("Stop the loop first: until it ends, its working copy holds the best.");
    expect(tid<HTMLButtonElement>("refine-continue")!.disabled).toBe(true);
    expect(tid<HTMLButtonElement>("refine-accept-new")!.disabled).toBe(false);
    await click(tid("refine-resume"));
    expect(calls).toContainEqual(["resume", "loop-1"]);
  });
});

describe("setup: goal pictures (2026-12-08)", () => {
  const REFS: PromptReference[] = [
    { id: "r1", name: "Crash Test Dummy", aliases: ["Dummy"], artwork: "cascade-media://prod-1/references/dummy.png" },
    { id: "r2", name: "Seat", artwork: "cascade-media://prod-1/references/seat.png" },
    { id: "r3", name: "Theme", artwork: "", media: "audio" },
  ];
  const pictureNames = (): string[] => [...host.querySelectorAll('[data-testid="refine-goal-picture"]')].map((li) => li.querySelector(".rf-goal-name")!.textContent!);
  const estimates = (): RefineEstimateRequest[] => calls.filter((c) => c[0] === "estimate").map((c) => c[1] as RefineEstimateRequest);

  it("shows the brief's tagged references and the pictures it opened with, each removable; Add picture… adds a reference; Start sends them, and the estimate counts them", async () => {
    await mountPanel({ defaultBrief: "Match what was asked in the 3D chat:\n- @[Dummy] in an A-Pose", goalPictures: [{ name: "side.png", path: "3d/pictures/attached-1.png" }], references: REFS });
    await click(tid("refine-setup-open"));
    // The tag (by its alias) shows the reference's picture; the attached one comes from the production's folder.
    expect(pictureNames()).toEqual(["Crash Test Dummy", "side.png"]);
    const imgs = [...host.querySelectorAll<HTMLImageElement>('[data-testid="refine-goal-picture"] img')].map((i) => i.getAttribute("src"));
    expect(imgs).toEqual(["cascade-media://prod-1/references/dummy.png", `cascade-media://prod-1/${encodeURIComponent("3d/pictures/attached-1.png")}`]);
    expect(tid("refine-goal-note")!.textContent).toBe("Sent to the builder and the judge with every pass.");
    expect(estimates().at(-1)!.goalPictures).toBe(2);
    // Remove the attached one; add a reference (the ones with a picture, not already in the goal).
    await click(host.querySelectorAll<HTMLButtonElement>('[data-testid="refine-goal-remove"]')[1]!);
    expect(pictureNames()).toEqual(["Crash Test Dummy"]);
    await click(tid("refine-goal-add"));
    expect([...host.querySelectorAll('[data-testid="refine-goal-option"]')].map((b) => b.textContent!.trim())).toEqual(["Seat"]);
    await click(tid("refine-goal-option"));
    expect(pictureNames()).toEqual(["Crash Test Dummy", "Seat"]);
    expect(tid("refine-goal-option")).toBeNull();
    // Every reference with a picture is in: nothing more to add.
    expect(tid<HTMLButtonElement>("refine-goal-add")!.disabled).toBe(true);
    // A tag typed into the brief adds its picture; taking it out of the brief takes it away.
    await type(briefBox(), "A dummy seated on @[Seat], like @[Crash Test Dummy].");
    expect(pictureNames()).toEqual(["Seat", "Crash Test Dummy"]);
    expect(estimates().at(-1)!.goalPictures).toBe(2);
    await click(tid("refine-start"));
    const req = calls.find((c) => c[0] === "start")![1] as RefineStartRequest;
    expect(req.brief).toBe("A dummy seated on @[Seat], like @[Crash Test Dummy].");
    expect(req.goal).toEqual([{ name: "Seat" }, { name: "Crash Test Dummy" }]);
  });

  it("none: the brief alone, and Start sends no goal; a builder that cannot see is told by name, and more than the cap is refused", async () => {
    await mountPanel({ references: REFS });
    await click(tid("refine-setup-open"));
    expect(tid("refine-goal-none")!.textContent).toBe("None: the loop goes by the brief's words. Tag a reference with @ in the brief, or add one.");
    expect(estimates().at(-1)!.goalPictures).toBeUndefined();
    await click(tid("refine-start"));
    expect((calls.find((c) => c[0] === "start")![1] as RefineStartRequest).goal).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(host);
    loops = [];
    // The builder cannot see pictures: the note says so (the judge must see, as before).
    sees = (m) => m !== BUILDER;
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `p${i}.png`, path: `3d/pictures/p${i}.png` }));
    await mountPanel({ references: REFS, goalPictures: many });
    await click(tid("refine-setup-open"));
    await type(tid("refine-judge"), "openai/gpt-vision");
    expect(tid("refine-goal-note")!.textContent).toBe(`Sent to the builder and the judge with every pass. The builder's model (${BUILDER}) cannot see pictures: it is given their names, and the judge sees them.`);
    expect(tid<HTMLButtonElement>("refine-start")!.disabled).toBe(true);
    expect(tid("refine-blocked")!.textContent).toBe("At most 6 goal pictures: remove 1.");
    await click(host.querySelector<HTMLButtonElement>('[data-testid="refine-goal-remove"]')!);
    expect(tid("refine-blocked")).toBeNull();
  });

  it("Continue keeps the loop's own goal pictures, from its folder, and they cannot be changed there", async () => {
    loops = [finished({ goal: { pictures: [{ name: "Crash Test Dummy", file: "goal/1-crash-test-dummy.png" }] } })];
    await mountPanel({ references: REFS, goalPictures: [{ name: "side.png", path: "3d/pictures/attached-1.png" }] });
    await click(tid("refine-continue", tid("refine-candidate-c1")!));
    expect(pictureNames()).toEqual(["Crash Test Dummy"]);
    expect(host.querySelector<HTMLImageElement>('[data-testid="refine-goal-picture"] img')!.getAttribute("src")).toBe(`cascade-media://prod-1/${encodeURIComponent(`refine/${loops[0]!.id}/goal/1-crash-test-dummy.png`)}`);
    expect(tid("refine-goal-remove")).toBeNull();
    expect(tid("refine-goal-add")).toBeNull();
    expect(tid("refine-goal-note")!.textContent).toBe("As in the loop it continues. Sent to the builder and the judge with every pass.");
  });
});

describe("history", () => {
  it("lists every candidate, newest first: the best, the current one and the starting point labelled; worse and blocked kept", async () => {
    loops = [finished()];
    await mountPanel();
    expect(tid("refine-stop-reason")!.textContent).toBe(`${STOP_WORDS["max-passes"]}. It used all 3 passes; the best is pass 1.`);
    const items = [...host.querySelectorAll<HTMLElement>('[data-testid^="refine-candidate-"]')];
    expect(items.map((li) => li.dataset.testid)).toEqual(["refine-candidate-c3", "refine-candidate-c2", "refine-candidate-c1", "refine-candidate-c0"]);
    const c = (id: string) => tid(`refine-candidate-${id}`)!;
    expect($(".rf-cand-head", c("c0"))!.textContent).toBe("Starting pointc0");
    expect($(".rf-cand-head", c("c1"))!.textContent).toBe("Pass 1BestCurrentc1");
    expect(c("c1").getAttribute("aria-label")).toBe("Pass 1, the best, current");
    expect(tid("refine-verdict", c("c1"))!.textContent).toBe(VERDICT_WORDS.promoted);
    expect(c("c1").textContent).toContain("Score 7.0 of 10 (+1.00 against the best)");
    expect(c("c1").textContent).toContain("Corrected: part lid");
    expect(c("c1").textContent).toContain("part lid: moved down 4 mm");
    expect(tid("refine-verdict", c("c2"))!.textContent).toBe(VERDICT_WORDS.worse);
    expect(c("c2").textContent).toContain("Worse by 0.80 points; the best was put back.");
    expect(c("c2").textContent).toContain("Score 6.2 of 10 (-0.80 against the best)");
    expect(tid("refine-verdict", c("c3"))!.textContent).toBe(VERDICT_WORDS.blocked);
    expect(c("c3").textContent).toContain("Not judged: a hard check failed.");
    expect(c("c3").textContent).toContain("Checks failedClosed solid (part body)");
    // The pictures are the loop's production files.
    const img = $<HTMLImageElement>(".rf-pic img", c("c1"))!;
    expect(img.getAttribute("src")).toBe("cascade-media://prod-1/refine%2Floop-1%2Fc1%2Ffront.png?thumb=1");
    expect(refinePictureUrl("prod-1", "loop-1", "c1/front.png")).toBe("cascade-media://prod-1/refine%2Floop-1%2Fc1%2Ffront.png");
    await click($(".rf-pic", c("c1")));
    expect($<HTMLImageElement>(".rf-zoom img", c("c1"))!.getAttribute("src")).toBe("cascade-media://prod-1/refine%2Floop-1%2Fc1%2Ffront.png");
    expect($<HTMLImageElement>(".rf-zoom img", c("c1"))!.alt).toBe("Pass 1: front");
    // The judge grades its own work: said once more under the loop.
    expect(tid("refine-judge-line")!.textContent).toBe(`Judge: ${BUILDER} (the builder's own model)`);
  });

  it("Restore, Accept (replace or new) call main; a candidate that failed a check cannot be accepted", async () => {
    loops = [finished()];
    await mountPanel();
    const c = (id: string) => tid(`refine-candidate-${id}`)!;
    // The current one is restored already.
    expect(tid<HTMLButtonElement>("refine-restore", c("c1"))!.disabled).toBe(true);
    expect(tid<HTMLButtonElement>("refine-accept-replace", c("c3"))!.disabled).toBe(true);
    expect(tid<HTMLButtonElement>("refine-accept-replace", c("c3"))!.title).toBe("It failed a hard check, so it cannot be used.");
    expect(tid<HTMLButtonElement>("refine-continue", c("c3"))!.disabled).toBe(true);
    await click(tid("refine-restore", c("c0")));
    expect(calls).toContainEqual(["restore", "loop-1", "c0"]);
    expect($(".rf-cand-head", c("c0"))!.textContent).toBe("Starting pointCurrentc0");
    expect(tid("refine-accept-replace", c("c1"))!.textContent).toBe("Replace the gallery model…");
    expect(tid("refine-accept-replace", c("c1"))!.title).toContain("asks you on a card first");
    await click(tid("refine-accept-new", c("c1")));
    expect(calls).toContainEqual(["accept", "loop-1", "c1", "new"]);
    expect(tid("refine-accepted")!.textContent).toContain("Accepted pass 1 (c1): saved as kettle-2");
    await click(tid("refine-accept-replace", c("c1")));
    expect(calls).toContainEqual(["accept", "loop-1", "c1", "replace"]);
  });

  it("Continue with a new loop: from the chosen candidate's checkpoint, with its own brief and limits", async () => {
    loops = [finished()];
    await mountPanel();
    await click(tid("refine-continue", tid("refine-candidate-c0")!));
    expect(tid("refine-setup-subject")!.textContent).toBe("Forma model: kettle · continuing from starting point (c0), with a budget of its own");
    expect(tid("refine-judge-kept")!.textContent).toBe(`Judge: ${BUILDER} (as in the loop it continues)`);
    expect(briefText()).toBe("A copper kettle, 24 cm tall.");
    await type(briefBox(), "A copper kettle with a wooden handle.");
    await type(limitInput("maxPasses"), "2");
    await type(limitInput("maxUsd"), "1");
    expect(tid("refine-start")!.textContent).toBe("Start: 2 passes, up to $1.00");
    await click(tid("refine-start"));
    // Main starts the new loop from c0's checkpoint: the old loop's working copy is not restored first.
    expect(calls.filter((x) => x[0] === "restore")).toEqual([]);
    expect(calls.find((x) => x[0] === "continue")).toEqual(["continue", "loop-1", { ...DEFAULT_LIMITS, maxPasses: 2, maxUsd: 1 }, "A copper kettle with a wooden handle.", "c0"]);
    // The new loop is shown; the old one stays in the list.
    expect(tid("refine-loop")!.dataset.status).toBe("running");
    expect([...tid<HTMLSelectElement>("refine-pick-loop")!.options].length).toBe(2);
  });

  it("from the current candidate, Continue names it too", async () => {
    loops = [finished()];
    await mountPanel();
    await click(tid("refine-continue", tid("refine-candidate-c1")!));
    await click(tid("refine-start"));
    expect(calls.filter((x) => x[0] === "restore")).toEqual([]);
    expect(calls.find((x) => x[0] === "continue")?.[1]).toBe("loop-1");
    expect(calls.find((x) => x[0] === "continue")?.[4]).toBe("c1");
  });

  it("a new loop cannot be set up while one is open for the same subject", async () => {
    loops = [loopOf({ status: "waiting", pending: { kind: "approve-pass", text: "Run pass 1 of 3?" } })];
    await mountPanel();
    expect(tid<HTMLButtonElement>("refine-new")!.disabled).toBe(true);
    expect(tid<HTMLButtonElement>("refine-new")!.title).toBe("A loop of kettle is open: stop it first.");
  });
});

describe("learned rules", () => {
  it("a suggestion is saved as it is, saved after an edit, or dismissed; where it came from is shown", async () => {
    loops = [finished({ suggestions: [...finished().suggestions, { ...finished().suggestions[0]!, id: "s2", text: "part body: keep the walls 2 mm thick." }, { ...finished().suggestions[0]!, id: "s3", text: "Something else." }] })];
    await mountPanel();
    const s = (id: string) => tid(`refine-suggestion-${id}`)!;
    expect(tid("refine-provenance", s("s1"))!.textContent).toContain("From loop loop-1, pass 1 (c1)");
    expect(tid("refine-provenance", s("s1"))!.textContent).toContain("Critique: “The lid floats 4 mm above the body. [R1]”");
    await click(tid("refine-suggestion-save", s("s1")));
    expect(calls).toContainEqual(["saveSuggestion", "loop-1", "s1", undefined]);
    expect(tid("refine-suggestion-s1")).toBeNull();
    expect(tid("refine-rules-own")!.textContent).toContain("part lid: Lower the lid onto the rim.");
    await click(tid("refine-suggestion-edit", s("s2")));
    await type(tid("refine-rule-text", s("s2")), "part body: walls at least 2 mm thick.");
    await click(tid("refine-rule-save", s("s2")));
    expect(calls).toContainEqual(["saveSuggestion", "loop-1", "s2", "part body: walls at least 2 mm thick."]);
    await click(tid("refine-suggestion-dismiss", s("s3")));
    expect(calls).toContainEqual(["dismissSuggestion", "loop-1", "s3"]);
    expect(tid("refine-suggestions")).toBeNull();
  });

  it("saved rules: edit, switch off, delete (asked first), use in every production and back; only this production's and every production's", async () => {
    rules = [rule("k1"), rule("k2", { scope: "all", productionId: "prod-9", text: "Rule from elsewhere" }), rule("k3", { productionId: "prod-9", text: "Another production's own" }), rule("k4", { backends: ["mograph"], text: "A Mograph rule" })];
    loops = [finished({ suggestions: [] })];
    await mountPanel();
    expect(tid("refine-rules-own")!.textContent).toContain("Rule k1");
    expect(tid("refine-rules-all")!.textContent).toContain("Rule from elsewhere");
    expect(tid("refine-constraints")!.textContent).not.toContain("Another production's own");
    expect(tid("refine-constraints")!.textContent).not.toContain("A Mograph rule");
    const k = (id: string) => tid(`refine-rule-${id}`)!;
    expect(tid("refine-provenance", k("k1"))!.textContent).toContain("From loop loop-0, pass 2 (c2)");
    expect(tid("refine-provenance", k("k1"))!.textContent).toContain("Critique: “The spout was too thin.”");

    await click(tid("refine-rule-edit", k("k1")));
    await type(tid("refine-rule-text", k("k1")), "Spout at least 6 mm wide.");
    await click(tid("refine-rule-save", k("k1")));
    expect(calls).toContainEqual(["updateConstraint", "k1", { text: "Spout at least 6 mm wide." }]);
    expect(k("k1").textContent).toContain("Spout at least 6 mm wide.");

    await click(tid("refine-rule-active", k("k1")));
    expect(calls).toContainEqual(["updateConstraint", "k1", { active: false }]);
    expect(tid<HTMLInputElement>("refine-rule-active", k("k1"))!.checked).toBe(false);

    expect(tid("refine-rule-widen", k("k1"))!.textContent).toBe("Use in every production…");
    await click(tid("refine-rule-widen", k("k1")));
    expect(calls).toContainEqual(["scope", "k1", "all"]);
    expect(tid("refine-rules-all")!.textContent).toContain("Spout at least 6 mm wide.");
    expect(tid("refine-rule-narrow", k("k1"))!.textContent).toBe("Only this production");
    expect(tid("refine-rule-narrow", k("k2"))!.textContent).toBe("Only the production it came from");
    await click(tid("refine-rule-narrow", k("k1")));
    expect(calls).toContainEqual(["scope", "k1", "project"]);

    confirms.answer = false;
    await click(tid("refine-rule-delete", k("k1")));
    expect(confirms.asked).toEqual(["Delete this rule?"]);
    expect(calls.some((c) => c[0] === "deleteConstraint")).toBe(false);
    confirms.answer = true;
    await click(tid("refine-rule-delete", k("k1")));
    expect(calls).toContainEqual(["deleteConstraint", "k1"]);
    expect(tid("refine-rule-k1")).toBeNull();
  });

  it("a constraints event replaces the rules", async () => {
    await mountPanel();
    expect(tid("refine-constraints")!.textContent).toContain("None yet.");
    await emit({ type: "constraints", constraints: [rule("k9", { text: "Handles stay round." })] });
    expect(tid("refine-rules-own")!.textContent).toContain("Handles stay round.");
  });
});

describe("live updates", () => {
  it("a loop event replaces the loop by id; another subject's loop is not shown", async () => {
    loops = [loopOf()];
    await mountPanel();
    expect(tid("refine-loop")!.dataset.status).toBe("running");
    await emit({ type: "loop", loop: loopOf({ id: "loop-x", subject: { id: "valve", label: "valve" }, createdAt: later(5), updatedAt: later(5) }) });
    expect(tid("refine-pick-loop")).toBeNull();
    await emit({ type: "loop", loop: finished({ updatedAt: later(900) }) });
    expect(tid("refine-loop")!.dataset.status).toBe("stopped");
    // An older copy arriving late does not take it back.
    await emit({ type: "loop", loop: loopOf({ updatedAt: later(1) }) });
    expect(tid("refine-loop")!.dataset.status).toBe("stopped");
  });

  it("an open-setup event for this production, suite and subject opens the setup pre-filled; others are ignored", async () => {
    await mountPanel();
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "forma", subject: { id: "valve", label: "valve" }, brief: "Not this one." } });
    await emit({ type: "open-setup", setup: { productionId: "prod-2", backend: "forma", subject: { id: "kettle", label: "kettle" }, brief: "Not this one." } });
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "mograph", subject: { id: "kettle", label: "kettle" }, brief: "Not this one." } });
    expect(tid("refine-setup")).toBeNull();
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "forma", subject: { id: "kettle", label: "kettle" }, brief: "Make the spout longer and bend it up.", limits: { maxPasses: 2, maxUsd: 1.5, approval: "each" } } });
    expect(briefText()).toBe("Make the spout longer and bend it up.");
    expect(limitInput("maxPasses")!.value).toBe("2");
    expect(limitInput("maxUsd")!.value).toBe("1.5");
    expect(tid<HTMLInputElement>("refine-approval-each")!.checked).toBe(true);
    expect(tid("refine-start")!.textContent).toBe("Start: 2 passes, up to $1.50");
    // Starting stays the user's click.
    expect(calls.some((c) => c[0] === "start")).toBe(false);
  });

  it("a pre-fill handed to the panel by its suite opens the setup, once", async () => {
    const prefill = { productionId: "prod-1", backend: "forma" as const, subject: { id: "kettle", label: "kettle" }, brief: "From the agent.", limits: { maxPasses: 4 } };
    await mountPanel({ prefill });
    expect(briefText()).toBe("From the agent.");
    expect(limitInput("maxPasses")!.value).toBe("4");
    await type(briefBox(), "Edited since.");
    // The suite renders again with a new default brief (a rename): what was typed stays.
    await mountPanel({ prefill, defaultBrief: "Another default." });
    expect(briefText()).toBe("Edited since.");
  });
});

// ---- where it is mounted ----------------------------------------------------------------------------------------------

const mographView = (over: Partial<MographProjectView> = {}): MographProjectView => ({ id: "p1", title: "Cave", updatedAt: "", rev: 1, spec: starterSpec("Cave"), versions: [], display: [], costs: [], exports: [], assets: [], assetBase: "asset://p1/", busy: false, storyboard: null, storyboardNeeded: false, useBrand: true, ...over });
function installMograph(): void {
  const current = mographView();
  installCascade({
    listMographs: async () => [{ id: "p1", title: "Cave", updatedAt: "" }, { id: "p2", title: "Dawn", updatedAt: "" }],
    openMograph: async (id: string) => (id === "p2" ? mographView({ id: "p2", title: "Dawn", assetBase: "asset://p2/", spec: starterSpec("Dawn") }) : current),
    createMograph: async () => current,
    onMographEvent: (fn: (e: MographEventIpc) => void) => {
      mographListeners.push(fn);
      return () => void (mographListeners = mographListeners.filter((l) => l !== fn));
    },
    stopMograph: () => {},
  });
}
const sideTab = (name: string): HTMLButtonElement => [...host.querySelectorAll<HTMLButtonElement>(".mg-side-tab")].find((b) => b.textContent === name)!;

describe("Mograph Suite's Refine tab", () => {
  async function mountMograph(props: Record<string, unknown> = {}): Promise<void> {
    await act(async () => root.render(createElement(MographWorkspace, { productionId: "prod-1", active: true, model: "test", ...props })));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="mograph-root"]')).not.toBeNull());
    await settle();
  }

  it("is a tab beside Export; it shows the loop panel of the open video", async () => {
    installMograph();
    loops = [loopOf({ backend: "mograph", subject: { id: "p1", label: "Cave" } })];
    await mountMograph();
    expect(tid("refine-panel")).toBeNull();
    await click(sideTab("Refine"));
    expect(sideTab("Refine").getAttribute("aria-selected")).toBe("true");
    expect(tid("mograph-refine")!.hidden).toBe(false);
    expect(tid("refine-panel")!.getAttribute("aria-label")).toBe("Refine Cave");
    expect(tid("refine-loop")!.dataset.status).toBe("running");
    // Another tab: the panel stays (hidden), so its live lines are kept.
    await click(sideTab("Assistant"));
    expect(tid("mograph-refine")!.hidden).toBe(true);
    expect(tid("refine-panel")).not.toBeNull();
  });

  it("a Generations row of a loop opens its video on the Refine tab", async () => {
    expect(jobSuite("refineMograph")).toBe("mograph");
    expect(mographTab("refineMograph")).toBe("refine");
    expect(mographTab("mographExport")).toBe("export");
    expect(mographTab("mograph")).toBe("chat");
    installMograph();
    await mountMograph({ show: { videoId: "p1", tab: "refine" } });
    await vi.waitFor(() => expect(sideTab("Refine").getAttribute("aria-selected")).toBe("true"));
    expect(tid("refine-panel")).not.toBeNull();
  });

  it("an open-setup from Mograph Suite's agent opens the Refine tab on that video, pre-filled", async () => {
    installMograph();
    await mountMograph();
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "mograph", subject: { id: "p1", label: "Cave" }, brief: "Make the title readable for a full second.", limits: { maxPasses: 2 } } });
    await settle();
    expect(sideTab("Refine").getAttribute("aria-selected")).toBe("true");
    expect(briefText()).toBe("Make the title readable for a full second.");
    expect(limitInput("maxPasses")!.value).toBe("2");
    expect(tid("refine-setup-subject")!.textContent).toBe("Mograph video: Cave");
  });
});

describe("3D Suite", () => {
  const file = (name: string) => ({ name, ext: name.split(".").pop()!, bytes: 10, mtimeMs: 1 });
  const kettle: Model3dModel = { stem: "kettle", files: [file("kettle.glb"), file("kettle.png"), file("kettle.forma")], preview: "kettle.png", mtimeMs: 2, made: { by: "forma" } };
  const chest: Model3dModel = { stem: "chest", files: [file("chest.glb"), file("chest.png")], preview: "chest.png", mtimeMs: 1, made: { by: "tripo" } };
  function install3d(servers: Model3dView["servers"]): void {
    const view: Model3dView = { display: [], costs: [], busy: false, work: "C:\\film\\3d", mediaBase: "cascade-media://prod-1/3d/", models: [kettle, chest], servers, mode: "forma", tripo: { state: "signed-out" }, external: null, owner: null };
    installCascade({
      openModel3d: async () => view,
      onModel3dEvent: () => () => undefined,
      listMographs: async () => [],
      stopModel3d: () => undefined,
      revealModel3dFile: async () => undefined,
      listModel3dModels: async () => view.models,
      // Each model's texturing panel: the kettle's Forma script still builds its .glb, so Refine stays on.
      model3dTexturing: async (_pid: string, stem: string) => ({ uvs: "none", words: "None yet", detail: "", script: stem === "kettle", outside: null }),
    });
  }
  async function mount3d(): Promise<void> {
    await act(async () => root.render(createElement(Model3dWorkspace, { productionId: "prod-1", active: true, model: "m", onOpenSettings: () => {} })));
    await settle();
  }
  const card = (stem: string) => host.querySelector<HTMLButtonElement>(`.m3-card[data-stem="${stem}"]`)!;

  it("a Forma model with its script has Refine, which shows its loop panel; Back returns to the model; a model without one has none", async () => {
    install3d([{ name: "forma", connected: true, toolCount: 4, kind: "forma" }]);
    loops = [finished()];
    await mount3d();
    expect(tid("model3d-blender-scene")).toBeNull();
    await click(card("chest"));
    expect(tid("model3d-refine")).toBeNull();
    await click(card("kettle"));
    await click(tid("model3d-refine"));
    expect(tid("model3d-detail")!.getAttribute("aria-label")).toBe("Refine kettle");
    expect(tid("refine-panel")!.getAttribute("aria-label")).toBe("Refine kettle");
    expect(tid("refine-loop")!.dataset.status).toBe("stopped");
    // Escape in a field of the setup does not close the panel.
    await click(tid("refine-new"));
    await act(async () => void briefBox()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(tid("refine-setup")).not.toBeNull();
    await click(buttonNamed("Cancel") ?? null);
    await click(tid("model3d-refine-back"));
    expect(tid("refine-panel")).toBeNull();
    expect(tid("model3d-detail")!.getAttribute("aria-label")).toBe("Model kettle");
  });

  it("a Forma model's setup opens with what was asked for it in the 3D chat: the messages as the brief, their attached pictures as goal pictures (2026-12-08)", async () => {
    install3d([{ name: "forma", connected: true, toolCount: 4, kind: "forma" }]);
    const asked: Model3dAsk[] = [
      { text: "Create this crash test dummy in an A-Pose", pictures: [{ name: "side.png", path: "3d/pictures/attached-1.png" }] },
      { text: "Try again, but use Forma instead", pictures: [] },
    ];
    const read: string[] = [];
    Object.assign((window as unknown as { cascade: Record<string, unknown> }).cascade, {
      model3dAsked: async (_pid: string, stem: string) => {
        read.push(stem);
        return stem === "kettle" ? asked : [];
      },
    });
    await mount3d();
    await click(card("kettle"));
    await click(tid("model3d-refine"));
    expect(read).toEqual(["kettle"]);
    await click(tid("refine-setup-open"));
    expect(briefText()).toBe(askedBrief(asked, "kettle"));
    expect([...host.querySelectorAll('[data-testid="refine-goal-picture"] .rf-goal-name')].map((n) => n.textContent)).toEqual(["side.png"]);
    await click(tid("refine-start"));
    const req = calls.find((c) => c[0] === "start")![1] as RefineStartRequest;
    expect(req.brief).toBe(askedBrief(asked, "kettle"));
    expect(req.goal).toEqual([{ name: "side.png", path: "3d/pictures/attached-1.png" }]);
  });

  it("a connected Blender server gives the Blender scene card, whose panel refines the open scene", async () => {
    install3d([{ name: "forma", connected: true, toolCount: 4, kind: "forma" }, { name: "Blender", connected: true, toolCount: 20, kind: "blender" }]);
    await mount3d();
    expect(tid("model3d-blender-scene")!.textContent).toContain("Blender scene");
    await click(tid("model3d-blender-scene"));
    expect(tid("model3d-scene-detail")).not.toBeNull();
    expect(tid("refine-panel")!.getAttribute("aria-label")).toBe("Refine Blender scene");
    await click(tid("refine-setup-open"));
    expect(tid("refine-setup-subject")!.textContent).toBe("Blender scene: Blender scene");
    expect(tid("refine-destructive")).not.toBeNull();
    await click(tid("refine-start"));
    const req = calls.find((c) => c[0] === "start")![1] as RefineStartRequest;
    expect(req).toMatchObject({ productionId: "prod-1", backend: "blender", subject: { id: "blender-scene", label: "Blender scene" } });
    // A model picked instead: the scene's panel gives way.
    await click(card("kettle"));
    expect(tid("model3d-scene-detail")).toBeNull();
    expect(tid("model3d-detail")).not.toBeNull();
  });

  it("an open-setup from 3D Suite's agent selects the model and opens its setup pre-filled; for Blender, the scene's", async () => {
    install3d([{ name: "forma", connected: true, toolCount: 4, kind: "forma" }, { name: "Blender", connected: true, toolCount: 20, kind: "blender" }]);
    await mount3d();
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "forma", subject: { id: "kettle", label: "kettle" }, brief: "Bend the spout up." } });
    await settle();
    expect(tid("model3d-detail")!.getAttribute("aria-label")).toBe("Refine kettle");
    expect(briefText()).toBe("Bend the spout up.");
    await emit({ type: "open-setup", setup: { productionId: "prod-1", backend: "blender", subject: { id: "blender-scene", label: "Blender scene" }, brief: "Tidy the scene." } });
    await settle();
    expect(tid("model3d-scene-detail")).not.toBeNull();
    expect(briefText()).toBe("Tidy the scene.");
  });
});
