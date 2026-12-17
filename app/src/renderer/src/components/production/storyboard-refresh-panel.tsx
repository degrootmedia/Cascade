/**
 * Refresh from Storyboard's preview: every change the refresh would make to
 * the saved animatic, one row each, with a choice on the rows that need one
 * (a deleted shot's segments: remove or keep loose; a pinned take whose file
 * is missing: keep, follow the Frame Output, or remove). Apply saves the
 * whole refresh as one step, so one Ctrl+Z undoes it.
 */
import { useMemo, useRef, useState } from "react";
import type { Production, ProductionTimeline } from "../../../../shared/ipc.js";
import { refreshFromStoryboard, type RefreshChange, type RefreshChoice } from "../../../../shared/storyboard-refresh.js";
import { uid } from "./hex.js";
import { popoverStyle, useToolbarPopover } from "./toolbar-popover.js";

const KIND_WORD: Record<RefreshChange["kind"], string> = {
  moved: "Moves",
  added: "New",
  gone: "Gone",
  missing: "Missing",
  dissolve: "Dissolve",
  stuck: "Stays",
};

export function StoryboardRefreshPanel({ timeline, production, onApply, onClose }: {
  /** The saved cut (or the seed the editor shows before the first edit). */
  timeline: ProductionTimeline;
  production: Production;
  onApply: (next: ProductionTimeline) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const place = useToolbarPopover(ref, onClose, "[data-refresh-toggle]", 420);
  const [choices, setChoices] = useState<Record<string, RefreshChoice>>({});
  const result = useMemo(
    () => refreshFromStoryboard(timeline, production, choices, uid),
    [timeline, production, choices]
  );
  const willChange = !result.blocked && result.timeline !== timeline;
  return (
    <div
      ref={ref}
      className={"prod-tl-popover prod-tl-refresh" + (place?.up ? " up" : "")}
      role="dialog"
      aria-label="Refresh from Storyboard"
      style={popoverStyle(place)}
    >
      <div className="prod-tl-takes-head">
        <span className="prod-tl-takes-title">Refresh from Storyboard</span>
        <span className="prod-tl-takes-for">shots, order, new and deleted shots</span>
        <button className="prod-tl-takes-close" onClick={onClose} title="Close (Esc)" aria-label="Close refresh">×</button>
      </div>
      <div className="prod-tl-refresh-body">
        {result.blocked ? (
          <p className="prod-tl-refresh-state" role="status">{result.blocked}</p>
        ) : result.upToDate ? (
          <p className="prod-tl-refresh-state" role="status">Up to date: the animatic already follows the storyboard.</p>
        ) : (
          <ul className="prod-tl-refresh-list">
            {result.changes.map((c) => (
              <li key={c.id} className={"prod-tl-refresh-row " + c.kind} data-change-id={c.id}>
                <span className="prod-tl-refresh-kind">{KIND_WORD[c.kind]}</span>
                <span className="prod-tl-refresh-text">{c.text}</span>
                {c.options && (
                  <select
                    value={c.choice}
                    aria-label={`What to do: ${c.text}`}
                    onChange={(e) => {
                      const value = e.target.value as RefreshChoice;
                      setChoices((prev) => ({ ...prev, [c.id]: value }));
                    }}
                  >
                    {c.options.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                )}
              </li>
            ))}
          </ul>
        )}
        {!result.blocked && result.notes.map((n) => (
          <p key={n} className="prod-tl-refresh-note">{n}</p>
        ))}
      </div>
      <div className="prod-tl-refresh-foot">
        <span className="prod-tl-refresh-hint">{willChange ? "Applied as one step: Ctrl+Z undoes all of it." : "Nothing to change."}</span>
        <button onClick={onClose}>{willChange ? "Cancel" : "Close"}</button>
        <button
          className="primary"
          disabled={!willChange}
          onClick={() => {
            onApply(result.timeline);
            onClose();
          }}
        >Apply</button>
      </div>
    </div>
  );
}
