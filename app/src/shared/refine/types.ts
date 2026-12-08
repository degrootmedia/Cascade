/**
 * Refinement loops (2026-12-07): the words every part of the loop shares. A loop keeps improving one subject (a Forma
 * model of 3D Suite's gallery, a Blender scene that 3D Suite reaches over Blender MCP, or a Mograph Suite video) in
 * bounded passes: revise -> render -> deterministic checks -> judge against the brief -> revise only what failed ->
 * compare with the best so far. The controller (main/refine/) owns the loop; these types and the pure rules beside them
 * (limits, units, findings, gate, stop, correction, blast, constraints) decide everything that can be decided without
 * I/O, so they are tested without a window, a model or a 3D program.
 */

/** Which suite and which program a loop works through. */
export type RefineBackendKind = "forma" | "blender" | "mograph";

/**
 * A picture of what the result should look like (2026-12-08): a production reference by its name, or a picture saved
 * for the 3D chat by its path in the production's folder ("3d/pictures/attached-1a2b3c.png"). Main reads it; the page
 * only shows it.
 */
export interface RefineGoalPicture {
  /** The reference's name ("Crash Test Dummy"), or the attached file's own name. */
  name: string;
  /** Production-relative, forward slashes. Absent: the production reference of that name. */
  path?: string;
}

/** Goal pictures one loop may carry: each is sent with every revision and every judge call. */
export const REFINE_GOAL_MAX = 6;

/** A loop's goal pictures, copied into its own folder at Start (a deleted reference, a resume, a Continue keep them). */
export interface RefineGoal {
  pictures: Array<{ name: string; /** In the loop's folder: "goal/1-crash-test-dummy.png". */ file: string }>;
}

/** What the user allows a loop, set before it starts. Enforced by the controller, never asked of a model. */
export interface RefineLimits {
  /** Revisions (refinement passes). The evaluation of the starting point is not a pass. */
  maxPasses: number;
  /** Time the loop may run, all passes together (resumes included). */
  maxMinutes: number;
  /** Model money, reported or estimated from list prices, in US dollars. */
  maxUsd: number;
  /** Tokens in and out of every model call (builder and judge): the cap that applies even when no price is known. */
  maxTokens: number;
  /** Calls to the suite's tools (Forma, Blender MCP, Mograph, Tripo), the loop's own included. */
  maxToolCalls: number;
  /** Jobs whose money no provider reports (Tripo Studio, Blender's paid generators, Mograph's art images). */
  maxPaidJobs: number;
  /** Stop when the best candidate passed every hard check and scores at least this (0-10). */
  targetScore: number;
  /** A candidate must beat the best by this many points to count as better (0-10 scale). */
  minImprovement: number;
  /** Corrections one unit may get before the loop stops and says the brief, the split or the tool path is the problem. */
  maxAttemptsPerUnit: number;
  /** The same kind of failure (tool, renderer, Blender link, judge) this many times in a row stops the loop. */
  maxSameFailures: number;
  /** "auto": each pass is applied when it is better; "each": the loop waits for the user before each new pass. */
  approval: "auto" | "each";
  /** A worse pass is always reverted; then the loop stops ("stop") or uses the passes left ("continue"). */
  onWorse: "stop" | "continue";
  /** Blender: deleting objects and applying modifiers run without a card. Off: each such call asks. */
  allowDestructive: boolean;
}

/** What a loop has used so far. Never reset by a retry, a reconnect, a reload or a restart of an agent or the app. */
export interface RefineUsage {
  /** Revisions started (counted when one starts, so an interrupted one still counts). */
  passes: number;
  /** Milliseconds the loop has been running, across resumes. */
  activeMs: number;
  /** Tokens in and out, every model call. */
  tokens: number;
  /** Money the providers reported. */
  usdExact: number;
  /** Money worked out from list prices (no price reported). */
  usdEstimated: number;
  /** Model calls with no price at all (neither reported nor on a list): only the token cap bounds them. */
  unpricedCalls: number;
  /** Provider credits (Gab reports credits, not money). */
  credits: number;
  modelCalls: number;
  toolCalls: number;
  /** Jobs that spend money no provider reports (Tripo, Blender generators, art images). */
  paidJobs: number;
}

