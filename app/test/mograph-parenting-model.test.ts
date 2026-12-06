/**
 * Parenting, the model: the stacking of the children that stay when parents are removed together with some of their
 * children, and what the validator says about a parent whose own entry is wrong.
 */
import { describe, expect, it } from "vitest";
import { removeElements, setParent } from "../src/shared/mograph/elements.js";
import { timelineRows } from "../src/shared/mograph/rows.js";
import { starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";

const valid = (spec: unknown): MographSpec => {
  const r = validateSpec(spec);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const ids = (spec: MographSpec): string[] => spec.elements.map((e) => e.id);
/** The timeline's rows, front first: the stacking order, with what is inside an object under it. */
const rows = (spec: MographSpec): string[] => timelineRows(spec, new Set()).flatMap((r) => (r.kind === "object" ? [r.el.id] : []));

/** Squares, each `id<parent>` inside its parent, in this order in the spec. */
function squares(...list: string[]): MographSpec {
  const spec = starterSpec("Squares");
  spec.elements = list.map((s): MographElement => {
    const [id, parent] = s.split("<");
    return { id, type: "shape", shape: "rect", ...(parent ? { parent } : {}), props: { x: 10, y: 10, width: 50, height: 50 } };
  });
  spec.tracks = [];
  return valid(spec);
}

describe("removing parents together with some of their children", () => {
  it("keeps a child put into a parent in front of that parent's other children's children", () => {
    const s = valid(setParent(squares("p", "q<p", "b<q", "k<b", "x"), "x", "q").spec);
    expect(ids(s)).toEqual(["p", "q", "b", "x", "k"]);
    expect(rows(s)).toEqual(["p", "q", "x", "b", "k"]);
    const out = valid(removeElements(s, ["q", "b"]));
    expect(rows(out)).toEqual(["p", "x", "k"]);
  });

  it("keeps a parent's child in front of a grandchild that was behind it", () => {
    const s = squares("p", "q<p", "a<p", "b<q");
    expect(rows(s)).toEqual(["p", "a", "q", "b"]);
    expect(rows(valid(removeElements(s, ["p", "q"])))).toEqual(["a", "b"]);
  });

  it("keeps every object that stays in the stacking order it had, whatever is removed", () => {
    const shapes = [
      valid(setParent(squares("p", "q<p", "b<q", "k<b", "x"), "x", "q").spec),
      squares("p", "q<p", "a<p", "b<q", "c<a", "d<b", "e"),
      squares("r", "s<r", "t<s", "u<r", "v<t", "w<u", "y<s"),
    ];
    for (const s of shapes) {
      const all = ids(s);
      // Every set of objects but all of them.
      for (let mask = 1; mask < (1 << all.length) - 1; mask++) {
        const gone = all.filter((_, i) => mask & (1 << i));
        const out = valid(removeElements(s, gone));
        expect({ gone, rows: rows(out) }).toEqual({ gone, rows: rows(s).filter((id) => !gone.includes(id)) });
      }
    }
  });

  it("removing one parent puts its children where it was, as before", () => {
    const s = valid(setParent(squares("p", "q<p", "b<q", "k<b", "x"), "x", "q").spec);
    const out = valid(removeElements(s, ["q"]));
    expect(ids(out)).toEqual(["p", "b", "k", "x"]);
    expect(out.elements.map((e) => e.parent)).toEqual([undefined, "p", "b", "p"]);
  });
});

describe("the validator and a parent whose own entry is wrong", () => {
  const withParent = (parent: Record<string, unknown>): unknown => ({
    ...squares("a"),
    elements: [parent, { id: "c", type: "shape", shape: "rect", parent: String(parent.id), props: { x: 0, y: 0, width: 10, height: 10 } }],
  });
  const errorsOf = (spec: unknown): string[] => {
    const r = validateSpec(spec);
    return r.ok ? [] : r.errors;
  };

  it("says only what is wrong with the parent when its type is not an element type", () => {
    const errors = errorsOf(withParent({ id: "grp", type: "grup" }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^elements\[0\]\.type "grup" is not an element type/);
  });

  it("says only what is wrong with the parent when its id is not a usable id", () => {
    expect(errorsOf(withParent({ id: "1grp", type: "group" }))).toEqual(["elements[0].id must start with a letter and use only letters, digits, _ and -."]);
  });

  it("still asks to move the children first when the parent is nowhere in the spec", () => {
    const spec = squares("a");
    const errors = errorsOf({ ...spec, elements: [...spec.elements, { id: "c", type: "shape", shape: "rect", parent: "ghost" }] });
    expect(errors).toEqual(['"ghost" is not an element id, but "c" has it as parent. To remove a parent, first move its children to its own parent (or remove their "parent" for the top level), with x, y in that frame; or remove them too.']);
  });
});
