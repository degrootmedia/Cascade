/**
 * What a window shows of the generation log (`shared/ipc/generations.ts`):
 * which canvas node a row belongs to, the per-shot marks of the storyboard,
 * and the controls a node carries for its rows ("⤓ Fetch (N)" with the list
 * behind it, and the "new take" chip).
 *
 * A row is one job a provider accepted. While it is `rendering` and its own
 * job no longer waits for it, the node that asked offers Fetch; when its
 * result came in without being selected, the node says a take arrived.
 */
import { useEffect, useState } from "react";
import {
  arrivedRows,
  fetchableRows,
  generationProviderName,
  generationRowLabel,
  generationRowNode,
  type GenerationRow,
  type GenerationSnapshot,
  type ProductionShot,
} from "../../../../shared/ipc.js";
import { friendlyModel } from "./queue-format.js";

/** The node a row belongs to on a shot's own canvas, in `generationRowNode`
 *  ids. The storyboard's own clip (`videoPath`) is the first video node's.
 *  Null: the row is another shot's. (A sequence's row names its anchor shot
 *  but keeps its `sequence:` key, which no node of the shot's canvas has.) */
export function shotRowNode(row: GenerationRow, shot: Pick<ProductionShot, "id" | "graphEditNodes">): string | null {
  if (row.shotId !== shot.id) return null;
  const key = generationRowNode(row, shot);
  return key === "videoPath" ? "video:vid0" : key;
}

/** The video node a row belongs to on a sequence's canvas (`video:<nodeId>`),
 *  or null when the row is not that sequence's. */
export function sequenceRowNode(row: GenerationRow, sequenceId: string): string | null {
  const key = generationRowNode(row);
  const prefix = `sequence:${sequenceId}:`;
  return key.startsWith(prefix) ? `video:${key.slice(prefix.length)}` : null;
}

/** A canvas's rows by node key: what Fetch can ask for (oldest first) and the
 *  takes that arrived without being selected. */
export interface NodeRows {
  pending: Map<string, GenerationRow[]>;
  arrived: Map<string, GenerationRow[]>;
}

export function rowsByNode(snapshot: GenerationSnapshot | null | undefined, nodeOf: (row: GenerationRow) => string | null): NodeRows {
  const group = (rows: GenerationRow[]): Map<string, GenerationRow[]> => {
    const out = new Map<string, GenerationRow[]>();
    for (const row of rows) {
      const key = nodeOf(row);
      if (key) out.set(key, [...(out.get(key) ?? []), row]);
    }
    return out;
  };
  return { pending: group(fetchableRows(snapshot)), arrived: group(arrivedRows(snapshot)) };
}

/** A cheap identity of a node's rows: ids, the last check's words and time.
 *  The canvas compares it to know a node must be drawn again. */
export function generationRowsKey(pending: readonly GenerationRow[], arrived: readonly GenerationRow[] = []): string {
  return `${pending.map((r) => `${r.id}:${r.note ?? ""}:${r.checkedAt ?? ""}`).join("|")}#${arrived.map((r) => r.id).join("|")}`;
}

/** What the storyboard marks on a shot's card. */
export interface ShotGenerationMarks {
  /** A picture of this shot is still rendering and can be fetched. */
  image: boolean;
  /** A video of this shot is still rendering and can be fetched. */
  video: boolean;
  /** A video of this shot is rendering and its own job still waits for it
   *  (nothing to fetch yet: the job lands it itself). */
  videoWaiting: boolean;
  /** Ids of the rows whose result joined a node's takes without being selected. */
  arrived: string[];
}

const NO_MARKS: ShotGenerationMarks = { image: false, video: false, videoWaiting: false, arrived: [] };

