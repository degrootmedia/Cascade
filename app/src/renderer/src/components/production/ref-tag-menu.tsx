/**
 * The @ menu every reference-tagging prompt box shares (ReferencePromptEditor's content box, AssistantComposer,
 * RefineSetup): type `@` and a few letters, pick a reference, and an `@[Name]` chip goes in at the caret. Filters at
 * its top narrow the list by media type (All / Image / Video / Audio) and by Design-page category; each box names its
 * surface (`REF_TAG_SURFACES`), which says what it can send: a kind it can't is never listed, and its filter button
 * is greyed with the reason. The filters are remembered per surface, the box keeps the focus and the typed `@query`
 * throughout (Alt+arrows change them from the keyboard). The wheel over the open menu scrolls it; Shift+wheel sizes its
 * pictures (a list up to 48 px, a grid of tiles from 80 px), remembered on this computer. Also the strip of tag
 * previews under a box, and the clean-up of an `@query` left unfinished when the box loses focus.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { refTagMatches, refTagNames } from "../../../../shared/prompt-grammar.js";
import { resolveRefByTagName } from "../../../../shared/ref-names.js";
import type { PromptContentHandle } from "../PromptContentEditor.js";
import { RefMediaGlyph, type PromptRefCategory, type PromptReference } from "./references.js";

/** A reference's media as the menu sorts it: a picture (no media of its own), a video or a sound. */
export type RefMediaKind = "image" | "video" | "audio";
/** The menu's type filter: one kind, or every kind the box takes. */
export type RefTypeFilter = RefMediaKind | "all";
export const refMediaKind = (r: { media?: "video" | "audio" }): RefMediaKind => r.media ?? "image";

/**
 * What one kind of prompt box takes from the @ menu. `accepts` is what its submit can send: a reference of another
 * kind is never listed, and that kind's filter button is greyed with `refusal` as the reason. The filters a person
 * picks are remembered under `id`, one per kind of box.
 */
export interface RefTagSurface {
  id: string;
  accepts: readonly RefMediaKind[];
  /** Why the kinds it does not take are off: the greyed buttons' tooltip, and a line in the menu when only such
   *  references match the typed text. */
  refusal?: string;
}

const EVERY_KIND: readonly RefMediaKind[] = ["image", "video", "audio"];
/** An image job reads its tags for pictures only (`resolvePromptRefs` without media): a video or sound chip finds
 *  nothing to send and would stay in the prompt as text, with no message. */
const picturePrompt = (id: string): RefTagSurface => ({
  id,
  accepts: ["image"],
  refusal: "This prompt makes a picture: a video or sound reference can't be sent with it.",
});
const anyKind = (id: string): RefTagSurface => ({ id, accepts: EVERY_KIND });

/** Every prompt box with an @ menu, by what its submit sends. */
export const REF_TAG_SURFACES = {
  /** Image Suite's prompt (Generate and Edit). */
  imageSuite: picturePrompt("image-suite"),
  /** Design: the Generate reference / Edit image popup. */
  referenceImage: picturePrompt("reference-image"),
  /** Design: the character builder's description (a character sheet is a picture). */
  characterDescription: picturePrompt("character-description"),
  /** Storyboard: the frame's prompt drawer. */
  framePrompt: picturePrompt("frame-prompt"),
  /** Node view: the frame's Prompt node, and an edit-image node's prompt. */
  graphFramePrompt: picturePrompt("graph-frame-prompt"),
  graphEditPrompt: picturePrompt("graph-edit-prompt"),
  /** Node view: a video, sequence or edit-video node's prompt (pictures, clips and sounds are all sent). */
  graphVideoPrompt: anyKind("graph-video-prompt"),
  graphSequencePrompt: anyKind("graph-sequence-prompt"),
  graphEditVideoPrompt: anyKind("graph-edit-video-prompt"),
  /** Node view: a Genjutsu node's prompt. Main refuses any video in it but the source clip, which the node wires. */
  graphGenjutsuPrompt: {
    id: "graph-genjutsu-prompt",
    accepts: ["image", "audio"],
    refusal: "Genjutsu takes one video, its source clip: another video reference would be refused.",
  },
  /** Storyboard: the Generate video dialog's motion prompt. */
  videoDialog: anyKind("video-dialog"),
  /** The Mograph assistant uses every kind. */
  mographChat: anyKind("mograph-chat"),
  mographStoryboard: anyKind("mograph-storyboard"),
  /** 3D Suite builds from a picture (a video's still); a sound is only a name to it (`model3d/register.ts`). */
  model3dChat: { id: "model3d-chat", accepts: ["image", "video"], refusal: "3D Suite builds from pictures: it can't use a sound." },
  /** A Refine goal is a picture (a video's still); a tagged sound would be left out of the goal (`goalReference`). */
  refineBrief: { id: "refine-brief", accepts: ["image", "video"], refusal: "A refine goal is a picture: a sound can't be one." },
} satisfies Record<string, RefTagSurface>;

