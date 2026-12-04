/**
 * The selected keyframe: its time, its value and the ease of the move that
 * arrives at it. The ease picker offers presets (including spring, steps and
 * irregular) and the numbers behind each, with a drawing of the curve.
 */
import { useMemo, useState } from "react";
import { EASE_PRESETS, easeFn, easeLabel } from "../../../shared/mograph/easing.js";
import { moveKeyframe, propKindOf, removeKeyframe, setKeyframeEase, setKeyframeValue } from "../../../shared/mograph/ops.js";
import { NAMED_EASES, isColor, type EaseSpec, type MographSpec } from "../../../shared/mograph/spec.js";
import type { KeyframeRef } from "./Timeline.js";

interface Props {
  spec: MographSpec;
  selected: KeyframeRef;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  onSelect(sel: KeyframeRef | null): void;
}

const PRESET_NAMES = new Set(EASE_PRESETS.filter((p) => typeof p.ease === "string").map((p) => p.ease as string));

/** Which entry of the picker an ease corresponds to. */
function pickerValue(ease: EaseSpec | undefined): string {
  if (ease === undefined) return "linear";
  if (typeof ease === "string") return ease;
  return `type:${ease.type}`;
}

function CurvePreview({ ease }: { ease: EaseSpec | undefined }) {
  const points = useMemo(() => {
    const fn = easeFn(ease);
    const out: string[] = [];
    for (let i = 0; i <= 80; i++) {
      const p = i / 80;
      // Room above and below for overshoot (back, elastic, spring).
      out.push(`${(p * 100).toFixed(2)},${(75 - fn(p) * 50).toFixed(2)}`);
    }
    return out.join(" ");
  }, [ease]);
  return (
    <svg className="mg-curve" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`Curve of the ${easeLabel(ease)} ease`}>
      <line x1="0" y1="75" x2="100" y2="75" className="mg-curve-axis" />
      <line x1="0" y1="25" x2="100" y2="25" className="mg-curve-axis" />
      <polyline points={points} className="mg-curve-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Num({ label, value, min, max, step, disabled, onChange, onDone }: { label: string; value: number; min: number; max: number; step: number; disabled: boolean; onChange(v: number): void; onDone(): void }) {
  return (
    <label className="mg-field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v)));
        }}
        onBlur={onDone}
      />
    </label>
  );
}

/**
 * A color is typed as a draft: "#", "#1", "rgb(" are on the way to a color but
 * are not one, so the video only changes once the text is a valid color.
 */
function ColorField({ value, disabled, onChange, onDone }: { value: string; disabled: boolean; onChange(v: string): void; onDone(): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="mg-field">
      <span>Color</span>
      <input
        type="text"
        value={draft ?? value}
        disabled={disabled}
        aria-invalid={draft !== null && !isColor(draft)}
        data-testid="mograph-color"
        onChange={(e) => {
          setDraft(e.target.value);
          if (isColor(e.target.value)) onChange(e.target.value.trim());
        }}
        onBlur={() => {
          setDraft(null);
          onDone();
        }}
      />
    </label>
  );
}