/**
 * The smallest part of the subject that can be judged and corrected on its own: a Forma part, a Blender top-level
 * object, a Mograph shot (or folder, or top-level object). Found by code from the subject itself, never by a model.
 */
export interface WorkUnit {
  /** Stable within a loop: the part's, object's or shot's own name or id. */
  id: string;
  /** What the user reads ("part body", "Shot 2: The problem"). */
  label: string;
  kind: "part" | "object" | "shot" | "folder" | "element";
  /** Units whose output this one consumes (it sits on, is parented to, cuts from...). */
  dependsOn: string[];
  /** Why each dependency is there ("parent", "constraint", "modifier", "contact", "track", "cut"), by unit id. */
  why?: Record<string, string>;
  /** Mograph: when the unit is on screen, in ms. */
  window?: { inMs: number; outMs: number };
}

/** One deterministic check of a candidate. */
export interface CheckResult {
  /** Stable code ("glb-parses", "watertight", "duration", "approved-unchanged"...). Routed by code, never by text. */
  id: string;
  /** What it checks, in words. */
  label: string;
  /** The unit it is about; absent: the whole subject. */
  unitId?: string;
  pass: boolean;
  /** "hard": a failure blocks promotion whatever any judge says. "soft": reported and given to the judge. */
  level: "hard" | "soft";
  /** What was measured ("12 non-manifold edges"). */
  evidence: string;
  expected?: string;
  actual?: string;
  /** What a correction should do about a failure, in words a builder can act on. */
  fix?: string;
}

export type Severity = "critical" | "major" | "minor";

/** One thing wrong with a candidate, from a failed check or from the judge. */
export interface Defect {
  /** The unit it is in; null when it cannot be isolated to one unit (then the scope must widen, and says why). */
  unitId: string | null;
  category: string;
  severity: Severity;
  source: "check" | "judge";
  checkId?: string;
  /**
   * What makes it a defect: a line of the brief ("R2"), a learned constraint ("C1") or a check id. The judge must cite
   * one; a judge's defect that cites nothing it was given is dropped (it would be a requirement the judge invented).
   */
  cites: string[];
  evidence: string;
  expected?: string;
  actual?: string;
  /** A concrete change, never "make it better". */
  instruction: string;
}

/** A picture the judge and the user see: a view of a model or a frame of a video. */
export interface EvidencePicture {
  /** Path relative to the loop's folder. */
  file: string;
  /** "front", "right", "top", "three-quarter", "1.20 s"... */
  label: string;
  /** The unit it shows, when it shows one. */
  unitId?: string;
}

/** What a capture of a candidate gives: the pictures, a fingerprint per unit, and facts the checks read. */
export interface Evidence {
  pictures: EvidencePicture[];
  /** By unit id: changes whenever the unit's geometry, material, timing... changes. */
  fingerprints: Record<string, string>;
  /** Of the whole subject (a change anywhere changes it). */
  fingerprint: string;
  /** Backend facts for the checks (sizes, counts...); kept small, shown in the trajectory. */
  facts?: Record<string, unknown>;
}

/** The judge's answer about one candidate (and the best so far, scored in the same call). */
export interface JudgeVerdict {
  model: string;
  /** The judge is the builder's model: it grades its own work, which is weak evidence. */
  sameAsBuilder: boolean;
  /** The candidate's score per rubric category, 0-10. */
  categories: Record<string, number>;
  /** The best so far, scored side by side in the same call. */
  incumbentCategories?: Record<string, number>;
  defects: Defect[];
  /** What the brief leaves open: flagged, never turned into a requirement. */
  ambiguities: string[];
}

export interface Evaluation {
  /** Every hard check passed. */
  gatePassed: boolean;
  checks: CheckResult[];
  /** From the categories (code, fixed weights); null when not judged (a hard check failed, or the judge failed). */
  score: number | null;
  categories: Record<string, number>;
  /** The best so far's score from the same judge call, when there was one. */
  incumbentScore?: number | null;
  /** Merged, deduplicated and ranked: checks first, then the judge's. */
  defects: Defect[];
  ambiguities: string[];
  judge?: { model: string; sameAsBuilder: boolean };
  /** By unit id: "fail" when a check about it failed or a defect of major or critical severity is in it. */
  units: Record<string, "pass" | "fail">;
}