/** Per-shot marks for the whole storyboard, from one pass over the rows. */
export function shotGenerationMarks(snapshot: GenerationSnapshot | null | undefined): (shotId: string) => ShotGenerationMarks {
  const marks = new Map<string, ShotGenerationMarks>();
  const of = (shotId: string): ShotGenerationMarks => {
    let m = marks.get(shotId);
    if (!m) { m = { image: false, video: false, videoWaiting: false, arrived: [] }; marks.set(shotId, m); }
    return m;
  };
  for (const row of fetchableRows(snapshot)) of(row.shotId)[row.media] = true;
  const waiting = new Set(snapshot?.waiting ?? []);
  for (const row of snapshot?.rows ?? []) {
    if (row.media === "video" && row.state === "rendering" && waiting.has(row.id)) of(row.shotId).videoWaiting = true;
  }
  for (const row of arrivedRows(snapshot)) of(row.shotId).arrived.push(row.id);
  return (shotId) => marks.get(shotId) ?? NO_MARKS;
}

/** When a row was sent or last checked, short: "just now", "12 min ago",
 *  "3 h ago", else the local date and time. Empty when the time is unknown. */
export function generationTimeLabel(at: string | undefined, now: number = Date.now()): string {
  const t = Date.parse(at ?? "");
  if (!Number.isFinite(t)) return "";
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  return new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Why an action failed, without the wrapping Electron puts around what main said. */
export const rowActionReason = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "").replace(/^Error:\s*/, "");

/** The list behind a Fetch button: one entry per row with what was asked,
 *  the model, when it was sent, what the last check said, and its two
 *  actions. */
