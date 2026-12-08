/**
 * The brief and the judge. The brief is split into numbered lines (R1, R2...) so every defect can say which line it
 * comes from. The judge is one call with a fresh context that sees the best so far and the candidate side by side
 * (labelled A and B, which side is which alternates each pass), scores both per rubric category, and lists the
 * candidate's defects as strict JSON. The overall score is worked out by code (gate.ts), never asked of the judge.
 */
import { parseJsonLooseObject } from "../prompt-grammar.js";
import { isSeverity, keepJudgeDefect, type KnownRefs } from "./findings.js";
import type { CheckResult, Defect, JudgeRubric, WorkUnit } from "./types.js";

export interface BriefLine {
  id: string;
  text: string;
}

const MAX_LINES = 40;
const BULLET = /^\s*(?:[-*•–]|\d+[.)]|[a-z][.)])\s+/i;

/** The brief in numbered lines: one per line or bullet; a brief written as one paragraph is split into sentences. */
export function splitBrief(brief: string): BriefLine[] {
  let lines = brief
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(BULLET, "").trim())
    .filter(Boolean);
  if (lines.length === 1) lines = lines[0]!.split(/(?<=[.!?])\s+(?=["'(A-Z0-9])/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > MAX_LINES) lines = [...lines.slice(0, MAX_LINES - 1), lines.slice(MAX_LINES - 1).join(" ")];
  return lines.map((text, i) => ({ id: `R${i + 1}`, text }));
}

export const briefText = (lines: readonly BriefLine[]): string => lines.map((l) => `${l.id}. ${l.text}`).join("\n");

/** Which picture set is which in one judge call. */
export type JudgeSide = "candidate" | "incumbent";

export interface JudgeInput {
  rubric: JudgeRubric;
  brief: readonly BriefLine[];
  constraints: ReadonlyArray<{ ref: string; text: string }>;
  units: readonly WorkUnit[];
  /** The candidate's checks (the judge sees what was measured; every hard one passed, or it would not be judged). */
  checks: readonly CheckResult[];
  /** What the subject is ("a Forma model", "a 12-second Mograph video"), and anything the backend adds (storyboard, brand). */
  subject: string;
  context?: string;
  /** False when judging the starting point alone. */
  hasIncumbent: boolean;
  /** The candidate is B instead of A (alternated each pass, so a preference for one side cannot decide). */
  swap: boolean;
  /** How many goal pictures come first, before the sets (0 or absent: none). */
  goal?: number;
}

/** The judge's rule for goal pictures: what they decide, and what in them is not the goal. */
export const GOAL_RULE =
  "The goal pictures show what the brief describes: judge the shape, proportions, pose and parts against them. Their lighting, photo texture and background are not part of the goal.";

/** The order of the picture sets, A first: the controller attaches each set's pictures under its letter. */
export function judgeOrder(input: Pick<JudgeInput, "hasIncumbent" | "swap">): JudgeSide[] {
  if (!input.hasIncumbent) return ["candidate"];
  return input.swap ? ["incumbent", "candidate"] : ["candidate", "incumbent"];
}

const letter = (i: number): string => String.fromCharCode(65 + i);

/** The judge's system prompt and its message (the pictures go with the message, each set labelled by its letter). */
export function judgePrompt(input: JudgeInput): { system: string; text: string; order: JudgeSide[] } {
  const order = judgeOrder(input);
  const cand = letter(order.indexOf("candidate"));
  const cats = input.rubric.categories.map((c) => `- ${c.id} (${c.label}, weight ${c.weight}): ${c.about}`).join("\n");
  const scoreShape = Object.fromEntries(input.rubric.categories.map((c) => [c.id, 0]));
  const shape = {
    scores: Object.fromEntries(order.map((_, i) => [letter(i), scoreShape])),
    defects: [{ unit: "unit id, or null when it is not in one unit", category: input.rubric.categories[0]?.id ?? "category", severity: "critical | major | minor", cites: ["R1"], evidence: "what you see, and in which picture", expected: "what the brief asks", actual: "what is there", instruction: "one concrete change" }],
    ambiguities: ["what the brief leaves open"],
  };
  const system = [
    `You judge ${input.subject} against its brief. You did not make it; judge only what the pictures and the measurements show.`,
    "Rules:",
    "- Judge only against the brief's lines (R1...), the learned constraints (C1...) and the checks given. Every defect cites at least one of their ids in \"cites\".",
    "- Do not add requirements the brief does not state. Where the brief leaves something open, list it in \"ambiguities\" instead of as a defect.",
    "- Score every category from 0 to 10 for each picture set, independently. Do not give an overall score.",
    `- Defects are about set ${cand} only. Each names its unit by the unit's id from the list, or null only when it cannot be put in one unit.`,
    "- Each instruction is one concrete change a builder can make (\"lower the handle by 2 cm\"), never \"improve\" or \"make it better\".",
    "- severity: critical (the brief is not met), major (clearly wrong, should be fixed), minor (polish).",
    ...(input.goal ? [`- ${GOAL_RULE} A difference from them is a defect of the brief's line it concerns: cite that line.`] : []),
    ...input.rubric.rules.map((r) => `- ${r}`),
    "Answer with JSON only, in this shape:",
    JSON.stringify(shape),
  ].join("\n");
  const units = input.units.map((u) => `- ${u.id}: ${u.label}${u.dependsOn.length ? ` (depends on ${u.dependsOn.join(", ")})` : ""}`).join("\n");
  const checks = input.checks.map((c) => `- ${c.id} [${c.level}${c.unitId ? `, ${c.unitId}` : ""}] ${c.pass ? "pass" : "FAIL"}: ${c.label}. ${c.evidence}`).join("\n");
  const sets = order.length === 1 ? `One picture set, ${letter(0)}: the candidate.` : `Two picture sets, ${letter(0)} and ${letter(1)}, made the same way (same views, same timestamps). Score both; defects only for ${cand}.`;
  const text = [
    "Brief:",
    briefText(input.brief),
    input.constraints.length ? `\nLearned constraints:\n${input.constraints.map((c) => `${c.ref}. ${c.text}`).join("\n")}` : "",
    `\nUnits:\n${units}`,
    checks ? `\nChecks of ${cand} (measured by code):\n${checks}` : "",
    input.context ? `\n${input.context}` : "",
    `\nCategories:\n${cats}`,
    input.goal ? `\nFirst the goal: ${input.goal === 1 ? "one picture" : `${input.goal} pictures`} of what the brief describes (not scored).` : "",
    `\n${sets}`,
  ]
    .filter(Boolean)
    .join("\n");
  return { system, text, order };
}

/** A judge answer read into what the loop uses, or why it cannot be used (then the judge is asked once to repair it). */
export type ParsedVerdict =
  | { ok: true; categories: Record<string, number>; incumbentCategories?: Record<string, number>; defects: Defect[]; ambiguities: string[]; dropped: number }
  | { ok: false; error: string };

const clampScore = (v: number): number => Math.min(10, Math.max(0, v));

function readScores(raw: unknown, rubric: JudgeRubric): Record<string, number> | string {
  if (!raw || typeof raw !== "object") return "no scores";
  const r = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const c of rubric.categories) {
    const v = typeof r[c.id] === "string" ? Number(r[c.id]) : r[c.id];
    if (typeof v !== "number" || !Number.isFinite(v)) return `no score for "${c.id}"`;
    out[c.id] = clampScore(v);
  }
  return out;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Read the judge's answer. `order`: the picture sets as judgePrompt gave them. */
export function parseVerdict(text: string, o: { rubric: JudgeRubric; order: readonly JudgeSide[]; refs: KnownRefs; unitIds: ReadonlySet<string> }): ParsedVerdict {
  const j = parseJsonLooseObject(text);
  if (!j) return { ok: false, error: "The answer was not a JSON object." };
  const scores = j.scores && typeof j.scores === "object" ? (j.scores as Record<string, unknown>) : null;
  if (!scores) return { ok: false, error: "The answer has no \"scores\"." };
  const bySide: Partial<Record<JudgeSide, Record<string, number>>> = {};
  for (let i = 0; i < o.order.length; i++) {
    const s = readScores(scores[letter(i)], o.rubric);
    if (typeof s === "string") return { ok: false, error: `Set ${letter(i)}: ${s}.` };
    bySide[o.order[i]!] = s;
  }
  const rawDefects = Array.isArray(j.defects) ? j.defects : [];
  const categories = new Set(o.rubric.categories.map((c) => c.id));
  const defects: Defect[] = [];
  let dropped = 0;
  for (const raw of rawDefects) {
    if (!raw || typeof raw !== "object") {
      dropped++;
      continue;
    }
    const r = raw as Record<string, unknown>;
    const unit = r.unit === null || r.unit === undefined || r.unit === "null" ? null : str(r.unit);
    const category = str(r.category);
    const d: Defect = {
      unitId: unit === "" ? null : unit,
      category: categories.has(category) ? category : (o.rubric.categories[0]?.id ?? "other"),
      severity: isSeverity(r.severity) ? r.severity : "major",
      source: "judge",
      cites: Array.isArray(r.cites) ? r.cites.filter((c): c is string => typeof c === "string") : typeof r.cites === "string" ? [r.cites] : [],
      evidence: str(r.evidence),
      ...(str(r.expected) ? { expected: str(r.expected) } : {}),
      ...(str(r.actual) ? { actual: str(r.actual) } : {}),
      instruction: str(r.instruction),
    };
    const kept = keepJudgeDefect(d, o.refs, o.unitIds);
    if (kept) defects.push(kept);
    else dropped++;
  }
  const ambiguities = Array.isArray(j.ambiguities) ? j.ambiguities.map(str).filter(Boolean).slice(0, 12) : [];
  return {
    ok: true,
    categories: bySide.candidate!,
    ...(bySide.incumbent ? { incumbentCategories: bySide.incumbent } : {}),
    defects,
    ambiguities,
    dropped,
  };
}

/** The one repair asked of the judge when its answer could not be read. */
export const repairPrompt = (error: string): string => `Your answer could not be used: ${error} Answer again with the JSON object only, in the shape given, with a score for every category of every set.`;