export function KeyframeInspector({ spec, selected, readOnly, edit, seal, onSelect }: Props) {
  const track = spec.tracks[selected.track];
  const kf = track?.keyframes[selected.index];
  if (!track || !kf) return null;
  const { track: ti, index: ki } = selected;
  const isColor = propKindOf(spec, track) === "color";
  const ease = kf.ease;
  const key = `inspect:${ti}:${ki}`;
  const setEase = (next: EaseSpec | undefined): void => edit((s) => setKeyframeEase(s, ti, ki, next), `${key}:ease`);
  const patchEase = (patch: Record<string, number | string>): void => {
    if (typeof ease !== "object") return;
    setEase({ ...ease, ...patch } as EaseSpec);
  };
  const value = pickerValue(ease);
  const otherNamed = (NAMED_EASES as readonly string[]).filter((n) => !PRESET_NAMES.has(n));

  return (
    <div className="mg-inspector" data-testid="mograph-inspector">
      <div className="mg-inspector-title">
        <strong>
          {track.target} · {track.part ? `${track.part} › ` : ""}
          {track.property}
        </strong>
        <span>
          keyframe {ki + 1} of {track.keyframes.length}
        </span>
      </div>
      <div className="mg-inspector-row">
        <Num label="Time (ms)" value={Math.round(kf.t)} min={0} max={spec.meta.durationMs} step={Math.round(1000 / spec.meta.fps)} disabled={readOnly} onChange={(v) => edit((s) => moveKeyframe(s, ti, ki, v), `${key}:t`)} onDone={seal} />
        {isColor ? (
          <ColorField value={String(kf.value)} disabled={readOnly} onChange={(v) => edit((s) => setKeyframeValue(s, ti, ki, v), `${key}:v`)} onDone={seal} />
        ) : (
          <Num label="Value" value={typeof kf.value === "number" ? Math.round(kf.value * 1000) / 1000 : 0} min={-100000} max={100000} step={1} disabled={readOnly} onChange={(v) => edit((s) => setKeyframeValue(s, ti, ki, v), `${key}:v`)} onDone={seal} />
        )}
        <button
          className="mg-btn mg-danger"
          disabled={readOnly}
          onClick={() => {
            onSelect(null);
            edit((s) => removeKeyframe(s, ti, ki));
            seal();
          }}
        >
          Delete keyframe
        </button>
      </div>

      {ki === 0 ? (
        <p className="mg-hint">This is the track's first keyframe, so no move arrives at it. Select a later keyframe to set an ease.</p>
      ) : (
        <div className="mg-ease">
          <div className="mg-ease-controls">
            <label className="mg-field">
              <span>Ease into this keyframe</span>
              <select
                value={value}
                disabled={readOnly}
                data-testid="mograph-ease"
                onChange={(e) => {
                  const v = e.target.value;
                  const preset = EASE_PRESETS.find((p) => pickerValue(p.ease) === v);
                  setEase(preset ? structuredClone(preset.ease) : (v as EaseSpec));
                  seal();
                }}
              >
                <optgroup label="Common">
                  {EASE_PRESETS.map((p) => (
                    <option key={p.label} value={pickerValue(p.ease)}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="All named curves">
                  {otherNamed.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            {typeof ease === "object" && ease.type === "spring" && (
              <>
                <Num label="Stiffness" value={ease.stiffness ?? 100} min={1} max={2000} step={10} disabled={readOnly} onChange={(v) => patchEase({ stiffness: v })} onDone={seal} />
                <Num label="Damping" value={ease.damping ?? 10} min={0.1} max={500} step={1} disabled={readOnly} onChange={(v) => patchEase({ damping: v })} onDone={seal} />
                <Num label="Mass" value={ease.mass ?? 1} min={0.05} max={100} step={0.1} disabled={readOnly} onChange={(v) => patchEase({ mass: v })} onDone={seal} />
              </>
            )}
            {typeof ease === "object" && ease.type === "steps" && <Num label="Steps" value={ease.steps} min={1} max={120} step={1} disabled={readOnly} onChange={(v) => patchEase({ steps: Math.round(v) })} onDone={seal} />}
            {typeof ease === "object" && ease.type === "irregular" && (
              <>
                <Num label="Steps" value={ease.steps} min={1} max={120} step={1} disabled={readOnly} onChange={(v) => patchEase({ steps: Math.round(v) })} onDone={seal} />
                <Num label="Randomness" value={ease.randomness ?? 1} min={0} max={4} step={0.1} disabled={readOnly} onChange={(v) => patchEase({ randomness: v })} onDone={seal} />
                <Num label="Seed" value={ease.seed ?? 1} min={0} max={9999} step={1} disabled={readOnly} onChange={(v) => patchEase({ seed: Math.round(v) })} onDone={seal} />
              </>
            )}
            {typeof ease === "object" && ease.type === "bezier" && (
              <>
                <Num label="x1" value={ease.x1} min={0} max={1} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ x1: v })} onDone={seal} />
                <Num label="y1" value={ease.y1} min={-3} max={4} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ y1: v })} onDone={seal} />
                <Num label="x2" value={ease.x2} min={0} max={1} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ x2: v })} onDone={seal} />
                <Num label="y2" value={ease.y2} min={-3} max={4} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ y2: v })} onDone={seal} />
              </>
            )}
          </div>
          <CurvePreview ease={ease} />
        </div>
      )}
    </div>
  );
}
