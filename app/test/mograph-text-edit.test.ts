/**
 * Changing the words of a text: the pure parts. Only the words change (the
 * styling never resets), a typewriter keeps finishing the text, an editing
 * session that is cancelled leaves no undo step, and the agent can name a text
 * by its id in a patch instead of counting.
 */
import { describe, expect, it } from "vitest";
import { setText } from "../src/shared/mograph/elements.js";
import { dropEdit, pushEdit, sealEdit, startHistory, undo } from "../src/shared/mograph/history.js";
import { tryEdit } from "../src/shared/mograph/ops.js";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";

function styled(): MographSpec {
  const spec = starterSpec("Northwind");
  spec.elements[0] = { ...spec.elements[0], fontFamily: "Georgia, serif", italic: true, lineHeight: 1.1, name: "Title", folder: "Intro", colorTag: "blue", props: { ...spec.elements[0].props, letterSpacing: 2 } };
  spec.elements.push({ id: "typed", type: "text", text: "Hello world", props: { x: 100, y: 500, chars: 11 } });
  spec.tracks.push({ target: "typed", property: "chars", keyframes: [{ t: 0, value: 0 }, { t: 400, value: 5 }, { t: 1200, value: 11, ease: "linear" }, { t: 1600, value: -1 }] });
  return spec;
}

describe("setText", () => {
  it("changes the words and nothing else: font, size, color, place, name, folder and motion stay", () => {
    const before = styled();
    const after = setText(before, "title", "Launch day\nis here");
    const { text: was, ...styleBefore } = before.elements[0];
    const { text: now, ...styleAfter } = after.elements[0];
    expect([was, now]).toEqual(["Northwind", "Launch day\nis here"]);
    expect(styleAfter).toEqual(styleBefore);
    expect(after.elements.slice(1)).toEqual(before.elements.slice(1));
    expect(after.tracks).toEqual(before.tracks);
    expect(after.meta).toEqual(before.meta);
    expect(validateSpec(after).ok).toBe(true);
    expect(before.elements[0].text).toBe("Northwind"); // the input is left alone
  });

  it("returns the same spec when nothing changes, and leaves anything but a text alone", () => {
    const spec = styled();
    expect(setText(spec, "title", "Northwind")).toBe(spec);
    expect(setText(spec, "rule", "words")).toBe(spec);
    expect(setText(spec, "nope", "words")).toBe(spec);
  });

  it("a typewriter that showed the whole text shows the whole new text; part-way values and -1 stay", () => {
    const longer = setText(styled(), "typed", "Hello brave new world");
    const track = longer.tracks.find((t) => t.target === "typed")!;
    expect(track.keyframes.map((k) => k.value)).toEqual([0, 5, 21, -1]);
    expect(track.keyframes[2].ease).toBe("linear");
    expect(longer.elements.find((e) => e.id === "typed")!.props!.chars).toBe(21);
    const shorter = setText(styled(), "typed", "Hi");
    // (5 was part-way and stays; on the shorter text the renderer shows all of it from there.)
    expect(shorter.tracks.find((t) => t.target === "typed")!.keyframes.map((k) => k.value)).toEqual([0, 5, 2, -1]);
    expect(validateSpec(longer).ok && validateSpec(shorter).ok).toBe(true);
  });

  it("measured against `base` (the spec before typing began), every keystroke on the way leaves a part-way value alone", () => {
    const start = styled();
    let spec = start;
    for (const typed of ["H", "Ho", "Hol", "Hello brave new world"]) spec = setText(spec, "typed", typed, start);
    expect(spec.tracks.find((t) => t.target === "typed")!.keyframes.map((k) => k.value)).toEqual([0, 5, 21, -1]);
    // Without it, the short words on the way pull the part-way 5 down for good.
    let drifted = start;
    for (const typed of ["H", "Ho", "Hol", "Hello brave new world"]) drifted = setText(drifted, "typed", typed);
    expect(drifted.tracks.find((t) => t.target === "typed")!.keyframes.map((k) => k.value)).not.toEqual([0, 5, 21, -1]);
  });

  it("refused by the editor when the words would make the video invalid (empty, or a stagger that no longer fits)", () => {
    expect(tryEdit(styled(), (s) => setText(s, "title", "")).error).toMatch(/text must be a string of 1 to 4000 characters/);
    const staggered = starterSpec("Fit");
    staggered.elements[0] = { ...staggered.elements[0], text: "One two", split: "words" };
    staggered.tracks = [{ target: "title", property: "opacity", stagger: 1000, keyframes: [{ t: 0, value: 0 }, { t: 500, value: 1 }] }];
    expect(validateSpec(staggered).ok).toBe(true);
    expect(tryEdit(staggered, (s) => setText(s, "title", "One two three four")).error).toMatch(/past the end of the video/);
  });
});

