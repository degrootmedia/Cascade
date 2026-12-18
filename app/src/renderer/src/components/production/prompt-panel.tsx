import { useEffect, useRef, type ReactNode } from "react";
import { composePromptBoxes, parsePromptBoxes } from "../../../../shared/prompt-grammar.js";
import type { ProductionStyle } from "../../../../shared/ipc.js";
import { TriplePrompt, type PromptContentHandle } from "../TriplePrompt.js";
import type { PromptReference } from "./references.js";
import { REF_TAG_SURFACES, RefTagPreviews, useRefTagMenu, type RefTagSurface } from "./ref-tag-menu.js";
import { NodesIcon, RegenerateIcon } from "../icons.js";
import { SnippetsButton } from "../snippets/SnippetsShelf.js";
import { GenButtonLabel } from "./generation-cost-label.js";

export function ReferencePromptEditor({ value, includeBrand, onChange, references, tagSurface, className, rows, resizable, autoFocus, placeholder, contentLabel, contentRef: externalContentRef, styleControl, brandControl, afterContent, styleReadOnly, brandReadOnly, sideRows = 2, tagPreviews = true, onKeyDown, onFocus, onBlur }: {
  value: string;
  includeBrand: boolean;
  onChange: (value: string) => void;
  references: PromptReference[];
  /** What this box makes, for the @ menu: the kinds of reference it can send, and where its filters are remembered. */
  tagSurface: RefTagSurface;
  className: string;
  rows?: number;
  resizable?: boolean;
  autoFocus?: boolean;
  placeholder: string;
  /** Label above the content box (defaults to "Content"). */
  contentLabel?: string;
  /** Supply to drive the content editor from outside (e.g. inserting a
   *  dropped reference tag at the caret). */
  contentRef?: { current: PromptContentHandle | null };
  /** Optional control under the Style label / next to the Brand identity label (see TriplePrompt). */
  styleControl?: ReactNode;
  brandControl?: ReactNode;
  /** Optional node rendered between the Content box and the Brand section. */
  afterContent?: ReactNode;
  /** Shared-reference previews are read-only (step 04). */
  styleReadOnly?: boolean;
  brandReadOnly?: boolean;
  /** Rows of the Style and Brand boxes (see TriplePrompt). */
  sideRows?: number;
  /** The strip of tag previews under the box (a node-graph prompt shows its references as wired nodes instead). */
  tagPreviews?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const internalContentRef = useRef<PromptContentHandle>(null);
  const contentRef = externalContentRef ?? internalContentRef;
  const tagMenu = useRefTagMenu(references, contentRef, tagSurface);
  // A live mirror for the deferred blur clean-up: a stale closure there once re-composed from an old value and
  // stripped a just-inserted reference block.
  const valueRef = useRef(value);
  useEffect(() => { valueRef.current = value; }, [value]);
  return (
    <div className="prod-ref-prompt-editor">
      <TriplePrompt
        contentRef={contentRef}
        className={className}
        sideRows={sideRows}
        resizable={resizable}
        value={value}
        includeBrand={includeBrand}
        placeholder={placeholder}
        contentLabel={contentLabel}
        styleControl={styleControl}
        brandControl={brandControl}
        afterContent={afterContent}
        styleReadOnly={styleReadOnly}
        brandReadOnly={brandReadOnly}
        deferExternalWhileFocused
        onChange={onChange}
        onContentChange={(next) => tagMenu.update(next)}
        onContentKeyDown={(e) => {
          if (!tagMenu.keyDown(e)) onKeyDown?.(e);
        }}
        onFocus={onFocus}
        onBlur={() => {
          if (!tagMenu.isOpen()) {
            onBlur?.();
            return;
          }
          // An `@query` left unfinished is cleared first, then the host hears of the blur: a host that saves on blur
          // (a node-graph prompt) saves the text without it.
          window.setTimeout(() => {
            if (!contentRef.current?.isActive() && tagMenu.isOpen()) {
              const live = valueRef.current;
              const boxes = parsePromptBoxes(live);
              const cut = tagMenu.withoutQuery(boxes.content);
              if (cut !== null) onChange(composePromptBoxes({ ...boxes, content: cut }));
              tagMenu.close();
            }
            onBlur?.();
          }, 120);
        }}
      />
      {tagMenu.menu}
      {tagPreviews && <RefTagPreviews text={value} references={references} />}
    </div>
  );
}

/** cascade-media:// URL for any workspace-relative asset in the production
 *  (references are stored as files on disk now, so thumbnails + previews load
 *  through the streaming protocol rather than inline data URLs). */

export function PromptSidePanel({ shotNumber, value, includeBrand, styles, styleValue, references, onChange, onBlur, onToggleBrand, onStyleChange, onSubmit, submitting, queued, onOpenGraph, onOpenSuite, magicActive, onRegenMagic, magicBusy, submitSuffix }: { shotNumber?: string; value: string; includeBrand: boolean; /** Step 2 style set for the per-shot render-style override. */ styles: ProductionStyle[]; /** Selected style id ("None" when empty). */ styleValue: string; references: PromptReference[]; onChange: (value: string) => void; /** Editor blur — the committed-edit boundary for undo coalescing. */ onBlur?: () => void; onToggleBrand: (include: boolean) => void; /** Switch the focused shot's render style (rewrites the Style paragraph). */ onStyleChange: (style: string) => void; onSubmit: () => void; submitting: boolean; /** Extra regen clicks queued behind the running one for this shot. */ queued?: number; onOpenGraph: () => void; /** Hand this prompt (generate mode) to the Image Suite. */ onOpenSuite?: () => void; magicActive?: boolean; /** Regenerate THIS shot's Magic content prompt (replaces only this entry). */ onRegenMagic?: () => void; magicBusy?: boolean; /** Live credit-quote suffix for the Submit button. */ submitSuffix?: ReactNode }) {
  return (
    <aside className={"prod-prompt-sidepanel" + (magicActive ? " magic-active" : "")}>
      <div className="prod-prompt-drawer-head">
        <span className="prod-prompt-drawer-title">{shotNumber ? `Shot ${shotNumber}` : "Frame prompt"}</span>
        {/* Feature #19: Snippets sits immediately left of Nodes, as one group on the right. */}
        <span className="prod-prompt-drawer-actions">
          <SnippetsButton />
          {shotNumber && <button className="prod-btn prod-graph-open" onClick={onOpenGraph} title="Open the node graph for this prompt"><NodesIcon size={14} /> Nodes</button>}
        </span>
      </div>
      {shotNumber ? <>
        <ReferencePromptEditor
          className="prod-prompt-drawer-text"
          rows={12}
          resizable
          value={value}
          includeBrand={includeBrand}
          references={references}
          tagSurface={REF_TAG_SURFACES.framePrompt}
          placeholder="Generation prompt — type @ to add a reference"
          onChange={onChange}
          onBlur={onBlur}
          styleReadOnly
          brandReadOnly
          afterContent={magicActive && onRegenMagic ? (
            <button
              className="prod-btn prod-magic-refresh"
              disabled={magicBusy}
              onClick={onRegenMagic}
              title="Regenerate this shot's Magic Prompt with AI (other shots are untouched)"
            >
              {magicBusy ? "…" : <RegenerateIcon size={14} />} Regenerate this magic prompt
            </button>
          ) : undefined}
          styleControl={
            <select
              className="prod-openart-select prod-prompt-style"
              value={styleValue}
              onChange={(e) => onStyleChange(e.target.value)}
              title="Render style for this frame (from the styles created in Design)"
            >
              <option value="">None</option>
              {styles.map((s) => (
                <option key={s.id} value={s.id}>{s.index}. {s.name || `Style ${s.index}`}</option>
              ))}
            </select>
          }
          brandControl={
            <label className="prod-brand-toggle" title="Include brand identity in this prompt">
              <input type="checkbox" checked={includeBrand} onChange={(e) => onToggleBrand(e.target.checked)} />
            </label>
          }
        />
        <button
          className="prod-btn prod-prompt-submit"
          title={submitting ? "Click to queue another generation for this frame" : undefined}
          onClick={onSubmit}
        >
          {/* A click while the frame generates queues another, so the price stays on the button. */}
          <GenButtonLabel status={{ running: submitting, pending: queued ?? 0 }} idle="Submit frame" cost={submitSuffix ?? null} />
        </button>
        {onOpenSuite && (
          <button className="prod-btn ghost" title="Open this prompt in the Image Suite" onClick={onOpenSuite}>Open in Suite</button>
        )}
      </> : <p className="hint">Click a storyboard prompt to edit it here.</p>}
    </aside>
  );
}

/** mm:ss label for the Step 4 runtime. */


