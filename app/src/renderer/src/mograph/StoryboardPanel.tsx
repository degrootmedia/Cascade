/**
 * Storyboard: the shot list the assistant proposes before it writes the video, for the user to approve. Here the
 * shots can be put in another order (a preview until "Keep this order", which saves one revision), changed in words
 * through the assistant, or a change still waiting for approval dropped. Once approved, each shot becomes a folder
 * of the timeline, named by its id, and a click on a shot puts the playhead at its start. An approved board the video
 * was not built to (its build stopped or failed) can be built again. The panel stays mounted while another tab is
 * shown, so moves not saved yet and words being typed are kept; it is made anew for each project. Changes are asked
 * for in the same box as the Assistant tab's (@ tags, Enter sends), marked "About the storyboard".
 */
import { useEffect, useState, type CSSProperties } from "react";
import { AssistantComposer } from "../components/AssistantComposer.js";
import type { PromptReference } from "../components/production/references.js";
import { REF_TAG_SURFACES } from "../components/production/ref-tag-menu.js";
import { formatTime } from "../../../shared/mograph/playback.js";
import { COLOR_TAGS, own, type MographSpec } from "../../../shared/mograph/spec.js";
import { builtToApproved, currentRevision, diffStoryboards, reorderShots, storyboardLength, storyboardStatusLabel, storyboardWarnings, validateStoryboard, type StoryboardDraft } from "../../../shared/mograph/storyboard.js";
import type { MographController } from "./useMographProject.js";

const clean = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
/** "1.2 s" for a length in ms. */
const seconds = (ms: number): string => `${Math.round(ms / 10) / 100} s`;
const span = ([from, to]: [number, number]): string => `${formatTime(from)}–${formatTime(to)}`;
const TAG_COLORS = Object.values(COLOR_TAGS);

/** What a change does, for the user, one line each: the shots that changed, then the hook, the final hold and the style. */
export function changeLines(from: StoryboardDraft, to: StoryboardDraft): string[] {
  const lines = diffStoryboards(from, to).map((c) => {
    if (c.kind === "new") return `${c.id}: new shot, ${span(c.now)}`;
    if (c.kind === "removed") return `${c.id}: taken out (was ${span(c.was)})`;
    const longer = c.now[1] - c.now[0] > c.was[1] - c.was[0];
    const what = [c.moved && "moved", c.retimed && (longer ? "longer" : "shorter"), c.reworded && "new words"].filter(Boolean).join(", ");
    return `${c.id}: ${what}${c.moved || c.retimed ? `, ${span(c.was)} → ${span(c.now)}` : ""}`;
  });
  if (from.hookMs !== to.hookMs) lines.push(`The hook: by ${formatTime(to.hookMs)} (was ${formatTime(from.hookMs)})`);
  if (from.holdMs !== to.holdMs) lines.push(`The final hold: ${seconds(to.holdMs)} (was ${seconds(from.holdMs)})`);
  if ((from.style ?? "") !== (to.style ?? "")) lines.push(to.style ? "The style: changed" : "The style: removed");
  return lines;
}

interface Props {
  ctl: MographController;
  spec: MographSpec;
  /** Put the playhead here. Only given once there is a video to show. */
  onSeek?: (ms: number) => void;
  /** Show the Assistant tab. */
  onOpenChat: () => void;
  /** The production's references, for the box's @ tags. */
  references: PromptReference[];
  /** The model the request runs on, for the box's status line. */
  model: string;
}

