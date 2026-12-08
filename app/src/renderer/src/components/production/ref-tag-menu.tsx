/**
 * The @ menu every reference-tagging prompt box shares (ReferencePromptEditor's content box, AssistantComposer): type
 * `@` and a few letters, pick a reference, and an `@[Name]` chip goes in at the caret. The wheel over the open menu
 * sizes its pictures (a list up to 48 px, a grid of tiles from 80 px), remembered on this computer. Also the strip of
 * tag previews under a box, and the clean-up of an `@query` left unfinished when the box loses focus.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { refTagMatches, refTagNames } from "../../../../shared/prompt-grammar.js";
import { resolveRefByTagName } from "../../../../shared/ref-names.js";
import type { PromptContentHandle } from "../PromptContentEditor.js";
import { RefMediaGlyph, type PromptReference } from "./references.js";

/** The `@query` being typed before `caret`, or null when the caret is not in one. */
function openQuery(content: string, caret: number): { at: number; query: string } | null {
  const before = content.slice(0, caret);
  const at = before.lastIndexOf("@");
  // An `@` inside a word (an email address) is not a tag being typed.
  if (at < 0 || (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  return /[\s[\]]/.test(query) ? null : { at, query };
}

/** The menu's picture sizes (px), smallest first: one wheel notch over the menu is one step. */
const PIC_SIZES = [28, 48, 80, 128, 192];
/** From this picture size the menu is a grid of tiles (picture above the name) instead of a list. */
const GRID_FROM = 80;
/** Wheel travel (px) per size step: about one mouse notch, so a trackpad's many small deltas make one step, not a
 *  jump to the end. */
const WHEEL_STEP = 50;
/** The picture size last picked, on this computer (px). */
const SIZE_KEY = "cascade.refTagMenu.size";
/** The menu keeps this far (px) from every edge of the window, and this far from the caret. */
const EDGE = 8;
const CARET_GAP = 4;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/** The remembered picture size, or the smallest when storage is missing, refuses, or holds something else. */
function storedPicSize(): number {
  try {
    const px = Number(window.localStorage.getItem(SIZE_KEY));
    return PIC_SIZES.includes(px) ? px : PIC_SIZES[0];
  } catch {
    return PIC_SIZES[0];
  }
}
function storePicSize(px: number): void {
  try {
    window.localStorage.setItem(SIZE_KEY, String(px));
  } catch {
    // Not remembered; this menu still uses it.
  }
}

interface CaretBox {
  left: number;
  top: number;
  bottom: number;
}
/** Where a `w` x `h` menu goes for a caret at `c`: below it when it fits, else above it when that fits, else on the
 *  roomier side; always inside the window, EDGE px from every edge. */
function placeMenu(c: CaretBox, w: number, h: number): { left: number; top: number } {
  const below = c.bottom + CARET_GAP;
  const roomBelow = window.innerHeight - EDGE - below;
  const roomAbove = c.top - CARET_GAP - EDGE;
  const top = h <= roomBelow || (h > roomAbove && roomBelow >= roomAbove) ? below : c.top - CARET_GAP - h;
  return { left: clamp(c.left, EDGE, window.innerWidth - EDGE - w), top: clamp(top, EDGE, window.innerHeight - EDGE - h) };
}

/** Tiles per row of the grid, as laid out: the tiles level with the first one. */
function gridColumns(menu: HTMLElement | null): number {
  const tiles = menu ? Array.from(menu.querySelectorAll<HTMLElement>("button")) : [];
  const first = tiles[0]?.offsetTop;
  const n = tiles.findIndex((t) => t.offsetTop !== first);
  return n > 0 ? n : Math.max(1, tiles.length);
}

export interface RefTagMenu {
  /** Call with the box's text on every change: opens, filters or closes the menu. */
  update(content: string, caret?: number): void;
  /** The box's keydown, first: true when the menu took the key (arrows, Enter or Tab to pick, Escape). */
  keyDown(e: React.KeyboardEvent<HTMLDivElement>): boolean;
  /** Whether an `@query` is open (live, for a deferred blur clean-up). */
  isOpen(): boolean;
  /** `content` without the open `@query`, or null when none is open (or the text there changed). It goes by where the
   *  query was typed, not by the caret: once the box has lost focus the selection is elsewhere. */
  withoutQuery(content: string): string | null;
  close(): void;
  /** The menu itself, at the caret (null when closed or nothing matches). It renders in <body>: a box inside the
   *  node graph sits in a zoomed, panned canvas, where a fixed menu would land off the caret, scaled, under the graph. */
  menu: ReactNode;
}

export function useRefTagMenu(references: PromptReference[], contentRef: { current: PromptContentHandle | null }): RefTagMenu {
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [anchor, setAnchor] = useState<CaretBox>({ left: EDGE, top: EDGE, bottom: EDGE });
  const [menuPos, setMenuPos] = useState({ left: EDGE, top: EDGE });
  const [picSize, setPicSize] = useState(PIC_SIZES[0]);
  const grid = picSize >= GRID_FROM;
  // The wheel handler's view of the size (a wheel update does not render at once, so the next notch can come first),
  // and the wheel travel not yet spent on a step.
  const picSizeRef = useRef(picSize);
  const wheelTravel = useRef(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const detachWheel = useRef<(() => void) | null>(null);
  // The wheel over the open menu steps the picture size; Shift+wheel scrolls the menu. A native non-passive listener:
  // React's onWheel is passive and could not keep the page under the menu from scrolling as well. Set on the menu
  // element itself (a callback ref), as the portal mounts and unmounts with every open and close.
  const attachMenu = useCallback((el: HTMLDivElement | null) => {
    menuRef.current = el;
    detachWheel.current?.();
    detachWheel.current = null;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      if (e.shiftKey) {
        // Chromium turns Shift+wheel into a horizontal delta, which this menu has no use for: scroll it by hand.
        const items = el.querySelector<HTMLElement>(".prod-ref-autocomplete-items");
        if (items) items.scrollTop += e.deltaY || e.deltaX;
        return;
      }
      if (!e.deltaY) return;
      // One step per notch: travel adds up until it passes WHEEL_STEP, and starts over when the direction changes.
      const travel = Math.sign(e.deltaY) === Math.sign(wheelTravel.current) ? wheelTravel.current + e.deltaY : e.deltaY;
      if (Math.abs(travel) < WHEEL_STEP) {
        wheelTravel.current = travel;
        return;
      }
      wheelTravel.current = 0;
      const next = PIC_SIZES[clamp(PIC_SIZES.indexOf(picSizeRef.current) + (travel < 0 ? 1 : -1), 0, PIC_SIZES.length - 1)];
      if (next === picSizeRef.current) return;
      picSizeRef.current = next;
      setPicSize(next);
      storePicSize(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    detachWheel.current = () => el.removeEventListener("wheel", onWheel);
  }, []);
  // Keep the keyboard-highlighted tag visible: the menu is height-capped (its items scroll), so arrowing past its
  // window, or a new picture size, must scroll the highlight into view.
  useEffect(() => {
    const el = menuRef.current?.querySelector("button.selected") as HTMLElement | null;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [selected, query, picSize]);
  // Keep the whole menu on screen at whatever size it renders (it grows with the pictures): measure it, then place
  // it by the caret, before it paints. Every render while open; a place already right sets nothing.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const next = placeMenu(anchor, r.width, r.height);
    setMenuPos((p) => (p.left === next.left && p.top === next.top ? p : next));
  });
  // Where the open `@query` is in the box's text (from the `@` to the caret), as of the last update.
  const openRef = useRef<{ at: number; end: number } | null>(null);
  const shut = (): void => {
    openRef.current = null;
    setQuery(null);
  };
  const matches = query === null ? [] : references.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()));

  function update(content: string, caret = contentRef.current?.selectionStart ?? content.length): void {
    const open = openQuery(content, caret);
    if (open && !openRef.current) {
      // Opening: a size picked in another prompt box applies here too.
      picSizeRef.current = storedPicSize();
      setPicSize(picSizeRef.current);
      wheelTravel.current = 0;
    }
    openRef.current = open ? { at: open.at, end: caret } : null;
    const next = open?.query ?? null;
    setQuery(next);
    if (next !== null && contentRef.current) {
      // Anchor the menu to the actual caret (accurate with variable-width tag chips), falling back to the box's
      // top-left corner. The layout effect above places the menu once it has its size.
      const rect = contentRef.current.caretRect?.() ?? contentRef.current.getBoundingClientRect();
      setAnchor({ left: rect.left, top: rect.top, bottom: rect.bottom });
    }
    setSelected(0);
  }
  function choose(ref: PromptReference): void {
    const el = contentRef.current;
    if (!el) return;
    // Route the insertion THROUGH the editor so it rides its own commit path (and caret placement) instead of
    // arriving as an external rebuild, which is what lets the editor safely defer external changes while focused.
    el.insertRefTag(ref.name);
    shut();
    requestAnimationFrame(() => el.focus());
  }
  function keyDown(e: React.KeyboardEvent<HTMLDivElement>): boolean {
    if (query === null || !matches.length) return false;
    const count = matches.length;
    // A list: Up/Down, round the ends; Left/Right stay the box's. A grid: Left/Right one tile (round the ends),
    // Up/Down one row, stopping at the first and last tile.
    if (grid && e.key === "ArrowRight") setSelected((n) => (n + 1) % count);
    else if (grid && e.key === "ArrowLeft") setSelected((n) => (n + count - 1) % count);
    else if (grid && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const row = gridColumns(menuRef.current) * (e.key === "ArrowDown" ? 1 : -1);
      setSelected((n) => clamp(n + row, 0, count - 1));
    } else if (e.key === "ArrowDown") setSelected((n) => (n + 1) % count);
    else if (e.key === "ArrowUp") setSelected((n) => (n + count - 1) % count);
    else if (e.key === "Enter" || e.key === "Tab") choose(matches[selected]);
    else if (e.key === "Escape") shut();
    else return false;
    e.preventDefault();
    return true;
  }
  const menu =
    query !== null && matches.length > 0 ? createPortal(
      <div
        ref={attachMenu}
        className={"prod-ref-autocomplete" + (grid ? " grid" : picSize > PIC_SIZES[0] ? " wide" : "")}
        style={{ left: menuPos.left, top: menuPos.top, "--ref-pic": `${picSize}px`, "--ref-n": matches.length } as CSSProperties}
      >
        <div className="prod-ref-autocomplete-items">
          {matches.map((r, i) => (
            <button
              key={r.id}
              className={i === selected ? "selected" : ""}
              title={grid ? `@[${r.name}]` : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(r);
              }}
            >
              {r.artwork ? <img src={r.artwork} alt="" /> : <RefMediaGlyph media={r.media} />}
              <span className="prod-ref-autocomplete-name">{grid ? r.name : `@[${r.name}]`}</span>
            </button>
          ))}
        </div>
        {/* Not a choice: no button, and a press on it keeps the box focused (a blur would drop the @query). */}
        <div className="prod-ref-autocomplete-hint" onMouseDown={(e) => e.preventDefault()}>
          Wheel: picture size · Shift+wheel: scroll
        </div>
      </div>,
      document.body
    ) : null;
  function withoutQuery(content: string): string | null {
    const o = openRef.current;
    if (!o || !/^@[^\s[\]]*$/.test(content.slice(o.at, o.end))) return null;
    return content.slice(0, o.at) + content.slice(o.end);
  }
  return { update, keyDown, isOpen: () => openRef.current !== null, withoutQuery, close: shut, menu };
}

