/**
 * Typing a text's words where it is drawn. Double-click a text in the preview:
 * a field opens exactly over it, in its font, size, color, alignment and
 * place (turned and scaled with it, inside its group), with every word
 * selected. Type, and the preview, the spec and the panel follow at once.
 * Enter keeps the words (Shift+Enter starts a new line), a click anywhere else
 * keeps them too, and Escape puts the old words back.
 *
 * The stage hides its own copy of the text meanwhile, so it is never drawn
 * twice. The field lays itself out as the stage does: a text with a width
 * wraps inside it and grows downward; one without grows sideways.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { TextBox } from "../mograph-stage/stage.js";
import type { StageClient } from "./stage-client.js";
import { wrapsAs } from "./TextInspector.js";
import { MAX_TEXT_CHARS, useTextSession } from "./useTextSession.js";

interface Props {
  client: StageClient;
  /** Screen pixels per stage pixel. */
  scale: number;
  /** Goes up each time the stage has drawn a new spec. */
  drawn: number;
  spec: MographSpec;
  id: string;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  cancelEdit(key: string, restore: (spec: MographSpec) => MographSpec): void;
  notice(text: string): void;
  onClose(): void;
}

/** How the field wraps: as the stage wraps that text (see render2d's text, and wrapsAs). */
function wrapOf(split: ReturnType<typeof wrapsAs>): CSSProperties {
  if (split === "lines") return { whiteSpace: "pre", overflowWrap: "normal", wordBreak: "normal" };
  if (split === "chars") return { whiteSpace: "pre-wrap", overflowWrap: "normal", wordBreak: "break-all" };
  if (split === "words") return { whiteSpace: "pre-wrap", overflowWrap: "normal", wordBreak: "normal" };
  return { whiteSpace: "pre-wrap", overflowWrap: "break-word", wordBreak: "normal" };
}

export function TextEditor({ client, scale, drawn, spec, id, readOnly, edit, seal, cancelEdit, notice, onClose }: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [box, setBox] = useState<TextBox | null>(null);
  const session = useTextSession({ spec, id, readOnly, edit, seal, cancelEdit, notice });
  // The words when it opened: from then on the field is the artist's.
  const [initial] = useState(() => spec.elements.find((e) => e.id === id)?.text ?? "");

  // The stage's own copy is hidden while this one is over it.
  useEffect(() => {
    void client.setEditing(id).catch(() => undefined);
    return () => void client.setEditing(null).catch(() => undefined);
  }, [client, id]);

  // Where and how the text is drawn; again after every redraw.
  useEffect(() => {
    let alive = true;
    client
      .textBox(id)
      .then((b) => alive && setBox(b))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, id, drawn]);

  // At once, so what is typed right after the double-click lands here; every word selected, to type over.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.select();
  }, []);

  const close = (): void => {
    session.finish();
    onClose();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return;
    // Enter and Escape are this field's: the other views listening on the window never see them.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (session.commit(e.currentTarget.value)) onClose();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      session.cancel();
      onClose();
    }
  };

  const { width, height } = spec.meta;
  const textEl = spec.elements.find((e) => e.id === id);
  const look: CSSProperties = box
    ? {
        transform: box.transform,
        transformOrigin: box.origin,
        width: box.width === null ? "max-content" : box.width,
        fontFamily: box.fontFamily,
        fontWeight: box.fontWeight,
        fontStyle: box.italic ? "italic" : "normal",
        textAlign: box.align,
        lineHeight: box.lineHeight,
        fontSize: box.fontSize,
        letterSpacing: box.letterSpacing,
        color: box.color,
        ...wrapOf(textEl ? wrapsAs(textEl, spec) : box.split === "none" ? null : box.split),
      }
    : { opacity: 0 };
  return (
    <>
      <div className="mg-text-edit" style={{ width, height, transform: `scale(${scale})`, ["--mg-px" as string]: `${1 / scale}px` }}>
        <div className="mg-text-space" style={{ transform: box ? `matrix(${box.space.join(",")})` : undefined }}>
          <textarea
            ref={fieldRef}
            className="mg-text-field"
            data-testid="mograph-text-editor"
            data-el={id}
            aria-label={`Words of ${id}`}
            rows={1}
            defaultValue={initial}
            maxLength={MAX_TEXT_CHARS}
            spellCheck={false}
            autoComplete="off"
            style={look}
            onInput={(e) => session.change(e.currentTarget.value)}
            onCompositionStart={(e) => session.compose(true, e.currentTarget.value)}
            onCompositionEnd={(e) => session.compose(false, e.currentTarget.value)}
            onKeyDown={onKeyDown}
            // A line the stage lets stick out of the width (a split text) must not scroll the field: its words would leave the video's.
            onScroll={(e) => {
              e.currentTarget.scrollLeft = 0;
              e.currentTarget.scrollTop = 0;
            }}
            onBlur={() => {
              // Another window took the focus: the field is still open when the artist comes back.
              if (document.hasFocus()) close();
            }}
          />
        </div>
      </div>
      {session.error && (
        <div className="mg-text-error" role="alert" data-testid="mograph-text-error">
          {session.error}
        </div>
      )}
    </>
  );
}
