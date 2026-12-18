/**
 * The message box of the Production Assistant's suites (Mograph Suite, 3D Suite), one for both:
 *   - type @ to tag a production reference: a chip, as in every prompt of the Production Assistant;
 *   - Enter sends, or picks the highlighted tag while the @ menu is open; Shift+Enter makes a new line;
 *   - an attach button (a menu when it also offers "Production reference…", which opens the @ menu), and Stop in
 *     place of Send while the assistant works;
 *   - one status line under the box: what the last request cost, and the model.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PromptContentEditor, type PromptContentHandle } from "./PromptContentEditor.js";
import { RefTagPreviews, useRefTagMenu, type RefTagSurface } from "./production/ref-tag-menu.js";
import type { PromptReference } from "./production/references.js";
import { AttachFileIcon } from "./icons.js";

export interface ComposerCost {
  /** Short: "$0.04", "about $0.02 (estimate) · 1 image". */
  line: string;
  /** The whole story, on hover: tokens, calls, the model that ran. */
  detail: string;
}

export function AssistantComposer({
  value,
  onChange,
  references,
  tagSurface,
  placeholder,
  ariaLabel,
  busy,
  canSendEmpty = false,
  onSend,
  onStop,
  stopTitle,
  attach,
  onPaste,
  cost,
  costTestId,
  model,
  contentRef: externalRef,
  className,
  sendLabel = "Send",
  sendBlocked = null,
  testId,
  children,
}: {
  value: string;
  onChange(value: string): void;
  /** The production's references the @ menu offers. */
  references: PromptReference[];
  /** Which assistant this is, for the @ menu (`REF_TAG_SURFACES.mographChat`, `.model3dChat`, …). */
  tagSurface: RefTagSurface;
  placeholder: string;
  ariaLabel: string;
  /** The assistant is working: Stop instead of Send, and Enter sends nothing. */
  busy: boolean;
  /** There is something to send besides words (attached pictures), so Send works with an empty box. */
  canSendEmpty?: boolean;
  onSend(): void;
  onStop(): void;
  stopTitle?: string;
  /**
   * The attach button. With `menuLabel`, it opens a menu: `onClick` under that label, and "Production reference…",
   * which starts an @ tag at the caret (the @ menu lists the references).
   */
  attach?: { title: string; disabled?: boolean; onClick(): void; menuLabel?: string };
  /** Before the box takes a paste as text: call `preventDefault` to take it (pasted pictures). */
  onPaste?(e: React.ClipboardEvent<HTMLDivElement>): void;
  /** The last request's cost (none while one runs). */
  cost?: ComposerCost | null;
  costTestId?: string;
  /** The model the next request uses ("" when none is picked). */
  model: string;
  /** Drive the box from outside (focus it after an example fills it). */
  contentRef?: { current: PromptContentHandle | null };
  className?: string;
  /** The send button's words ("Request changes"). */
  sendLabel?: string;
  /** Why Send is off for now, though there are words to send ("Keep or undo your moves first."): its tooltip. */
  sendBlocked?: string | null;
  testId?: string;
  /** Shown above the box, inside the composer (attached pictures, what the message is about). */
  children?: ReactNode;
}) {
  const internalRef = useRef<PromptContentHandle>(null);
  const boxRef = externalRef ?? internalRef;
  const tagMenu = useRefTagMenu(references, boxRef, tagSurface);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  const sendable = !busy && !sendBlocked && (value.trim() !== "" || canSendEmpty);
  const [attachOpen, setAttachOpen] = useState(false);
  const attachRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!attachOpen) return;
    attachRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const outside = (e: MouseEvent): void => {
      if (!attachRef.current?.contains(e.target as Node)) setAttachOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [attachOpen]);
  /** "Production reference…": an @ at the caret (after a space when it follows a word), so the @ menu opens. */
  const startTag = (): void => {
    const box = boxRef.current;
    if (!box) return;
    const before = valueRef.current.slice(0, box.isActive() ? box.selectionStart : valueRef.current.length);
    box.insertSnippetText(before && !/\s$/.test(before) ? " @" : "@");
  };

  return (
    <div className={"assistant-composer" + (className ? ` ${className}` : "")} data-testid={testId}>
      {children}
      <div className="composer">
        {attach && !attach.menuLabel && (
          <button className="attach" title={attach.title} aria-label={attach.title} disabled={attach.disabled} onClick={attach.onClick}>
            <AttachFileIcon size={18} className="attach-glyph" />
          </button>
        )}
        {attach?.menuLabel && (
          <span className="attach-wrap" ref={attachRef}>
            <button className="attach" title={attach.title} aria-label={attach.title} aria-haspopup="menu" aria-expanded={attachOpen} disabled={attach.disabled} onClick={() => setAttachOpen((o) => !o)}>
              <AttachFileIcon size={18} className="attach-glyph" />
            </button>
            {attachOpen && (
              <span
                className="attach-menu"
                role="menu"
                aria-label={attach.title}
                onKeyDown={(e) => {
                  const items = [...(attachRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
                  const at = items.indexOf(document.activeElement as HTMLButtonElement);
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setAttachOpen(false);
                    attachRef.current?.querySelector<HTMLButtonElement>("button.attach")?.focus();
                  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
                  }
                }}
              >
                <button
                  role="menuitem"
                  onClick={() => {
                    setAttachOpen(false);
                    attach.onClick();
                  }}
                >
                  {attach.menuLabel}
                </button>
                <button
                  role="menuitem"
                  disabled={references.length === 0}
                  title={references.length ? "Tag one of this production's references: type to find it, Enter to pick it" : "This production has no references yet."}
                  onClick={() => {
                    setAttachOpen(false);
                    startTag();
                  }}
                >
                  Production reference…
                </button>
              </span>
            )}
          </span>
        )}
        <div className="assistant-composer-box">
          <PromptContentEditor
            ref={boxRef}
            text={value}
            placeholder={placeholder}
            ariaLabel={ariaLabel}
            className="assistant-composer-text"
            onChange={(next) => {
              onChange(next);
              tagMenu.update(next);
            }}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (tagMenu.keyDown(e)) return;
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                // Enter sends; Shift+Enter falls through to the box, which makes a new line.
                e.preventDefault();
                if (sendable) onSend();
              }
            }}
            onBlur={() => {
              // An @query left unfinished is taken out when the box loses focus (not when the menu is clicked).
              window.setTimeout(() => {
                if (boxRef.current?.isActive() || !tagMenu.isOpen()) return;
                const live = valueRef.current;
                const cut = tagMenu.withoutQuery(live);
                if (cut !== null) onChange(cut);
                tagMenu.close();
              }, 120);
            }}
          />
          <RefTagPreviews text={value} references={references} />
        </div>
        {busy ? (
          <button className="stop" onClick={onStop} title={stopTitle}>
            Stop
          </button>
        ) : (
          <button className="send" disabled={!sendable} title={sendBlocked ?? undefined} onClick={onSend}>
            {sendLabel}
          </button>
        )}
      </div>
      {tagMenu.menu}
      <div className="assistant-status">
        {cost && (
          <>
            <span data-testid={costTestId} title={cost.detail}>
              Last request: {cost.line}
            </span>
            <span aria-hidden="true"> · </span>
          </>
        )}
        <span className="assistant-status-model">{model ? `Model: ${model}` : "No model picked: choose one at the top right"}</span>
      </div>
    </div>
  );
}