/** Where a candidate's exact state is kept (relative to the loop's folder), so it can be restored. */
export interface Checkpoint {
  dir: string;
  files: string[];
  /** Backend detail (Blender: the scene's name; Mograph: the spec's rev). */
  note?: string;
}

/**
 * What happened to a candidate:
 *  - original: the starting point (pass 0), the first best;
 *  - promoted: better than the best, now the best;
 *  - blocked: a hard check failed or an approved unit changed (never promoted, whatever the judge said);
 *  - same: within the least improvement that counts;
 *  - worse: lower than the best (reverted);
 *  - unchanged: the revision changed nothing;
 *  - failed: the pass could not be finished or judged;
 *  - held: better, but waits for the user (a wide correction without a clean pass, or a unit rolled back before);
 *  - pending: being made or judged.
 */
export type CandidateVerdict = "original" | "promoted" | "blocked" | "same" | "worse" | "unchanged" | "failed" | "held" | "pending";

export interface Candidate {
  /** "c0" (the original), "c1"... */
  id: string;
  pass: number;
  at: string;
  checkpoint?: Checkpoint;
  evidence?: Evidence;
  evaluation?: Evaluation;
  verdict: CandidateVerdict;
  /** Why, in words. */
  reason: string;
  /** The units this pass was asked to correct. */
  corrected: string[];
  /** The units whose fingerprint differs from the best's. */
  changedUnits: string[];
  /** What changed, in words (the backend's own diff). */
  changes: string[];
  /** The correction reached past one unit, and why. */
  wide?: string;
}

/** What the reviser is given for one failed unit. */
export interface CorrectionRequest {
  /** The unit, or "*" when the failure cannot be isolated (then `wide` says why). */
  unitId: string;
  unitLabel: string;
  verdict: "fail";
  /** The main thing wrong, in one sentence. */
  reason: string;
  /** What shows it: checks, the judge's evidence, the pictures to look at. */
  evidence: string[];
  defects: Defect[];
  /** What may change. */
  allowedScope: string;
  /** Approved units that must stay exactly as they are. */
  mustNotTouch: string[];
  /** This unit's correction number, and the most it gets. */
  attempt: number;
  maxAttempts: number;
  /** Why the scope had to reach past one unit. */
  wide?: string;
}

export type TrajectoryStep =
  | "start"
  | "split"
  | "checkpoint"
  | "capture"
  | "check"
  | "judge"
  | "revise"
  | "tool"
  | "promote"
  | "rollback"
  | "restore"
  | "approval"
  | "failure"
  | "retry"
  | "stop"
  | "resume"
  | "accept"
  | "constraint";

/** One step of the loop's execution path, kept in order: what ran, on what, how it went, how long, what it cost. */
export interface TrajectoryEntry {
  at: string;
  pass: number;
  step: TrajectoryStep;
  ok: boolean;
  detail: string;
  unitIds?: string[];
  tool?: string;
  ms?: number;
  /** The kind of failure, for "the same failure in a row" (tool, renderer, link, judge, revise). */
  failure?: FailureKind;
}

export type FailureKind = "tool" | "renderer" | "link" | "judge" | "revise" | "checkpoint";

export type StopReason =
  | "max-passes"
  | "time"
  | "money"
  | "tokens"
  | "tool-calls"
  | "target-reached"
  | "no-improvement"
  | "worse"
  | "repeated-critique"
  | "unchanged"
  | "repeated-failure"
  | "unit-attempts"
  | "cancelled"
  | "outside-change"
  | "error";

/**
 * - running: a pass (or the start) is under way;
 * - waiting: for the user (approve the next pass, or a held candidate);
 * - interrupted: the app closed while it ran (budget kept; Resume goes on);
 * - stopped: a stopping rule or the user ended it (the best is the subject's state);
 * - accepted: the user accepted a candidate.
 */
export type RefineStatus = "running" | "waiting" | "interrupted" | "stopped" | "accepted";

/** What a loop waits for the user about. */
export interface RefinePending {
  kind: "approve-pass" | "held-candidate";
  candidateId?: string;
  text: string;
}

/**
 * Where a loop is, saved before each step: Resume picks up from it instead of running a step that may already have
 * done its work (a revision that already changed the working copy, a paid job that was already started).
 */
export interface RefineStep {
  name: "start" | "revise" | "capture" | "evaluate" | "restore";
  pass: number;
  /** For "revise": the units asked to be corrected. For "restore": the candidate being put back. */
  corrected?: string[];
  candidateId?: string;
  startedAt: string;
}

