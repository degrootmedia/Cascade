/**
 * The animatic's take picker: every video take of the selected segment's
 * shot, to cut into the edit. Selects (★, the "approved" takes) come first,
 * then the newest. Each row says which take the storyboard shows (Frame
 * Output) and which segments already play it ("in cut · B"), and offers the
 * three ways in: cut to it at the playhead, insert it after this segment, or
 * swap this segment to it.
 */
import { useRef } from "react";
import type { ShotTake } from "../../../../shared/animatic-takes.js";
import { refThumbUrl } from "./thumb-url.js";
import { cascadeMedia } from "./animatic.js";
import { popoverStyle, useToolbarPopover } from "./toolbar-popover.js";

export type TakeAction = "cut" | "insert" | "swap";

function takeWhen(at: string): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** "in cut" / "in cut · A, C" for the segments that play a take already. */
function inCutWords(letters: readonly string[] | undefined): string | null {
  if (!letters?.length) return null;
  const named = letters.filter(Boolean);
  return named.length ? `in cut · ${named.join(", ")}` : "in cut";
}

export function TakePicker({ prodId, shotNumber, segmentLabel, takes, inCut, currentPath, canCutHere, onPick, onClose }: {
  prodId: string;
  shotNumber: string;
  /** The selected segment, as its strip names it ("Shot 0300B"). */
  segmentLabel: string;
  takes: readonly ShotTake[];
  /** File → letters of the segments that play it (`takesInCut`). */
  inCut: ReadonlyMap<string, readonly string[]>;
  /** The file the selected segment plays now. */
  currentPath?: string;
  /** The playhead is inside the selected segment (not on an edge). */
  canCutHere: boolean;
  onPick: (action: TakeAction, take: ShotTake) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const place = useToolbarPopover(ref, onClose, "[data-takes-toggle]");
  return (
    <div
      ref={ref}
      className={"prod-tl-popover prod-tl-takes" + (place?.up ? " up" : "")}
      role="dialog"
      aria-label={`Takes of Shot ${shotNumber}`}
      style={popoverStyle(place)}
    >
      <div className="prod-tl-takes-head">
        <span className="prod-tl-takes-title">Takes · Shot {shotNumber}</span>
        <span className="prod-tl-takes-for">for {segmentLabel}</span>
        <button className="prod-tl-takes-close" onClick={onClose} title="Close (Esc)" aria-label="Close takes">×</button>
      </div>
      {takes.length === 0 ? (
        <div className="prod-tl-takes-empty">This shot has no video takes yet. Generate clips in its node graph first.</div>
      ) : (
        <ul className="prod-tl-takes-list">
          {takes.map((t) => {
            const cutWords = inCutWords(inCut.get(t.path));
            const current = t.path === currentPath;
            const when = takeWhen(t.at);
            return (
              <li key={t.path} className={"prod-tl-take" + (current ? " current" : "")} data-take-path={t.path}>
                <img className="prod-tl-take-thumb" src={refThumbUrl(cascadeMedia(prodId, t.path))} alt="" draggable={false} loading="lazy" decoding="async" />
                <div className="prod-tl-take-meta" title={t.prompt || undefined}>
                  <span className="prod-tl-take-name">
                    {t.select && <span className="prod-tl-take-star" title="Tagged as a select">★</span>}
                    {t.label}
                    <span className="prod-tl-take-node">{t.nodeLabel}</span>
                  </span>
                  <span className="prod-tl-take-sub">{[t.model, when].filter(Boolean).join(" · ")}</span>
                  <span className="prod-tl-take-flags">
                    {t.frameOutput && <span className="prod-tl-take-flag" title="The take the storyboard shows for this shot">Frame Output</span>}
                    {cutWords && <span className="prod-tl-take-flag cut">{cutWords}</span>}
                  </span>
                </div>
                <div className="prod-tl-take-actions">
                  <button
                    disabled={!canCutHere}
                    onClick={() => onPick("cut", t)}
                    title={canCutHere
                      ? "Cut here — from the playhead on, this segment plays this take, in sync (same source time)"
                      : "Cut here — move the playhead inside the selected segment first"}
                  >Cut here</button>
                  <button onClick={() => onPick("insert", t)} title="Insert after — add this take as a new segment right after the selected one">Insert after</button>
                  <button
                    disabled={current}
                    onClick={() => onPick("swap", t)}
                    title={current ? "The selected segment already plays this take" : "Swap — the selected segment plays this take instead (place, length and edits kept)"}
                  >Swap</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** A take's real length, read from its metadata (undefined when it can't be
 *  read in time): lets Cut / Swap fit the source window inside a shorter take. */
export function probeTakeSec(prodId: string, rel: string, timeoutMs = 3000): Promise<number | undefined> {
  return new Promise((resolve) => {
    const el = document.createElement("video");
    let settled = false;
    const done = (v: number | undefined) => {
      if (settled) return;
      settled = true;
      el.removeAttribute("src");
      try { el.load(); } catch { /* jsdom */ }
      resolve(v);
    };
    el.preload = "metadata";
    el.muted = true;
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : undefined);
    el.onerror = () => done(undefined);
    window.setTimeout(() => done(undefined), timeoutMs);
    el.src = cascadeMedia(prodId, rel);
  });
}
