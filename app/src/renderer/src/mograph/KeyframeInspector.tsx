/**
 * The selected keyframes: their time, their value and the ease of the move that
 * arrives at them. The ease picker offers presets (including spring, steps and
 * irregular) and the numbers behind each, with a drawing of the curve. With
 * several selected, every change is made to all of them; a value that is dragged
 * changes the others of its property by the same percentage.
 */
import { useMemo, useState, useSyncExternalStore } from "react";
import { EASE_PRESETS, easeFn, easeLabel } from "../../../shared/mograph/easing.js";
import { changeValues, moveKeyframe, propKindOf, removeKeyframes, setKeyframeEase, setKeyframeValue, snapToFrame, valueStep, type KeyframeRef } from "../../../shared/mograph/ops.js";
import { NAMED_EASES, isColor, type EaseSpec, type MographSpec } from "../../../shared/mograph/spec.js";
import type { Clock } from "./clock.js";
import { NumField as Num } from "./NumField.js";

interface Props {
  spec: MographSpec;
  clock: Clock;
  selected: KeyframeRef[];
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
  onSelect(sel: KeyframeRef[]): void;
}

const PRESET_NAMES = new Set(EASE_PRESETS.filter((p) => typeof p.ease === "string").map((p) => p.ease as string));

const MIXED = "mixed";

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

