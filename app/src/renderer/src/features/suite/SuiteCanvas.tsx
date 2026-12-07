/**
 * Suite canvas: the result viewer (full-res via `cascade-media://`), the A/B
 * compare surface, and the "Before edit" reveal shown right after a handoff
 * seeds an edit source. Its result goes on to a shot ("Use as frame for
 * shot…") or into the references, from the toolbar or a right-click.
 */
import { SuiteCompare } from "./SuiteCompare.js";
import type { SuiteFrame } from "./suite-compare.js";
import type { SuiteEntry } from "./suite-types.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { GenerationMenu, useGenerationMenu } from "../../components/generation-menu.js";

export function SuiteCanvas({
  prodId,
  entry,
  compare,
  before,
  busy,
  onUseAsFrame,
  frameBlocked,
  status,
  onSaveAsReference,
  onDelete,
  onEditInSuite,
  onRecheck,
  rechecking,
}: {
  prodId: string;
  entry: SuiteEntry | null;
  compare: { a: SuiteFrame; b: SuiteFrame } | null;
  /** The source "Before edit" frame when no comparison is active yet. */
  before: SuiteFrame | null;
  busy?: boolean;
  /** "Use as frame for shot…": opens the shot picker. */
  onUseAsFrame?: () => void;
  /** Why a result can't become a frame now (no shots yet), or null. */
  frameBlocked?: string | null;
  /** What the last action did ("Shot 0100 shows this image now…"). */
  status?: string | null;
  onSaveAsReference: () => void;
  onDelete: () => void;
  /** Right-click a result → seed it as a new edit source in the suite. */
  onEditInSuite?: (rel: string) => void;
  /** Fetch a pending entry's finished result from the vendor. */
  onRecheck?: () => void;
  rechecking?: boolean;
}) {
  const genMenu = useGenerationMenu();
  /** Open the right-click menu for whichever frame was clicked. The suite-only
   *  actions (save as reference / delete / edit in suite) are offered only when
   *  the frame is the selected entry's own output, not a source. */
  const openFrameMenu = (frame: SuiteFrame, e: React.MouseEvent) => {
    if (!frame.rel) return;
    genMenu.open(e, frame.rel, { src: frame.url, media: "image" });
  };
  const menuTargetsEntry = !!entry && genMenu.menu?.rel === entry.outputPath;
  const finished = !!entry && !entry.pending && !entry.error && !!entry.outputPath;
  return (
    <section className="suite-canvas" aria-label="Suite canvas">
      <div className="suite-canvas-toolbar">
        <span className="suite-canvas-title">
          {compare ? "Compare" : before ? before.label : entry ? (entry.kind === "edit" ? "Edit result" : entry.kind === "upscale" ? "Upscale result" : "Generation result") : "Nothing selected"}
        </span>
        <div className="suite-canvas-actions">
          {onUseAsFrame && (
            <button
              className="prod-btn ghost"
              data-testid="suite-use-as-frame"
              disabled={!finished || !!frameBlocked}
              onClick={onUseAsFrame}
              title={frameBlocked ?? "Make this image a shot's frame on the storyboard"}
            >
              Use as frame for shot…
            </button>
          )}
          <button className="prod-btn ghost" disabled={!finished} onClick={onSaveAsReference} title="Copy this result into the production's references">Save as reference</button>
          <button className="prod-btn ghost danger" disabled={!entry} onClick={onDelete}>Delete</button>
        </div>
      </div>
      {status && (
        <p className="suite-canvas-status" role="status" data-testid="suite-canvas-status">
          {status}
        </p>
      )}

      <div className="suite-canvas-body">
        {busy && (
          <div className="suite-canvas-busy" aria-live="polite">
            <span className="suite-spinner" aria-hidden="true" /> Generating…
          </div>
        )}
        {entry?.pending ? (
          <div className="suite-canvas-pending" aria-live="polite">
            <span className="suite-spinner" aria-hidden="true" />
            <p>Still rendering on the vendor — the job is saved, so you can fetch the finished image without paying again.</p>
            {entry.error && <p className="hint">{entry.error}</p>}
            <button className="prod-btn" disabled={rechecking} onClick={() => onRecheck?.()}>
              {rechecking ? "Fetching…" : "Fetch result"}
            </button>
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
              title="Right-click for save, copy, edit, reference, or delete options"
              onContextMenu={(e) => openFrameMenu({ url: cascadeMedia(prodId, entry.outputPath), rel: entry.outputPath, label: entry.prompt }, e)}
            />
            <figcaption>{entry.prompt || (entry.kind === "upscale" ? "Upscaled image" : "")}</figcaption>
          </figure>
        ) : (
          <p className="hint suite-canvas-empty">Select a history entry, or generate one from the prompt panel.</p>
        )}
      </div>
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        extra={
          menuTargetsEntry && finished && onUseAsFrame && !frameBlocked ? (
            <>
              <button className="ctx-item" onClick={() => { genMenu.close(); onUseAsFrame(); }}>
                Use as frame for shot…
              </button>
              <div className="ctx-sep" />
            </>
          ) : undefined
        }
        onSaveAsReference={menuTargetsEntry ? onSaveAsReference : undefined}
        onDelete={menuTargetsEntry ? onDelete : undefined}
        onEditInSuite={menuTargetsEntry ? onEditInSuite : undefined}
      />
    </section>
  );
}