describe("dropEdit: an editing session cancelled with Escape", () => {
  const a = { n: 1 };
  const b = { n: 2 };
  const c = { n: 3 };
  it("takes back the open step as if it had never been made", () => {
    const typed = pushEdit(pushEdit(pushEdit(startHistory(a), b), c, "text:title:1"), { n: 4 }, "text:title:1");
    const dropped = dropEdit(typed, "text:title:1");
    expect(dropped.present).toBe(b);
    expect(dropped.past).toEqual([a]);
    expect(dropped.openKey).toBeNull();
    expect(undo(dropped).present).toBe(a); // the edit before the session is still one undo away
  });

  it("gives back what could be redone before the session began", () => {
    const undone = undo(pushEdit(startHistory(a), b));
    expect(undone.future).toEqual([b]);
    const typed = pushEdit(pushEdit(undone, c, "text:title:1"), { n: 4 }, "text:title:1");
    expect(typed.future).toEqual([]);
    const dropped = dropEdit(typed, "text:title:1");
    expect(dropped.present).toBe(a);
    expect(dropped.future).toEqual([b]);
    // Once the session is kept, what it cleared stays cleared.
    expect(dropEdit(sealEdit(typed), "text:title:1").future).toEqual([]);
    expect(sealEdit(typed)).not.toHaveProperty("openFuture");
  });

  it("does nothing when that session opened no step: no keystroke, another key, or already sealed", () => {
    const moved = pushEdit(startHistory(a), b, "gizmo:rule:move:1");
    expect(dropEdit(moved, "text:title:1")).toBe(moved);
    const sealed = sealEdit(pushEdit(startHistory(a), b, "text:title:1"));
    expect(dropEdit(sealed, "text:title:1")).toBe(sealed);
    expect(dropEdit(startHistory(a), "text:title:1").present).toBe(a);
  });
});

describe("patch paths by id", () => {
  it("names an element by its id, so the agent does not have to count", () => {
    const spec = styled();
    const r = applyPatch(spec, [{ op: "replace", path: "/elements/typed/text", value: "Bye" }]);
    expect(r.ok).toBe(true);
    const doc = (r as { doc: MographSpec }).doc;
    expect(doc.elements.find((e) => e.id === "typed")!.text).toBe("Bye");
    expect(doc.elements.filter((e) => e.id !== "typed")).toEqual(spec.elements.filter((e) => e.id !== "typed"));
    expect(applyPatch(spec, [{ op: "replace", path: "/elements/2/text", value: "Bye" }])).toEqual(r); // the same as by place
    const gone = applyPatch(spec, [{ op: "remove", path: "/elements/rule" }]);
    expect(gone.ok && (gone.doc as MographSpec).elements.map((e) => e.id)).toEqual(["title", "typed"]);
  });

  it("says plainly when there is no such id, and adds only at an index or the end", () => {
    expect(applyPatch(styled(), [{ op: "replace", path: "/elements/headline/text", value: "x" }])).toMatchObject({ ok: false, error: expect.stringMatching(/no item there has the id "headline"/) });
    expect(applyPatch(styled(), [{ op: "remove", path: "/elements/headline" }])).toMatchObject({ ok: false, error: expect.stringMatching(/no item in that list has the id "headline"/) });
    expect(applyPatch(styled(), [{ op: "add", path: "/elements/title", value: { id: "x", type: "text", text: "x" } }])).toMatchObject({ ok: false, error: expect.stringMatching(/not at an id/) });
  });
});
