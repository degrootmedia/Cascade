/**
 * The learning edge: reusable rules a loop suggests and the user saves. Suggested only from corrections that were
 * promoted (and so passed every hard check and scored better) and from a unit that kept failing; never from a
 * rejected candidate. Saved for the production they came from; widening one to every production on this computer is
 * asked on a card. Active ones go into later loops' briefs, corrections and judges as C1, C2...
 */
import { correctable } from "./findings.js";
import type { ConstraintSuggestion, Defect, LearnedConstraint, RefineBackendKind, RefineLoop } from "./types.js";

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MAX_TEXT = 300;

/** A rule's text from a defect that a promoted correction fixed. */
const ruleFrom = (d: Defect, unitLabel: string | null): string => {
  const what = d.expected ? `${d.instruction.replace(/\.$/, "")} (${d.expected})` : d.instruction.replace(/\.$/, "");
  return `${unitLabel ? `${unitLabel}: ` : ""}${what}.`.slice(0, MAX_TEXT);
};

/**
 * What a loop suggests learning, after it stopped:
 *  - accepted-correction: a defect of the best before a promoted pass that the promoted candidate no longer has;
 *  - repeated-failure: the diagnosis of a unit out of corrections (stopText), as a rule to check it early.
 * Without the ones already saved (same text).
 */
export function suggestConstraints(loop: Pick<RefineLoop, "id" | "productionId" | "candidates" | "units" | "stopReason" | "stopText" | "updatedAt" | "bestId" | "attempts">, saved: readonly LearnedConstraint[]): ConstraintSuggestion[] {
  const label = (id: string | null): string | null => (id ? (loop.units.find((u) => u.id === id)?.label ?? id) : null);
  const known = new Set(saved.map((c) => norm(c.text)));
  const out: ConstraintSuggestion[] = [];
  const add = (s: Omit<ConstraintSuggestion, "id">): void => {
    if (known.has(norm(s.text))) return;
    known.add(norm(s.text));
    out.push({ ...s, id: `s${out.length + 1}` });
  };
  let best = loop.candidates.find((c) => c.verdict === "original");
  for (const c of loop.candidates) {
    if (c.verdict !== "promoted" || !best?.evaluation || !c.evaluation) continue;
    const before = correctable(best.evaluation.defects).filter((d) => d.unitId === null || c.corrected.includes(d.unitId));
    const still = new Set(c.evaluation.defects.map((d) => `${d.unitId ?? "*"}|${d.checkId ?? norm(d.category)}`));
    for (const d of before) {
      if (still.has(`${d.unitId ?? "*"}|${d.checkId ?? norm(d.category)}`)) continue;
      add({
        text: ruleFrom(d, label(d.unitId)),
        kind: "accepted-correction",
        ...(d.unitId ? { unitId: d.unitId } : {}),
        provenance: { loopId: loop.id, productionId: loop.productionId, candidateId: c.id, pass: c.pass, critique: `${d.evidence}${d.cites.length ? ` [${d.cites.join(", ")}]` : ""}`, at: c.at },
      });
    }
    best = c;
  }
  // The defect that kept failing, as the best still has it: the best is the starting point or a promoted candidate,
  // never a rejected one (a blocked or worse candidate's own defects are not learned from).
  if ((loop.stopReason === "unit-attempts" || loop.stopReason === "repeated-critique") && loop.stopText) {
    const kept = loop.candidates.find((c) => c.id === loop.bestId);
    if (kept && (kept.verdict === "original" || kept.verdict === "promoted")) {
      const defects = correctable(kept.evaluation?.defects ?? []);
      const top = defects.find((d) => (loop.attempts[d.unitId ?? "*"] ?? 0) > 0) ?? defects[0];
      add({
        text: `Check early: ${top ? `${label(top.unitId) ? `${label(top.unitId)}: ` : ""}${top.instruction}` : loop.stopText}`.slice(0, MAX_TEXT),
        kind: "repeated-failure",
        ...(top?.unitId ? { unitId: top.unitId } : {}),
        provenance: { loopId: loop.id, productionId: loop.productionId, candidateId: kept.id, pass: kept.pass, critique: loop.stopText, at: loop.updatedAt },
      });
    }
  }
  return out;
}

/** The constraints that apply to a loop: active, of its backend, and of its production or widened to every production. */
export function constraintsFor(all: readonly LearnedConstraint[], productionId: string, backend: RefineBackendKind): LearnedConstraint[] {
  return all.filter((c) => c.active && c.backends.includes(backend) && (c.scope === "all" || c.productionId === productionId));
}

/** The loop's copy of them, numbered C1, C2... (as the brief's lines are R1, R2...). */
export const constraintRefs = (list: readonly LearnedConstraint[]): Array<{ id: string; ref: string; text: string }> => list.map((c, i) => ({ id: c.id, ref: `C${i + 1}`, text: c.text }));

/** A saved rule's text, cleaned: one line, not empty, not too long. Null when nothing is left. */
export function cleanConstraintText(text: string): string | null {
  const t = text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  return t ? t : null;
}

/** Whether a constraint may change scope this way without asking: narrowing never asks, widening always does. */
export const wideningNeedsApproval = (from: LearnedConstraint["scope"], to: LearnedConstraint["scope"]): boolean => from === "project" && to === "all";
