/**
 * Suite history rail: the generations and edits, grouped (suite-history.ts): an
 * image made fresh heads a group and the images made from it since sit under it,
 * one level in, newest first; the group with the newest image is on top. A group
 * folds away from its head. Selecting an entry loads it into the canvas + prompt
 * panel for replay; deleting removes it (and its files, main-side). A right-click
 * offers what the canvas toolbar does, for that image (ResultActions).
 *
 * Every job is here from the click that queued it: waiting its turn, being made, still rendering at the provider,
 * failed (with why), or left unsent when Cascade closed (suite-queue.ts). The header counts them.
 *
 * Thumbnails stream over `cascade-media://…?thumb=1` and `loading="lazy"`, so
 * a long history never decodes full-res images into renderer memory.
 */
import { useMemo, useState } from "react";
import type { JobRecord } from "../../../../shared/ipc.js";
import type { SuiteEntry } from "./suite-types.js";
import { suiteHistoryGroups } from "./suite-history.js";
import { SUITE_STATE_WORD, suiteEntryStates, suiteJobRows, suiteQueueCounts, suiteQueueCountsText, type SuiteJobRow } from "./suite-queue.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { GenerationMenu, useGenerationMenu } from "../../components/generation-menu.js";
import { resultMenuItems, type ResultActionSpec } from "../../components/production/ResultActions.js";
import { ExampleText, tagOf } from "../../components/production/reference-examples.js";

const NO_JOBS: JobRecord[] = [];
const kindWord = (kind: unknown): string => (kind === "edit" ? "Edit" : kind === "upscale" ? "Upscale" : "Generate");

