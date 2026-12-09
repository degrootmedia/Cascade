/**
 * The refinement loop controller (tasks/todo.md, 2026-12-07). It owns every loop: starts it, runs its passes, meters
 * it, stops it, restores the best, accepts a candidate, continues it as a new bounded loop, and picks it up again after
 * a restart. Every decision that can be made without I/O is made by the pure rules (shared/refine/); the backends do
 * the I/O (backend.ts). A loop's document is saved after every step, so a reload or a restart finds it as it was:
 * checkpoints, budget, best, trajectory, constraints, stop reason.
 *
 * Guarantees, in code (not asked of any model):
 *  - nothing runs past a cap: the meter aborts the running step the moment one is reached, the tool gate refuses calls
 *    over the tool-call cap, and the counters live in the saved loop (a retry, reconnect or restart never resets them);
 *  - a candidate that failed a hard check is never promoted, and a worse one never replaces the best (gate.ts);
 *  - after anything but a promotion, and after any stop, the working copy is put back to the best;
 *  - the user's own model, scene or video is written only by Accept.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Usage } from "@core";
import { splitBrief } from "../../shared/refine/brief.js";
import { constraintRefs, constraintsFor, cleanConstraintText, suggestConstraints } from "../../shared/refine/constraints.js";
import { planCorrection, reviserMessage, type CorrectionPlan } from "../../shared/refine/correction.js";
import { assembleEvaluation, decidePromotion, gatePassed, restoresBest } from "../../shared/refine/gate.js";
import { GOAL_PICTURE_TOKENS, emptyUsage, normalizeLimits, spentUsd } from "../../shared/refine/limits.js";
import { CANCELLED_TEXT, decideStop, failureStreak, repeatedFailureText, type StopDecision } from "../../shared/refine/stop.js";
import type { Candidate, CheckResult, Checkpoint, LearnedConstraint, RefineBackendKind, RefineEvent, RefineLimits, RefineLoop, TrajectoryEntry } from "../../shared/refine/types.js";
import { changedUnits, validateUnits } from "../../shared/refine/units.js";
import { STOP_WORDS } from "../../shared/refine/words.js";
import type { ListRates } from "../../shared/usage.js";
import type { BackendSession, RefineBackend } from "./backend.js";
import { copyGoal, goalForJudge, goalOnDisk, type ShrinkPicture } from "./goal.js";
import { callJudge, type CompleteOnce } from "./judge.js";
import { createLoopMeter, type CapReason, type LoopMeter } from "./meter.js";
import { TRAJECTORY_KEEP, type RefineStore } from "./store.js";
import { createToolGate, failureKindOf, type PassHealth } from "./tool-gate.js";

export interface RefineCard {
  loopId: string;
  productionId: string;
  title: string;
  why: string;
  detail?: string;
}

export interface RefineJob {
  end(how?: { error?: string | null; stopped?: boolean }): void;
}

export interface ControllerDeps {
  store: RefineStore;
  backends: Partial<Record<RefineBackendKind, RefineBackend>>;
  /** One model call with a fresh context (the judge's). */
  complete: CompleteOnce;
  /** Why the judge may not run on a model, in words, or null. Asked before a loop starts, so none fails after a paid pass. */
  refusesModel?(model: string): string | null;
  rates(model: string): ListRates | null;
  /** The production's folder; the loop's files go in `<it>/refine/<loop id>/`. */
  productionDir(productionId: string): string | null;
  /** A one-time card; true when the user allowed it. Withdrawn (false) when `signal` aborts. */
  ask(card: RefineCard, signal: AbortSignal): Promise<boolean>;
  /** The loop's row in Generations while it runs. */
  track(start: { productionId: string; kind: "refine3d" | "refineMograph"; label: string; itemId: string; model?: string; stop(): void }): RefineJob;
  emit(e: RefineEvent): void;
  now?(): Date;
  log?(line: string): void;
  /** Shrinks a goal picture too large to send as Start copies it (absent: copied as it is). */
  shrinkPicture?: ShrinkPicture;
}

export interface StartRequest {
  productionId: string;
  backend: RefineBackendKind;
  subject: { id: string; label: string; detail?: Record<string, string> };
  brief: string;
  limits?: Partial<RefineLimits>;
  /** The judge's model; default the builder's (then it grades its own work, which the loop records). */
  judgeModel?: string;
  /** Pictures of what the result should look like, found on disk (copied into the loop's folder at Start). */
  goal?: Array<{ name: string; file: string }>;
}

interface Runtime {
  abort: AbortController;
  /** Why the run was aborted: a cap, the user's Stop, the same failure too many times in a row. */
  stopReason: CapReason | "cancelled" | "repeated-failure" | null;
  projected: boolean;
  /** The repeated-failure stop in words. */
  failureText: string;
  meter: LoopMeter;
  done: Promise<void>;
}

/** What a start's trajectory entry says of the goal pictures it copied, and of the ones it could not. */
function goalWords(copied: { goal?: { pictures: unknown[] }; missing: string[] } | null): string {
  if (!copied) return "";
  const n = copied.goal?.pictures.length ?? 0;
  const got = n ? ` ${n} goal picture${n === 1 ? "" : "s"}.` : "";
  return `${got}${copied.missing.length ? ` Not found: ${copied.missing.join(", ")}.` : ""}`;
}

/** The judge's expected size, for "does one more call fit": two sets of pictures and its JSON answer. */
const JUDGE_NEXT = { tokens: 16_000, input: 14_000, output: 2_000 };

