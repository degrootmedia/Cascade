/**
 * The selected 3D object: where it is, how it is turned and how large it is at
 * the playhead, and for a 3D model which of its own animations plays. A number
 * changed here lands on a keyframe when a track animates it (setPropAt), like a
 * drag in the preview does for 2D objects.
 */
import { useSyncExternalStore } from "react";
import { CLIP_SPEEDS } from "../../../shared/mograph/clip.js";
import { setAnimation } from "../../../shared/mograph/elements.js";
import { setPropAt, valueAt } from "../../../shared/mograph/ops.js";
import { ELEMENT_PROPS, type MographElement, type MographSpec } from "../../../shared/mograph/spec.js";
import type { Clock } from "./clock.js";
import { NumField } from "./NumField.js";

interface Props {
  el: MographElement;
  spec: MographSpec;
  /** The animations in the model's file. */
  animations: string[];
  clock: Clock;
  readOnly: boolean;
  edit(fn: (spec: MographSpec) => MographSpec, key?: string | null): void;
  seal(): void;
}

const FIELDS = [
  ["x", "X", 0.1],
  ["y", "Y (up)", 0.1],
  ["z", "Z (near)", 0.1],
  ["rotX", "Turn X°", 5],
  ["rotY", "Turn Y°", 5],
  ["rotZ", "Turn Z°", 5],
  ["scale", "Scale", 0.1],
] as const;

export function Object3dInspector({ el, spec, animations, clock, readOnly, edit, seal }: Props) {
  const ms = useSyncExternalStore(clock.subscribe, clock.get);
  const { id } = el;
  const choose = (list: HTMLSelectElement, patch: { animation?: string; speed?: number }): void => {
    edit((s) => setAnimation(s, id, patch));
    seal();
    list.blur(); // Space plays again instead of reopening the list
  };
  const playing = el.animation ?? animations[0];
  const speed = el.speed ?? 1;
  return (
    <div className="mg-inspector" data-testid="mograph-3d">
      <div className="mg-inspector-title">
        <strong>{el.name ?? id}</strong>
        <span>at the playhead</span>
      </div>
      <div className="mg-inspector-row mg-3d-row">
        {FIELDS.filter(([prop]) => ELEMENT_PROPS[el.type][prop]).map(([prop, label, step]) => (
          <NumField key={`${id}:${prop}`} label={label} value={Math.round(Number(valueAt(spec, id, prop, ms)) * 1000) / 1000} min={prop === "scale" ? 0 : -100000} max={100000} step={step} disabled={readOnly} onChange={(v) => edit((s) => setPropAt(s, id, prop, v, clock.get()), `3d:${id}:${prop}`)} onDone={seal} />
        ))}
        {animations.length > 0 && (
          <>
            <label className="mg-field">
              <span>Animation</span>
              <select value={playing} disabled={readOnly} data-testid="mograph-3d-animation" onChange={(e) => choose(e.target, { animation: e.target.value })}>
                {animations.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                <option value="none">None (still)</option>
              </select>
            </label>
            <label className="mg-field">
              <span>Speed</span>
              <select value={speed} disabled={readOnly} data-testid="mograph-3d-speed" onChange={(e) => choose(e.target, { speed: Number(e.target.value) })}>
                {[...new Set([...CLIP_SPEEDS, speed])]
                  .sort((a, b) => a - b)
                  .map((v) => (
                    <option key={v} value={v}>
                      {v}×
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
      </div>
    </div>
  );
}
