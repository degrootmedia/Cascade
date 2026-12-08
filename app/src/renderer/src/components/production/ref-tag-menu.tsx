/**
 * The @ menu every reference-tagging prompt box shares (ReferencePromptEditor's content box, AssistantComposer): type
 * `@` and a few letters, pick a reference, and an `@[Name]` chip goes in at the caret. Also the strip of tag previews
 * under a box, and the clean-up of an `@query` left unfinished when the box loses focus.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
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
  const [menuPos, setMenuPos] = useState({ left: 0, top: 0 });
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Keep the keyboard-highlighted tag visible: the menu is height-capped (max-height + overflow auto), so arrowing
  // past its window must scroll the highlight into view.
  useEffect(() => {
    const el = menuRef.current?.querySelector("button.selected") as HTMLElement | null;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [selected, query]);
  // Where the open `@query` is in the box's text (from the `@` to the caret), as of the last update.
  const openRef = useRef<{ at: number; end: number } | null>(null);
  const shut = (): void => {
    openRef.current = null;
    setQuery(null);
  };
  const matches = query === null ? [] : references.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()));

  function update(content: string, caret = contentRef.current?.selectionStart ?? content.length): void {
    const open = openQuery(content, caret);
    openRef.current = open ? { at: open.at, end: caret } : null;
    const next = open?.query ?? null;
    setQuery(next);
    if (next !== null && contentRef.current) {
      // Anchor the menu to the actual caret (accurate with variable-width tag chips), falling back to the box's
      // top-left corner.
      const rect = contentRef.current.caretRect?.() ?? contentRef.current.getBoundingClientRect();
      const left = Math.min(rect.left, window.innerWidth - 220);
      const top = Math.min(rect.bottom + 4, window.innerHeight - 220);
      setMenuPos({ left: Math.max(8, left), top: Math.max(8, top) });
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
    if (e.key === "ArrowDown") setSelected((n) => (n + 1) % matches.length);
    else if (e.key === "ArrowUp") setSelected((n) => (n + matches.length - 1) % matches.length);
    else if (e.key === "Enter" || e.key === "Tab") choose(matches[selected]);
    else if (e.key === "Escape") shut();
    else return false;
    e.preventDefault();
    return true;
  }
  const menu =
    query !== null && matches.length > 0 ? createPortal(
      <div ref={menuRef} className="prod-ref-autocomplete" style={{ left: menuPos.left, top: menuPos.top }}>
        {matches.map((r, i) => (
          <button
            key={r.id}
            className={i === selected ? "selected" : ""}
            onMouseDown={(e) => {
              e.preventDefault();
              choose(r);
            }}
          >
            {r.artwork ? <img src={r.artwork} alt="" /> : <RefMediaGlyph media={r.media} />}
            <span>@[{r.name}]</span>
          </button>
        ))}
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