export function createRefineController(deps: ControllerDeps) {
  const now = deps.now ?? (() => new Date());
  const runs = new Map<string, Runtime>();
  /** Loops with one of the user's actions under way (a card open, a session opening): one action at a time per loop. */
  const acting = new Set<string>();

  const backendOf = (loop: RefineLoop): RefineBackend => {
    const b = deps.backends[loop.backend];
    if (!b) throw new Error(`Refinement is not available for ${loop.backend}.`);
    return b;
  };
  const loopDir = (loop: Pick<RefineLoop, "id" | "productionId">): string => {
    const dir = deps.productionDir(loop.productionId);
    if (!dir) throw new Error("The production's folder was not found.");
    return path.join(dir, "refine", loop.id);
  };
  /** Hold the loop's subject for a run: the backend's own tool-server calls count toward the run's tool-call cap. */
  const openForRun = (loop: RefineLoop): Promise<BackendSession> => backendOf(loop).open(loop, loopDir(loop), { toolCall: () => runs.get(loop.id)?.meter.toolCall() });

  function save(loop: RefineLoop): void {
    loop.updatedAt = now().toISOString();
    if (loop.trajectory.length > TRAJECTORY_KEEP) {
      const drop = loop.trajectory.length - TRAJECTORY_KEEP;
      loop.trajectory.splice(0, drop);
      loop.trajectoryDropped = (loop.trajectoryDropped ?? 0) + drop;
    }
    deps.store.save(loop);
    deps.emit({ type: "loop", loop });
  }

  function record(loop: RefineLoop, e: Omit<TrajectoryEntry, "at" | "pass"> & { pass?: number }): void {
    loop.trajectory.push({ at: now().toISOString(), pass: e.pass ?? loop.usage.passes, ...e });
  }

  const cand = (loop: RefineLoop, id: string): Candidate | undefined => loop.candidates.find((c) => c.id === id);
  const labelOf = (loop: RefineLoop) => (id: string): string => (id === "*" ? "the whole subject" : (loop.units.find((u) => u.id === id)?.label ?? id));

  function load(id: string): RefineLoop {
    const loop = deps.store.load(id);
    if (!loop) throw new Error("That refinement loop was not found.");
    return loop;
  }

  // ---- judging ----------------------------------------------------------------------------------------------------

  function picture(dir: string, file: string): string {
    const ext = path.extname(file).toLowerCase();
    const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
    return `data:${mime};base64,${fs.readFileSync(path.join(dir, file)).toString("base64")}`;
  }

  /** About what one judge call costs: two sets of pictures, the goal's, and its JSON answer, at the judge's list prices. */
  const judgeNext = (loop: RefineLoop): { tokens: number; usd: number } => {
    const r = deps.rates(loop.judge.model);
    const goal = GOAL_PICTURE_TOKENS * (loop.goal?.pictures.length ?? 0);
    return { tokens: JUDGE_NEXT.tokens + goal, usd: r && r.input !== null ? ((JUDGE_NEXT.input + goal) * r.input + JUDGE_NEXT.output * r.output) / 1e6 : 0 };
  };

  async function judge(loop: RefineLoop, rt: Runtime, backend: RefineBackend, target: Candidate, incumbent: Candidate | null, checks: CheckResult[]) {
    const cap = rt.meter.fits(judgeNext(loop));
    if (cap) {
      capReached(rt, cap, true);
      throw rt.abort.signal.reason ?? new Error("stopped");
    }
    const dir = loopDir(loop);
    const started = Date.now();
    try {
      const brief = splitBrief(loop.brief);
      const parsed = await callJudge({
        complete: deps.complete,
        model: loop.judge.model,
        input: {
          rubric: backend.rubric(),
          brief,
          constraints: loop.constraints,
          units: loop.units,
          checks,
          subject: backend.subjectWords(loop),
          ...(backend.judgeContext?.(loop) ? { context: backend.judgeContext(loop)! } : {}),
          hasIncumbent: !!incumbent,
          swap: target.pass % 2 === 1,
        },
        pictures: {
          goal: goalForJudge(goalOnDisk(dir, loop.goal)),
          candidate: (target.evidence?.pictures ?? []).map((p) => ({ label: p.label, url: picture(dir, p.file) })),
          ...(incumbent ? { incumbent: (incumbent.evidence?.pictures ?? []).map((p) => ({ label: p.label, url: picture(dir, p.file) })) } : {}),
        },
        refs: { brief: brief.map((b) => b.id), constraints: loop.constraints.map((c) => c.ref), checks: checks.map((c) => c.id) },
        unitIds: new Set(loop.units.map((u) => u.id)),
        signal: rt.abort.signal,
        onUsage: (u: Usage) => rt.meter.modelCall(u, loop.judge.model),
        mayCall: () => !rt.meter.fits(judgeNext(loop)),
      });
      if (!parsed.ok) {
        record(loop, { step: "judge", ok: false, detail: `The judge's answer could not be used: ${parsed.error}`, ms: Date.now() - started, failure: "judge" });
        return null;
      }
      record(loop, { step: "judge", ok: true, detail: `${target.id} judged by ${loop.judge.model}${parsed.dropped ? ` (${parsed.dropped} uncited defect${parsed.dropped === 1 ? "" : "s"} dropped)` : ""}.`, ms: Date.now() - started });
      return { ...parsed, model: loop.judge.model, sameAsBuilder: loop.judge.sameAsBuilder };
    } catch (e) {
      if (rt.abort.signal.aborted) throw e;
      record(loop, { step: "judge", ok: false, detail: `The judge failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), ms: Date.now() - started, failure: "judge" });
      return null;
    }
  }

  // ---- one candidate --------------------------------------------------------------------------------------------

  async function evaluate(loop: RefineLoop, rt: Runtime, s: BackendSession, backend: RefineBackend, c: Candidate, o: { mustNotTouch: string[]; wide: boolean; health: PassHealth; reviseOk: boolean }): Promise<void> {
    const signal = rt.abort.signal;
    const best = cand(loop, loop.bestId)!;
    const original = cand(loop, "c0")!;
    loop.step = { name: "capture", pass: c.pass, candidateId: c.id, corrected: c.corrected, startedAt: now().toISOString() };
    save(loop);
    try {
      c.checkpoint = await s.checkpoint(c.id, signal);
      signal.throwIfAborted();
      record(loop, { step: "checkpoint", ok: true, detail: `${c.id} saved.` });
      const t0 = Date.now();
      c.evidence = await s.capture(c.id, signal);
      signal.throwIfAborted();
      record(loop, { step: "capture", ok: true, detail: `${c.evidence.pictures.length} pictures of ${c.id}.`, ms: Date.now() - t0 });
    } catch (e) {
      if (signal.aborted) throw e;
      const message = e instanceof Error ? e.message : String(e);
      // A lost link (Blender gone) keeps its own kind: two in a row stop the loop whichever step they hit.
      const kind = failureKindOf(e) === "link" ? "link" : c.checkpoint ? "renderer" : "checkpoint";
      record(loop, { step: c.checkpoint ? "capture" : "checkpoint", ok: false, detail: message.slice(0, 300), failure: kind });
      c.verdict = "failed";
      c.reason = `It could not be ${c.checkpoint ? "rendered" : "saved"}: ${message}`.slice(0, 400);
      await putBackBest(loop, s, signal);
      return;
    }
    loop.currentId = c.id;
    loop.step = { name: "evaluate", pass: c.pass, candidateId: c.id, corrected: c.corrected, startedAt: now().toISOString() };
    save(loop);
    const checks = await s.check({ evidence: c.evidence, original: original.evidence!, best: best.evidence!, units: loop.units, mustNotTouch: o.mustNotTouch, signal });
    signal.throwIfAborted();
    record(loop, { step: "check", ok: gatePassed(checks), detail: `${checks.filter((k) => !k.pass).length} of ${checks.length} checks failed.` });
    const changed = c.evidence.fingerprint !== best.evidence!.fingerprint;
    c.changedUnits = changedUnits(best.evidence!.fingerprints, c.evidence.fingerprints);
    c.changes = s.changes?.(best.evidence!, c.evidence) ?? [];
    // Only a changed candidate that passed every hard check is judged (a failed check is its own critique).
    const judged = changed && gatePassed(checks) ? await judge(loop, rt, backend, c, best, checks) : null;
    signal.throwIfAborted();
    c.evaluation = assembleEvaluation({ checks, judged, rubric: backend.rubric(), units: loop.units });
    const d = decidePromotion({
      candidate: c.evaluation,
      best: best.evaluation!,
      changed,
      changedUnits: c.changedUnits,
      mustNotTouch: o.mustNotTouch,
      corrected: c.corrected,
      wide: o.wide,
      cleanPass: o.reviseOk && o.health.toolFailures === 0 && o.health.retries === 0,
      rollbacks: loop.rollbacks,
      minImprovement: loop.limits.minImprovement,
      labelOf: labelOf(loop),
    });
    c.verdict = d.verdict;
    c.reason = d.reason;
    if (d.verdict === "promoted") {
      loop.bestId = c.id;
      record(loop, { step: "promote", ok: true, detail: `${c.id}: ${d.reason}`, unitIds: c.corrected });
    } else if (restoresBest(d.verdict)) {
      if (d.verdict === "worse" || d.verdict === "blocked") for (const u of c.corrected) loop.rollbacks[u] = (loop.rollbacks[u] ?? 0) + 1;
      record(loop, { step: "rollback", ok: true, detail: `${c.id}: ${d.reason}`, unitIds: c.corrected });
      if (changed) await putBackBest(loop, s, signal);
      else loop.currentId = loop.bestId;
      if (d.verdict === "held") {
        loop.status = "waiting";
        loop.pending = { kind: "held-candidate", candidateId: c.id, text: d.reason };
      }
    }
  }

  async function putBackBest(loop: RefineLoop, s: BackendSession, signal: AbortSignal): Promise<void> {
    const best = cand(loop, loop.bestId)!;
    loop.step = { name: "restore", pass: loop.usage.passes, candidateId: best.id, startedAt: now().toISOString() };
    save(loop);
    try {
      await s.restore(best.checkpoint!, signal);
      loop.currentId = best.id;
      record(loop, { step: "restore", ok: true, detail: `${best.id} (the best) put back.` });
    } catch (e) {
      record(loop, { step: "restore", ok: false, detail: `Putting back ${best.id} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), failure: "checkpoint" });
      throw e;
    }
  }

  // ---- the run ----------------------------------------------------------------------------------------------------

  function capReached(rt: Runtime, reason: CapReason, projected: boolean): void {
    if (rt.stopReason) return;
    rt.stopReason = reason;
    rt.projected = projected;
    rt.abort.abort(new Error(STOP_WORDS[reason]));
  }

  async function beginLoop(loop: RefineLoop, rt: Runtime, s: BackendSession, backend: RefineBackend, from?: { dir: string; checkpoint: Checkpoint }): Promise<void> {
    const signal = rt.abort.signal;
    loop.step = { name: "start", pass: 0, startedAt: now().toISOString() };
    save(loop);
    const cp = await s.begin({ ...(from ? { from } : {}), signal });
    signal.throwIfAborted();
    record(loop, { step: "checkpoint", ok: true, detail: "The starting point saved as c0." });
    loop.units = await s.units(signal);
    signal.throwIfAborted();
    const problems = validateUnits(loop.units);
    if (problems.length) throw new Error(`The subject could not be split into units: ${problems.join(" ")}`);
    record(loop, { step: "split", ok: true, detail: `${loop.units.length} units: ${loop.units.map((u) => u.label).join(", ")}.`.slice(0, 400), unitIds: loop.units.map((u) => u.id) });
    const c0: Candidate = { id: "c0", pass: 0, at: now().toISOString(), checkpoint: cp, verdict: "original", reason: "The starting point.", corrected: [], changedUnits: [], changes: [] };
    loop.candidates = [c0];
    loop.bestId = loop.currentId = "c0";
    c0.evidence = await s.capture("c0", signal);
    signal.throwIfAborted();
    record(loop, { step: "capture", ok: true, detail: `${c0.evidence.pictures.length} pictures of c0.` });
    const checks = await s.check({ evidence: c0.evidence, original: c0.evidence, best: c0.evidence, units: loop.units, mustNotTouch: [], signal });
    signal.throwIfAborted();
    record(loop, { step: "check", ok: gatePassed(checks), detail: `${checks.filter((k) => !k.pass).length} of ${checks.length} checks failed.` });
    // The starting point is judged alone. A failed judge call is tried again up to the same-failure limit (then the
    // stopping rule ends the loop on it).
    let judged = null;
    if (gatePassed(checks)) for (let i = 0; i < loop.limits.maxSameFailures && !judged; i++) judged = await judge(loop, rt, backend, c0, null, checks);
    c0.evaluation = assembleEvaluation({ checks, judged, rubric: backend.rubric(), units: loop.units });
    loop.step = undefined;
    save(loop);
  }

  async function runPass(loop: RefineLoop, rt: Runtime, s: BackendSession, backend: RefineBackend): Promise<StopDecision | null> {
    const signal = rt.abort.signal;
    const best = cand(loop, loop.bestId)!;
    const plan: CorrectionPlan = planCorrection({ backend: loop.backend, units: loop.units, evaluation: best.evaluation!, attempts: loop.attempts, maxAttempts: loop.limits.maxAttemptsPerUnit });
    if (!plan.requests.length) {
      return { reason: "no-improvement", text: best.evaluation!.score === null && best.evaluation!.gatePassed ? "The best could not be judged, so there is nothing concrete to correct." : "Nothing is left that can be corrected." };
    }
    if (s.outsideChange) {
      const what = await s.outsideChange(best.evidence!.fingerprint, signal);
      if (what) return { reason: "outside-change", text: `The ${loop.backend === "blender" ? "scene" : "subject"} was changed outside the loop (${what}), so the loop stopped instead of overwriting that work.` };
    }
    loop.usage.passes += 1;
    const pass = loop.usage.passes;
    const corrected = plan.requests.map((r) => r.unitId);
    for (const u of corrected) loop.attempts[u] = (loop.attempts[u] ?? 0) + 1;
    const c: Candidate = { id: `c${pass}`, pass, at: now().toISOString(), verdict: "pending", reason: "Being made.", corrected, changedUnits: [], changes: [], ...(plan.wide ? { wide: plan.wide } : {}) };
    loop.candidates.push(c);
    // The step marker says a revision is under way (Resume reads it); the trajectory gets one entry when it ends, so a
    // failed revision is never followed by a "success" that would hide a run of them.
    loop.step = { name: "revise", pass, corrected, candidateId: c.id, startedAt: now().toISOString() };
    save(loop);
    const what = `Pass ${pass}, correcting ${corrected.map(labelOf(loop)).join(", ")}`;
    const message = reviserMessage({ pass, maxPasses: loop.limits.maxPasses, plan, brief: splitBrief(loop.brief), constraints: loop.constraints, units: loop.units, rules: backend.reviseRules(loop) });
    const gate = createToolGate({
      backend: loop.backend,
      limits: loop.limits,
      usage: loop.usage,
      loopDir: loopDir(loop),
      paidCalls: loop.paidCalls,
      stopped: () => signal.aborted,
      ask: (card) => deps.ask({ loopId: loop.id, productionId: loop.productionId, title: `Refinement wants to run ${card.tool}`, why: card.why, detail: card.detail }, signal),
      counted: (kind) => (kind === "paid" ? rt.meter.paidJob() : rt.meter.toolCall()),
      saveNow: () => save(loop),
      record: (e) => {
        record(loop, e);
        // A tool that keeps failing (the server gone, Blender's link lost) stops the loop now, not after the pass.
        const streak = e.failure ? failureStreak(loop.trajectory) : null;
        if (streak && streak.count >= loop.limits.maxSameFailures && !rt.stopReason) {
          rt.stopReason = "repeated-failure";
          rt.failureText = repeatedFailureText(streak.kind, streak.count);
          rt.abort.abort(new Error(rt.failureText));
        }
      },
      now,
    });
    const t0 = Date.now();
    let reviseOk = true;
    try {
      const out = await s.revise({
        message,
        wrap: gate.wrap,
        mustNotTouch: plan.mustNotTouch,
        corrected,
        pictures: goalOnDisk(loopDir(loop), loop.goal),
        onUsage: (u, model) => rt.meter.modelCall(u, model),
        progress: (line) => deps.emit({ type: "progress", loopId: loop.id, line }),
        signal,
      });
      reviseOk = out.ok;
      // A Stop or a cap during the revision ends the pass here, even when the reviser returned normally.
      if (signal.aborted) {
        record(loop, { step: "revise", ok: false, detail: `${what}: stopped.`, ms: Date.now() - t0, unitIds: corrected });
        signal.throwIfAborted();
      }
      record(loop, { step: "revise", ok: out.ok, detail: `${what}: ${out.text.replace(/\s+/g, " ").trim() || (out.ok ? "done." : "the revision failed.")}`.slice(0, 500), ms: Date.now() - t0, unitIds: corrected, ...(out.ok ? {} : { failure: "revise" as const }) });
    } catch (e) {
      if (signal.aborted) throw e;
      reviseOk = false;
      record(loop, { step: "revise", ok: false, detail: `${what}: the revision failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500), ms: Date.now() - t0, unitIds: corrected, failure: "revise" });
    }
    // A tool that can change the whole subject at once makes the pass wide too, even for one unit.
    if (!c.wide && gate.health.wide > 0) c.wide = `The reviser used a tool that can change ${loop.backend === "mograph" ? "the whole video" : "the whole subject"} in one call.`;
    await evaluate(loop, rt, s, backend, c, { mustNotTouch: plan.mustNotTouch, wide: !!c.wide, health: gate.health, reviseOk });
    loop.step = undefined;
    save(loop);
    return null;
  }

  /** End the loop: the working copy holds the best, the reason is saved, suggestions are made. */
  async function finish(loop: RefineLoop, s: BackendSession | null, stop: StopDecision): Promise<void> {
    const pending = loop.candidates.find((c) => c.verdict === "pending");
    if (pending) {
      pending.verdict = "failed";
      pending.reason = stop.reason === "cancelled" ? "Stopped during this pass." : `The loop stopped during this pass (${STOP_WORDS[stop.reason].toLowerCase()}); it was not evaluated.`;
    }
    let text = stop.text;
    // A pass under way may have changed the working copy before its candidate was captured: put the best back then too.
    const dirty = !!pending || loop.currentId !== loop.bestId;
    if (s && dirty && cand(loop, loop.bestId)?.checkpoint) {
      // The run's signal may be aborted (Stop, a cap): putting the best back has its own.
      const own = new AbortController();
      const timer = setTimeout(() => own.abort(new Error("Putting the best back took too long.")), 5 * 60_000);
      try {
        await putBackBest(loop, s, own.signal);
      } catch (e) {
        text += ` Putting the best back failed (${e instanceof Error ? e.message : String(e)}); restore it from the history.`;
      } finally {
        clearTimeout(timer);
      }
    }
    loop.status = "stopped";
    loop.stopReason = stop.reason;
    loop.stopText = text;
    loop.pending = undefined;
    loop.step = undefined;
    record(loop, { step: "stop", ok: stop.reason !== "error", detail: `${STOP_WORDS[stop.reason]}. ${text}`.slice(0, 600) });
    loop.suggestions = suggestConstraints(loop, deps.store.constraints());
    save(loop);
  }

  function budgetStop(loop: RefineLoop, reason: CapReason, projected: boolean): StopDecision {
    const u = loop.usage;
    const figures: Record<CapReason, string> = {
      time: `${Math.round(u.activeMs / 6000) / 10} of ${loop.limits.maxMinutes} min`,
      money: `$${spentUsd(u).toFixed(2)} of $${loop.limits.maxUsd.toFixed(2)}`,
      tokens: `${u.tokens.toLocaleString("en-US")} of ${loop.limits.maxTokens.toLocaleString("en-US")} tokens`,
      "tool-calls": `${u.toolCalls} of ${loop.limits.maxToolCalls} tool calls`,
    };
    return { reason, text: projected ? `It stopped before a next model call would go past its limit (${figures[reason]}).` : `It reached its limit (${figures[reason]}).` };
  }

  type DriveMode =
    | { kind: "start"; from?: { dir: string; checkpoint: Checkpoint } }
    /** `approved`: the user just said go (the next pass needs no other approval). `before`: run once the subject is held. */
    | { kind: "continue"; approved: boolean; before?: (s: BackendSession, signal: AbortSignal) => Promise<void> }
    | { kind: "resume" };

  /** Run a loop until it stops or waits for the user. The session holds the subject for this run only. */
  function drive(loop: RefineLoop, mode: DriveMode, opened?: BackendSession): Runtime {
    const abort = new AbortController();
    let lastSave = 0;
    const rt: Runtime = {
      abort,
      stopReason: null,
      projected: false,
      failureText: "",
      meter: createLoopMeter({
        limits: loop.limits,
        usage: loop.usage,
        rates: deps.rates,
        onCap: (reason, projected) => capReached(rt, reason, projected),
        // A counted call is saved at once (a crash cannot lose it); time going by at most every 3 s.
        changed: (counted) => {
          if (!counted && Date.now() - lastSave < 3000) return;
          lastSave = Date.now();
          save(loop);
        },
      }),
      done: Promise.resolve(),
    };
    runs.set(loop.id, rt);
    loop.status = "running";
    loop.pending = undefined;
    save(loop);
    const backend = backendOf(loop);
    const job = deps.track({ productionId: loop.productionId, kind: loop.backend === "mograph" ? "refineMograph" : "refine3d", label: `Refine ${loop.subject.label}`, itemId: loop.subject.id, model: loop.judge.model, stop: () => void stop(loop.id) });
    rt.done = (async () => {
      let s: BackendSession | null = opened ?? null;
      let stopped: StopDecision | null = null;
      try {
        rt.meter.start();
        if (!s) s = await openForRun(loop);
        const signal = abort.signal;
        if (mode.kind === "start") await beginLoop(loop, rt, s, backend, mode.from);
        else if (mode.kind === "continue") {
          // The next pass revises the best, whatever the working copy was left holding.
          await s.attach({ current: cand(loop, loop.bestId)?.checkpoint ?? null, signal });
          await mode.before?.(s, signal);
          if (loop.currentId !== loop.bestId) await putBackBest(loop, s, signal);
        } else await resumeStep(loop, rt, s, backend);
        let approved = mode.kind === "continue" && mode.approved;
        for (;;) {
          signal.throwIfAborted();
          if (loop.status === "waiting") return;
          const stop = decideStop(loop);
          if (stop) {
            stopped = stop;
            break;
          }
          // "Pause for approval before each pass": the first pass too, so the starting point's critique is seen first.
          if (loop.limits.approval === "each" && !approved) {
            loop.status = "waiting";
            loop.pending = { kind: "approve-pass", text: `${loop.usage.passes ? `Pass ${loop.usage.passes} is done.` : "The starting point is evaluated."} Run pass ${loop.usage.passes + 1} of ${loop.limits.maxPasses}?` };
            save(loop);
            return;
          }
          approved = false;
          const early = await runPass(loop, rt, s, backend);
          if (early) {
            stopped = early;
            break;
          }
        }
      } catch (e) {
        const reason = rt.stopReason;
        if (reason === "cancelled") stopped = { reason, text: CANCELLED_TEXT };
        else if (reason === "repeated-failure") stopped = { reason, text: rt.failureText };
        else if (reason) stopped = budgetStop(loop, reason, rt.projected);
        else stopped = { reason: "error", text: `Something went wrong: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) };
        deps.log?.(`refine ${loop.id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      } finally {
        rt.meter.pause();
        try {
          if (stopped) await finish(loop, s, stopped);
          else save(loop);
        } finally {
          s?.release();
          runs.delete(loop.id);
          job.end(stopped?.reason === "cancelled" ? { stopped: true } : stopped?.reason === "error" ? { error: stopped.text } : {});
        }
      }
    })();
    return rt;
  }

  /** After a restart: carry on from the saved step, never running a revision (or a paid job) twice. */
  async function resumeStep(loop: RefineLoop, rt: Runtime, s: BackendSession, backend: RefineBackend): Promise<void> {
    const signal = rt.abort.signal;
    const step = loop.step;
    record(loop, { step: "resume", ok: true, detail: step ? `Resumed during "${step.name}" of pass ${step.pass}.` : "Resumed between passes." });
    if (!cand(loop, "c0")?.evaluation) {
      await s.attach({ current: null, signal });
      return beginLoop(loop, rt, s, backend);
    }
    if (!step) {
      // Between passes: the next pass revises the best.
      await s.attach({ current: cand(loop, loop.bestId)?.checkpoint ?? null, signal });
      if (loop.currentId !== loop.bestId) await putBackBest(loop, s, signal);
      loop.step = undefined;
      save(loop);
      return;
    }
    await s.attach({ current: null, signal });
    const c = step.candidateId ? cand(loop, step.candidateId) : undefined;
    if ((step.name === "revise" || step.name === "capture" || step.name === "evaluate") && c && c.verdict === "pending") {
      const kept = (await s.survived?.(signal)) ?? false;
      if (kept) {
        const best = cand(loop, loop.bestId)!;
        const whole = c.corrected.includes("*");
        const mustNotTouch = whole ? [] : loop.units.filter((u) => best.evaluation?.units[u.id] === "pass").map((u) => u.id);
        // A resumed pass is never clean: it was interrupted.
        await evaluate(loop, rt, s, backend, c, { mustNotTouch, wide: !!c.wide, health: { toolFailures: 0, retries: 1, asked: 0, refused: 0, wide: 0 }, reviseOk: false });
      } else {
        c.verdict = "failed";
        c.reason = "The app closed during this pass and its changes were lost. The pass still counts.";
        await putBackBest(loop, s, signal);
      }
    } else if (step.name === "restore" || loop.currentId !== loop.bestId) {
      await putBackBest(loop, s, signal);
    }
    loop.step = undefined;
    save(loop);
  }

  // ---- the user's actions ---------------------------------------------------------------------------------------

  async function stop(id: string): Promise<RefineLoop | null> {
    const rt = runs.get(id);
    if (rt) {
      if (!rt.stopReason) rt.stopReason = "cancelled";
      rt.abort.abort(new Error("Stopped by you."));
      await rt.done;
      return deps.store.load(id);
    }
    const loop = deps.store.load(id);
    if (!loop || loop.status === "stopped" || loop.status === "accepted") return loop;
    if (acting.has(id)) throw new Error("Another action on this loop is still under way: try again when it is done.");
    // Waiting or interrupted: the working copy already holds the best (or is put back on a later action).
    await finish(loop, null, { reason: "cancelled", text: CANCELLED_TEXT });
    return loop;
  }

  function idle(loop: RefineLoop): void {
    if (runs.has(loop.id)) throw new Error("The loop is running: stop it first.");
    if (acting.has(loop.id)) throw new Error("Another action on this loop is still under way: try again when it is done.");
  }

  /** One of the user's actions on a loop, alone: nothing else changes the loop while it waits on a card or a session. */
  async function exclusive<T>(id: string, act: (loop: RefineLoop) => Promise<T>): Promise<T> {
    const loop = load(id);
    idle(loop);
    acting.add(id);
    try {
      return await act(loop);
    } finally {
      acting.delete(id);
    }
  }

  /** An open loop of this subject (running, waiting for the user, or interrupted), other than `except`. */
  const openLoopOf = (productionId: string, backend: RefineBackendKind, subjectId: string, except?: string): RefineLoop | undefined =>
    deps.store.list(productionId).find((l) => l.id !== except && l.backend === backend && l.subject.id === subjectId && (runs.has(l.id) || l.status === "waiting" || l.status === "interrupted"));

  async function continueFrom(old: RefineLoop, limits: Partial<RefineLimits> | undefined, brief: string | undefined, candidateId: string | undefined): Promise<RefineLoop> {
    if (old.status !== "stopped" && old.status !== "accepted") throw new Error(old.status === "interrupted" ? "Resume or stop this loop first." : "Stop this loop first.");
    if (openLoopOf(old.productionId, old.backend, old.subject.id)) throw new Error(`A refinement loop of ${old.subject.label} is already open: stop it first.`);
    const fromId = candidateId ?? old.currentId;
    const fromCand = cand(old, fromId);
    if (!fromCand?.checkpoint) throw new Error("That candidate has no checkpoint to continue from.");
    if (fromId !== "c0" && !fromCand.evaluation?.gatePassed) throw new Error("That candidate was not checked, or failed a hard check: continue from one that passed.");
    const at = now().toISOString();
    const loop: RefineLoop = {
      ...old,
      id: deps.store.newId(),
      brief: brief?.trim() || old.brief,
      limits: normalizeLimits({ ...old.limits, ...limits }),
      usage: emptyUsage(),
      status: "running",
      createdAt: at,
      updatedAt: at,
      continuedFrom: old.id,
      units: [],
      attempts: {},
      rollbacks: {},
      candidates: [],
      bestId: "c0",
      currentId: "c0",
      constraints: constraintRefs(constraintsFor(deps.store.constraints(), old.productionId, old.backend)),
      trajectory: [],
      paidCalls: [],
      suggestions: [],
    };
    delete loop.stopReason;
    delete loop.stopText;
    delete loop.pending;
    delete loop.step;
    delete loop.accepted;
    delete loop.trajectoryDropped;
    delete loop.goal;
    const s = await openForRun(loop);
    // The goal pictures come along: copied from the old loop's folder into this one's.
    const kept = old.goal ? copyGoal(loopDir(loop), old.goal.pictures, loopDir(old), deps.shrinkPicture) : null;
    if (kept?.goal) loop.goal = kept.goal;
    record(loop, { step: "start", ok: true, detail: `Continued from loop ${old.id} (${fromId}), with a budget of its own.${goalWords(kept)}`, pass: 0 });
    drive(loop, { kind: "start", from: { dir: loopDir(old), checkpoint: fromCand.checkpoint } }, s);
    return loop;
  }

  async function withSession<T>(loop: RefineLoop, act: (s: BackendSession, signal: AbortSignal) => Promise<T>): Promise<T> {
    const s = await backendOf(loop).open(loop, loopDir(loop));
    const own = new AbortController();
    try {
      await s.attach({ current: null, signal: own.signal });
      return await act(s, own.signal);
    } finally {
      s.release();
    }
  }

  return {
    list: (productionId: string): RefineLoop[] => deps.store.list(productionId),
    get: (id: string): RefineLoop | null => deps.store.load(id),
    running: (id: string): boolean => runs.has(id),

    async start(req: StartRequest): Promise<RefineLoop> {
      const backend = deps.backends[req.backend];
      if (!backend) throw new Error(`Refinement is not available for ${req.backend}.`);
      const busy = openLoopOf(req.productionId, req.backend, req.subject.id);
      if (busy) throw new Error(`A refinement loop of ${req.subject.label} is already open: stop it first.`);
      const brief = req.brief.trim();
      if (!brief) throw new Error("Write what the result should be first (the brief).");
      const builder = backend.builderModel(req.productionId);
      const judgeModel = req.judgeModel?.trim() || builder;
      if (!judgeModel) throw new Error("No model is set up for this production.");
      const refused = deps.refusesModel?.(judgeModel);
      if (refused) throw new Error(refused);
      const at = now().toISOString();
      const loop: RefineLoop = {
        id: deps.store.newId(),
        productionId: req.productionId,
        backend: req.backend,
        subject: req.subject,
        brief,
        limits: normalizeLimits({ ...req.limits }),
        usage: emptyUsage(),
        status: "running",
        createdAt: at,
        updatedAt: at,
        units: [],
        attempts: {},
        rollbacks: {},
        candidates: [],
        bestId: "c0",
        currentId: "c0",
        judge: { model: judgeModel, sameAsBuilder: judgeModel === builder },
        constraints: constraintRefs(constraintsFor(deps.store.constraints(), req.productionId, req.backend)),
        trajectory: [],
        paidCalls: [],
        suggestions: [],
      };
      // Hold the subject before anything is saved: a busy suite refuses here, with nothing to clean up.
      const s = await openForRun(loop);
      const copied = req.goal?.length ? copyGoal(loopDir(loop), req.goal, undefined, deps.shrinkPicture) : null;
      if (copied?.goal) loop.goal = copied.goal;
      record(loop, { step: "start", ok: true, detail: `Started: ${loop.limits.maxPasses} passes, ${loop.limits.maxMinutes} min, $${loop.limits.maxUsd.toFixed(2)}, ${loop.limits.maxToolCalls} tool calls, judge ${judgeModel}${loop.judge.sameAsBuilder ? " (the builder's own model)" : ""}.${goalWords(copied)}`, pass: 0 });
      drive(loop, { kind: "start" }, s);
      return loop;
    },

    stop,

    /**
     * The next pass, approved. The subject is held before the loop changes: a busy suite or a closed Blender refuses
     * here and the loop goes on waiting.
     */
    approvePass(id: string): Promise<RefineLoop> {
      return exclusive(id, async (loop) => {
        if (loop.status !== "waiting" || loop.pending?.kind !== "approve-pass") throw new Error("The loop is not waiting for your approval.");
        const s = await openForRun(loop);
        record(loop, { step: "approval", ok: true, detail: `Pass ${loop.usage.passes + 1} approved by you.` });
        drive(loop, { kind: "continue", approved: true }, s);
        return loop;
      });
    },

    resolveHeld(id: string, use: boolean): Promise<RefineLoop> {
      return exclusive(id, async (loop) => {
        const c = loop.pending?.kind === "held-candidate" && loop.pending.candidateId ? cand(loop, loop.pending.candidateId) : undefined;
        if (loop.status !== "waiting" || !c?.checkpoint) throw new Error("The loop is not waiting on a candidate.");
        const s = await openForRun(loop);
        record(loop, { step: "approval", ok: true, detail: use ? `${c.id} made the best by you.` : `You kept ${loop.bestId} over ${c.id}.` });
        const before = use
          ? async (s: BackendSession, signal: AbortSignal) => {
              await s.restore(c.checkpoint!, signal);
              c.verdict = "promoted";
              c.reason = `${c.reason} Made the best by you.`;
              loop.bestId = loop.currentId = c.id;
              save(loop);
            }
          : undefined;
        drive(loop, { kind: "continue", approved: true, ...(before ? { before } : {}) }, s);
        return loop;
      });
    },

    resume(id: string): Promise<RefineLoop> {
      return exclusive(id, async (loop) => {
        if (loop.status !== "interrupted") throw new Error("Only an interrupted loop can be resumed.");
        const s = await openForRun(loop);
        drive(loop, { kind: "resume" }, s);
        return loop;
      });
    },

    /**
     * Put the working copy back to any checkpoint, once the loop has ended (a loop that waits or was interrupted
     * revises its best next). The user's own model is not written: Accept does that.
     */
    restore(id: string, candidateId: string): Promise<RefineLoop> {
      return exclusive(id, async (loop) => {
        if (loop.status !== "stopped" && loop.status !== "accepted") throw new Error("Stop the loop first: until it ends, its working copy holds the best.");
        const c = cand(loop, candidateId);
        if (!c?.checkpoint) throw new Error("That candidate has no checkpoint.");
        await withSession(loop, (s, signal) => s.restore(c.checkpoint!, signal));
        loop.currentId = c.id;
        record(loop, { step: "restore", ok: true, detail: `${c.id} restored by you.` });
        save(loop);
        return loop;
      });
    },

    /**
     * Write a candidate to the user's own model, scene or video: replacing it always asks on a card first. Only the
     * starting point or a candidate that passed every hard check can be written: one that was never checked (stopped
     * or lost before its checks) cannot.
     */
    accept(id: string, candidateId: string, how: "replace" | "new"): Promise<RefineLoop> {
      return exclusive(id, async (loop) => {
        const c = cand(loop, candidateId);
        if (!c?.checkpoint) throw new Error("That candidate has no checkpoint.");
        if (c.id !== "c0" && !c.evaluation) throw new Error("That candidate was never checked, so it cannot be accepted.");
        if (c.id !== "c0" && !c.evaluation?.gatePassed) throw new Error("That candidate failed a hard check, so it cannot be accepted.");
        const backend = backendOf(loop);
        if (how === "replace") {
          const own = new AbortController();
          const yes = await deps.ask({ loopId: loop.id, productionId: loop.productionId, title: `Replace ${backend.replaceWords(loop)}?`, why: `It is overwritten with ${c.id} of the refinement loop. The starting point stays in the loop's folder as c0.` }, own.signal);
          record(loop, { step: "approval", ok: yes, detail: `${yes ? "Allowed" : "Declined"} by you: replace ${backend.replaceWords(loop)} with ${c.id}.` });
          if (!yes) {
            save(loop);
            return loop;
          }
        }
        const { target } = await withSession(loop, async (s, signal) => {
          if (loop.currentId !== c.id) await s.restore(c.checkpoint!, signal);
          return s.accept(c.checkpoint!, how, signal);
        });
        loop.currentId = c.id;
        loop.accepted = { candidateId: c.id, at: now().toISOString(), how, target };
        if (loop.status !== "stopped") {
          loop.stopReason = "cancelled";
          loop.stopText = "Ended by your Accept.";
        }
        loop.status = "accepted";
        loop.pending = undefined;
        record(loop, { step: "accept", ok: true, detail: `${c.id} accepted: ${how === "replace" ? "replaced" : "saved as"} ${target}.` });
        if (!loop.suggestions.length) loop.suggestions = suggestConstraints(loop, deps.store.constraints());
        save(loop);
        return loop;
      });
    },

    /**
     * A new loop from one of this loop's candidates (default: what its working copy holds), with its own budget:
     * nothing carries over but the starting point. Only from a loop that ended.
     */
    continueLoop(id: string, limits?: Partial<RefineLimits>, brief?: string, candidateId?: string): Promise<RefineLoop> {
      return exclusive(id, (old) => continueFrom(old, limits, brief, candidateId));
    },

    /** At app start: a loop that was running when the app closed is interrupted, with its budget kept. */
    markInterrupted(): void {
      for (const loop of deps.store.list()) {
        if (loop.status !== "running" || runs.has(loop.id)) continue;
        loop.status = "interrupted";
        loop.stopText = "The app closed while it ran. Resume carries on with what is left of its budget.";
        save(loop);
      }
    },

    /** Stop every running loop (the app is quitting): each puts its best back first. */
    async stopAll(): Promise<void> {
      await Promise.all([...runs.keys()].map((id) => stop(id)));
    },

    // ---- learned constraints --------------------------------------------------------------------------------------

    constraints: (): LearnedConstraint[] => deps.store.constraints(),

    saveSuggestion(loopId: string, suggestionId: string, text?: string): LearnedConstraint {
      const loop = load(loopId);
      idle(loop);
      const sug = loop.suggestions.find((s) => s.id === suggestionId);
      if (!sug) throw new Error("That suggestion is gone.");
      const clean = cleanConstraintText(text ?? sug.text);
      if (!clean) throw new Error("A rule needs some words.");
      const at = now().toISOString();
      const all = deps.store.constraints();
      const made: LearnedConstraint = { id: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, scope: "project", productionId: loop.productionId, backends: [loop.backend], text: clean, active: true, createdAt: at, updatedAt: at, provenance: sug.provenance };
      deps.store.saveConstraints([...all, made]);
      loop.suggestions = loop.suggestions.filter((s) => s.id !== suggestionId);
      record(loop, { step: "constraint", ok: true, detail: `Saved as a rule for this production: ${clean}`.slice(0, 300) });
      save(loop);
      deps.emit({ type: "constraints", constraints: deps.store.constraints() });
      return made;
    },

    dismissSuggestion(loopId: string, suggestionId: string): RefineLoop {
      const loop = load(loopId);
      idle(loop);
      loop.suggestions = loop.suggestions.filter((s) => s.id !== suggestionId);
      save(loop);
      return loop;
    },

    updateConstraint(id: string, patch: { text?: string; active?: boolean; backends?: RefineBackendKind[] }): LearnedConstraint[] {
      const all = deps.store.constraints();
      const c = all.find((x) => x.id === id);
      if (!c) throw new Error("That rule is gone.");
      if (patch.text !== undefined) {
        const clean = cleanConstraintText(patch.text);
        if (!clean) throw new Error("A rule needs some words.");
        c.text = clean;
      }
      if (patch.active !== undefined) c.active = patch.active;
      if (patch.backends?.length) c.backends = [...new Set(patch.backends)];
      c.updatedAt = now().toISOString();
      deps.store.saveConstraints(all);
      deps.emit({ type: "constraints", constraints: all });
      return all;
    },

    deleteConstraint(id: string): LearnedConstraint[] {
      const all = deps.store.constraints().filter((c) => c.id !== id);
      deps.store.saveConstraints(all);
      deps.emit({ type: "constraints", constraints: all });
      return all;
    },

    /** Use a rule in every production on this computer: always asked on a card. Narrowing never asks. */
    async setConstraintScope(id: string, scope: "project" | "all"): Promise<LearnedConstraint[]> {
      const first = deps.store.constraints().find((x) => x.id === id);
      if (!first) throw new Error("That rule is gone.");
      if (first.scope === scope) return deps.store.constraints();
      if (scope === "all") {
        const own = new AbortController();
        const yes = await deps.ask({ loopId: first.provenance.loopId, productionId: first.productionId, title: "Use this rule in every production?", why: `Every refinement loop on this computer will follow it, in every production: "${first.text}"` }, own.signal);
        if (!yes) return deps.store.constraints();
      }
      // Read again after the card: the rules may have changed while it was open (edited, disabled, deleted).
      const all = deps.store.constraints();
      const c = all.find((x) => x.id === id);
      if (!c) throw new Error("That rule was deleted while you decided.");
      if (scope === "all" && c.text !== first.text) throw new Error("That rule changed while you decided: widen it again to approve its new words.");
      if (scope === "all") c.widenedAt = now().toISOString();
      c.scope = scope;
      c.updatedAt = now().toISOString();
      deps.store.saveConstraints(all);
      deps.emit({ type: "constraints", constraints: all });
      return all;
    },
  };
}

export type RefineController = ReturnType<typeof createRefineController>;
