/**
 * One refinement loop as it stands: where it is (running, waiting for you, interrupted, stopped, accepted) with what
 * it has used of each limit, the newest candidate (its checks, its score against the best, the main critique, the parts
 * being corrected and what changed), what the reviser is doing now, and Stop; then the history: every candidate with
 * its pictures, its verdict and why, the best and the current one marked, and what can be done with each once the loop
 * is not running (Restore, Accept, Continue with a new loop).
 */
import { useEffect, useRef, useState } from "react";
import { moneyKind, spentUsd } from "../../../../shared/refine/limits.js";
import type { Candidate, Defect, RefineLoop } from "../../../../shared/refine/types.js";
import { MONEY_KIND_WORDS, STATUS_WORDS, STOP_WORDS, VERDICT_WORDS } from "../../../../shared/refine/words.js";
import { formatTokens } from "../../../../shared/usage.js";
import { candidateTitle, checksWords, clockWords, deltaWords, REPLACE_WORDS, refinePictureUrl, scoreChange, scoreWords, unitWords, usd, whenWords } from "./refine-format.js";

/** The user's actions on a loop; each resolves when main has answered. */
export interface LoopActions {
  stop(): void;
  approve(): void;
  held(use: boolean): void;
  resume(): void;
  restore(candidateId: string): void;
  accept(candidateId: string, how: "replace" | "new"): void;
  /** Open "Continue with a new loop" from this candidate. */
  continueFrom(candidateId: string): void;
}

/** The loop's time, ticking here between its saves while it runs (never going back within a run). */
function useElapsed(loop: RefineLoop): number {
  const running = loop.status === "running";
  const [now, setNow] = useState(() => Date.now());
  const base = useRef<{ id: string; ms: number; at: number } | null>(null);
  const shown = useRef(0);
  if (!base.current || base.current.id !== loop.id || base.current.ms !== loop.usage.activeMs) {
    if (base.current?.id !== loop.id) shown.current = 0;
    base.current = { id: loop.id, ms: loop.usage.activeMs, at: Date.now() };
  }
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!running) {
    shown.current = loop.usage.activeMs;
    return loop.usage.activeMs;
  }
  shown.current = Math.max(shown.current, base.current.ms + Math.max(0, now - base.current.at));
  return shown.current;
}

/** A critique in a sentence or two: what shows it, then what to do. */
function Critique({ loop, d, testId }: { loop: RefineLoop; d: Defect; testId?: string }) {
  return (
    <div className="rf-critique" data-testid={testId}>
      <p>
        {d.unitId && <strong>{unitWords(loop, d.unitId)}: </strong>}
        {d.evidence}
      </p>
      {d.instruction && <p className="rf-dim">Fix: {d.instruction}</p>}
    </div>
  );
}

function Meters({ loop }: { loop: RefineLoop }) {
  const u = loop.usage;
  const l = loop.limits;
  const elapsed = useElapsed(loop);
  const kind = moneyKind(u);
  return (
    <dl className="rf-meters" data-testid="refine-meters">
      <div>
        <dt>Time</dt>
        <dd data-testid="refine-elapsed">
          {clockWords(elapsed)} of {l.maxMinutes} min
        </dd>
      </div>
      <div>
        <dt>Money</dt>
        <dd data-testid="refine-money">
          {usd(spentUsd(u))} of {usd(l.maxUsd)} <span className="rf-dim">({MONEY_KIND_WORDS[kind]})</span>
        </dd>
      </div>
      <div>
        <dt>Tokens</dt>
        <dd data-testid="refine-tokens">
          {formatTokens(u.tokens)} of {formatTokens(l.maxTokens)}
        </dd>
      </div>
      <div>
        <dt>Tool calls</dt>
        <dd data-testid="refine-tools">
          {u.toolCalls} of {l.maxToolCalls}
        </dd>
      </div>
      {(l.maxPaidJobs > 0 || u.paidJobs > 0) && (
        <div>
          <dt>Paid jobs</dt>
          <dd>
            {u.paidJobs} of {l.maxPaidJobs}
          </dd>
        </div>
      )}
      {u.credits > 0 && (
        <div>
          <dt>Credits</dt>
          <dd>{u.credits.toLocaleString("en-US")}</dd>
        </div>
      )}
    </dl>
  );
}

