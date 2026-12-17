/**
 * The Magic Sequence Prompt's length popup: asked when Magic is chosen for a
 * sequence with no Magic prompt yet, and again (prefilled) by Regenerate.
 * Seconds or minutes:seconds (`parseSequenceLength`); Cancel changes nothing.
 * When the sequence's selected video model publishes a shorter maximum, it
 * says so before anything is written (the length is never shortened).
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatSequenceLength, parseSequenceLength } from "../../../../shared/sequence-magic.js";

export function SequenceLengthDialog({ title, initialSec, modelLimit, confirmLabel, onConfirm, onCancel }: {
  title: string;
  /** Prefill (the current Magic length, else the timeline total). */
  initialSec?: number;
  /** The selected video model's longest clip, when it publishes one. */
  modelLimit?: { model: string; maxSec: number } | null;
  confirmLabel: string;
  onConfirm: (sec: number) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialSec && initialSec > 0 ? formatSequenceLength(initialSec) : "");
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);
  const parsed = parseSequenceLength(value);
  const over = parsed.ok && modelLimit && parsed.sec > modelLimit.maxSec ? modelLimit : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (parsed.ok) onConfirm(parsed.sec);
  };
  return createPortal(
    <div
      className="modal-backdrop confirm-layer"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <form
        className="modal prod-seq-length-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={submit}
        // Escape cancels this popup only, never the canvas under it.
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}
      >
        <h3>{title}</h3>
        <p>How long is the sequence? The prompt's scenes are timed from 0:00 to this length.</p>
        <label className="name-prompt-label" htmlFor="seq-length-input">Length (seconds, or minutes:seconds)</label>
        <input
          id="seq-length-input"
          ref={inputRef}
          className="name-prompt-input"
          type="text"
          inputMode="numeric"
          placeholder="e.g. 45 or 1:30"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={touched && !parsed.ok}
          aria-describedby="seq-length-read"
        />
        <p id="seq-length-read" className={"prod-seq-length-read" + (!parsed.ok && (touched || value.trim()) ? " name-prompt-error" : "")} role={!parsed.ok && touched ? "alert" : undefined}>
          {parsed.ok
            ? `${formatSequenceLength(parsed.sec)} (${parsed.sec} second${parsed.sec === 1 ? "" : "s"})`
            : value.trim() || touched ? parsed.error : "1 second to 10:00."}
        </p>
        {over && (
          <p className="prod-seq-length-warn" role="note">
            {over.model} makes clips up to {over.maxSec} s. The prompt will still be timed for {formatSequenceLength(parsed.ok ? parsed.sec : 0)}; pick a model that makes longer clips on the Sequence node before generating the video, or choose a shorter length.
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={!parsed.ok}>{confirmLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
