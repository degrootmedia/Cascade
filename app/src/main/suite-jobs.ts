/**
 * A suite's own work in the Production Assistant's Generations (tasks/todo.md, B1 "Background work is visible"): a
 * Mograph Suite request, a Mograph video's MP4 export, a 3D Suite request. They are not provider generations started
 * by one IPC call (the ledger's IPC wrapper records those), so they enter the job ledger here: begun as the work
 * starts, ended with how it ended. Cancel in Generations stops the work itself, as the suite's own Stop does.
 */
import type { JobKind } from "../shared/ipc.js";
import type { JobLedger } from "./jobs.js";

export interface SuiteJobStart {
  productionId: string;
  kind: Extract<JobKind, "mograph" | "mographExport" | "model3d">;
  /** What the row says it is ("Opening titles: Animate the logo in"). */
  label: string;
  /** What it works on inside the suite (a Mograph video's id): the row opens it. */
  itemId?: string;
  /** The chat model a request runs on. */
  model?: string;
  /** Stop the work (Cancel in Generations). */
  stop(): void;
}

/** How a suite's work ended: `error` when it failed, `stopped` when someone stopped it. */
export interface SuiteJobEnd {
  error?: string | null;
  stopped?: boolean;
}

export interface SuiteJob {
  /** How far along it is, 0-100, when the work knows (an export's frames). */
  progress(percent: number): void;
  end(how?: SuiteJobEnd): void;
}

export type TrackSuiteJob = (start: SuiteJobStart) => SuiteJob;

/** A request's words, short enough for a Generations row: tags read as their names ("Animate Logo in…"). */
export function requestWords(text: string, max = 60): string {
  const t = text.replace(/@\[([^\]]+)\]/g, "$1").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** `track(start)`: the work is in Generations until `end`. */
export function createSuiteJobs(ledger: JobLedger): TrackSuiteJob {
  return (start) => {
    const rec = ledger.begin({
      productionId: start.productionId,
      kind: start.kind,
      label: start.label,
      ...(start.itemId ? { itemId: start.itemId } : {}),
      ...(start.model ? { model: start.model } : {}),
      origin: "ui",
    });
    let over = false;
    const finish = (): void => {
      over = true;
      unsubscribe();
    };
    // Cancel in Generations marks the job cancelled: the work is stopped then, once.
    const unsubscribe = ledger.subscribe(() => {
      if (over || ledger.get(rec.id)?.state !== "cancelled") return;
      finish();
      start.stop();
    });
    return {
      progress(percent) {
        if (!over) rec.setProgress(Math.max(0, Math.min(100, Math.round(percent))));
      },
      end(how = {}) {
        if (over) return;
        finish();
        if (how.stopped) rec.cancel();
        else if (how.error) rec.fail(how.error);
        else rec.succeed();
      },
    };
  };
}
