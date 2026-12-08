/**
 * What a backend gives the loop controller: Forma (3D Suite's Forma scene), Blender (3D Suite over Blender MCP) or
 * Mograph (a video's spec). Each works on a copy (the loop's own folder); the user's model, scene or video is written
 * only by `accept`. A session holds the subject while the loop uses it (3D Suite claimed, the video busy) and lets it go
 * on `release`.
 */
import type { AgentTool, Usage } from "@core";
import type { CheckResult, Checkpoint, Evidence, JudgeRubric, RefineBackendKind, RefineLoop, WorkUnit } from "../../shared/refine/types.js";

export interface ReviseRequest {
  /** The correction request (shared/refine/correction.ts reviserMessage). */
  message: string;
  /** Wrap the reviser's tools in the loop's tool gate (every tool the reviser gets must go through it). */
  wrap(tools: Record<string, AgentTool>): Record<string, AgentTool>;
  /** Units that passed and must not change (Mograph sets them as the request's scope). */
  mustNotTouch: string[];
  /** The units asked to be corrected ("*": the whole subject). */
  corrected: string[];
  /** The loop's goal pictures (absolute files): attached to the request (goal.ts goalForReviser). */
  pictures?: Array<{ name: string; file: string }>;
  /** Each model call's usage, as billed (the loop's meter). */
  onUsage(u: Usage, model: string): void;
  /** A line of what the reviser is doing, for the panel. */
  progress(line: string): void;
  signal: AbortSignal;
}

export interface ReviseOutcome {
  /** The request ran to its end (false: the agent failed or gave up). */
  ok: boolean;
  /** The reviser's last answer: what it says it changed. */
  text: string;
}

export interface BackendSession {
  /**
   * The starting point, saved as checkpoint "c0" in the loop's folder: the subject as it is now, or (a loop continued
   * from another) that loop's checkpoint `from`.
   */
  begin(o: { from?: { dir: string; checkpoint: Checkpoint }; signal: AbortSignal }): Promise<Checkpoint>;
  /**
   * Take up the loop again (a pass approved, a held candidate decided, a resume). `current`: the checkpoint the working
   * copy should hold (Forma rebuilds its scene from it); null: leave the working copy as it is (a resume, to see whether
   * an interrupted revision's changes are there).
   */
  attach(o: { current: Checkpoint | null; signal: AbortSignal }): Promise<void>;
  /** The units of the working copy, with their dependencies (found by code). */
  units(signal: AbortSignal): Promise<WorkUnit[]>;
  /** Save the working copy as checkpoint `id` ("c3"). */
  checkpoint(id: string, signal: AbortSignal): Promise<Checkpoint>;
  /** Put the working copy back to a checkpoint, exactly. */
  restore(cp: Checkpoint, signal: AbortSignal): Promise<void>;
  /** Pictures (fixed views or timestamps, the same every pass) and fingerprints of the working copy, saved under `id`. */
  capture(id: string, signal: AbortSignal): Promise<Evidence>;
  /** The deterministic checks of a capture. `original`: the starting point's capture; `best`: the best so far's. */
  check(o: { evidence: Evidence; original: Evidence; best: Evidence; units: WorkUnit[]; mustNotTouch: string[]; signal: AbortSignal }): Promise<CheckResult[]>;
  /** One revision through the suite's own agent and tools. */
  revise(r: ReviseRequest): Promise<ReviseOutcome>;
  /** What changed between two captures, in words (the backend's own diff). */
  changes?(from: Evidence, to: Evidence): string[];
  /** After a restart: whether the working copy still holds what the interrupted revision made. */
  survived?(signal: AbortSignal): Promise<boolean>;
  /** Whether the working copy was changed outside the loop since this fingerprint (by hand): what changed, or null. */
  outsideChange?(fingerprint: string, signal: AbortSignal): Promise<string | null>;
  /** Write a checkpoint to the user's own model, scene or video ("replace"), or beside it ("new"): what was written. */
  accept(cp: Checkpoint, how: "replace" | "new", signal: AbortSignal): Promise<{ target: string }>;
  /** Let the subject go (3D Suite free again, the video no longer busy). */
  release(): void;
}

export interface RefineBackend {
  kind: RefineBackendKind;
  rubric(): JudgeRubric;
  /** What the judge is told it judges ("a Forma model for a short film"). */
  subjectWords(loop: RefineLoop): string;
  /** More for the judge (the storyboard, the brand): optional. */
  judgeContext?(loop: RefineLoop): string | undefined;
  /** The backend's rules for the reviser. */
  reviseRules(loop: RefineLoop): string[];
  /** The builder's model (the judge's default), or null when no provider is set. */
  builderModel(productionId: string): string | null;
  /** What "replace" overwrites, in words, for the card ("the gallery model kettle", "D:\\scenes\\kettle.blend"). */
  replaceWords(loop: RefineLoop): string;
  /**
   * Hold the subject for this loop. Throws (with words for the user) when it cannot be held now. `count`: the backend's
   * own calls to a tool server (checkpoints, captures, checks in Blender or Forma) count toward the loop's tool-call cap;
   * waiting for Blender to load a file counts once.
   */
  open(loop: RefineLoop, loopDir: string, count?: OwnCalls): Promise<BackendSession>;
}

/** Where a backend counts its own tool-server calls (the loop's meter while it runs; nothing outside a run). */
export interface OwnCalls {
  toolCall(): void;
}
