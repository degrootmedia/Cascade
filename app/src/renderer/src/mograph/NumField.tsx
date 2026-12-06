/**
 * A labelled number in the inspectors. What is typed is a draft until the field
 * is left: "-" is on the way to a number but is not one yet. With `drag`, the
 * label is dragged sideways to change the number.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { followPointer } from "./pointer.js";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange(v: number): void;
  onDone(): void;
  /** What a pixel is worth, and who takes the numbers of one drag (asked when it begins). */
  drag?: { step: number; begin(): (v: number) => void };
}

export function NumField({ label, value, min, max, step, disabled, onChange, onDone, drag }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const dragged = useRef(false);
  const onLabelDown = (e: ReactPointerEvent<HTMLElement>): void => {
    dragged.current = false;
    if (!drag || disabled || e.button !== 0) return;
    let take: ((v: number) => void) | null = null;
    const move = (ev: PointerEvent): void => {
      dragged.current = true;
      take ??= drag.begin();
      take(Math.max(min, Math.min(max, Number((value + Math.round(ev.clientX - e.clientX) * drag.step).toPrecision(12)))));
    };
    followPointer(e, e.currentTarget, move, (moved) => moved && onDone());
  };
  return (
    <label className="mg-field">
      {/* A drag is not a click: that would put the cursor in the field. */}
      <span className={drag && !disabled ? "mg-drag-number" : undefined} title={drag ? "Drag sideways to change it" : undefined} onPointerDown={onLabelDown} onClick={(e) => dragged.current && e.preventDefault()}>
        {label}
      </span>
      <input
        type="number"
        value={draft ?? (Number.isFinite(value) ? value : 0)}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v)));
        }}
        onBlur={() => {
          setDraft(null);
          onDone();
        }}
      />
    </label>
  );
}