export function StoryboardPanel({ ctl, spec, onSeek, onOpenChat, references, model }: Props) {
  const id = ctl.meta?.id ?? "";
  const board = ctl.storyboard;
  /** Shots moved here and not saved yet, with the revision they were moved in. */
  const [moves, setMoves] = useState<{ base: string; order: string[] } | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** A click waiting for main's answer. */
  const [working, setWorking] = useState(false);
  /** Changes asked for in words: the revision shown when they were asked, and whether the request has started, then ended. */
  const [asked, setAsked] = useState<{ rev: number; phase: "sent" | "working" | "answered" } | null>(null);
  const busy = ctl.busy;
  useEffect(() => {
    // A request that starts after the answer (a build, a message in the chat) is not about it: the notice goes.
    setAsked((a) => (!a ? a : busy && a.phase === "sent" ? { ...a, phase: "working" } : !busy && a.phase === "working" ? { ...a, phase: "answered" } : busy && a.phase === "answered" ? null : a));
  }, [busy]);

  if (!board) {
    return (
      <div className="mg-board" data-testid="mograph-storyboard">
        <section>
          <h4>Storyboard</h4>
          <p className="mg-dim">
            {ctl.storyboardNeeded
              ? "No storyboard yet. Describe the video in the Assistant tab; it proposes a shot list here for your approval."
              : "No storyboard: this video was made before storyboards. Small changes need none. For a new video or new shots, ask the assistant; it proposes a shot list here for your approval."}
          </p>
        </section>
      </div>
    );
  }

  const cur = currentRevision(board);
  const base = `${id}:${cur.rev}`;
  const order = moves?.base === base ? moves.order : null;
  const saved = cur.shots.map((s) => s.id);
  const shown = order ? reorderShots(cur, order) : { draft: cur, warnings: [] };
  const d = shown.draft;
  const length = storyboardLength(d);
  /** The order shown cannot be saved (a reorder warning says why: the last shot is too short for the final hold). */
  const refused = !!order && validateStoryboard(d).errors.length > 0;
  const warnings = [...shown.warnings, ...storyboardWarnings(d)];
  const waiting = board.status !== "approved";
  /** Approved, and the video is not built to it: the request running builds it; once none runs, Approve builds it again. */
  const building = !waiting && !builtToApproved(board) && busy;
  const unbuilt = !waiting && !builtToApproved(board) && !busy;
  const locked = ctl.busy || working;
  /** The request for changes ended with no new revision: its answer is in the chat. */
  const answered = asked?.phase === "answered" && asked.rev === cur.rev;
  // A shot keeps its color while it is moved. Once the video has its folder, the color is the folder's, as the
  // timeline shows it: its tag, or none. Before, it is by the shot's saved place.
  const tagOf = new Map(
    cur.shots.map((s, i) => {
      const folder = own(spec.folders ?? {}, s.id);
      return [s.id, folder ? (folder.colorTag ? COLOR_TAGS[folder.colorTag] : "var(--text-dim)") : TAG_COLORS[i % TAG_COLORS.length]];
    })
  );
  const look = (shot: string): CSSProperties => ({ "--tag": tagOf.get(shot) ?? TAG_COLORS[0] }) as CSSProperties;
  /** Where a shot is in the video: its folder's start once there is one, else where the board puts it. */
  const startOf = (shot: string, boardStart: number): number => {
    const folder = own(spec.folders ?? {}, shot);
    return folder ? (folder.in ?? 0) : boardStart;
  };

  const run = (job: () => Promise<void>, then?: () => void): void => {
    setError(null);
    setWorking(true);
    void job()
      .then(then)
      .catch((e: unknown) => setError(clean(e)))
      .finally(() => setWorking(false));
  };
  const move = (i: number, by: -1 | 1): void => {
    const next = [...(order ?? saved)];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setMoves(next.join(" ") === saved.join(" ") ? null : { base, order: next });
  };
  const request = (): void => {
    const t = text.trim();
    if (!t || locked || order) return;
    setText("");
    setError(null);
    setAsked({ rev: cur.rev, phase: "sent" });
    void ctl.requestStoryboardChanges(t);
  };

  return (
    <div className="mg-board" data-testid="mograph-storyboard">
      <section>
        <h4>Storyboard</h4>
        <p className={waiting || unbuilt ? "mg-warn" : building ? "mg-dim" : "mg-ok"} data-testid="mograph-storyboard-status">
          {storyboardStatusLabel(board, busy)}
        </p>
        {ctl.busy && (
          <p className="mg-dim" role="status">
            The assistant is working. The storyboard can be approved or changed when it finishes.
          </p>
        )}
        <div className="mg-board-bar" aria-hidden="true">
          {d.shots.map((s) => (
            <span key={s.id} className="mg-board-seg" style={{ ...look(s.id), flex: `${s.endMs - s.startMs} 1 0` }} title={`${s.id} ${span([s.startMs, s.endMs])}`} />
          ))}
          <span className="mg-board-hold" style={{ width: `${(d.holdMs / length) * 100}%` }} title={`The final hold: ${seconds(d.holdMs)}`} />
          <span className="mg-board-hook" style={{ left: `${(d.hookMs / length) * 100}%` }} title={`The hook: by ${formatTime(d.hookMs)}`} />
        </div>
        <div className="mg-board-scale">
          <span>Hook by {formatTime(d.hookMs)}</span>
          <span>
            Final hold {seconds(d.holdMs)} · {formatTime(length)}
          </span>
        </div>
        {d.style && (
          <p className="mg-board-style">
            <span className="mg-dim">Style:</span> {d.style}
          </p>
        )}
        {d.note && <p className="mg-dim">{d.note}</p>}
      </section>

      <section>
        <ol className="mg-board-shots" aria-label="Shots">
          {d.shots.map((s, i) => (
            <li
              key={s.id}
              className={"mg-board-shot" + (onSeek ? " seekable" : "")}
              style={look(s.id)}
              data-testid="mograph-storyboard-shot"
              data-shot={s.id}
              onClick={onSeek ? () => onSeek(startOf(s.id, s.startMs)) : undefined}
            >
              <div className="mg-board-body">
                <div className="mg-board-head">
                  {onSeek ? (
                    // The way to the card's click by keyboard (its click is the card's).
                    <button className="mg-board-time" title="Show this shot in the preview">
                      {span([s.startMs, s.endMs])}
                    </button>
                  ) : (
                    <span className="mg-board-time">{span([s.startMs, s.endMs])}</span>
                  )}
                  <span className="mg-board-len">{seconds(s.endMs - s.startMs)}</span>
                  <span className="mg-board-id" title={`Its folder in the timeline: ${s.id}`}>
                    {s.id}
                  </span>
                </div>
                <strong className="mg-board-read">{s.read}</strong>
                {s.visual && <span className="mg-dim">{s.visual}</span>}
                {s.say && <span className="mg-dim">Voice: “{s.say}”</span>}
              </div>
              <span className="mg-board-moves">
                <button
                  className="mg-board-move"
                  data-testid="mograph-storyboard-up"
                  aria-label={`Move ${s.id} up`}
                  title="Earlier"
                  disabled={locked || i === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    move(i, -1);
                  }}
                >
                  ▲
                </button>
                <button
                  className="mg-board-move"
                  data-testid="mograph-storyboard-down"
                  aria-label={`Move ${s.id} down`}
                  title="Later"
                  disabled={locked || i === d.shots.length - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    move(i, 1);
                  }}
                >
                  ▼
                </button>
              </span>
            </li>
          ))}
        </ol>
        <p className="mg-dim">Each shot becomes a folder of the timeline, named by its id{onSeek ? ". Click a shot to go to it" : ""}.</p>
        {warnings.length > 0 && (
          <ul className="mg-board-notes">
            {warnings.map((w, i) => (
              <li key={`${i}:${w}`} className="mg-warn">
                {w}
              </li>
            ))}
          </ul>
        )}
      </section>

      {board.status === "changed" && board.approved && (
        <section data-testid="mograph-storyboard-diff">
          <h4>Changes since the approved revision</h4>
          <ul className="mg-board-notes">
            {changeLines(board.approved, cur).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="mg-board-actions">
          <button
            className="mg-btn primary"
            data-testid="mograph-storyboard-approve"
            disabled={locked || !!order || !(waiting || unbuilt)}
            title={
              order
                ? "Keep or undo your moves first."
                : building
                  ? "The assistant is building the video from this storyboard."
                  : unbuilt
                    ? "The video was not built to this storyboard yet (the build stopped or failed). Build it now."
                    : board.status === "changed"
                      ? "Approve the change: the assistant changes only the shots it touches."
                      : "Approve this storyboard: the assistant builds the video from it."
            }
            onClick={() => run(() => ctl.approveStoryboard(cur.rev))}
          >
            {unbuilt ? "Build it" : "Approve"}
          </button>
          {order && (
            <>
              <button className="mg-btn" data-testid="mograph-storyboard-keep-order" disabled={locked || refused} title={refused ? "This order cannot be kept: see the warning above." : "Save this order as a new revision"} onClick={() => run(() => ctl.reorderStoryboard(cur.rev, order), () => setMoves(null))}>
                Keep this order
              </button>
              <button className="mg-btn" data-testid="mograph-storyboard-undo-moves" disabled={working} onClick={() => setMoves(null)}>
                Undo moves
              </button>
            </>
          )}
          {board.status === "changed" && (
            <button className="mg-btn" data-testid="mograph-storyboard-discard" disabled={locked} title={board.approved ? `Go back to approved revision ${board.approved.rev}` : undefined} onClick={() => run(() => ctl.discardStoryboardChange())}>
              Discard change
            </button>
          )}
        </div>
        <AssistantComposer
          className="mg-board-composer"
          testId="mograph-storyboard-changes"
          value={text}
          onChange={setText}
          references={references}
          tagSurface={REF_TAG_SURFACES.mographStoryboard}
          placeholder={ctl.busy ? "The assistant is working…" : "What should change? For example: make the last shot longer"}
          ariaLabel="Changes to the storyboard"
          busy={ctl.busy}
          onSend={request}
          onStop={ctl.stop}
          sendLabel="Request changes"
          sendBlocked={order ? "Keep or undo your moves first." : working ? "Wait a moment." : null}
          model={model}
        >
          {/* The same conversation as the Assistant tab's: this says what the message is about. */}
          <div className="mg-board-about">
            <span className="mg-board-about-chip" title="Sent to the assistant as a change to this storyboard. It answers with a new revision to approve.">
              About the storyboard · revision {cur.rev}
            </span>
          </div>
        </AssistantComposer>
        {answered && !locked && (
          <p className="mg-dim" role="status" data-testid="mograph-storyboard-answer">
            No new revision: the assistant answered in the Assistant tab.{" "}
            <button className="mg-link" onClick={onOpenChat}>
              Read it
            </button>
          </p>
        )}
        {error && <p className="mg-error">{error}</p>}
      </section>
    </div>
  );
}
