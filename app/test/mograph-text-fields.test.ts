// @vitest-environment jsdom
/**
 * Typing a text's words, the way a person does: in the properties panel's
 * Words field, in the field laid over the preview, and the double-click that
 * opens that one. The project is a real undo history run through the same
 * pure steps the editor's hook uses (tryEdit, pushEdit, sealEdit, cancelEdit),
 * so "one editing is one undo step" and "Escape leaves no step" are checked
 * for real. Where the field lands on screen needs layout: that is checked in
 * the app (scripts/mograph-verify-text.mjs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setText } from "../src/shared/mograph/elements.js";
import { cancelEdit, pushEdit, sealEdit, startHistory, undo, type History } from "../src/shared/mograph/history.js";
import { tryEdit } from "../src/shared/mograph/ops.js";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import type { TextBox } from "../src/renderer/src/mograph-stage/stage.js";
import { createClock } from "../src/renderer/src/mograph/clock.js";
import { Gizmo } from "../src/renderer/src/mograph/Gizmo.js";
import type { StageClient } from "../src/renderer/src/mograph/stage-client.js";
import { TextEditor } from "../src/renderer/src/mograph/TextEditor.js";
import { TextInspector, wrapNote } from "../src/renderer/src/mograph/TextInspector.js";

let root: Root;
let host: HTMLDivElement;
let project: History<MographSpec>;
let setProject: (fn: (h: History<MographSpec>) => History<MographSpec>) => void;
const notices: string[] = [];

/** The editor's project hook, cut down to its undo history: the same pure steps. */
function useProject() {
  const [h, setH] = useState(() => startHistory(styled()));
  project = h;
  setProject = setH;
  return {
    spec: h.present,
    edit: (fn: (s: MographSpec) => MographSpec, key: string | null = null) =>
      setH((x) => {
        const r = tryEdit(x.present, fn);
        return r.error ? x : pushEdit(x, r.spec, key);
      }),
    seal: () => setH(sealEdit),
    cancelEdit: (key: string, restore: (s: MographSpec) => MographSpec) => setH((x) => cancelEdit(x, key, (s) => tryEdit(s, restore).spec)),
    notice: (text: string) => void notices.push(text),
  };
}

function styled(): MographSpec {
  const spec = starterSpec("Northwind");
  spec.elements[0] = { ...spec.elements[0], fontFamily: "Georgia, serif", italic: true, props: { ...spec.elements[0].props, letterSpacing: 2 } };
  return spec;
}
const title = () => project.present.elements.find((e) => e.id === "title")!;
const style = (el: ReturnType<typeof title>) => {
  const { text: _t, ...rest } = el;
  return rest;
};