export function SuiteHistoryRail({
  prodId,
  entries,
  selectedId,
  busy,
  jobs = NO_JOBS,
  onSelect,
  onDelete,
  onJobCancel,
  onJobRetry,
  onJobDismiss,
  actionsFor,
  exampleRef,
}: {
  prodId: string;
  entries: SuiteEntry[];
  selectedId: string | null;
  busy?: boolean;
  /** This production's Image Suite jobs in the queue (suite-queue.ts, `imageSuiteJobs`). */
  jobs?: JobRecord[];
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  /** Take a job that has not been sent out of the queue. */
  onJobCancel?: (jobId: string) => void;
  /** Send a job that failed, or was left unsent, again. */
  onJobRetry?: (jobId: string) => void;
  /** Take a failed or unsent job off History. */
  onJobDismiss?: (jobId: string) => void;
  /** What can be done with an image, for its right-click. */
  actionsFor?: (entry: SuiteEntry) => ResultActionSpec;
  /** One of the production's references, named in the empty History ("like Logo"). */
  exampleRef?: string;
}) {
  const genMenu = useGenerationMenu();
  const groups = useMemo(() => suiteHistoryGroups(entries), [entries]);
  const states = useMemo(() => suiteEntryStates(entries, jobs), [entries, jobs]);
  const jobRows = useMemo(() => suiteJobRows(entries, jobs), [entries, jobs]);
  const counts = useMemo(() => suiteQueueCountsText(suiteQueueCounts(states, jobRows)), [states, jobRows]);
  /** A job of this production is shown as being made (else the plain "Generating…" row stands in for it). */
  const showsRunning = jobRows.some((r) => r.state === "generating") || [...states.values()].includes("generating");
  const menuEntry = genMenu.menu ? entries.find((e) => e.outputPath === genMenu.menu?.rel) : undefined;
  const menuActions = menuEntry && actionsFor ? actionsFor(menuEntry) : null;
  /** Groups folded away (by their head's id). */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (id: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (entry: SuiteEntry, variation: boolean, count = 0) => {
    const selected = entry.id === selectedId;
    const isFolded = folded.has(entry.id);
    const state = states.get(entry.id) ?? "done";
    const working = state === "generating" || state === "rendering" || state === "queued";
    return (
      <div
        key={entry.id}
        className={"suite-rail-row" + (variation ? " variation" : "") + (selected ? " selected" : "")}
        data-entry={entry.id}
        data-state={state}
      >
        <button
          className="suite-rail-thumb"
          onClick={() => onSelect(entry.id)}
          onContextMenu={(e) => {
            if (state === "done") genMenu.open(e, entry.outputPath, { src: cascadeMedia(prodId, entry.outputPath), media: "image" });
          }}
          title={`${kindWord(entry.kind)} · ${entry.model || "auto"} · ${entry.resolution}`}
        >
          {working ? (
            <span className="suite-spinner" aria-label={SUITE_STATE_WORD[state]} />
          ) : state === "failed" ? (
            <span className="suite-rail-err" aria-hidden="true">!</span>
          ) : (
            <img src={`${cascadeMedia(prodId, entry.outputPath)}?thumb=1`} alt="" loading="lazy" decoding="async" />
          )}
        </button>
        <button className="suite-rail-label" onClick={() => onSelect(entry.id)} title={state === "failed" ? (entry.error ?? undefined) : undefined}>
          <span className="suite-rail-kind">
            {kindWord(entry.kind)}
            {state !== "done" && <span className={`suite-rail-state ${state}`}> · {SUITE_STATE_WORD[state]}</span>}
          </span>
          <span className="suite-rail-prompt">{entry.prompt || (entry.kind === "upscale" ? "Upscaled image" : "(no prompt)")}</span>
          <span className="suite-rail-meta">{state === "failed" && entry.error ? entry.error : `${entry.model || "auto"} · ${entry.resolution}`}</span>
        </button>
        <div className="suite-rail-actions">
          {count > 0 && (
            <button
              className="suite-rail-fold"
              aria-expanded={!isFolded}
              title={isFolded ? `Show the ${count} made from this one` : `Fold away the ${count} made from this one`}
              onClick={() => fold(entry.id)}
            >
              {isFolded ? "▸" : "▾"} {count}
            </button>
          )}
          {/* An image being made right now cannot go: its job would put it back when it ends. */}
          {state !== "generating" && (
            <button className="suite-rail-btn danger" title="Delete this image" aria-label="Delete this image" onClick={() => onDelete(entry.id)}>✕</button>
          )}
        </div>
      </div>
    );
  };

  const jobRow = ({ job, state, request }: SuiteJobRow) => {
    const prompt = typeof request.prompt === "string" && request.prompt.trim() ? request.prompt.trim() : request.kind === "upscale" ? "Upscaled image" : "(no prompt)";
    const settings = `${typeof request.model === "string" && request.model ? request.model : "auto"} · ${typeof request.resolution === "string" && request.resolution ? request.resolution : "1k"}`;
    const ended = state === "failed" || state === "interrupted";
    return (
      <div key={job.id} className="suite-rail-row suite-rail-job" data-job={job.id} data-state={state} title={ended ? job.error : undefined}>
        <span className="suite-rail-thumb" aria-hidden="true">
          {state === "generating" ? <span className="suite-spinner" /> : ended ? <span className="suite-rail-err">!</span> : <span className="suite-rail-wait">…</span>}
        </span>
        <div className="suite-rail-label">
          <span className="suite-rail-kind">
            {kindWord(request.kind)}
            <span className={`suite-rail-state ${state}`}> · {SUITE_STATE_WORD[state]}</span>
          </span>
          <span className="suite-rail-prompt">{prompt}</span>
          <span className="suite-rail-meta">{ended && job.error ? job.error : settings}</span>
        </div>
        <div className="suite-rail-actions">
          {state === "queued" && onJobCancel && (
            <button className="suite-rail-btn" title="Take this out of the queue: it has not been sent" onClick={() => onJobCancel(job.id)}>Cancel</button>
          )}
          {ended && onJobRetry && (
            <button className="suite-rail-btn" title="Send this again" onClick={() => onJobRetry(job.id)}>Retry</button>
          )}
          {ended && onJobDismiss && (
            <button className="suite-rail-btn danger" title="Take this off History" aria-label="Take this off History" onClick={() => onJobDismiss(job.id)}>✕</button>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside className="suite-rail" aria-label="Generation history">
      <div className="suite-rail-head">
        <span>History</span>
        {counts && <span className="suite-rail-counts" aria-live="polite">{counts}</span>}
        <span className="hint">{entries.length}</span>
      </div>
      {busy && !showsRunning && (
        <div className="suite-rail-row suite-rail-inflight" aria-live="polite">
          <span className="suite-spinner" aria-hidden="true" /> Generating…
        </div>
      )}
      {entries.length === 0 && jobRows.length === 0 && !busy && (
        <p className="hint suite-rail-empty">
          No images yet: describe one and press Generate.
          {exampleRef && (
            <>
              {" "}Type @ to use a reference, like <ExampleText text={tagOf(exampleRef)} />.
            </>
          )}
        </p>
      )}
      <div className="suite-rail-list">
        {jobRows.map(jobRow)}
        {groups.map((g) => (
          <div key={g.root.id} className="suite-rail-group">
            {row(g.root, false, g.variations.length)}
            {!folded.has(g.root.id) && g.variations.map((v) => row(v, true))}
          </div>
        ))}
      </div>
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        extra={menuActions ? resultMenuItems(menuActions, genMenu.close) : undefined}
        hideFolder={!!menuActions?.folder}
      />
    </aside>
  );
}
