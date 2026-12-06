/**
 * The selected object's parent: what it moves, turns and scales with. "None" puts it back at the top level. An
 * object that is inside this one cannot be its parent: it is listed, but cannot be chosen, and says why. A 3D object
 * can only be inside a 3D shape or model (and is only parented here: 3D rows are not dragged in the timeline).
 * The object stays where it is on screen at the playhead (MographWorkspace `reparent`).
 */
import { ancestorsOf, parentProblem } from "../../../shared/mograph/parenting.js";
import { is3dElement, type MographSpec } from "../../../shared/mograph/spec.js";
import type { Reparent } from "./reparent.js";

interface Props {
  spec: MographSpec;
  id: string;
  readOnly: boolean;
  onReparent(change: Reparent): void;
}

export function ParentPicker({ spec, id, readOnly, onReparent }: Props) {
  const el = spec.elements.find((e) => e.id === id);
  // A particle layer has no parent: it fills a region of the frame.
  if (!el || el.type === "particles") return null;
  const name = (e: { id: string; name?: string }): string => e.name ?? e.id;
  // Front first, as in the timeline. Only what could hold it in its own world (2D or 3D).
  const choices = [...spec.elements].reverse().filter((e) => e.id !== id && (is3dElement(el) ? e.type === "mesh" || e.type === "model" : !is3dElement(e) && e.type !== "particles"));
  const inside = (other: string): boolean => ancestorsOf(spec, other).some((a) => a.id === id);
  return (
    <div className="mg-parent" data-testid="mograph-parent">
      <label className="mg-field mg-inline" title={`What ${name(el)} moves, turns and scales with. It stays where it is on screen when this changes.`}>
        <span>Parent</span>
        <select
          value={el.parent ?? ""}
          disabled={readOnly}
          aria-label={`Parent of ${name(el)}`}
          data-testid="mograph-parent-select"
          onChange={(e) => {
            const parent = e.target.value || null;
            e.currentTarget.blur(); // Space plays again instead of reopening the list
            onReparent({ id, parent });
          }}
        >
          <option value="">None</option>
          {choices.map((c) => {
            const why = inside(c.id) ? parentProblem(spec, id, c.id) : null;
            return (
              <option key={c.id} value={c.id} disabled={!!why} title={why ?? undefined}>
                {name(c)}
                {why ? ` (inside ${name(el)})` : ""}
              </option>
            );
          })}
        </select>
      </label>
    </div>
  );
}