const setValue = (field: HTMLTextAreaElement, value: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** A key, as pressed; returns whether its default (a new line, for Enter) still happens. */
const press = (field: HTMLElement, key: string, init: KeyboardEventInit = {}): boolean => {
  let kept = true;
  act(() => {
    kept = field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
  return kept;
};
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  notices.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the Words field in the properties panel", () => {
  function Panel({ readOnly = false }: { readOnly?: boolean }) {
    const p = useProject();
    const el = p.spec.elements.find((e) => e.id === "title")!;
    return createElement(TextInspector, { el, spec: p.spec, readOnly, edit: p.edit, seal: p.seal, cancelEdit: p.cancelEdit, notice: p.notice });
  }
  const field = (): HTMLTextAreaElement => host.querySelector('[data-testid="mograph-text-words"]')!;
  const error = (): string | null => host.querySelector('[data-testid="mograph-text-words-error"]')?.textContent ?? null;
  const open = (): void => {
    act(() => root.render(createElement(Panel)));
    act(() => field().focus());
  };

  it("shows the words; typing changes the video at once and only the words; Enter keeps them as one undo step", () => {
    open();
    expect(field().value).toBe("Northwind");
    const before = style(title());
    setValue(field(), "Launch");
    expect(title().text).toBe("Launch");
    setValue(field(), "Launch day");
    expect(title().text).toBe("Launch day");
    expect(style(title())).toEqual(before);
    expect(press(field(), "Enter")).toBe(false);
    expect(document.activeElement).not.toBe(field());
    expect(project.past).toHaveLength(1);
    expect(project.openKey).toBeNull();
    act(() => setProject(undo));
    expect(title().text).toBe("Northwind");
    expect(field().value).toBe("Northwind"); // the field follows the video
  });

  it("Escape puts the old words back and leaves nothing to undo", () => {
    open();
    setValue(field(), "Nope");
    expect(title().text).toBe("Nope");
    press(field(), "Escape");
    expect(title().text).toBe("Northwind");
    expect(project.past).toHaveLength(0);
    expect(field().value).toBe("Northwind");
    expect(document.activeElement).not.toBe(field());
  });

  it("Shift+Enter is a new line; a line break at the very end is not kept", () => {
    open();
    expect(press(field(), "Enter", { shiftKey: true })).toBe(true);
    setValue(field(), "One\nTwo\n");
    expect(title().text).toBe("One\nTwo");
    press(field(), "Enter");
    expect(field().value).toBe("One\nTwo");
  });

  it("typing back to the old words leaves nothing to undo", () => {
    open();
    setValue(field(), "Northwinds");
    setValue(field(), "Northwind");
    press(field(), "Enter");
    expect(project.past).toHaveLength(0);
  });

  it("words the video cannot take are not applied: the field says why and stays open; leaving it keeps the last words that worked, as one undo step", () => {
    open();
    setValue(field(), "Draft");
    setValue(field(), "");
    expect(title().text).toBe("Draft"); // the last words that worked
    expect(error()).toMatch(/at least one letter/);
    expect(press(field(), "Enter")).toBe(false);
    expect(document.activeElement).toBe(field());
    act(() => field().blur());
    expect(title().text).toBe("Draft");
    expect(project.past).toHaveLength(1);
    expect(project.openKey).toBeNull();
    expect(field().value).toBe("Draft");
    expect(notices.join()).toMatch(/"title" keeps "Draft": A text needs at least one letter/);
    expect(error()).toBeNull();
  });

  it("leaving refused words, then Undo (which closes the field first), takes back only this editing, not the edit before it", () => {
    open();
    act(() => setProject((h) => sealEdit(pushEdit(h, { ...h.present, meta: { ...h.present.meta, title: "Earlier edit" } }, "other"))));
    setValue(field(), "Draft");
    setValue(field(), "   ");
    act(() => field().blur());
    act(() => setProject(undo));
    expect(title().text).toBe("Northwind");
    expect(project.present.meta.title).toBe("Earlier edit");
  });

  it("Escape keeps what could be redone (typing that was taken back leaves no trace at all)", () => {
    open();
    act(() => setProject((h) => sealEdit(pushEdit(h, { ...h.present, meta: { ...h.present.meta, title: "Later" } }, "other"))));
    act(() => setProject(undo));
    expect(project.future).toHaveLength(1);
    setValue(field(), "Nope");
    expect(project.future).toHaveLength(0);
    press(field(), "Escape");
    expect(project.future).toHaveLength(1);
    expect(title().text).toBe("Northwind");
  });

  it("Enter and Escape stop at the field: other views listening on the window do not see them", () => {
    const heard: string[] = [];
    const listen = (e: KeyboardEvent): void => void heard.push(e.key);
    window.addEventListener("keydown", listen);
    try {
      open();
      setValue(field(), "Launch");
      press(field(), "Enter");
      act(() => field().focus());
      setValue(field(), "Nope");
      press(field(), "Escape");
      press(field(), "a");
      expect(heard).toEqual(["a"]);
    } finally {
      window.removeEventListener("keydown", listen);
    }
  });

  it("typing over a typewriter measures every keystroke against the words it began with: a part-way keyframe stays part-way", () => {
    open();
    act(() => setProject((h) => startHistory({ ...h.present, tracks: [...h.present.tracks, { target: "title", property: "chars", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 4 }, { t: 1000, value: 9 }] }] })));
    const charsOf = () => project.present.tracks.find((t) => t.target === "title" && t.property === "chars")!.keyframes.map((k) => k.value);
    for (const typed of ["L", "La", "Lau", "Launch day"]) setValue(field(), typed);
    expect(charsOf()).toEqual([0, 4, 10]);
    press(field(), "Enter");
    expect(charsOf()).toEqual([0, 4, 10]);
  });

  it("an IME: nothing is applied while it composes, and its Enter is its own", () => {
    open();
    act(() => field().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    setValue(field(), "にほ");
    expect(title().text).toBe("Northwind");
    press(field(), "Enter", { isComposing: true });
    expect(document.activeElement).toBe(field());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "日本");
      field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    expect(title().text).toBe("日本");
  });

  it("follows the video while it is not being typed in, and never pulls the words from under the artist", () => {
    act(() => root.render(createElement(Panel)));
    act(() => setProject((h) => pushEdit(h, setText(h.present, "title", "From the assistant"))));
    expect(field().value).toBe("From the assistant");
    act(() => field().focus());
    // A new line just started at the end: the video leaves it out until there is something on it, the field keeps it.
    setValue(field(), "First line\n");
    expect(title().text).toBe("First line");
    expect(field().value).toBe("First line\n");
    setValue(field(), "First line\nSecond");
    expect(title().text).toBe("First line\nSecond");
  });

  it("when the assistant starts, what was typed is kept and the field is closed to typing", () => {
    open();
    setValue(field(), "Kept");
    act(() => root.render(createElement(Panel, { readOnly: true })));
    expect(title().text).toBe("Kept");
    expect(project.openKey).toBeNull();
    expect(field().disabled).toBe(true);
  });

  it("another window taking the focus does not end the typing", () => {
    open();
    setValue(field(), "Still typing");
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => field().blur());
    expect(project.openKey).toMatch(/^text:title:/);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => field().focus());
    setValue(field(), "Still typing, done");
    press(field(), "Enter");
    expect(project.past).toHaveLength(1);
    expect(title().text).toBe("Still typing, done");
  });

  it("says how the text wraps", () => {
    const spec = styled();
    const el = spec.elements[0];
    expect(wrapNote(el, spec)).toMatch(/^Wraps inside its width and grows downward; a word longer than the width breaks/);
    const { width: _w, ...unsized } = el.props ?? {};
    expect(wrapNote({ ...el, props: unsized }, spec)).toMatch(/^As wide as its longest line/);
    expect(wrapNote({ ...el, split: "words" }, spec)).toMatch(/between words and grows downward; a word longer than the width sticks out/);
    expect(wrapNote({ ...el, split: "chars" }, spec)).toMatch(/between any two letters/);
    expect(wrapNote({ ...el, split: "lines" }, spec)).toMatch(/never wraps/);
    // A text split by a GSAP tween (no `split` of its own) wraps as words do: SplitText boxes each word.
    const tweened = { ...spec, gsap: { tweens: [{ target: el.id, split: "chars" as const, from: { opacity: 0 }, duration: 0.5 }] } };
    expect(wrapNote(el, tweened)).toMatch(/a word longer than the width sticks out/);
  });
});