const TYPE_LABEL: Record<RefTypeFilter, string> = { all: "All", image: "Image", video: "Video", audio: "Audio" };
const UNCATEGORIZED: PromptRefCategory = { id: "", name: "Uncategorized", rank: 0 };
const categoryOf = (r: PromptReference): PromptRefCategory => r.category ?? UNCATEGORIZED;

/** The filters last picked, by surface id, on this computer: `{ [surfaceId]: { type, category } }`. */
const FILTERS_KEY = "cascade.refTagMenu.filters";
interface RefTagFilters {
  type: RefTypeFilter;
  /** A category id ("" is Uncategorized); null: every category. */
  category: string | null;
}
/** The choices storage would not keep (a full or unreadable store): kept for this session only. */
const sessionFilters = new Map<string, RefTagFilters>();

/** Everything stored under FILTERS_KEY, or null when storage refuses or holds something else. */
function storedFilters(): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(FILTERS_KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
/** The filters `surface` opens with: as last left there, but never a kind the box can't take (a box that takes one
 *  kind always opens on it, whatever was remembered). A category is checked against the references when shown. */
function rememberedFilters(surface: RefTagSurface): RefTagFilters {
  const stored = storedFilters();
  // A choice storage would not keep is newer than the one it has.
  const saved: unknown = sessionFilters.get(surface.id) ?? (stored ? stored[surface.id] : undefined);
  const s = (saved && typeof saved === "object" ? saved : {}) as { type?: unknown; category?: unknown };
  const type = surface.accepts.length > 1 && (s.type === "all" || surface.accepts.includes(s.type as RefMediaKind)) ? (s.type as RefTypeFilter) : "all";
  return { type, category: typeof s.category === "string" ? s.category : null };
}
function rememberFilters(surface: RefTagSurface, f: RefTagFilters): void {
  try {
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ ...(storedFilters() ?? {}), [surface.id]: f }));
    sessionFilters.delete(surface.id);
  } catch {
    sessionFilters.set(surface.id, f);
  }
}