export function KeyframeInspector({ spec, clock, selected, readOnly, edit, seal, onSelect }: Props) {
  const found = selected.flatMap((ref) => {
    const track = spec.tracks[ref.track];
    const kf = track?.keyframes[ref.index];
    return kf ? [{ ref, track, kf }] : [];
  });
  // Of several, the one the playhead is on is the one shown.
  const here = useSyncExternalStore(clock.subscribe, () => found.findIndex((f) => Math.abs(f.kf.t - snapToFrame(spec, clock.get())) < 0.001));
  if (!found.length) return null;
  const { ref, track, kf } = found[Math.max(0, here)];
  const { track: ti, index: ki } = ref;
  const several = found.length > 1;
  const isColor = propKindOf(spec, track) === "color";
  const key = `inspect:${found.map((f) => `${f.ref.track}:${f.ref.index}`).join(",")}`;
  const toAll = (refs: KeyframeRef[], change: (s: MographSpec, r: KeyframeRef) => MographSpec, what: string): void => edit((s) => refs.reduce(change, s), `${key}:${what}`);
  /** No move arrives at a track's first keyframe, so it has no ease. */
  const eased = found.filter((f) => f.ref.index > 0);
  const ease = eased[0]?.kf.ease;
  const mixed = eased.some((f) => JSON.stringify(f.kf.ease) !== JSON.stringify(ease));
  const setEase = (next: EaseSpec | undefined): void => toAll(eased.map((f) => f.ref), (s, r) => setKeyframeEase(s, r.track, r.index, next), "ease");
  const patchEase = (patch: Record<string, number | string>): void => {
    if (typeof ease !== "object") return;
    setEase({ ...ease, ...patch } as EaseSpec);
  };
  /** One value makes sense for all of them when they animate the same property. */
  const sameProperty = found.every((f) => f.track.property === track.property);
  const setValue = (v: number | string): void => toAll(found.map((f) => f.ref), (s, r) => setKeyframeValue(s, r.track, r.index, v), "v");
  const dragValue = (): ((v: number) => void) => {
    const step = `${key}:drag:${Date.now()}`;
    return (v) => edit((s) => changeValues(s, selected, ref, v, spec), step);
  };
  const value = mixed ? MIXED : pickerValue(ease);
  const otherNamed = (NAMED_EASES as readonly string[]).filter((n) => !PRESET_NAMES.has(n));

  return (
    <div className="mg-inspector" data-testid="mograph-inspector">
      <div className="mg-inspector-title">
        <strong>{several ? `${found.length} keyframes selected` : `${track.target} · ${track.part ? `${track.part} › ` : ""}${track.property}`}</strong>
        <span>{several ? "Drag one to move them all. Delete removes them." : `keyframe ${ki + 1} of ${track.keyframes.length}`}</span>
      </div>
      <div className="mg-inspector-row">
        {!several && <Num label="Time (ms)" value={Math.round(kf.t)} min={0} max={spec.meta.durationMs} step={Math.round(1000 / spec.meta.fps)} disabled={readOnly} onChange={(v) => edit((s) => moveKeyframe(s, ti, ki, v), `${key}:t`)} onDone={seal} />}
        {!sameProperty ? null : isColor ? (
          <ColorField value={String(kf.value)} disabled={readOnly} onChange={setValue} onDone={seal} />
        ) : (
          <Num label="Value" value={typeof kf.value === "number" ? Math.round(kf.value * 1000) / 1000 : 0} min={-100000} max={100000} step={1} disabled={readOnly} onChange={setValue} onDone={seal} drag={{ step: valueStep(spec, track), begin: dragValue }} />
        )}
      </div>

      {eased.length === 0 ? (
        <p className="mg-hint">{several ? "These are all first keyframes, so no move arrives at them." : "This is the track's first keyframe, so no move arrives at it."} Select a later keyframe to set an ease.</p>
      ) : (
        <div className="mg-ease">
          <div className="mg-ease-controls">
            <label className="mg-field">
              <span>Ease into {several ? "these keyframes" : "this keyframe"}</span>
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
                {mixed && (
                  <option value={MIXED} disabled>
                    Mixed
                  </option>
                )}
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
            {!mixed && typeof ease === "object" && ease.type === "spring" && (
              <>
                <Num label="Stiffness" value={ease.stiffness ?? 100} min={1} max={2000} step={10} disabled={readOnly} onChange={(v) => patchEase({ stiffness: v })} onDone={seal} />
                <Num label="Damping" value={ease.damping ?? 10} min={0.1} max={500} step={1} disabled={readOnly} onChange={(v) => patchEase({ damping: v })} onDone={seal} />
                <Num label="Mass" value={ease.mass ?? 1} min={0.05} max={100} step={0.1} disabled={readOnly} onChange={(v) => patchEase({ mass: v })} onDone={seal} />
              </>
            )}
            {!mixed && typeof ease === "object" && ease.type === "steps" && <Num label="Steps" value={ease.steps} min={1} max={120} step={1} disabled={readOnly} onChange={(v) => patchEase({ steps: Math.round(v) })} onDone={seal} />}
            {!mixed && typeof ease === "object" && ease.type === "irregular" && (
              <>
                <Num label="Steps" value={ease.steps} min={1} max={120} step={1} disabled={readOnly} onChange={(v) => patchEase({ steps: Math.round(v) })} onDone={seal} />
                <Num label="Randomness" value={ease.randomness ?? 1} min={0} max={4} step={0.1} disabled={readOnly} onChange={(v) => patchEase({ randomness: v })} onDone={seal} />
                <Num label="Seed" value={ease.seed ?? 1} min={0} max={9999} step={1} disabled={readOnly} onChange={(v) => patchEase({ seed: Math.round(v) })} onDone={seal} />
              </>
            )}
            {!mixed && typeof ease === "object" && ease.type === "bezier" && (
              <>
                <Num label="x1" value={ease.x1} min={0} max={1} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ x1: v })} onDone={seal} />
                <Num label="y1" value={ease.y1} min={-3} max={4} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ y1: v })} onDone={seal} />
                <Num label="x2" value={ease.x2} min={0} max={1} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ x2: v })} onDone={seal} />
                <Num label="y2" value={ease.y2} min={-3} max={4} step={0.05} disabled={readOnly} onChange={(v) => patchEase({ y2: v })} onDone={seal} />
              </>
            )}
          </div>
          {!mixed && <CurvePreview ease={ease} />}
        </div>
      )}
      <button
        className="mg-btn mg-danger"
        disabled={readOnly}
        onClick={() => {
          onSelect([]);
          edit((s) => removeKeyframes(s, found.map((f) => f.ref)));
          seal();
        }}
      >
        {several ? `Delete ${found.length} keyframes` : "Delete keyframe"}
      </button>
    </div>
  );
}