describe("the field over the preview", () => {
  const box: TextBox = {
    space: [1, 0, 0, 1, 0, 0],
    transform: "translate(0px, 310px) rotate(0deg) scale(1, 1)",
    origin: "center",
    width: 1280,
    fontFamily: "Georgia, serif",
    fontWeight: 700,
    italic: true,
    align: "center",
    lineHeight: 1.2,
    fontSize: 64,
    letterSpacing: 2,
    color: "#f0f6fc",
    split: "none",
  };
  let client: StageClient;
  let closed: number;
  function Over() {
    const p = useProject();
    const [open, setOpen] = useState(true);
    return open
      ? createElement(TextEditor, {
          client,
          scale: 0.5,
          drawn: 1,
          spec: p.spec,
          id: "title",
          readOnly: false,
          edit: p.edit,
          seal: p.seal,
          cancelEdit: p.cancelEdit,
          notice: p.notice,
          onClose: () => {
            closed++;
            setOpen(false);
          },
        })
      : null;
  }
  const field = (): HTMLTextAreaElement | null => host.querySelector('[data-testid="mograph-text-editor"]');
  beforeEach(() => {
    closed = 0;
    client = { setEditing: vi.fn(async () => undefined), textBox: vi.fn(async () => box) } as unknown as StageClient;
  });
  const open = async (): Promise<HTMLTextAreaElement> => {
    act(() => root.render(createElement(Over)));
    await flush();
    return field()!;
  };

  it("opens over the text: the stage's copy hidden, the focus in it, every word selected, in the text's own look", async () => {
    const f = await open();
    expect(client.setEditing).toHaveBeenLastCalledWith("title");
    expect(document.activeElement).toBe(f);
    expect([f.selectionStart, f.selectionEnd]).toEqual([0, "Northwind".length]);
    expect(f.style.transform).toBe(box.transform);
    expect(f.style.transformOrigin).toBe("center");
    expect(f.style.width).toBe("1280px");
    expect(f.style.fontSize).toBe("64px");
    expect(f.style.fontStyle).toBe("italic");
    expect(f.style.textAlign).toBe("center");
    expect(f.style.letterSpacing).toBe("2px");
    expect(f.style.overflowWrap).toBe("break-word");
    expect((f.parentElement as HTMLElement).style.transform).toBe("matrix(1,0,0,1,0,0)");
    expect((f.parentElement!.parentElement as HTMLElement).style.transform).toBe("scale(0.5)");
  });

  it("Enter keeps the words as one step and closes; the stage shows its copy again", async () => {
    const f = await open();
    setValue(f, "Launch");
    setValue(f, "Launch day");
    expect(title().text).toBe("Launch day");
    press(f, "Enter");
    expect(closed).toBe(1);
    expect(field()).toBeNull();
    expect(project.past).toHaveLength(1);
    expect(project.openKey).toBeNull();
    expect(client.setEditing).toHaveBeenLastCalledWith(null);
  });

  it("Escape closes it and the old words are back, with nothing to undo", async () => {
    const f = await open();
    setValue(f, "Nope");
    press(f, "Escape");
    expect(closed).toBe(1);
    expect(title().text).toBe("Northwind");
    expect(project.past).toHaveLength(0);
  });

  it("a click anywhere else keeps the words", async () => {
    const f = await open();
    setValue(f, "Clicked away");
    act(() => f.blur());
    expect(closed).toBe(1);
    expect(title().text).toBe("Clicked away");
    expect(project.openKey).toBeNull();
  });

  it("Enter on words the video cannot take keeps it open and says why", async () => {
    const f = await open();
    setValue(f, "   ");
    press(f, "Enter");
    expect(closed).toBe(0);
    expect(host.querySelector('[data-testid="mograph-text-error"]')?.textContent).toMatch(/at least one letter/);
    press(f, "Escape");
    expect(title().text).toBe("Northwind");
  });

  it("a text without a width: the field is as wide as its longest line; a split text wraps as its units do", async () => {
    client.textBox = vi.fn(async () => ({ ...box, width: null, split: "words" as const }));
    const f = await open();
    expect(f.style.width).toBe("max-content");
    const splitInto = async (split: "words" | "chars" | undefined, gsap?: MographSpec["gsap"]) => {
      act(() => setProject((h) => startHistory({ ...h.present, gsap, elements: h.present.elements.map((e) => (e.id === "title" ? { ...e, split } : e)) })));
      await flush();
    };
    await splitInto("words");
    expect([f.style.overflowWrap, f.style.wordBreak]).toEqual(["normal", "normal"]);
    await splitInto("chars");
    expect([f.style.overflowWrap, f.style.wordBreak]).toEqual(["normal", "break-all"]);
    // Split by a GSAP tween: as the stage draws it (SplitText boxes each word), not as a plain text.
    await splitInto(undefined, { tweens: [{ target: "title", split: "chars", from: { opacity: 0 }, duration: 0.5 }] });
    expect([f.style.overflowWrap, f.style.wordBreak]).toEqual(["normal", "normal"]);
    await splitInto(undefined);
    expect([f.style.overflowWrap, f.style.wordBreak]).toEqual(["break-word", "normal"]);
  });
});

