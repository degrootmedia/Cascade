/**
 * Suite canvas: the result viewer (full-res via `cascade-media://`), the A/B
 * compare surface, and the "Before edit" reveal shown right after a handoff
 * seeds an edit source. What can be done with its result (use it as a shot's
 * frame or in a Mograph video, save it as a reference, edit it, show its file,
 * delete it) is the same as in the other suites, on the toolbar and on
 * right-click (ResultActions).
 */
import { SuiteCompare } from "./SuiteCompare.js";
import type { SuiteFrame } from "./suite-compare.js";
import type { SuiteEntry } from "./suite-types.js";
import type { SuiteRowState } from "./suite-queue.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { GenerationMenu, useGenerationMenu } from "../../components/generation-menu.js";
import { ResultActionBar, resultMenuItems, type ResultActionSpec } from "../../components/production/ResultActions.js";

export function SuiteCanvas({
  prodId,
  entry,
  compare,
  before,
  busy,
  actions,
  status,
  onRecheck,
  rechecking,
  shownState,
  onRetry,
}: {
  prodId: string;
  entry: SuiteEntry | null;
  compare: { a: SuiteFrame; b: SuiteFrame } | null;
  /** The source "Before edit" frame when no comparison is active yet. */
  before: SuiteFrame | null;
  busy?: boolean;
  /** What can be done with the shown image (null: none is shown). */
  actions: ResultActionSpec | null;
  /** What the last action did ("Shot 0100 shows this image now…"). */
  status?: string | null;
  /** Fetch a pending entry's finished result from the vendor. */
  onRecheck?: () => void;
  rechecking?: boolean;
  /** The shown entry's state in History (suite-queue.ts): whether its job is in Cascade's queue right now. */
  shownState?: SuiteRowState;
  /** Send a failed entry again (same prompt and settings, same place in History). */
  onRetry?: () => void;
}) {
  const genMenu = useGenerationMenu();
  /** Open the right-click menu for whichever frame was clicked. The result
   *  actions are offered only when the frame is the shown entry's own output,
   *  not a source. */
  const openFrameMenu = (frame: SuiteFrame, e: React.MouseEvent) => {
    if (!frame.rel) return;
    genMenu.open(e, frame.rel, { src: frame.url, media: "image" });
  };
  const menuActions = !!entry && genMenu.menu?.rel === entry.outputPath ? actions : null;
  return (
    <section className="suite-canvas" aria-label="Suite canvas">
      <div className="suite-canvas-toolbar">
        <span className="suite-canvas-title">
          {compare ? "Compare" : before ? before.label : entry ? (entry.kind === "edit" ? "Edit result" : entry.kind === "upscale" ? "Upscale result" : "Generation result") : "Nothing selected"}
        </span>
        {actions && <ResultActionBar spec={actions} buttonClass="prod-btn ghost" className="suite-canvas-actions" />}
      </div>
      {status && (
        <p className="suite-canvas-status" role="status" data-testid="suite-canvas-status">
          {status}
        </p>
      )}

      <div className="suite-canvas-body">
        {busy && !(entry && !entry.outputPath) && (
          <div className="suite-canvas-busy" aria-live="polite">
            <span className="suite-spinner" aria-hidden="true" /> Generating…
          </div>
        )}
        {entry && (shownState === "generating" || shownState === "queued") ? (
          // Its job is in Cascade's queue now (a first try whose receipt is in, or a failed one being tried again):
          // it lands by itself, so there is nothing to fetch.
          <div className="suite-canvas-pending" data-state={shownState} aria-live="polite">
            <span className="suite-spinner" aria-hidden="true" />
            <p>{shownState === "queued" ? "Queued: this is sent when the job before it ends." : "Generating: the image shows here when it is ready."}</p>
          </div>
        ) : entry?.pending ? (
          <div className="suite-canvas-pending" data-state="rendering" aria-live="polite">
            <span className="suite-spinner" aria-hidden="true" />
            <p>Still rendering on the vendor — the job is saved, so the finished image comes into History by itself, and you can fetch it now without paying again.</p>
            {entry.error && <p className="hint">{entry.error}</p>}
            <button className="prod-btn" disabled={rechecking} onClick={() => onRecheck?.()}>
              {rechecking ? "Fetching…" : "Fetch result"}
            </button>
          </div>
        ) : entry && !entry.outputPath ? (
          <div className="suite-canvas-failed" role="alert">
            <span className="suite-canvas-failed-mark" aria-hidden="true">!</span>
            <p>This {entry.kind === "edit" ? "edit" : entry.kind === "upscale" ? "upscale" : "generation"} failed. No image was made.</p>
            <p className="error-text suite-canvas-failed-why">{entry.error || "The provider gave no reason."}</p>
            {onRetry && (
              <button className="prod-btn" onClick={() => onRetry()} title="Send this again with the same prompt and settings. The result takes this entry's place in History.">
                Try again
              </button>
            )}
          </div>
        ) : compare ? (
          <SuiteCompare a={compare.a} b={compare.b} onFrameContextMenu={openFrameMenu} />
        ) : before ? (
          <figure className="suite-canvas-figure">
            <img
              className="suite-canvas-img suite-canvas-before"
              src={before.url}
              alt={before.label}
              title="Right-click for save, copy, edit, or folder options"
              onContextMenu={(e) => openFrameMenu(before, e)}
            />
            <figcaption>
              <span className="suite-before-badge">A · {before.label}</span> Waiting for the result…
            </figcaption>
          </figure>
        ) : entry ? (
          <figure className="suite-canvas-figure">
            <img
              className="suite-canvas-img"
              src={cascadeMedia(prodId, entry.outputPath)}
              alt={entry.prompt || "suite result"}
              title="Right-click for what can be done with it"
              onContextMenu={(e) => openFrameMenu({ url: cascadeMedia(prodId, entry.outputPath), rel: entry.outputPath, label: entry.prompt }, e)}
            />
            <figcaption>{entry.prompt || (entry.kind === "upscale" ? "Upscaled image" : "")}</figcaption>
          </figure>
        ) : busy ? null : (
          // Not under "Generating…": the two lines were drawn over each other.
          <p className="hint suite-canvas-empty">Select a history entry, or generate one from the prompt panel.</p>
        )}
      </div>
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        extra={menuActions ? resultMenuItems(menuActions, genMenu.close) : undefined}
        hideFolder={!!menuActions?.folder}
      />
    </section>
  );
}
