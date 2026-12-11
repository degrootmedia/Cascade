import { useEffect, useRef, useState } from "react";
import { generationProviderName, generationRowForJob, isActiveJobState, jobStateLabel, type GenerationSnapshot, type JobRecord } from "../../../../shared/ipc.js";
import { clearFinishedIds, formatElapsed, friendlyModel, isSuiteWork, jobElapsedMs, jobMediaType, jobMediaTypeIcon, jobMediaTypeLabel, jobStillRendering, queueFooterText } from "./queue-format.js";

/** Active jobs first, then newest first. */
export function sortQueueJobs(jobs: JobRecord[]): JobRecord[] {
  return [...jobs].sort((a, b) => {
    const aa = isActiveJobState(a.state) ? 0 : 1;
    const bb = isActiveJobState(b.state) ? 0 : 1;
    return aa - bb || b.startedAt.localeCompare(a.startedAt);
  });
}

export interface QueuePanelProps {
  jobs: JobRecord[];
  /** The production's generation log as this window has it. A job that ended
   *  as failed or interrupted while its row there is still rendering did not
   *  fail (its wait ran out): its row reads "Rendering at <provider>" and
   *  offers Fetch and Stop tracking in place of Retry. */
  generations?: GenerationSnapshot | null;
  /** Human name for a job's target ("Shot 4", plus node), resolved by the host. */
  describeTarget: (job: JobRecord) => string;
  /** Project name to prefix rows with when more than one project is open. */
  projectName?: string;
  /** Thumbnail URL for a job's shot, when one exists. */
  thumbFor?: (job: JobRecord) => string | undefined;
  /** Take the user to the job's shot/node (switching views if needed). */
  onOpenJob: (job: JobRecord) => void;
  onClose: () => void;
  /** The button that opened the panel; clicks on it are not "outside". */
  anchorRef?: React.RefObject<HTMLElement | null>;
}

/** Popover listing this production's generations. It does not block the
 *  canvas (no backdrop); it closes on Esc or a click outside it. */