/** One pill per tag in `text` that names a reference: its picture on hover, so a tag can be checked before sending. */
export function RefTagPreviews({ text, references }: { text: string; references: PromptReference[] }) {
  const tags = refTagNames(text);
  if (!tags.length) return null;
  return (
    <div className="prod-ref-tag-previews">
      {tags.map((tag, i) => {
        const ref = resolveRefByTagName(references, tag);
        return ref ? (
          <span key={`${ref.id}-${i}`} title={`Reference @[${ref.name}]`}>
            {ref.artwork ? <img src={ref.artwork} alt={ref.name} /> : <RefMediaGlyph media={ref.media} />}@[{ref.name}]
          </span>
        ) : null;
      })}
    </div>
  );
}

/** A message's text with each `@[Name]` shown as a chip (the reference's picture and name), not as typed. */
export function TagChipsText({ text, references }: { text: string; references: PromptReference[] }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of refTagMatches(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const ref = resolveRefByTagName(references, m.name);
    out.push(
      <span key={m.index} className={"msg-tag-chip" + (ref ? "" : " unknown")} title={ref ? `Reference @[${ref.name}]` : `No reference of this production is called ${m.name}`}>
        {ref?.artwork ? <img src={ref.artwork} alt="" /> : ref ? <RefMediaGlyph media={ref.media} /> : null}
        {ref?.name ?? m.name}
      </span>
    );
    last = m.index + m.tag.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