describe("double-clicking a text in the preview", () => {
  const spec = (() => {
    const s = starterSpec("Pile");
    s.elements.push({ id: "card", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 400, height: 200, fill: "#223344" } });
    return s;
  })();
  let opened: string[];
  let selections: Array<string | null>;
  function client(hits: string[]): StageClient {
    return {
      hits: vi.fn(async () => hits),
      rects: vi.fn(async () => ({ title: { x: 0, y: 0, w: 400, h: 100 }, card: { x: 0, y: 0, w: 400, h: 200 } })),
      localDelta: vi.fn(async (_id: string, dx: number, dy: number) => ({ dx, dy })),
    } as unknown as StageClient;
  }
  const render = async (c: StageClient, selected: string | null, readOnly = false): Promise<HTMLElement> => {
    act(() =>
      root.render(
        createElement(Gizmo, {
          client: c,
          scale: 1,
          drawn: 1,
          spec,
          clock: createClock(),
          selected,
          keyframes: [],
          onSelect: (id) => void selections.push(id),
          readOnly,
          edit: () => undefined,
          seal: () => undefined,
          onGrab: () => undefined,
          editing: null,
          onEditText: (id) => void opened.push(id),
        })
      )
    );
    await flush();
    return host.querySelector('[data-testid="mograph-gizmo"]') as HTMLElement;
  };
  const dbl = (el: HTMLElement, x: number, y: number) => act(() => el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: x, clientY: y, detail: 2 })));
  /** One click of a series: `clicks` is which one (2: the second of a double-click). */
  const click = async (el: HTMLElement, x: number, y: number, clicks: number) => {
    act(() => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: x, clientY: y, button: 0 }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x, clientY: y, button: 0, detail: clicks }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: x, clientY: y, button: 0 }));
    });
    await flush();
  };
  beforeEach(() => {
    opened = [];
    selections = [];
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = () => undefined;
      HTMLElement.prototype.releasePointerCapture = () => undefined;
    }
  });

  /** A double-click as the browser sends it: two clicks (the second one's detail 2), then dblclick. */
  const double = async (el: HTMLElement, x: number, y: number) => {
    await click(el, x, y, 1);
    await click(el, x, y, 2);
    dbl(el, x, y);
  };

  it("on the selected text: opens it at once, without waiting for the stage", async () => {
    const c = client(["title", "card"]);
    const g = await render(c, "title");
    await click(g, 20, 20, 1);
    await click(g, 20, 20, 2);
    opened.length = 0;
    dbl(g, 20, 20); // no flush: at once
    expect(opened).toEqual(["title"]);
  });

  it("on a text under a shape (a vignette over the frame): the frontmost text under the pointer opens", async () => {
    const g = await render(client(["card", "title"]), null);
    await double(g, 20, 20);
    await flush();
    expect(opened).toEqual(["title"]);
  });

  it("on shapes only, or while the assistant works: nothing opens", async () => {
    let g = await render(client(["card"]), null);
    await double(g, 20, 150);
    await flush();
    g = await render(client(["title", "card"]), "title", true);
    await double(g, 20, 20);
    await flush();
    expect(opened).toEqual([]);
  });

  it("a quick click, then a drag (a press that counts as the second click): the text is moved, not opened", async () => {
    const c = client(["title", "card"]);
    const g = await render(c, "title");
    await click(g, 20, 20, 1);
    act(() => {
      g.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 20, clientY: 20, button: 0 }));
      g.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 20, clientY: 20, button: 0, detail: 2 }));
    });
    await flush(); // the stage has said what was pressed
    act(() => {
      g.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 80, clientY: 40, button: 0 }));
      g.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 80, clientY: 40, button: 0 }));
    });
    dbl(g, 80, 40);
    await flush();
    expect(opened).toEqual([]);
  });

  it("on the selected text over another text: that text opens, even though the first click went down the pile to the one below", async () => {
    const two = { ...spec, elements: [...spec.elements, { id: "note", type: "text" as const, text: "Below", props: { x: 0, y: 0 } }] };
    const c = {
      hits: vi.fn(async () => ["title", "note"]),
      rects: vi.fn(async () => ({ title: { x: 0, y: 0, w: 400, h: 100 }, note: { x: 0, y: 0, w: 300, h: 80 } })),
      localDelta: vi.fn(async (_id: string, dx: number, dy: number) => ({ dx, dy })),
    } as unknown as StageClient;
    const clock = createClock();
    const props = (selected: string) => ({ client: c, scale: 1, drawn: 1, spec: two, clock, selected, keyframes: [], onSelect: (id: string | null) => void selections.push(id), readOnly: false, edit: () => undefined, seal: () => undefined, onGrab: () => undefined, editing: null, onEditText: (id: string) => void opened.push(id) });
    const show = async (selected: string) => {
      act(() => root.render(createElement(Gizmo, props(selected))));
      await flush();
    };
    await show("title");
    const g = host.querySelector('[data-testid="mograph-gizmo"]') as HTMLElement;
    await click(g, 20, 20, 1); // an earlier click: the pile under that spot is [title, note]
    expect(selections).toEqual(["title"]);
    await click(g, 20, 20, 1); // the double-click's first click goes down the pile...
    expect(selections).toEqual(["title", "note"]);
    await show("note"); // ...and the workspace selects it
    await click(g, 20, 20, 2);
    dbl(g, 20, 20);
    await flush();
    expect(opened).toEqual(["title"]);
  });

  it("its second click does not pass the selected text over for the shape below it (a slow second click still does)", async () => {
    const c = client(["title", "card"]);
    const g = await render(c, "title");
    await click(g, 20, 20, 1);
    expect(selections).toEqual(["title"]);
    await click(g, 20, 20, 2);
    expect(selections).toEqual(["title"]);
    await click(g, 20, 20, 1);
    expect(selections).toEqual(["title", "card"]);
  });
});
