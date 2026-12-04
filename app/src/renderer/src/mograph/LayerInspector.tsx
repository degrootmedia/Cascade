/**
 * The selected Lottie animation or particle layer: the settings that are not
 * animated (speed, repeat, color; preset, amount, direction, seed). When it is
 * shown is set on its timeline bar; where it is, by dragging it in the preview.
 */
import { CLIP_SPEEDS, clipTiming } from "../../../shared/mograph/clip.js";
import { setLayerFields } from "../../../shared/mograph/elements.js";
import { LOTTIE_PREFIX, PARTICLE_PRESETS } from "../../../shared/mograph/library.js";
import { PARTICLE_DIRECTIONS, PARTICLE_LIMITS } from "../../../shared/mograph/particles.js";
import type { MographElement, MographSpec } from "../../../shared/mograph/spec.js";
import { NumField } from "./NumField.js";

interface Props {
  el: MographElement;
  durationMs: number;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
}

const seconds = (ms: number): string => (ms / 1000).toFixed(2);
/** A color input needs #rrggbb; anything else a spec may hold starts the picker on white. */
const hex6 = (color: string | undefined): string => (color && /^#[0-9a-f]{6}$/i.test(color) ? color : "#ffffff");

export function LayerInspector({ el, durationMs, readOnly, edit, seal }: Props) {
  const { id } = el;
  type Patch = Parameters<typeof setLayerFields>[2];
  /** A choice from a list: one undo step, and Space plays again instead of reopening the list. */
  const choose = (list: { blur(): void }, patch: Patch): void => {
    edit((s) => setLayerFields(s, id, patch));
    seal();
    list.blur();
  };
  const speeds = (
    <label className="mg-field mg-inline">
      <span>Speed</span>
      <select value={el.speed ?? 1} disabled={readOnly} data-testid="mograph-layer-speed" onChange={(e) => choose(e.currentTarget, { speed: Number(e.target.value) })}>
        {[...new Set([...CLIP_SPEEDS, el.speed ?? 1])]
          .sort((a, b) => a - b)
          .map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
      </select>
    </label>
  );

  if (el.type === "lottie") {
    const { start, length } = clipTiming(el, durationMs);
    return (
      <div className="mg-inspector" data-testid="mograph-lottie">
        <div className="mg-inspector-title">
          <strong>{el.name ?? id}</strong>
          <span>
            {el.src?.startsWith(LOTTIE_PREFIX) ? "Built-in animation" : "Lottie animation"} · {seconds(start)} to {seconds(Math.min(durationMs, start + length))} s
          </span>
        </div>
        <div className="mg-inspector-row">
          {speeds}
          <label className="mg-check-inline" title="Start again when the animation ends. Off: it holds its last frame.">
            <input type="checkbox" checked={el.loop === true} disabled={readOnly} data-testid="mograph-lottie-loop" onChange={(e) => choose(e.currentTarget, { loop: e.target.checked ? true : undefined })} /> Repeat
          </label>
          <label className="mg-field mg-inline" title="One color for every line and fill of the animation">
            <span>Color</span>
            <input type="color" value={hex6(el.tint)} disabled={readOnly} data-testid="mograph-lottie-tint" onChange={(e) => edit((s) => setLayerFields(s, id, { tint: e.target.value }), `layer:${id}:tint`)} onBlur={seal} />
          </label>
          {el.tint && (
            <button className="mg-btn" disabled={readOnly} onClick={(e) => choose(e.currentTarget, { tint: undefined })} title="Show the animation in its own colors">
              Own colors
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mg-inspector" data-testid="mograph-particles">
      <div className="mg-inspector-title">
        <strong>{el.name ?? id}</strong>
        <span>Particle layer · covers {el.props?.width && el.props?.height ? "its own region" : "the whole frame"}</span>
      </div>
      <div className="mg-inspector-row">
        <label className="mg-field mg-inline">
          <span>Preset</span>
          <select value={el.preset ?? ""} disabled={readOnly} data-testid="mograph-particles-preset" onChange={(e) => choose(e.currentTarget, { preset: e.target.value })}>
            {PARTICLE_PRESETS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <NumField
          label="Amount"
          value={el.density ?? 1}
          min={PARTICLE_LIMITS.minDensity}
          max={PARTICLE_LIMITS.maxDensity}
          step={0.1}
          disabled={readOnly}
          onChange={(v) => edit((s) => setLayerFields(s, id, { density: v }), `layer:${id}:density`)}
          onDone={seal}
        />
        {speeds}
        <label className="mg-field mg-inline">
          <span>Heading</span>
          <select value={el.direction ?? ""} disabled={readOnly} data-testid="mograph-particles-direction" onChange={(e) => choose(e.currentTarget, { direction: e.target.value || undefined })}>
            <option value="">as the preset</option>
            {Object.keys(PARTICLE_DIRECTIONS).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <NumField
          label="Seed"
          value={el.seed ?? 1}
          min={0}
          max={PARTICLE_LIMITS.maxSeed}
          step={1}
          disabled={readOnly}
          onChange={(v) => edit((s) => setLayerFields(s, id, { seed: Math.round(v) }), `layer:${id}:seed`)}
          onDone={seal}
        />
      </div>
      <p className="mg-dim">The same seed always gives the same particles, so every export of this video matches. Change it for a different scatter.</p>
    </div>
  );
}
