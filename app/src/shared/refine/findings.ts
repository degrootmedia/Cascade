/**
 * Findings: the defects of a candidate, from its failed checks and from the judge, merged by code. A judge's defect
 * must cite something it was given (a brief line "R2", a learned constraint "C1", a check id); one that cites nothing
 * is dropped, because it would be a requirement the judge made up. Duplicates are merged (the worst severity wins),
 * and the list is ranked: severity first, then checks before the judge, then the units' own order.
 */
import type { CheckResult, Defect, Evaluation, Severity, WorkUnit } from "./types.js";

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };

export const isSeverity = (v: unknown): v is Severity => v === "critical" || v === "major" || v === "minor";

/** The defect a failed check is: a hard check is critical, a soft one major (it is still to be fixed). */
export function defectOfCheck(c: CheckResult): Defect {
  return {
    unitId: c.unitId ?? null,
    category: "checks",
    severity: c.level === "hard" ? "critical" : "major",
    source: "check",
    checkId: c.id,
    cites: [c.id],
    evidence: c.evidence,
    ...(c.expected !== undefined ? { expected: c.expected } : {}),
    ...(c.actual !== undefined ? { actual: c.actual } : {}),
    instruction: c.fix ?? `Make "${c.label}" pass.`,
  };
}

/** What a judge's defect may cite: the brief's lines, the constraints' refs and the checks' ids. */
export interface KnownRefs {
  brief: readonly string[];
  constraints: readonly string[];
  checks: readonly string[];
}

/**
 * A judge's defect kept as the loop will use it, or null when it must be dropped: it cites nothing it was given, names
 * a unit that is not one, or gives no instruction. Unknown citations are removed; what is left must be one at least.
 */
export function keepJudgeDefect(d: Defect, refs: KnownRefs, unitIds: ReadonlySet<string>): Defect | null {
  const known = new Set([...refs.brief, ...refs.constraints, ...refs.checks].map((r) => r.toUpperCase()));
  const cites = [...new Set(d.cites.map((c) => c.trim()).filter((c) => known.has(c.toUpperCase())))];
  if (!cites.length) return null;
  if (!d.instruction.trim()) return null;
  if (d.unitId !== null && !unitIds.has(d.unitId)) return null;
  return { ...d, cites, source: "judge" };
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Two defects that say the same thing about the same place. */
const dedupeKey = (d: Defect): string => (d.checkId ? `check:${d.checkId}:${d.unitId ?? "*"}` : `judge:${d.unitId ?? "*"}:${norm(d.category)}:${norm(d.instruction).slice(0, 80)}`);

/**
 * The candidate's defects, merged: failed checks (as defects) and the judge's kept ones, without duplicates, ranked.
 * `unitOrder`: the units in their order, so ties come out the same way every time.
 */
export function mergeFindings(checks: readonly CheckResult[], judged: readonly Defect[], unitOrder: readonly string[]): Defect[] {
  const fromChecks = checks.filter((c) => !c.pass).map(defectOfCheck);
  const byKey = new Map<string, Defect>();
  for (const d of [...fromChecks, ...judged]) {
    const key = dedupeKey(d);
    const had = byKey.get(key);
    if (!had) byKey.set(key, d);
    else if (SEVERITY_RANK[d.severity] < SEVERITY_RANK[had.severity]) byKey.set(key, { ...d, cites: [...new Set([...had.cites, ...d.cites])] });
    else byKey.set(key, { ...had, cites: [...new Set([...had.cites, ...d.cites])] });
  }
  const order = new Map(unitOrder.map((id, i) => [id, i]));
  const place = (d: Defect): number => (d.unitId === null ? -1 : order.get(d.unitId) ?? unitOrder.length);
  return [...byKey.values()].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (a.source === b.source ? 0 : a.source === "check" ? -1 : 1) ||
      place(a) - place(b) ||
      dedupeKey(a).localeCompare(dedupeKey(b)),
  );
}

/**
 * Each unit's verdict: "fail" when a check about it failed, or a major or critical defect is in it. A defect that names
 * no unit fails no unit by itself: it makes a correction of the whole subject (correction.ts).
 */
export function unitVerdicts(units: readonly WorkUnit[], checks: readonly CheckResult[], defects: readonly Defect[]): Record<string, "pass" | "fail"> {
  const failed = new Set<string>();
  for (const c of checks) if (!c.pass && c.unitId) failed.add(c.unitId);
  for (const d of defects) if (d.unitId && d.severity !== "minor") failed.add(d.unitId);
  return Object.fromEntries(units.map((u) => [u.id, failed.has(u.id) ? "fail" : "pass"]));
}

/** The defects that count for correcting (major and critical); minor ones are reported, not corrected. */
export const correctable = (defects: readonly Defect[]): Defect[] => defects.filter((d) => d.severity !== "minor");

/**
 * The critique in a form two passes can be compared by: which units, which checks, which categories. Words the judge
 * chose do not count (it says the same thing differently each time).
 */
export function critiqueSignature(e: Pick<Evaluation, "defects">): string[] {
  return [...new Set(correctable(e.defects).map((d) => `${d.unitId ?? "*"}|${d.checkId ?? norm(d.category)}`))].sort();
}

/** How alike two critiques are, 0..1 (Jaccard of their signatures). Two empty critiques are not alike: nothing failed. */
export function critiqueSimilarity(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const inter = b.filter((x) => sa.has(x)).length;
  return inter / new Set([...a, ...b]).size;
}

/** The main thing wrong, in one line (the panel's "main critique"). */
export function mainCritique(e: Pick<Evaluation, "defects">, labelOf: (unitId: string) => string): string {
  const d = e.defects[0];
  if (!d) return "Nothing to correct.";
  const where = d.unitId ? `${labelOf(d.unitId)}: ` : "";
  return `${where}${d.evidence}${d.expected ? ` (expected ${d.expected})` : ""}`;
}