export function PendingRowsList({ rows, working, busy = false, onCheck, onStop }: {
  rows: readonly GenerationRow[];
  /** The action running now (`check:<rowId>`, `stop:<rowId>`, `all`), or null. */
  working: string | null;
  /** The node is generating: checks wait. */
  busy?: boolean;
  onCheck: (row: GenerationRow) => void;
  onStop: (row: GenerationRow) => void;
}) {
  return (
    <ul className="prod-graph-gen-rows nodrag nowheel">
      {rows.map((row) => {
        const meta = [
          friendlyModel({ model: row.receipt.model }),
          generationTimeLabel(row.at) && `sent ${generationTimeLabel(row.at)}`,
          row.checkedAt && generationTimeLabel(row.checkedAt) && `checked ${generationTimeLabel(row.checkedAt)}`,
        ].filter(Boolean).join(" · ");
        return (
          <li key={row.id} className="prod-graph-gen-row" data-row-id={row.id}>
            <div className="prod-graph-gen-row-prompt" title={row.receipt.prompt || undefined}>{generationRowLabel(row)}</div>
            {meta && <div className="prod-graph-gen-row-meta">{meta}</div>}
            {row.note && <div className="prod-graph-gen-row-note" title="What the last check said">{row.note}</div>}
            <div className="prod-graph-gen-row-actions">
              <button
                className="prod-btn nodrag"
                disabled={working !== null || busy}
                onClick={() => onCheck(row)}
                title={`Ask ${generationProviderName(row.receipt.model)} about this one now and bring its result in when it is ready`}
              >
                {working === `check:${row.id}` ? "Checking…" : "Check now"}
              </button>
              <button
                className="prod-btn nodrag"
                disabled={working !== null}
                onClick={() => onStop(row)}
                title="Stop tracking this generation. It stays in the log as stopped and can no longer be fetched; the provider may still finish it."
              >
                Stop tracking
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** One action at a time over a node's rows, with the reason of the last one
 *  that failed. Shared by the node control and the in-between timeline. */
export function useRowActions(): {
  working: string | null;
  problem: string | null;
  clearProblem: () => void;
  run: (key: string, action: () => Promise<void>) => Promise<void>;
} {
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (working !== null) return;
    setWorking(key);
    setProblem(null);
    try {
      await action();
    } catch (e) {
      setProblem(rowActionReason(e));
    } finally {
      setWorking(null);
    }
  };
  return { working, problem, clearProblem: () => setProblem(null), run };
}

/** "⤓ Fetch (N)" on the node a job's result lands on, for jobs that outlived
 *  their wait (or whose result would not download). The button asks the
 *  provider about every row of the node, oldest first, one after another; the
 *  caret opens the list, where one row can be checked or let go.
 *
 *  It stays mounted with no rows so the reason of a check that just ended a
 *  row (the provider said it failed) can still be read. */
export function PendingRowsControl({ rows, busy = false, result, onFetchRows, onStopRow, onLayout }: {
  /** The node's rows a Fetch can ask for, oldest first. */
  rows: readonly GenerationRow[];
  /** The node is generating: Fetch waits. */
  busy?: boolean;
  /** What comes in, for the button's title ("image", "clip", "sheet"). */
  result: string;
  /** Check these rows in order. Rejects with the reason when a check failed. */
  onFetchRows: (rowIds: string[]) => Promise<void>;
  onStopRow: (rowId: string) => Promise<void>;
  /** The control changed height (the list opened, a row came or went). */
  onLayout?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { working, problem, clearProblem, run } = useRowActions();
  const count = rows.length;
  const rowsKey = generationRowsKey(rows);
  useEffect(() => { onLayout?.(); }, [open, rowsKey, problem, onLayout]);
  if (count === 0 && !problem) return null;
  const provider = count ? generationProviderName(rows[0].receipt.model) : "";
  return (
    <div className="prod-graph-gen-pending nodrag">
      {count > 0 && (
        <div className="prod-graph-gen-pending-bar">
          <button
            className="prod-btn prod-graph-gen-fetch nodrag"
            disabled={working !== null || busy}
            onClick={() => { void run("all", () => onFetchRows(rows.map((r) => r.id))); }}
            title={`${count === 1 ? "A generation for this node is" : `${count} generations for this node are`} still rendering at ${provider} (the wait ran out, or the result would not download). Fetch asks for ${count === 1 ? "it" : "each, oldest first,"} and brings in the ${result} when it is ready.`}
          >
            {working === "all" ? "Fetching…" : `⤓ Fetch (${count})`}
          </button>
          <button
            className="prod-btn prod-graph-gen-fetch-caret nodrag"
            aria-expanded={open}
            aria-label={open ? "Hide the generations still rendering" : "Show the generations still rendering"}
            title={open ? "Hide the list" : "Show what is still rendering: check one now, or stop tracking it"}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "▴" : "▾"}
          </button>
        </div>
      )}
      {problem && (
        <div className="prod-graph-gen-rows-problem" role="status">
          <span>{problem}</span>
          <button className="prod-graph-gen-rows-problem-x nodrag" aria-label="Dismiss" title="Dismiss" onClick={clearProblem}>×</button>
        </div>
      )}
      {open && count > 0 && (
        <PendingRowsList
          rows={rows}
          working={working}
          busy={busy}
          onCheck={(row) => { void run(`check:${row.id}`, () => onFetchRows([row.id])); }}
          onStop={(row) => { void run(`stop:${row.id}`, () => onStopRow(row.id)); }}
        />
      )}
    </div>
  );
}

/** Why a take can arrive without being selected (shared by the node chip and
 *  the storyboard card's mark). */
export const ARRIVED_TITLE =
  "A result that was still rendering came in and joined its node's takes. It was not selected, because something newer was asked of that node since.";

/** "N new take(s)" on a node: results that were still rendering came in and
 *  joined the node's takes without being selected. Clicking it says "seen". */
export function ArrivedTakesChip({ rows, onAcknowledgeRows, title, noun = "take" }: {
  rows: readonly GenerationRow[];
  onAcknowledgeRows: (rowIds: string[]) => Promise<void>;
  /** Overrides the default explanation. */
  title?: string;
  noun?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <button
      className="prod-graph-gen-arrived nodrag"
      onClick={(e) => { e.stopPropagation(); void onAcknowledgeRows(rows.map((r) => r.id)).catch(() => {}); }}
      title={title ?? `${ARRIVED_TITLE} Find ${rows.length === 1 ? "it" : "them"} in the takes below. Click to dismiss this mark.`}
    >
      {rows.length} new {noun}{rows.length === 1 ? "" : "s"}
    </button>
  );
}