/** The newest candidate while the loop works on it, or the one it just finished. */
function Newest({ loop }: { loop: RefineLoop }) {
  const c = loop.candidates[loop.candidates.length - 1];
  if (!c) return null;
  const best = loop.candidates.find((x) => x.id === loop.bestId);
  const pending = c.verdict === "pending";
  // While a pass is being made, the critique it acts on is the best's; once judged, the candidate's own.
  const critique = (pending ? best?.evaluation?.defects[0] : c.evaluation?.defects[0]) ?? null;
  const checks = pending ? null : checksWords(c);
  const { score, delta } = scoreChange(loop, c);
  return (
    <div className="rf-newest" data-testid="refine-newest">
      <p>
        <strong>{candidateTitle(c)}</strong> <span className="rf-dim">({c.id})</span>: {VERDICT_WORDS[c.verdict]}
      </p>
      {c.corrected.length > 0 && <p data-testid="refine-correcting">Correcting: {c.corrected.map((u) => unitWords(loop, u)).join(", ")}</p>}
      {checks && <p data-testid="refine-checks">Checks: {checks}</p>}
      {score !== null && (
        <p data-testid="refine-score">
          Score {scoreWords(score)} of 10{delta !== null && ` (${deltaWords(delta)} against the best)`}
        </p>
      )}
      {critique && (
        <>
          <h6 className="rf-mini">{pending ? "The critique it is acting on" : "Main critique"}</h6>
          <Critique loop={loop} d={critique} testId="refine-critique" />
        </>
      )}
      {c.changes.length > 0 && (
        <>
          <h6 className="rf-mini">What changed</h6>
          <ul className="rf-list" data-testid="refine-changes">
            {c.changes.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** How many pictures a candidate shows before "Show all". */
const FIRST_PICTURES = 8;

function CandidateCard({ loop, c, productionId, idle, busy, actions }: { loop: RefineLoop; c: Candidate; productionId: string; idle: boolean; busy: boolean; actions: LoopActions }) {
  const [zoom, setZoom] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const title = candidateTitle(c);
  const isBest = c.id === loop.bestId;
  const isCurrent = c.id === loop.currentId;
  const { score, delta } = scoreChange(loop, c);
  const failed = c.evaluation?.checks.filter((k) => !k.pass) ?? [];
  const pictures = c.evidence?.pictures ?? [];
  const shownPictures = all ? pictures : pictures.slice(0, FIRST_PICTURES);
  const zoomed = zoom ? pictures.find((p) => p.file === zoom) : undefined;
  const ended = loop.status === "stopped" || loop.status === "accepted";
  const noCheckpoint = !c.checkpoint ? "This candidate has no saved checkpoint." : null;
  // The controller's own rule: the starting point, or a candidate that passed every hard check.
  const notChecked = c.id === "c0" ? null : !c.evaluation ? "It was never checked, so it cannot be used." : !c.evaluation.gatePassed ? "It failed a hard check, so it cannot be used." : null;
  const acceptWhy = noCheckpoint ?? notChecked;
  const restoreWhy = noCheckpoint ?? (!ended ? "Stop the loop first: until it ends, its working copy holds the best." : isCurrent ? "The working copy holds this one already." : null);
  const continueWhy = noCheckpoint ?? (!ended ? "Resume or stop this loop first." : notChecked);
  return (
    <li className={`rf-cand ${c.verdict}${isBest ? " best" : ""}${isCurrent ? " current" : ""}`} data-testid={`refine-candidate-${c.id}`} aria-label={`${title}${isBest ? ", the best" : ""}${isCurrent ? ", current" : ""}`}>
      <header className="rf-cand-head">
        <strong>{title}</strong>
        {isBest && (
          <span className="rf-badge best" title="The best so far: what Stop keeps">
            Best
          </span>
        )}
        {isCurrent && (
          <span className="rf-badge current" title="The loop's working copy holds this one">
            Current
          </span>
        )}
        <span className="rf-dim rf-cand-id">{c.id}</span>
      </header>
      {c.verdict !== "original" && (
        <p className="rf-verdict" data-testid="refine-verdict">
          {VERDICT_WORDS[c.verdict]}
        </p>
      )}
      {c.verdict !== "original" && c.reason && <p className="rf-reason">{c.reason}</p>}
      {score !== null ? (
        <p>
          Score {scoreWords(score)} of 10{delta !== null && <span className="rf-dim"> ({deltaWords(delta)} against the best)</span>}
        </p>
      ) : c.evaluation && !c.evaluation.gatePassed ? (
        <p className="rf-dim">Not judged: a hard check failed.</p>
      ) : null}
      {failed.length > 0 && (
        <div>
          <h6 className="rf-mini">Checks failed</h6>
          <ul className="rf-list">
            {failed.map((k, i) => (
              <li key={`${k.id}:${k.unitId ?? ""}:${i}`} title={k.evidence}>
                {k.label}
                {k.unitId ? ` (${unitWords(loop, k.unitId)})` : ""}
                {k.level === "soft" ? <span className="rf-dim"> · soft</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {c.corrected.length > 0 && <p>Corrected: {c.corrected.map((u) => unitWords(loop, u)).join(", ")}</p>}
      {c.wide && <p className="rf-dim">Reached past one part: {c.wide}</p>}
      {c.changes.length > 0 && (
        <div>
          <h6 className="rf-mini">What changed</h6>
          <ul className="rf-list">
            {c.changes.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      {pictures.length > 0 && (
        <div className={`rf-pics${loop.backend === "mograph" ? " frames" : ""}`} data-testid="refine-pictures">
          {shownPictures.map((p) => (
            <button key={p.file} type="button" className={"rf-pic" + (zoom === p.file ? " on" : "")} title={p.label} aria-label={`${title}: ${p.label}, larger`} aria-pressed={zoom === p.file} onClick={() => setZoom(zoom === p.file ? null : p.file)}>
              <img src={refinePictureUrl(productionId, loop.id, p.file, true)} alt="" loading="lazy" />
              <span>{p.label}</span>
            </button>
          ))}
          {pictures.length > FIRST_PICTURES && (
            <button type="button" className="rf-link" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show all ${pictures.length}`}
            </button>
          )}
        </div>
      )}
      {zoomed && (
        <figure className="rf-zoom">
          <img src={refinePictureUrl(productionId, loop.id, zoomed.file)} alt={`${title}: ${zoomed.label}`} />
          <figcaption>
            {zoomed.label}
            <button type="button" className="rf-link" onClick={() => setZoom(null)}>
              Close
            </button>
          </figcaption>
        </figure>
      )}
      {idle && c.verdict !== "pending" && (
        <div className="rf-cand-actions" role="group" aria-label={`What to do with ${title}`}>
          <button type="button" className="rf-btn" disabled={busy || !!restoreWhy} title={restoreWhy ?? "Put the loop's working copy back to this one. Your own copy is written only by Accept."} onClick={() => actions.restore(c.id)} data-testid="refine-restore">
            Restore
          </button>
          <button type="button" className="rf-btn" disabled={busy || !!acceptWhy} title={acceptWhy ?? "Write this one over yours: Cascade asks you on a card first."} onClick={() => actions.accept(c.id, "replace")} data-testid="refine-accept-replace">
            {REPLACE_WORDS[loop.backend]}
          </button>
          <button type="button" className="rf-btn" disabled={busy || !!acceptWhy} title={acceptWhy ?? "Keep yours as it is and save this one beside it, under a new name."} onClick={() => actions.accept(c.id, "new")} data-testid="refine-accept-new">
            Save as new
          </button>
          <button type="button" className="rf-btn" disabled={busy || !!continueWhy} title={continueWhy ?? "A new loop from this one, with a brief and limits of its own."} onClick={() => actions.continueFrom(c.id)} data-testid="refine-continue">
            Continue with a new loop…
          </button>
        </div>
      )}
    </li>
  );
}

export function RefineLoopView({ loop, productionId, progress, busy, actions }: { loop: RefineLoop; productionId: string; progress: string[]; busy: string | null; actions: LoopActions }) {
  const idle = loop.status === "stopped" || loop.status === "accepted" || loop.status === "interrupted";
  const accepted = loop.accepted ? loop.candidates.find((c) => c.id === loop.accepted!.candidateId) : undefined;
  const history = [...loop.candidates].reverse();
  const stopButton = (
    <button type="button" className="rf-btn danger" onClick={actions.stop} disabled={busy === "stop"} data-testid="refine-stop" title="Stop the loop: the best so far is put back and every checkpoint is kept">
      {busy === "stop" ? "Stopping…" : "Stop"}
    </button>
  );
  return (
    <div className="rf-loop" data-testid="refine-loop" data-status={loop.status}>
      <div className={`rf-status ${loop.status}`} role="status" aria-live="polite">
        <p className="rf-status-line">
          <span className={`rf-chip ${loop.status}`} data-testid="refine-status">
            {STATUS_WORDS[loop.status]}
          </span>
          <strong data-testid="refine-pass">
            {loop.status === "running" && loop.usage.passes === 0 ? "Checking the starting point" : `Pass ${loop.usage.passes} of ${loop.limits.maxPasses}`}
          </strong>
        </p>
        <p className="rf-dim rf-judge" data-testid="refine-judge-line" title={loop.judge.sameAsBuilder ? "It grades its own work: a weaker check than a different model's." : undefined}>
          Judge: {loop.judge.model}
          {loop.judge.sameAsBuilder ? " (the builder's own model)" : ""}
        </p>
        {loop.continuedFrom && <p className="rf-dim">A new loop, continued from an earlier one, with a budget of its own.</p>}
      </div>

      <Meters loop={loop} />

      {loop.status === "running" && (
        <>
          <Newest loop={loop} />
          {progress.length > 0 && (
            <ul className="rf-progress" aria-label="What it is doing" data-testid="refine-progress">
              {progress.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          <div className="rf-actions">{stopButton}</div>
        </>
      )}

      {loop.status === "waiting" && loop.pending && (
        <div className="rf-wait" data-testid="refine-waiting">
          <Newest loop={loop} />
          <p className="rf-ask">{loop.pending.text}</p>
          <div className="rf-actions">
            {loop.pending.kind === "approve-pass" ? (
              <button type="button" className="rf-btn primary" disabled={!!busy} onClick={actions.approve} data-testid="refine-approve">
                Run next pass
              </button>
            ) : (
              <>
                <button type="button" className="rf-btn primary" disabled={!!busy} onClick={() => actions.held(true)} data-testid="refine-held-use" title="Make it the best and go on">
                  Use it
                </button>
                <button type="button" className="rf-btn" disabled={!!busy} onClick={() => actions.held(false)} data-testid="refine-held-keep" title="Keep the best as it is and go on">
                  Keep the best
                </button>
              </>
            )}
            {stopButton}
          </div>
        </div>
      )}

      {loop.status === "interrupted" && (
        <div className="rf-wait" data-testid="refine-interrupted">
          <p className="rf-ask">{loop.stopText ?? "The app closed while it ran."}</p>
          <div className="rf-actions">
            <button type="button" className="rf-btn primary" disabled={!!busy} onClick={actions.resume} data-testid="refine-resume" title="Carry on with what is left of its budget">
              Resume
            </button>
            {stopButton}
          </div>
        </div>
      )}

      {(loop.status === "stopped" || loop.status === "accepted") && (
        <div className="rf-end" data-testid="refine-end">
          {loop.stopReason && (
            <p data-testid="refine-stop-reason">
              <strong>{STOP_WORDS[loop.stopReason]}.</strong> {loop.stopText}
            </p>
          )}
          {loop.accepted && (
            <p data-testid="refine-accepted">
              Accepted {accepted ? candidateTitle(accepted).toLowerCase() : loop.accepted.candidateId} ({loop.accepted.candidateId}): {loop.accepted.how === "replace" ? "written over" : "saved as"} {loop.accepted.target}, {whenWords(loop.accepted.at)}.
            </p>
          )}
        </div>
      )}

      <details className="rf-more">
        <summary>Brief and parts</summary>
        <p className="rf-brief">{loop.brief}</p>
        {loop.units.length > 0 && (
          <ul className="rf-list">
            {loop.units.map((u) => (
              <li key={u.id}>
                {u.label}
                {u.dependsOn.length > 0 && (
                  <span className="rf-dim">
                    {" "}
                    · depends on {u.dependsOn.map((d) => `${unitWords(loop, d)}${u.why?.[d] ? ` (${u.why[d]})` : ""}`).join(", ")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {loop.constraints.length > 0 && (
          <>
            <h6 className="rf-mini">Rules it follows</h6>
            <ul className="rf-list">
              {loop.constraints.map((c) => (
                <li key={c.id}>
                  {c.ref}: {c.text}
                </li>
              ))}
            </ul>
          </>
        )}
      </details>

      <h5 className="rf-sub">History</h5>
      {history.length === 0 ? (
        <p className="rf-dim">Nothing yet: the starting point is being saved.</p>
      ) : (
        <ol className="rf-history" aria-label="Every candidate, newest first" data-testid="refine-history">
          {history.map((c) => (
            <CandidateCard key={`cand:${c.id}`} loop={loop} c={c} productionId={productionId} idle={idle} busy={!!busy} actions={actions} />
          ))}
        </ol>
      )}
    </div>
  );
}