/** A paid call the loop made (keyed by what was asked): a resume or a retry never starts the same paid job twice. */
export interface PaidCall {
  key: string;
  tool: string;
  at: string;
  /** What the call answered, handed back to a repeat of it instead of a second job. */
  result?: string;
}

/** A loop, as saved after every step (userData/refine-loops/<id>.json). */
export interface RefineLoop {
  id: string;
  productionId: string;
  backend: RefineBackendKind;
  /** What it refines: a gallery model's name, a Blender scene, a Mograph video id. */
  subject: { id: string; label: string; detail?: Record<string, string> };
  brief: string;
  /** Pictures of what the result should look like: sent to the reviser and the judge (absent: the brief alone). */
  goal?: RefineGoal;
  limits: RefineLimits;
  usage: RefineUsage;
  status: RefineStatus;
  stopReason?: StopReason;
  /** The stop in words, with its diagnosis. */
  stopText?: string;
  createdAt: string;
  updatedAt: string;
  /** A loop the user continued from (a new, separately bounded loop). */
  continuedFrom?: string;
  units: WorkUnit[];
  /** Corrections per unit, and rollbacks per unit (a worse or blocked pass that touched it). */
  attempts: Record<string, number>;
  rollbacks: Record<string, number>;
  candidates: Candidate[];
  /** The best candidate so far (the incumbent). */
  bestId: string;
  /** The candidate the subject holds now. */
  currentId: string;
  pending?: RefinePending;
  step?: RefineStep;
  judge: { model: string; sameAsBuilder: boolean };
  /** The learned constraints in force when the loop started ("C1"...), as they were then. */
  constraints: Array<{ id: string; ref: string; text: string }>;
  trajectory: TrajectoryEntry[];
  /** Trajectory entries dropped from the front to keep the file small (the newest are kept). */
  trajectoryDropped?: number;
  paidCalls: PaidCall[];
  /** Constraints this loop suggests (only from promoted corrections and repeated-failure diagnoses). */
  suggestions: ConstraintSuggestion[];
  /**
   * The user accepted a candidate. The loop works on a copy; this is the one time it writes the user's own model,
   * scene or video ("replace", or "new": beside it under another name).
   */
  accepted?: { candidateId: string; at: string; how: "replace" | "new"; target: string };
}

/** A reusable rule offered after a loop; nothing is saved until the user saves it. */
export interface ConstraintSuggestion {
  id: string;
  text: string;
  kind: "accepted-correction" | "repeated-failure";
  unitId?: string;
  provenance: ConstraintProvenance;
}

export interface ConstraintProvenance {
  loopId: string;
  productionId: string;
  candidateId: string;
  pass: number;
  /** The critique it came from, as the loop recorded it. */
  critique: string;
  /** When the candidate was promoted (accepted-correction), or the loop stopped on it (repeated-failure). */
  at: string;
}

/**
 * A learned constraint: fed into later loops' briefs, splits and judges. Project-only unless the user widened it to
 * every production on this computer (asked on a card).
 */
export interface LearnedConstraint {
  id: string;
  scope: "project" | "all";
  /** The production it was learnt in (for "project", the one it applies to). */
  productionId: string;
  backends: RefineBackendKind[];
  text: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  provenance: ConstraintProvenance;
  /** When the user approved widening it to every production. */
  widenedAt?: string;
}

/** The rubric a backend's judge scores with: categories, their weights, and the rules it must follow. */
export interface JudgeRubric {
  categories: Array<{ id: string; label: string; weight: number; about: string }>;
  rules: string[];
}

/** A suite's agent asks the page to open a loop's setup, pre-filled ("keep improving this"): starting stays the user's click. */
export interface RefineSetupPrefill {
  productionId: string;
  backend: RefineBackendKind;
  subject: { id: string; label: string; detail?: Record<string, string> };
  brief: string;
  limits?: Partial<RefineLimits>;
}

/** What the page is told as a loop moves. */
export type RefineEvent =
  | { type: "loop"; loop: RefineLoop }
  | { type: "progress"; loopId: string; line: string }
  | { type: "constraints"; constraints: LearnedConstraint[] }
  | { type: "open-setup"; setup: RefineSetupPrefill };
