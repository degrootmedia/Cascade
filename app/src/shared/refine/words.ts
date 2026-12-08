/** What the panel and the reports say about a loop, in plain words. */
import type { CandidateVerdict, RefineBackendKind, RefineStatus, StopReason } from "./types.js";

export const BACKEND_WORDS: Record<RefineBackendKind, string> = { forma: "Forma model", blender: "Blender scene", mograph: "Mograph video" };

export const STATUS_WORDS: Record<RefineStatus, string> = {
  running: "Running",
  waiting: "Waiting for you",
  interrupted: "Interrupted (the app closed while it ran)",
  stopped: "Stopped",
  accepted: "Accepted",
};

export const STOP_WORDS: Record<StopReason, string> = {
  "max-passes": "Used every pass",
  time: "Time limit reached",
  money: "Money limit reached",
  tokens: "Token limit reached",
  "tool-calls": "Tool-call limit reached",
  "target-reached": "Target reached",
  "no-improvement": "No meaningful improvement",
  worse: "A pass was worse",
  "repeated-critique": "Same critique again",
  unchanged: "A pass changed nothing",
  "repeated-failure": "The same failure kept happening",
  "unit-attempts": "A unit kept failing",
  cancelled: "Stopped by you",
  "outside-change": "Changed outside the loop",
  error: "Something went wrong",
};

export const VERDICT_WORDS: Record<CandidateVerdict, string> = {
  original: "Starting point",
  promoted: "Better: now the best",
  blocked: "Blocked by a check",
  same: "No meaningful change",
  worse: "Worse: the best was put back",
  unchanged: "Changed nothing",
  failed: "Could not be finished",
  held: "Better: waits for you",
  pending: "In progress",
};

/** How each kind of cost is known, for the setup and the report. */
export const COST_KINDS: ReadonlyArray<{ what: string; how: "exact" | "estimated" | "capped" | "free" }> = [
  { what: "Tool calls, Blender MCP calls, time and tokens", how: "exact" },
  { what: "Model money the provider reports", how: "exact" },
  { what: "Model money from published prices (when the provider reports none)", how: "estimated" },
  { what: "Mograph art images", how: "estimated" },
  { what: "Tripo jobs and Blender's paid generators", how: "capped" },
  { what: "Forma and Blender renders on this computer", how: "free" },
];

export const COST_HOW_WORDS: Record<(typeof COST_KINDS)[number]["how"], string> = {
  exact: "measured exactly",
  estimated: "estimated",
  capped: "not reported: capped by count",
  free: "free: capped by time and tool calls",
};

export const MONEY_KIND_WORDS: Record<"exact" | "estimated" | "mixed" | "unknown" | "none", string> = {
  exact: "reported by the provider",
  estimated: "estimated from list prices",
  mixed: "partly reported, partly estimated",
  unknown: "unknown: only the token limit applies",
  none: "nothing spent yet",
};
