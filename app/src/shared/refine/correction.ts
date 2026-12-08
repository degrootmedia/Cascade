/**
 * Scoped correction: what the reviser is asked to change in one pass. Only failed units, only those whose
 * dependencies passed (a unit that consumes a failing one waits for the next pass), each with its verdict, reason,
 * evidence, allowed scope and the approved units it must leave exactly as they are. Defects that are in no one unit
 * make one request for the whole subject, which says why the scope had to widen.
 */
import type { BriefLine } from "./brief.js";
import { briefText } from "./brief.js";
import { correctable } from "./findings.js";
import { readyToCorrect } from "./units.js";
import type { CorrectionRequest, Evaluation, RefineBackendKind, WorkUnit } from "./types.js";

export interface CorrectionPlan {
  requests: CorrectionRequest[];
  /** Failed units left for a later pass (a dependency of theirs is being corrected now). */
  waiting: string[];
  /** Failed units out of corrections (the stopping rule reports them). */
  spent: string[];
  /** Units that passed: the pass must leave them exactly as they are. Empty when the whole subject is corrected. */
  mustNotTouch: string[];
  /** The correction reaches past one unit, and why (null: one unit). */
  wide: string | null;
}

const WHOLE: Record<RefineBackendKind, string> = { forma: "the whole model", blender: "the whole scene", mograph: "the whole video" };

/** What one pass corrects, from the best's evaluation (the subject holds the best when a pass starts). */
export function planCorrection(o: {
  backend: RefineBackendKind;
  units: readonly WorkUnit[];
  evaluation: Evaluation;
  attempts: Readonly<Record<string, number>>;
  maxAttempts: number;
}): CorrectionPlan {
  const defects = correctable(o.evaluation.defects);
  const failed = new Set(o.units.filter((u) => o.evaluation.units[u.id] === "fail").map((u) => u.id));
  const spent = [...failed].filter((id) => (o.attempts[id] ?? 0) >= o.maxAttempts);
  for (const id of spent) failed.delete(id);
  const { ready, waiting } = readyToCorrect(o.units, failed);
  const byId = new Map(o.units.map((u) => [u.id, u]));
  const passed = o.units.filter((u) => o.evaluation.units[u.id] === "pass").map((u) => u.id);

  const unplaced = defects.filter((d) => d.unitId === null || !byId.has(d.unitId));
  const wholeSpent = (o.attempts["*"] ?? 0) >= o.maxAttempts;
  const whole = unplaced.length > 0 && !wholeSpent;
  const wide = whole
    ? `Some defects are not in any one unit (${[...new Set(unplaced.map((d) => d.checkId ?? d.category))].join(", ")}), so the correction reaches ${WHOLE[o.backend]}.`
    : ready.length > 1
      ? `${ready.length} units failed whose dependencies passed; they are corrected together in this pass.`
      : null;
  const mustNotTouch = whole ? [] : passed;

  const requests: CorrectionRequest[] = ready.map((id) => {
    const unit = byId.get(id)!;
    const own = defects.filter((d) => d.unitId === id);
    const deps = unit.dependsOn.map((d) => byId.get(d)?.label ?? d);
    return {
      unitId: id,
      unitLabel: unit.label,
      verdict: "fail",
      reason: own[0] ? `${own[0].evidence}${own[0].expected ? ` (expected ${own[0].expected})` : ""}` : "A check about it failed.",
      evidence: own.map((d) => `${d.source === "check" ? `check ${d.checkId}` : `judge, ${d.cites.join(", ")}`}: ${d.evidence}`),
      defects: own,
      allowedScope: `Only ${unit.label}.${deps.length ? ` What it depends on (${deps.join(", ")}) stays as it is.` : ""}`,
      mustNotTouch,
      attempt: (o.attempts[id] ?? 0) + 1,
      maxAttempts: o.maxAttempts,
      ...(wide ? { wide } : {}),
    };
  });
  if (whole) {
    requests.unshift({
      unitId: "*",
      unitLabel: WHOLE[o.backend],
      verdict: "fail",
      reason: unplaced[0]!.evidence,
      evidence: unplaced.map((d) => `${d.source === "check" ? `check ${d.checkId}` : `judge, ${d.cites.join(", ")}`}: ${d.evidence}`),
      defects: unplaced,
      allowedScope: `${WHOLE[o.backend][0]!.toUpperCase()}${WHOLE[o.backend].slice(1)}, for these defects only. Change what passed only as far as the correction needs, and say what you changed.`,
      mustNotTouch,
      attempt: (o.attempts["*"] ?? 0) + 1,
      maxAttempts: o.maxAttempts,
      wide: wide!,
    });
  }
  return { requests, waiting, spent, mustNotTouch, wide };
}

/** The request the suite's agent gets for one pass: what to correct, how far it may reach, and what to leave alone. */
export function reviserMessage(o: {
  pass: number;
  maxPasses: number;
  plan: CorrectionPlan;
  brief: readonly BriefLine[];
  constraints: ReadonlyArray<{ ref: string; text: string }>;
  units: readonly WorkUnit[];
  /** Backend rules (Forma: "build in the loop's scene"; Blender: "never save or open files"...). */
  rules: readonly string[];
}): string {
  const label = (id: string): string => o.units.find((u) => u.id === id)?.label ?? id;
  const blocks = o.plan.requests.map((r) => {
    const defects = r.defects
      .map((d) => `  - [${d.severity}] ${d.evidence}${d.expected ? ` Expected: ${d.expected}.` : ""}${d.actual ? ` Now: ${d.actual}.` : ""}\n    Do: ${d.instruction}`)
      .join("\n");
    return [`${r.unitLabel} (${r.unitId === "*" ? "whole subject" : `unit ${r.unitId}`}), correction ${r.attempt} of ${r.maxAttempts}`, `  Why: ${r.reason}`, `  Scope: ${r.allowedScope}`, defects].join("\n");
  });
  return [
    `Refinement pass ${o.pass} of ${o.maxPasses}. Correct only what is listed here; everything else must come out exactly as it is now.`,
    "",
    ...blocks,
    "",
    o.plan.mustNotTouch.length ? `Leave these exactly as they are (they passed): ${o.plan.mustNotTouch.map(label).join(", ")}.` : "",
    o.plan.waiting.length ? `Not in this pass (they depend on something being corrected now): ${o.plan.waiting.map(label).join(", ")}.` : "",
    o.plan.wide ? `Scope: ${o.plan.wide}` : "",
    "",
    "The brief, for reference (do not add to it):",
    briefText(o.brief),
    o.constraints.length ? `\nLearned constraints:\n${o.constraints.map((c) => `${c.ref}. ${c.text}`).join("\n")}` : "",
    "",
    "Rules:",
    "- Do not export, publish, save over files, or delete the user's work.",
    ...o.rules.map((r) => `- ${r}`),
    "- When you are done, answer with one line per unit: what you changed, or why you could not.",
  ]
    .filter((l, i, all) => l !== "" || (all[i - 1] !== "" && i > 0))
    .join("\n")
    .trim();
}
