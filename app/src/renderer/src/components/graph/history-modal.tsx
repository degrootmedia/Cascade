import { createContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { GenerationMenu, useGenerationMenu, type GenerationMenuTarget } from "../generation-menu.js";
import { refThumbUrl } from "../production/thumb-url.js";
import { DraftMark, OriginalDraftLine } from "../production/draft-ui.js";
import { takeNumberLabel } from "../../../../shared/take-numbers.js";

/** The paths the media registry says are not on disk (`MediaEntry.state ===
 *  "missing"`). A take whose file is gone says so on its tile; its path stays
 *  as it is, so the take is whole again when the file comes back. */
export const MissingMediaContext = createContext<ReadonlySet<string>>(new Set<string>());

/** The words on a take's tile when its file is not on disk. */
export const MISSING_FILE_TITLE = "This take's file is not on disk. Refresh Storyboard Images links it again if it was moved or renamed.";

/** Which node's take history a `GraphHistoryModal` shows. `nodeId` names the
 *  specific list entry (a video/edit node); image/upscale are singletons. */
export interface GraphHistoryTarget {
  kind: "image" | "video" | "edit" | "editvideo" | "upscale";
  nodeId?: string;
  title: string;
}

/** One stored take. Whether it is a draft, or a final with its original
 *  draft kept, is read from the production by its path (draft-ui.tsx). */
export interface GraphHistoryItem {
  url: string;
  prompt: string;
  path: string;
  /** A sequence take's run record in one line (mode, Magic length, the
   *  references uploaded): `sequenceRunCaption`. */
  caption?: string;
  /** Tagged as a select (the "approved" take): a ★ on its tile. */
  select?: boolean;
  /** Stable take number (video takes): the tile reads "T7". */
  takeNo?: number;
}

/**
 * The full generation history for one node. The node's inline strip shows only
 * the newest few takes; this lists every stored take (bounded by
 * `GRAPH_HISTORY_CAP`) with a thumbnail, click-to-select, and the shared
 * right-click menu. Portaled to `document.body` so it escapes React Flow's
 * transformed viewport, like `GenerationMenu`.
 */
export function GraphHistoryModal({ target, items, selected, media, missing, onSelect, onClose, onZoom, onDelete, onSaveAsRef, onEditInSuite, onRefresh, onAddToAnimatic }: {
  target: GraphHistoryTarget | null;
  items: GraphHistoryItem[];
  /** Paths whose file is not on disk (see `MissingMediaContext`). */
  missing?: ReadonlySet<string>;
  selected: number;
  media: "image" | "video";
  onSelect: (index: number) => void;
  onClose: () => void;
  onZoom: (name: string, url: string, kind: "image" | "video", rel: string) => void;
  onDelete?: (rel: string) => void;
  onSaveAsRef?: (rel: string) => void;
  onEditInSuite?: (rel: string) => void;
  /** Re-fetch a take from disk (external-edit fallback). */
  onRefresh?: (rel: string) => void;
  /** Video takes of a shot: cut this take into the animatic. */
  onAddToAnimatic?: (rel: string) => void;
}) {
  const genMenu = useGenerationMenu();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [target, onClose]);
  if (!target) return null;
  return createPortal(
    <div className="prod-graph-history-overlay" onMouseDown={onClose}>
      <div
        className="prod-graph-history"
        ref={ref}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="prod-graph-history-head">
          <span className="prod-graph-history-title">{target.title}</span>
          <span className="prod-graph-history-count">{items.length} stored take{items.length === 1 ? "" : "s"}</span>
          <button className="prod-graph-history-close" title="Close" onClick={onClose}>×</button>
        </div>
        {items.length === 0
          ? <div className="prod-graph-history-empty">No generations yet.</div>
          : (
            <div className="prod-graph-history-grid">
              {items.map((it, i) => (
                <div key={i} className="prod-graph-history-cell">
                <button
                  className={"prod-graph-history-tile" + (i === selected ? " sel" : "") + (missing?.has(it.path) ? " missing" : "")}
                  title={missing?.has(it.path)
                    ? `${MISSING_FILE_TITLE} (${it.path})`
                    : `${it.caption ? `${it.caption}\n\n` : ""}${media === "video" ? `${takeNumberLabel(items, i)}${it.select ? " ★ select" : ""}: ` : ""}${it.prompt || `Take ${i + 1}`} — click to select, double-click to enlarge, right-click for options`}
                  onClick={() => onSelect(i)}
                  onDoubleClick={() => onZoom(target.title, it.url, media, it.path)}
                  onContextMenu={(e) => genMenu.open(e, it.path, { src: it.url, media })}
                >
                  {missing?.has(it.path)
                    ? <span className="prod-graph-take-missing">missing file</span>
                    : <img src={refThumbUrl(it.url)} alt="" draggable={false} loading="lazy" decoding="async" />}
                  <span className="prod-graph-history-badge">{media === "video" ? takeNumberLabel(items, i) : i + 1}</span>
                  {it.select && <span className="prod-take-star" title="Tagged as a select">★</span>}
                </button>
                {it.caption && <div className="prod-graph-history-caption" title={it.caption}>{it.caption}</div>}
                {/* A draft says so and opens its Upgrade panel; a final names
                    the draft it was made from, to look at or to put back. */}
                {media === "video" && <DraftMark rel={it.path} variant="compact" />}
                {media === "video" && (
                  <OriginalDraftLine rel={it.path} onView={(rel, url) => onZoom("Original 480p draft", url, "video", rel)} />
                )}
                </div>
              ))}
            </div>
          )}
        <div className="prod-graph-history-foot">
          <button
            className="prod-btn"
            onClick={() => { const it = items[selected]; if (it) void window.cascade.showInFolder({ src: it.url, relPath: it.path }); }}
            disabled={!items[selected]}
          >
            Open folder
          </button>
        </div>
        <GenerationMenu
          menu={genMenu.menu as GenerationMenuTarget | null}
          onClose={genMenu.close}
          onSaveAsReference={onSaveAsRef}
          onAddToAnimatic={media === "video" ? onAddToAnimatic : undefined}
          onDelete={onDelete}
          onRefresh={onRefresh}
          onEditInSuite={onEditInSuite}
        />
      </div>
    </div>,
    document.body,
  );
}
