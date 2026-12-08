/**
 * When a loop stops: every stopping rule, checked in one fixed order before each pass and after each evaluation. The
 * counters it reads are the loop's own (saved after every step), so a retry, a reconnect, a reload or a restart never
 * gives a loop more than it was allowed.
 */
import { critiqueSignature, critiqueSimilarity } from "./findings.js";
import { targetReached } from "./gate.js";
import { overBudget, spentUsd } from "./limits.js";
import type { Candidate, FailureKind, RefineLimits, RefineLoop, RefineUsage, StopReason, TrajectoryEntry, TrajectoryStep, WorkUnit } from "./types.js";

export interface StopDecision {
  reason: StopReason;
  /** The stop in words, with the numbers (and, for a unit that kept failing, the diagnosis). */
  text: string;
}

type LoopView = Pick<RefineLoop, "limits" | "usage" | "candidates" | "bestId" | "attempts" | "rollbacks" | "trajectory" | "units">;

/**
 * The kind of failure a successful step of this kind clears. Putting the best back does not clear a failed checkpoint:
 * it follows every failed one, so it would hide a checkpoint that fails on every pass.
 */
const CLEARS: Partial<Record<TrajectoryStep, FailureKind[]>> = {
  tool: ["tool", "link"],
  capture: ["renderer", "link"],
  judge: ["judge"],
  revise: ["revise"],
  checkpoint: ["checkpoint"],
};

/**
 * The newest run of the same failure: its kind and how many times in a row it happened (a success of the same kind
 * ends the run; other steps between do not).
 */
export function failureStreak(trajectory: readonly TrajectoryEntry[]): { kind: FailureKind; count: number } | null {
  let kind: FailureKind | null = null;
  let count = 0;
  for (let i = trajectory.length - 1; i >= 0; i--) {
    const e = trajectory[i]!;
    if (e.failure) {
      if (kind === null) kind = e.failure;
      if (e.failure === kind) count++;
      continue;
    }
    if (kind !== null && e.ok && CLEARS[e.step]?.includes(kind)) break;
  }
  return kind ? { kind, count } : null;
}

const FAILURE_WORDS: Record<FailureKind, string> = {
  tool: "a tool call failed",
  renderer: "rendering the views or frames failed",
  link: "the connection to the program was lost",
  judge: "the judge could not give a usable answer",
  revise: "the revision failed",
  checkpoint: "saving or restoring a checkpoint failed",
};

/** The user's Stop in words, after its label ("Stopped by you"). */
export const CANCELLED_TEXT = "The best so far is kept.";

/** The repeated-failure stop in words. */
export const repeatedFailureText = (kind: FailureKind, count: number): string => `It stopped because ${FAILURE_WORDS[kind]} ${count} times in a row.`;

const minutes = (ms: number): string => `${Math.round(ms / 6000) / 10} min`;

function budgetText(reason: "time" | "money" | "tokens" | "tool-calls", limits: RefineLimits, u: RefineUsage): string {
  switch (reason) {
    case "time":
      return `It reached its time limit (${minutes(u.activeMs)} of ${limits.maxMinutes} min).`;
    case "money":
      return `It reached its money limit ($${spentUsd(u).toFixed(2)} of $${limits.maxUsd.toFixed(2)}).`;
    case "tokens":
      return `It reached its token limit (${u.tokens.toLocaleString("en-US")} of ${limits.maxTokens.toLocaleString("en-US")}).`;
    case "tool-calls":
      return `It reached its tool-call limit (${u.toolCalls} of ${limits.maxToolCalls}).`;
  }
}

/**
 * Why a unit kept failing, from what the loop recorded: the tool path (the builder's tools failed, or it could not
 * change the unit), the split (corrections spilled into other units, or the defects are not in one unit), or the brief
 * (the judge found it ambiguous where the defects cite it, or the same requirement keeps failing).
 */
export function diagnoseUnit(loop: Pick<RefineLoop, "candidates" | "trajectory" | "units">, unitId: string): { cause: "tool path" | "split" | "brief"; text: string } {
  const label = loop.units.find((u) => u.id === unitId)?.label ?? unitId;
  const asked = loop.candidates.filter((c) => c.corrected.includes(unitId));
  const passes = new Set(asked.map((c) => c.pass));
  const toolFailures = loop.trajectory.filter((e) => passes.has(e.pass) && (e.failure === "tool" || e.failure === "revise" || e.failure === "link")).length;
  const notChanged = asked.filter((c) => c.evidence && !c.changedUnits.includes(unitId)).length;
  if (toolFailures > 0 || (asked.length > 0 && notChanged >= Math.ceil(asked.length / 2))) {
    return {
      cause: "tool path",
      text: `${label} failed after ${asked.length} corrections. The tool path looks like the problem: ${notChanged ? `${notChanged} of them left it unchanged` : ""}${notChanged && toolFailures ? " and " : ""}${toolFailures ? `${toolFailures} tool call${toolFailures === 1 ? "" : "s"} failed` : ""}.`,
    };
  }
  const spilled = asked.filter((c) => c.changedUnits.some((u) => u !== unitId && !c.corrected.includes(u))).length;
  const unplaced = asked.some((c) => c.evaluation?.defects.some((d) => d.unitId === null && d.severity !== "minor"));
  if (spilled > 0 || unplaced) {
    return {
      cause: "split",
      text: `${label} failed after ${asked.length} corrections. The split looks like the problem: ${spilled ? `${spilled} correction${spilled === 1 ? "" : "s"} also changed other units` : "some defects could not be put in one unit"}, so this unit cannot be fixed on its own.`,
    };
  }
  const last = asked[asked.length - 1]?.evaluation;
  const cited = [...new Set((last?.defects ?? []).filter((d) => d.unitId === unitId).flatMap((d) => d.cites.filter((c) => /^R\d+$/i.test(c))))];
  const ambiguous = last?.ambiguities.length ? ` The judge found the brief open on: ${last.ambiguities.slice(0, 2).join("; ")}.` : "";
  return {
    cause: "brief",
    text: `${label} failed after ${asked.length} corrections that each changed it. The brief looks like the problem${cited.length ? ` (${cited.join(", ")})` : ""}: it may ask for something the tools cannot make, or ask for it unclearly.${ambiguous}`,
  };
}