export function QueuePanel({ jobs, generations, describeTarget, projectName, thumbFor, onOpenJob, onClose, anchorRef }: QueuePanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Ids of the jobs whose Fetch is asking the provider now. */
  const [fetching, setFetching] = useState<ReadonlySet<string>>(new Set());
  const rows = sortQueueJobs(jobs);
  const anyActive = rows.some((j) => isActiveJobState(j.state));

  // Elapsed time ticks live while anything is active.
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyActive]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || anchorRef?.current?.contains(t)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mousedown", onDown); };
  }, [onClose, anchorRef]);

  const act = (fn: () => Promise<unknown>) => { void fn().catch(() => {}); };
  const finished = clearFinishedIds(rows);
  /** Jobs whose wait ran out while the provider is still making them. */
  const stillRendering = new Set(rows.filter((j) => jobStillRendering(j, generations)).map((j) => j.id));
  /** Ask the provider about a job it is still making and land the result
   *  when it is ready. The document refreshes by itself when it lands; a
   *  check that could not get it leaves its reason on the row. */
  const fetchRow = (job: JobRecord, rowId: string) => {
    setFetching((prev) => new Set(prev).add(job.id));
    void window.cascade.recheckGeneration(job.productionId, rowId)
      .catch(() => {})
      .finally(() => setFetching((prev) => { const next = new Set(prev); next.delete(job.id); return next; }));
  };
  /** Stop tracking the job's row, then take the job off the queue. */
  const stopRow = (job: JobRecord, rowId: string) => act(async () => {
    await window.cascade.stopGeneration(job.productionId, rowId);
    await window.cascade.jobsDismiss(job.id);
  });

  return (
    <div className="prod-queue-panel" role="dialog" aria-label="Generation queue" ref={rootRef}>
      <div className="prod-queue-panel-head">
        <strong>Generation queue</strong>
        <button className="prod-queue-panel-x" onClick={onClose} aria-label="Close queue">&times;</button>
      </div>
      {rows.length === 0 && <div className="prod-queue-empty">Nothing in the queue.</div>}
      {rows.map((j) => {
        const active = isActiveJobState(j.state);
        // Its wait ran out, but the provider has the job and is still making
        // it: not a failure, and never sent again (that would pay again).
        const still = jobStillRendering(j, generations);
        const provider = still ? generationProviderName(still.receipt.model) : "";
        const ended = !still && (j.state === "failed" || j.state === "interrupted");
        const retryable = ended && !!j.channel;
        // A later check heard from the provider that the job failed: its
        // words replace the job's older "the wait ran out" message.
        const checked = ended ? generationRowForJob(generations, j.taskId) : undefined;
        const error = checked?.state === "failed" && checked.checkedAt && checked.note ? checked.note : j.error;
        const type = jobMediaType(j.kind);
        const typeLabel = jobMediaTypeLabel(j.kind);
        const model = friendlyModel(j);
        // Text (LLM) jobs have no picture of their own; never show a shot frame for them.
        const thumb = type === "text" ? undefined : thumbFor?.(j);
        const target = describeTarget(j);
        const hasPct = active && typeof j.progress === "number";
        const suiteWork = isSuiteWork(j.kind);
        return (
          <div key={j.id} className={"prod-queue-row prod-queue-row--" + (still ? "rendering" : j.state)}>
            <div className="prod-queue-row-open" role="button" tabIndex={0} title="Go to this generation"
              onClick={() => onOpenJob(j)}
              onKeyDown={(e) => { if (e.key === "Enter") onOpenJob(j); }}>
              <div className="prod-queue-thumb">
                {thumb ? <img src={thumb} alt="" /> : <span aria-hidden="true">{jobMediaTypeIcon(j.kind)}</span>}
              </div>
              <div className="prod-queue-row-body">
                <div className="prod-queue-row-main">
                  <span className="prod-queue-row-label">{projectName ? `${projectName} \u00B7 ` : ""}{target}</span>
                  <span className="prod-queue-row-state">
                    {still ? `Rendering at ${provider}` : `${jobStateLabel(j.state)}${hasPct ? ` ${Math.round(j.progress as number)}%` : ""}`}
                  </span>
                </div>
                <div className="prod-queue-row-meta">
                  {typeLabel}{model ? ` \u00B7 ${model}` : ""}{j.origin === "agent" ? " \u00B7 chat" : ""}
                  <span className="prod-queue-row-elapsed">{formatElapsed(jobElapsedMs(j, now))}</span>
                </div>
                {active && (
                  <div className={"prod-queue-bar" + (hasPct ? "" : " prod-queue-bar--indeterminate")}>
                    <span style={hasPct ? { width: `${Math.round(j.progress as number)}%` } : undefined} />
                  </div>
                )}
              </div>
            </div>
            {still ? (
              <div className="prod-queue-row-note">
                Cascade stopped waiting, but {provider} is still making this. Fetch brings the result in when it is ready.
                {still.note ? ` The last check said: ${still.note}` : ""}
              </div>
            ) : error && <div className="prod-queue-row-error">{error}</div>}
            {j.state === "cancelled" && !suiteWork && (
              <div className="prod-queue-row-note">Stopped in Cascade. The provider may still finish it on their side.</div>
            )}
            <div className="prod-queue-row-actions">
              {active && suiteWork && (
                <button onClick={() => act(() => window.cascade.jobsCancel(j.id))} title="Stop it, as the suite's own Stop does">
                  Stop
                </button>
              )}
              {active && !suiteWork && (
                <button
                  onClick={() => act(() => window.cascade.jobsCancel(j.id))}
                  title={j.taskId ? "The provider has already accepted this job and may still finish and bill it; this only stops Cascade tracking it." : "Remove from the queue before it starts"}
                >
                  {j.taskId ? "Stop tracking" : "Cancel"}
                </button>
              )}
              {still && (
                <>
                  <button
                    disabled={fetching.has(j.id)}
                    onClick={() => fetchRow(j, still.id)}
                    title={`Ask ${provider} for the result now and bring it in when it is ready`}
                  >
                    {fetching.has(j.id) ? "Fetching…" : "Fetch"}
                  </button>
                  <button
                    onClick={() => stopRow(j, still.id)}
                    title="Stop tracking this generation and take it off the queue. It stays in the log as stopped and can no longer be fetched; the provider may still finish it."
                  >
                    Stop tracking
                  </button>
                </>
              )}
              {retryable && <button onClick={() => act(() => window.cascade.jobsRetry(j.id))}>Retry</button>}
              {!active && <button onClick={() => act(() => window.cascade.jobsDismiss(j.id))}>Dismiss</button>}
            </div>
          </div>
        );
      })}
      <div className="prod-queue-footer">
        <span>{queueFooterText(rows, stillRendering)}</span>
        <button disabled={finished.length === 0} onClick={() => finished.forEach((id) => act(() => window.cascade.jobsDismiss(id)))}>
          Clear finished
        </button>
      </div>
    </div>
  );
}