/** The `@query` being typed before `caret`, or null when the caret is not in one. */
function openQuery(content: string, caret: number): { at: number; query: string } | null {
  const before = content.slice(0, caret);
  const at = before.lastIndexOf("@");
  // An `@` inside a word (an email address) is not a tag being typed.
  if (at < 0 || (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  return /[\s[\]]/.test(query) ? null : { at, query };
}

/** The menu's picture sizes (px), smallest first: one Shift+wheel notch over the menu is one step. */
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
  const tiles = menu ? Array.from(menu.querySelectorAll<HTMLElement>(".prod-ref-autocomplete-items > button")) : [];
  const first = tiles[0]?.offsetTop;
  const n = tiles.findIndex((t) => t.offsetTop !== first);
  return n > 0 ? n : Math.max(1, tiles.length);
}

export interface RefTagMenu {
  /** Call with the box's text on every change: opens, filters or closes the menu. */
  update(content: string, caret?: number): void;
  /** The box's keydown, first: true when the menu took the key (arrows, Enter or Tab to pick, Escape, Alt+arrows for
   *  the filters). */
  keyDown(e: React.KeyboardEvent<HTMLDivElement>): boolean;
  /** Whether an `@query` is open (live, for a deferred blur clean-up). */
  isOpen(): boolean;
  /** `content` without the open `@query`, or null when none is open (or the text there changed). It goes by where the
   *  query was typed, not by the caret: once the box has lost focus the selection is elsewhere. */
  withoutQuery(content: string): string | null;
  close(): void;
  /** The menu itself, at the caret (null when closed, or when the typed text names no reference of any kind). It
   *  renders in <body>: a box inside the node graph sits in a zoomed, panned canvas, where a fixed menu would land off
   *  the caret, scaled, under the graph. */
  menu: ReactNode;
}

export function useRefTagMenu(references: PromptReference[], contentRef: { current: PromptContentHandle | null }, surface: RefTagSurface): RefTagMenu {
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  // The filters (set from the surface's remembered ones each time the menu opens), and the category list shown in
  // place of the references, with its keyboard highlight.
  const [typeFilter, setTypeFilter] = useState<RefTypeFilter>("all");
  const [catFilter, setCatFilter] = useState<string | null>(null);
  const [catOpen, setCatOpen] = useState(false);
  const [catSel, setCatSel] = useState(0);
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
  // The wheel over the open menu scrolls it; Shift+wheel steps the picture size. A native non-passive listener:
  // React's onWheel is passive and could not keep the page under the menu from scrolling as well. So the menu is
  // scrolled by hand, wherever over it the pointer is (its filters and hint do not scroll). Set on the menu
  // element itself (a callback ref), as the portal mounts and unmounts with every open and close.
  const attachMenu = useCallback((el: HTMLDivElement | null) => {
    menuRef.current = el;
    detachWheel.current?.();
    detachWheel.current = null;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      if (!e.shiftKey) {
        const items = el.querySelector<HTMLElement>(".prod-ref-autocomplete-items, .prod-ref-autocomplete-cats, .prod-ref-autocomplete-empty");
        if (items) items.scrollTop += e.deltaY;
        return;
      }
      // Chromium turns Shift+wheel into a horizontal delta (same sign): take whichever axis the notch came on.
      const delta = e.deltaY || e.deltaX;
      if (!delta) return;
      // One step per notch: travel adds up until it passes WHEEL_STEP, and starts over when the direction changes.
      const travel = Math.sign(delta) === Math.sign(wheelTravel.current) ? wheelTravel.current + delta : delta;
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
  }, [selected, query, picSize, catOpen, catSel, typeFilter, catFilter]);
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
    setCatOpen(false);
  };

  // What the menu lists. `named`: every reference the typed text names, of any kind; the menu shows when there is one
  // (an `@` in prose that names nothing leaves the box alone). `matches`: those the box takes, of the type and in the
  // category picked.
  const single = surface.accepts.length === 1;
  const takes = (r: PromptReference): boolean => surface.accepts.includes(refMediaKind(r));
  const named = query === null ? [] : references.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()));
  const ofType = (r: PromptReference): boolean => takes(r) && (typeFilter === "all" || refMediaKind(r) === typeFilter);
  // The categories of the references the box takes, in Design-page order. A remembered category that is not among
  // them (another production's, or one left with nothing usable here) counts as every category.
  const categories = [...new Map(references.filter(takes).map((r) => [categoryOf(r).id, categoryOf(r)])).values()].sort((a, b) => a.rank - b.rank);
  const category = catFilter === null ? null : (categories.find((c) => c.id === catFilter) ?? null);
  const typed = named.filter(ofType);
  const matches = category ? typed.filter((r) => categoryOf(r).id === category.id) : typed;
  const shown = query !== null && named.length > 0;
  const narrowed = typeFilter !== "all" || category !== null;
  // The category list: every category, with how many references of the picked type the typed text names in it.
  const catEntries: Array<{ id: string | null; name: string; count: number }> = [
    { id: null, name: "All categories", count: typed.length },
    ...categories.map((c) => ({ id: c.id, name: c.name, count: typed.filter((r) => categoryOf(r).id === c.id).length })),
  ];
  // The type buttons: All and the three kinds where the box takes several, else the three with the one it takes on; a
  // kind it can't take is greyed, with the reason. Alt+Left/Right step through the ones it takes.
  const typeButtons: readonly RefTypeFilter[] = single ? EVERY_KIND : ["all", ...EVERY_KIND];
  const typeChoices: RefTypeFilter[] = single ? [] : ["all", ...EVERY_KIND.filter((k) => surface.accepts.includes(k))];

  /** Set both filters (the menu stays open, with the box's focus and its `@query`) and remember them for this surface. */
  function applyFilters(type: RefTypeFilter, cat: string | null): void {
    setTypeFilter(type);
    setCatFilter(cat);
    setSelected(0);
    rememberFilters(surface, { type, category: cat });
  }
  const chooseType = (t: RefTypeFilter): void => applyFilters(t, category?.id ?? null);
  function chooseCategory(id: string | null): void {
    applyFilters(typeFilter, id);
    setCatOpen(false);
  }
  function clearFilters(): void {
    applyFilters("all", null);
    setCatOpen(false);
  }
  function stepType(dir: 1 | -1): void {
    const n = typeChoices.length;
    if (n) chooseType(typeChoices[(typeChoices.indexOf(typeFilter) + dir + n) % n]);
  }
  function stepCategory(dir: 1 | -1): void {
    const n = catEntries.length;
    chooseCategory(catEntries[(catEntries.findIndex((c) => c.id === (category?.id ?? null)) + dir + n) % n].id);
  }
  function toggleCategories(): void {
    if (catOpen) return setCatOpen(false);
    setCatSel(Math.max(0, catEntries.findIndex((c) => c.id === (category?.id ?? null))));
    setCatOpen(true);
  }

  function update(content: string, caret = contentRef.current?.selectionStart ?? content.length): void {
    const open = openQuery(content, caret);
    if (open && !openRef.current) {
      // Opening: a size picked in another prompt box applies here too, and the filters this surface was left with.
      picSizeRef.current = storedPicSize();
      setPicSize(picSizeRef.current);
      wheelTravel.current = 0;
      const f = rememberedFilters(surface);
      setTypeFilter(f.type);
      setCatFilter(f.category);
    }
    openRef.current = open ? { at: open.at, end: caret } : null;
    const next = open?.query ?? null;
    // Typing goes back from the category list to the references it names.
    if (next !== query) setCatOpen(false);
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
    if (!shown) return false;
    // A key the menu takes goes no further: not to the box, and not to a page listener either (the node view's
    // Escape blurs the box, which would drop the `@query`).
    const took = (): true => {
      e.preventDefault();
      e.stopPropagation();
      return true;
    };
    // The filters, without leaving the box: Alt+Left/Right the type, Alt+Up/Down the category.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") stepType(e.key === "ArrowRight" ? 1 : -1);
      else stepCategory(e.key === "ArrowDown" ? 1 : -1);
      return took();
    }
    if (e.key === "Escape") {
      // The category list first, then the menu; the typed text stays as it is.
      if (catOpen) setCatOpen(false);
      else shut();
      return took();
    }
    if (catOpen) {
      const n = catEntries.length;
      if (e.key === "ArrowDown") setCatSel((i) => (i + 1) % n);
      else if (e.key === "ArrowUp") setCatSel((i) => (i + n - 1) % n);
      else if (e.key === "Enter" || e.key === "Tab") chooseCategory(catEntries[Math.min(catSel, n - 1)].id);
      else return false;
      return took();
    }
    if (!matches.length) {
      // Nothing to pick: Enter (or Tab) clears the filters that hid everything; anything else is the box's.
      if (!narrowed || (e.key !== "Enter" && e.key !== "Tab")) return false;
      clearFilters();
      return took();
    }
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
    else if (e.key === "Enter" || e.key === "Tab") choose(matches[Math.min(selected, count - 1)]);
    else return false;
    return took();
  }
  /** A press anywhere in the menu (its padding, gaps and scrollbars too) never takes the focus from the box: a blur
   *  would drop the `@query`. */
  const keepFocus = (e: React.MouseEvent): void => e.preventDefault();
  /** The filter buttons answer the left button only (any press still keeps the focus, at the menu's root). */
  const leftPress = (act: () => void) => (e: React.MouseEvent): void => {
    if (e.button === 0) act();
  };
  const kindWord = single ? surface.accepts[0] : typeFilter === "all" ? "" : typeFilter;
  const emptyText = `No ${kindWord ? `${kindWord} ` : ""}references${category ? ` in ${category.name}` : ""}${query ? ` match "${query}"` : ""}.`;
  const menu = shown
    ? createPortal(
        <div
          ref={attachMenu}
          className={"prod-ref-autocomplete" + (grid ? " grid" : picSize > PIC_SIZES[0] ? " wide" : "")}
          data-surface={surface.id}
          style={{ left: menuPos.left, top: menuPos.top, "--ref-pic": `${picSize}px`, "--ref-n": matches.length } as CSSProperties}
          onMouseDown={keepFocus}
        >
          {/* The filters: buttons that never take the focus (no tab stop, a press is kept from the box). */}
          <div className="prod-ref-autocomplete-filters">
            <div className="prod-ref-filter-types" role="radiogroup" aria-label="Reference type">
              {typeButtons.map((t) => {
                const off = t !== "all" && !surface.accepts.includes(t);
                const on = !off && (single || t === typeFilter);
                return (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    tabIndex={-1}
                    aria-checked={on}
                    aria-disabled={off || undefined}
                    data-type={t}
                    className={"prod-ref-filter-type" + (on ? " on" : "")}
                    title={
                      off
                        ? (surface.refusal ?? `This prompt can't use ${t} references.`)
                        : single
                          ? `This prompt takes ${t} references only.`
                          : t === "all"
                            ? "Every kind this prompt can use (Alt+← / Alt+→)"
                            : `Only ${t} references (Alt+← / Alt+→)`
                    }
                    onMouseDown={leftPress(() => {
                      if (!off && !single) chooseType(t);
                    })}
                  >
                    {TYPE_LABEL[t]}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              tabIndex={-1}
              className={"prod-ref-filter-cat" + (category ? " on" : "")}
              aria-haspopup="listbox"
              aria-expanded={catOpen}
              title="Category (Alt+↑ / Alt+↓)"
              onMouseDown={leftPress(toggleCategories)}
            >
              <span className="prod-ref-filter-cat-label">{category?.name ?? "All categories"}</span>
              <span aria-hidden="true">▾</span>
            </button>
          </div>
          {catOpen ? (
            <div className="prod-ref-autocomplete-cats" role="listbox" aria-label="Category">
              {catEntries.map((c, i) => (
                <button
                  key={c.id ?? "*"}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={c.id === (category?.id ?? null)}
                  className={i === catSel ? "selected" : ""}
                  onMouseDown={leftPress(() => chooseCategory(c.id))}
                >
                  <span className="prod-ref-filter-cat-label">{c.name}</span>
                  <span className="prod-ref-filter-count">{c.count}</span>
                </button>
              ))}
            </div>
          ) : matches.length ? (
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
          ) : (
            <div className="prod-ref-autocomplete-empty" role="status">
              <span>{emptyText}</span>
              {/* Kinds this box can't send match the typed name: say why rather than only show nothing. */}
              {surface.refusal && named.some((r) => !takes(r)) && <span className="prod-ref-autocomplete-why">{surface.refusal}</span>}
              {narrowed && (
                <button type="button" tabIndex={-1} className="prod-ref-filter-clear" title="Show every reference this prompt can use (Enter)" onMouseDown={leftPress(clearFilters)}>
                  Clear filters
                </button>
              )}
            </div>
          )}
          {/* Not a choice: no button (a press on it keeps the box focused, at the menu's root). */}
          <div className="prod-ref-autocomplete-hint">
            <span>{single ? "Alt+↑↓: category" : "Alt+←→: type · Alt+↑↓: category"}</span>
            <span>Shift+wheel: picture size</span>
          </div>
        </div>,
        document.body
      )
    : null;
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
