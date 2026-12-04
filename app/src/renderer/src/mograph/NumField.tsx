/**
 * A labelled number in the inspectors. What is typed is a draft until the field
 * is left: "-" is on the way to a number but is not one yet.
 */
import { useState } from "react";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange(v: number): void;
  onDone(): void;
}

export function NumField({ label, value, min, max, step, disabled, onChange, onDone }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="mg-field">
      <span>{label}</span>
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
