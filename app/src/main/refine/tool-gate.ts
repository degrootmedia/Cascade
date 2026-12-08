/**
 * The tool gate: every tool the reviser gets during a loop runs through it. It counts each call (the loop's tool-call
 * cap), refuses calls over the cap or after a stop, classifies each by blast radius (shared/refine/blast.ts) and asks
 * the user on the loop's own card for what must be asked (irreversible and unknown calls always, once per call),
 * never starts the same paid job twice (a repeat gets the first call's answer), and records each call in the
 * trajectory. The agent's own approval flow is replaced by this one for the loop's tools.
 */
import type { AgentTool, ToolRunResult } from "@core";
import { classifyCall, gateAction, type CallClass } from "../../shared/refine/blast.js";
import type { FailureKind, PaidCall, RefineBackendKind, RefineLimits, RefineUsage, TrajectoryEntry } from "../../shared/refine/types.js";

export interface ToolGateDeps {
  backend: RefineBackendKind;
  limits: RefineLimits;
  usage: RefineUsage;
  loopDir: string;
  /** The loop's paid calls (changed in place; saved with the loop). */
  paidCalls: PaidCall[];
  /** Whether the loop has stopped (Stop, a cap): nothing more runs. */
  stopped(): boolean;
  /** The loop's one-time card; true: the user allowed this one call. */
  ask(card: { tool: string; why: string; detail: string }): Promise<boolean>;
  /** A call was counted (the meter's, which may stop the loop). */
  counted(kind: "tool" | "paid"): void;
  /** Save the loop now (a paid job is on record before it starts, so a crash cannot start it twice). */
  saveNow(): void;
  record(entry: Pick<TrajectoryEntry, "step" | "ok" | "detail" | "tool" | "ms" | "failure">): void;
  now(): Date;
}

/** How clean a pass was: a wide correction is promoted only after a clean pass. */
export interface PassHealth {
  toolFailures: number;
  retries: number;
  asked: number;
  refused: number;
  /** Calls that can change the whole subject at once (Mograph's set_spec): they make the pass a wide correction. */
  wide: number;
}

const textOf = (out: string | ToolRunResult): string => (typeof out === "string" ? out : out.text);
/** The tools' own error answers: Forma's "ERROR:", Blender's "Error executing code:". */
const failedText = (t: string): boolean => /^(ERROR:|Error executing code:)/.test(t.trimStart());
/** JSON with every object's keys sorted, at every depth: the same arguments give the same text whatever their order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
const keyOf = (name: string, args: Record<string, unknown>): string => `${name} ${canonicalJson(args)}`;

/** A backend marks an error with its kind (Blender's lost link): `Object.assign(new Error(...), { refineFailure: "link" })`. */
export const failureKindOf = (e: unknown): FailureKind => {
  const k = e && typeof e === "object" ? (e as { refineFailure?: unknown }).refineFailure : undefined;
  return k === "link" || k === "renderer" || k === "checkpoint" ? k : "tool";
};

export function createToolGate(deps: ToolGateDeps): { wrap(tools: Record<string, AgentTool>): Record<string, AgentTool>; health: PassHealth } {
  const health: PassHealth = { toolFailures: 0, retries: 0, asked: 0, refused: 0, wide: 0 };
  let lastFailed: string | null = null;

  const wrapOne = (name: string, tool: AgentTool): AgentTool => ({
    ...tool,
    // The gate asks for itself, on the loop's card; the agent's own approval would ask a second time.
    requiresApproval: false,
    refuse: (args, ws) => {
      if (deps.stopped()) return "The refinement loop has stopped.";
      if (deps.usage.toolCalls >= deps.limits.maxToolCalls) return `The refinement loop used all ${deps.limits.maxToolCalls} tool calls it was allowed.`;
      return tool.refuse?.(args, ws) ?? null;
    },
    run: async (args, ws) => {
      const cls: CallClass = classifyCall(deps.backend, name, args, { loopDir: deps.loopDir });
      const action = gateAction(cls, deps.limits, deps.usage, { stopped: deps.stopped() });
      if (action.action === "refuse") {
        health.refused++;
        deps.record({ step: "tool", ok: false, tool: name, detail: `Refused: ${action.why}` });
        return `Not run: ${action.why}`;
      }
      if (action.action === "ask") {
        health.asked++;
        const detail = typeof args.code === "string" ? args.code.slice(0, 1500) : JSON.stringify(args).slice(0, 1500);
        const yes = await deps.ask({ tool: name, why: action.why, detail });
        deps.record({ step: "approval", ok: yes, tool: name, detail: `${yes ? "Allowed" : "Declined"} by you: ${action.why}` });
        if (!yes) return `Not run: the user declined it (${action.why}). Find another way that stays inside the loop's working copy, or say it cannot be done.`;
        if (deps.stopped()) return "Not run: the refinement loop has stopped.";
      }
      const key = keyOf(name, args);
      if (cls.radius === "paid") {
        const done = deps.paidCalls.find((p) => p.key === key);
        if (done) {
          deps.record({ step: "tool", ok: true, tool: name, detail: "A repeat of a paid call: its first answer was used, no new job started." });
          return done.result ?? "This paid job was already started by the loop; it was not started again.";
        }
      }
      deps.counted("tool");
      if (key === lastFailed) health.retries++;
      if (cls.radius === "wide") health.wide++;
      const started = Date.now();
      let out: string | ToolRunResult;
      if (cls.radius === "paid") {
        // The count may have reached a cap: no paid job starts once the loop has stopped.
        if (deps.stopped()) return "Not run: the refinement loop has stopped.";
        const entry: PaidCall = { key, tool: name, at: deps.now().toISOString() };
        deps.paidCalls.push(entry);
        deps.counted("paid");
        // On disk before the job starts: after a crash, Resume finds it and never starts it again.
        deps.saveNow();
        out = await runTool(tool, args, ws, name, started);
        entry.result = textOf(out).slice(0, 4000);
        deps.saveNow();
      } else {
        out = await runTool(tool, args, ws, name, started);
      }
      return out;
    },
  });

  /**
   * A tool's own error answer (Forma's "ERROR: line 3", a Python traceback) is part of the agent's work: it reads it and
   * tries again. It makes the pass unclean, but it is not a failure of the tool itself. A call that throws (the server
   * gone, a time-out, Blender's link lost) is: two in a row stop the loop (maxSameFailures).
   */
  async function runTool(tool: AgentTool, args: Record<string, unknown>, ws: string, name: string, started: number): Promise<string | ToolRunResult> {
    const key = keyOf(name, args);
    try {
      const out = await tool.run(args, ws);
      const text = textOf(out);
      const ok = !failedText(text);
      if (!ok) {
        health.toolFailures++;
        lastFailed = key;
      } else lastFailed = null;
      deps.record({ step: "tool", ok, tool: name, ms: Date.now() - started, detail: text.replace(/\s+/g, " ").slice(0, 200) });
      return out;
    } catch (e) {
      health.toolFailures++;
      lastFailed = key;
      const message = e instanceof Error ? e.message : String(e);
      deps.record({ step: "tool", ok: false, tool: name, ms: Date.now() - started, detail: message.slice(0, 200), failure: failureKindOf(e) });
      throw e;
    }
  }

  return {
    wrap: (tools) => Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, wrapOne(name, tool)])),
    health,
  };
}
