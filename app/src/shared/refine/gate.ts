/**
 * The gate and the comparison: how a candidate's evaluation is put together, and whether it replaces the best so far.
 * Decided by code in a fixed order, so a judge cannot promote what a hard check failed, and a worse candidate can never
 * replace a better one.
 */
import { mergeFindings, unitVerdicts } from "./findings.js";
import type { CandidateVerdict, CheckResult, Defect, Evaluation, JudgeRubric, WorkUnit } from "./types.js";

/** The overall score: the weighted mean of the category scores (rubric weights), to two decimals. Null if one is missing. */
export function scoreOf(categories: Readonly<Record<string, number>>, rubric: JudgeRubric): number | null {
  let sum = 0;
  let weights = 0;
  for (const c of rubric.categories) {
    const v = categories[c.id];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    sum += v * c.weight;
    weights += c.weight;
  }
  return weights > 0 ? Math.round((sum / weights) * 100) / 100 : null;
}

export const gatePassed = (checks: readonly CheckResult[]): boolean => checks.every((c) => c.pass || c.level !== "hard");

/**
 * A candidate's evaluation from its checks and, when it passed the gate and was judged, the judge's verdict. A
 * candidate that failed a hard check is not scored: its failed checks are its critique.
 */
export function assembleEvaluation(o: {
  checks: CheckResult[];
  judged: { categories: Record<string, number>; incumbentCategories?: Record<string, number>; defects: Defect[]; ambiguities: string[]; model: string; sameAsBuilder: boolean } | null;
  rubric: JudgeRubric;
  units: readonly WorkUnit[];
}): Evaluation {
  const passed = gatePassed(o.checks);
  const judged = passed ? o.judged : null;
  const defects = mergeFindings(o.checks, judged?.defects ?? [], o.units.map((u) => u.id));
  const evaluation: Evaluation = {
    gatePassed: passed,
    checks: o.checks,
    score: judged ? scoreOf(judged.categories, o.rubric) : null,
    categories: judged?.categories ?? {},
    defects,
    ambiguities: judged?.ambiguities ?? [],
    units: unitVerdicts(o.units, o.checks, defects),
  };
  if (judged) {
    evaluation.judge = { model: judged.model, sameAsBuilder: judged.sameAsBuilder };
    if (judged.incumbentCategories) evaluation.incumbentScore = scoreOf(judged.incumbentCategories, o.rubric);
  }
  return evaluation;
}

export interface PromotionInput {
  candidate: Evaluation;
  best: Evaluation;
  /** The whole subject's fingerprint differs from the best's. */
  changed: boolean;
  /** Units whose fingerprint differs from the best's. */
  changedUnits: readonly string[];
  /** Units that passed and were to stay exactly as they were this pass. */
  mustNotTouch: readonly string[];
  /** The units this pass was asked to correct. */
  corrected: readonly string[];
  /** The correction reached past one unit (several units, or the whole subject). */
  wide: boolean;
  /** No tool failure and no retry during the pass. */
  cleanPass: boolean;
  /** Rollbacks so far per unit. */
  rollbacks: Readonly<Record<string, number>>;
  minImprovement: number;
  labelOf?: (unitId: string) => string;
}

export interface PromotionDecision {
  verdict: Exclude<CandidateVerdict, "original" | "pending">;
  reason: string;
  /** The candidate's score minus the best's (same judge call when there was one). */
  delta?: number;
}

const EPS = 1e-9;
const fmt = (n: number): string => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));

/**
 * Whether the candidate replaces the best, in this order:
 *  1. it changed nothing: unchanged;
 *  2. a hard check failed: blocked (whatever the judge would say);
 *  3. an approved unit changed: blocked;
 *  4. the best failed a hard check and the candidate passes them all: promoted;
 *  5. it could not be judged: failed;
 *  6. better by the least improvement that counts: promoted, unless the correction was wide without a clean pass, or
 *     a unit it corrected was rolled back twice before: held for the user;
 *  7. within that margin: same (the best stays);
 *  8. lower: worse (the best is restored).
 */
export function decidePromotion(p: PromotionInput): PromotionDecision {
  const label = p.labelOf ?? ((id: string) => id);
  if (!p.changed) return { verdict: "unchanged", reason: "The revision changed nothing." };
  if (!p.candidate.gatePassed) {
    const failed = p.candidate.checks.filter((c) => !c.pass && c.level === "hard");
    return { verdict: "blocked", reason: `A hard check failed: ${failed.map((c) => `${c.label}${c.unitId ? ` (${label(c.unitId)})` : ""}`).join("; ")}.` };
  }
  const touched = p.changedUnits.filter((u) => p.mustNotTouch.includes(u));
  if (touched.length) return { verdict: "blocked", reason: `It changed ${touched.map(label).join(", ")}, which had passed and had to stay as ${touched.length === 1 ? "it was" : "they were"}.` };
  if (!p.best.gatePassed) return { verdict: "promoted", reason: "It passes every hard check; the best so far did not." };
  if (p.candidate.score === null) return { verdict: "failed", reason: "It could not be judged, so it cannot replace the best." };
  const base = typeof p.candidate.incumbentScore === "number" ? p.candidate.incumbentScore : p.best.score;
  if (base === null || base === undefined) return { verdict: "held", reason: "The best so far has no score to compare with; it waits for you." };
  const delta = Math.round((p.candidate.score - base) * 100) / 100;
  if (delta >= p.minImprovement - EPS) {
    if (p.wide && !p.cleanPass) return { verdict: "held", reason: `Better (${fmt(delta)}), but the correction reached past one unit and the pass had a failure or a retry; it waits for you.`, delta };
    const rolled = p.corrected.filter((u) => (p.rollbacks[u] ?? 0) >= 2);
    if (rolled.length) return { verdict: "held", reason: `Better (${fmt(delta)}), but ${rolled.map(label).join(", ")} was rolled back twice before; it waits for you.`, delta };
    return { verdict: "promoted", reason: `Better by ${delta.toFixed(2)} points.`, delta };
  }
  if (delta > -p.minImprovement + EPS) return { verdict: "same", reason: `No meaningful change (${fmt(delta)}; at least ${p.minImprovement} counts).`, delta };
  return { verdict: "worse", reason: `Worse by ${(-delta).toFixed(2)} points; the best was put back.`, delta };
}

/** Whether the subject must be put back to the best after this verdict (everything but a promotion). */
export const restoresBest = (v: CandidateVerdict): boolean => v !== "promoted" && v !== "original" && v !== "pending";

/** Whether the loop reached its target: the best passed every hard check and scores at least the target. */
export const targetReached = (best: Evaluation | undefined, target: number): boolean => !!best && best.gatePassed && best.score !== null && best.score >= target - EPS;
