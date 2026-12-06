/**
 * The selected text's words, in the properties panel: for exact wording, a
 * long text, or a text that is hard to reach in the preview. Typing changes
 * the video at once, as typing over it in the preview does; Enter keeps the
 * words and Escape puts the old ones back (each leaves the field, so Ctrl+Z
 * is the editor's again). Shift+Enter starts a new line. A line under the
 * field says how the text wraps.
 */
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { tweenTargets } from "../../../shared/mograph/gsap-block.js";
import type { MographElement, MographSpec } from "../../../shared/mograph/spec.js";
import { MAX_TEXT_CHARS, useTextSession, wordsOf } from "./useTextSession.js";

interface Props {
  el: MographElement;
  spec: MographSpec;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  cancelEdit(key: string, restore: (spec: MographSpec) => MographSpec): void;
  notice(text: string): void;
}

/**
 * Where a text's lines may break, as the stage draws it: "chars" between any two letters, "words" only between words
 * (a longer word sticks out), "lines" only at a line break, null like any text (a longer word breaks). A text split by a
 * GSAP tween wraps as "words": SplitText puts each word in a box of its own, letters inside it.
 */
export function wrapsAs(el: MographElement, spec: MographSpec): "chars" | "words" | "lines" | null {
  if (el.split && el.split !== "none") return el.split;
  return spec.gsap?.tweens.some((tw) => tw.split && tweenTargets(tw).includes(el.id)) ? "words" : null;
}

/** How this text fits its box, in a line. */
export function wrapNote(el: MographElement, spec: MographSpec): string {
  const sized = (el.props?.width !== undefined && Number(el.props.width) > 0) || spec.tracks.some((t) => t.target === el.id && t.property === "width");
  const split = wrapsAs(el, spec);
  if (split === "lines") return "Each line moves on its own and never wraps: Shift+Enter starts a new one.";
  if (!sized) return "As wide as its longest line: it grows sideways, and Shift+Enter starts a new line.";
  if (split === "chars") return "Wraps inside its width, between any two letters, and grows downward. Shift+Enter starts a new line.";
  if (split === "words") return "Wraps inside its width between words and grows downward; a word longer than the width sticks out. Shift+Enter starts a new line.";
  return "Wraps inside its width and grows downward; a word longer than the width breaks. Shift+Enter starts a new line.";
}

export function TextInspector({ el, spec, readOnly, edit, seal, cancelEdit, notice }: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const session = useTextSession({ spec, id: el.id, readOnly, edit, seal, cancelEdit, notice });
  const words = el.text ?? "";

  // The field follows the video (the preview's editor, the assistant, undo), except while it is being typed in.
  useEffect(() => {
    const field = fieldRef.current;
    if (field && document.activeElement !== field && field.value !== words) field.value = words;
  }, [words]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return;
    const field = e.currentTarget;
    // Enter and Escape are this field's: the other views listening on the window never see them.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!session.commit(field.value)) return;
      field.value = wordsOf(field.value);
      field.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      field.value = session.cancel() ?? words;
      field.blur();
    }
  };

  return (
    <div className="mg-inspector" data-testid="mograph-text">
      <div className="mg-inspector-title">
        <strong>{el.name ?? el.id}</strong>
        <span>Text</span>
      </div>
      <label className="mg-field mg-text-words">
        <span>Words</span>
        <textarea
          ref={fieldRef}
          defaultValue={words}
          rows={3}
          maxLength={MAX_TEXT_CHARS}
          spellCheck={false}
          disabled={readOnly}
          data-testid="mograph-text-words"
          onInput={(e) => session.change(e.currentTarget.value)}
          onCompositionStart={(e) => session.compose(true, e.currentTarget.value)}
          onCompositionEnd={(e) => session.compose(false, e.currentTarget.value)}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            // Another window took the focus: the typing goes on when the artist comes back.
            if (!document.hasFocus()) return;
            // What the video holds now: the words typed, or (words it cannot take) the last ones it took, said in the notices.
            const now = session.finish();
            if (now !== null) e.currentTarget.value = now;
          }}
        />
      </label>
      {session.error && (
        <p className="mg-text-error-line" role="alert" data-testid="mograph-text-words-error">
          {session.error}
        </p>
      )}
      <p className="mg-dim mg-text-wrap" data-testid="mograph-text-wrap">
        {wrapNote(el, spec)}
      </p>
    </div>
  );
}