const evaluated = (c: Candidate | undefined): c is Candidate & { evaluation: NonNullable<Candidate["evaluation"]> } => !!c?.evaluation;

/**
 * Whether the loop stops now, and why. Checked in this order: cancelled; a cap (time, money, tokens, tool calls); the
 * target reached; the last pass worse (when the user chose to stop on a worse pass), unchanged, or no better; the same
 * critique twice with the units it names unchanged; the same failure too many times in a row; every pass used; a unit
 * out of corrections; nothing concrete left to correct.
 */
export function decideStop(loop: LoopView, o: { cancelled?: boolean } = {}): StopDecision | null {
  const { limits, usage } = loop;
  if (o.cancelled) return { reason: "cancelled", text: CANCELLED_TEXT };
  const cap = overBudget(limits, usage);
  if (cap) return { reason: cap, text: budgetText(cap, limits, usage) };

  const best = loop.candidates.find((c) => c.id === loop.bestId);
  if (targetReached(best?.evaluation, limits.targetScore)) {
    return { reason: "target-reached", text: `The best scores ${best!.evaluation!.score!.toFixed(2)} with every hard check passing (target ${limits.targetScore}).` };
  }

  const last = loop.candidates[loop.candidates.length - 1];
  if (last && last.pass > 0) {
    if (last.verdict === "worse" && limits.onWorse === "stop") return { reason: "worse", text: `Pass ${last.pass} was worse than the best, so the best was put back and the loop stopped.` };
    if (last.verdict === "unchanged") return { reason: "unchanged", text: `Pass ${last.pass} changed nothing, so another pass would not either.` };
    if (last.verdict === "same") return { reason: "no-improvement", text: `Pass ${last.pass} made no meaningful improvement (${last.reason})` };
  }

  const judged = loop.candidates.filter(evaluated);
  if (judged.length >= 2) {
    const a = judged[judged.length - 2]!;
    const b = judged[judged.length - 1]!;
    const sa = critiqueSignature(a.evaluation);
    const sb = critiqueSignature(b.evaluation);
    const named = new Set(sa.map((s) => s.split("|")[0]!).filter((u) => u !== "*"));
    const sameOutput = [...named].every((u) => a.evidence?.fingerprints[u] !== undefined && a.evidence?.fingerprints[u] === b.evidence?.fingerprints[u]);
    if (b.pass > 0 && critiqueSimilarity(sa, sb) >= 0.8 && named.size > 0 && sameOutput) {
      return { reason: "repeated-critique", text: `Pass ${b.pass} got the same critique as the one before, and the units it names did not change.` };
    }
  }

  const streak = failureStreak(loop.trajectory);
  if (streak && streak.count >= limits.maxSameFailures) {
    return { reason: "repeated-failure", text: repeatedFailureText(streak.kind, streak.count) };
  }

  const failedUnits = best?.evaluation ? loop.units.filter((u) => best.evaluation!.units[u.id] === "fail") : [];
  const spent = failedUnits.find((u) => (loop.attempts[u.id] ?? 0) >= limits.maxAttemptsPerUnit);
  // Every pass used is the plainer reason when both hold; the unit's diagnosis goes with it.
  if (usage.passes >= limits.maxPasses) return { reason: "max-passes", text: `It used all ${limits.maxPasses} passes it was allowed.${spent ? ` ${diagnoseUnit(loop, spent.id).text}` : ""}` };
  if (spent) return { reason: "unit-attempts", text: diagnoseUnit(loop, spent.id).text };
  if (best?.evaluation && (loop.attempts["*"] ?? 0) >= limits.maxAttemptsPerUnit && best.evaluation.defects.some((d) => d.unitId === null && d.severity !== "minor")) {
    return { reason: "unit-attempts", text: `Corrections of the whole subject failed ${loop.attempts["*"]} times. The split or the brief looks like the problem: the defects are not in any one unit.` };
  }

  if (best?.evaluation && best.evaluation.gatePassed && best.evaluation.score !== null && !best.evaluation.defects.some((d) => d.severity !== "minor")) {
    return { reason: "no-improvement", text: `Nothing concrete is left to correct: the best scores ${best.evaluation.score.toFixed(2)} (target ${limits.targetScore}) and the judge named no defect to fix.` };
  }

  return null;
}

/** The units the loop has corrected, with how often, for the report. */
export const correctionCounts = (units: readonly WorkUnit[], attempts: Readonly<Record<string, number>>): Array<{ unit: WorkUnit; attempts: number }> =>
  units.filter((u) => (attempts[u.id] ?? 0) > 0).map((u) => ({ unit: u, attempts: attempts[u.id]! }));
