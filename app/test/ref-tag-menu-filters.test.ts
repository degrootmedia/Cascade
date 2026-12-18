/**
 * The @ menu's filters (ref-tag-menu.tsx; asked by Chuck 2026-12-17): a bar at the top of the menu with a media type
 * (All / Image / Video / Audio) and a Design-page category. Both apply together, and with the typed text; changing
 * one keeps the menu open, the box's focus and the `@query`. Each prompt box names its surface: the Image Suite (and
 * every other picture prompt) never lists a video or sound, whatever was remembered, and greys those types with the
 * reason. The filters are remembered per surface. Keyboard: Alt+Left/Right the type, Alt+Up/Down the category,
 * arrows and Enter pick, Esc closes. An empty result names the filters and offers Clear filters.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ReferencePromptEditor } from "../src/renderer/src/components/production/prompt-panel.js";
import { allPromptRefs, type PromptRefCategory, type PromptReference } from "../src/renderer/src/components/production/references.js";
import { REF_TAG_SURFACES, type RefTagSurface } from "../src/renderer/src/components/production/ref-tag-menu.js";
import type { Production } from "../src/shared/ipc.js";

// jsdom lays nothing out: the menu anchors at the caret's rectangle, which it does not measure.
const { Range: DomRange } = window as unknown as { Range: typeof globalThis.Range };
if (!DomRange.prototype.getBoundingClientRect) DomRange.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const FILTERS_KEY = "cascade.refTagMenu.filters";
const CHARS: PromptRefCategory = { id: "cat-chars", name: "Characters", rank: 1 };
const SETS: PromptRefCategory = { id: "cat-sets", name: "Sets", rank: 2 };
const REFS: PromptReference[] = [
  { id: "r1", name: "Hero", artwork: "cascade-media://p/hero.png", category: CHARS },
  { id: "r2", name: "Heroine", artwork: "cascade-media://p/heroine.png", category: CHARS },
  { id: "r3", name: "Harbor", artwork: "cascade-media://p/harbor.png", category: SETS },
  { id: "r4", name: "Harbor flyover", artwork: "", media: "video", category: SETS },
  { id: "r5", name: "Hero walk", artwork: "", media: "video" },
  { id: "r6", name: "Theme", artwork: "", media: "audio", category: SETS },
  { id: "r7", name: "Logo", artwork: "cascade-media://p/logo.png" },
];
const ALL = ["@[Hero]", "@[Heroine]", "@[Harbor]", "@[Harbor flyover]", "@[Hero walk]", "@[Theme]", "@[Logo]"];
const IMAGES = ["@[Hero]", "@[Heroine]", "@[Harbor]", "@[Logo]"];

interface H {
  root: Root;
  host: HTMLDivElement;
  box: HTMLElement;
  value(): string;
}
const mounted: H[] = [];

function renderEditor(surface: RefTagSurface, refs: PromptReference[] = REFS): H {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let latest = "";
  function Wrapper(): ReactElement {
    const [v, setV] = useState("");
    latest = v;
    return createElement(ReferencePromptEditor, { value: v, includeBrand: false, onChange: setV, references: refs, tagSurface: surface, className: "prod-prompt-drawer-text", placeholder: "type @" });
  }
  act(() => root.render(createElement(Wrapper)));
  const h = { root, host, box: host.querySelector(".prompt-content-editor") as HTMLElement, value: () => latest };
  mounted.push(h);
  return h;
}

/** Type `text` into the box with the caret at its end: "@" opens the menu. */
function type(h: H, text: string): void {
  act(() => {
    h.box.textContent = text;
    const r = document.createRange();
    r.setStart(h.box.firstChild as Node, text.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
    h.box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(h: H, k: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  act(() => {
    h.box.dispatchEvent(e);
  });
  return e;
}
/** A press as the mouse makes it: the menu acts on mousedown, and must keep it from moving the focus. */
function press(el: Element): MouseEvent {
  const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(e);
  });
  return e;
}

const menu = (): HTMLElement | null => document.querySelector(".prod-ref-autocomplete");
const names = (): string[] => [...document.querySelectorAll(".prod-ref-autocomplete-items button .prod-ref-autocomplete-name")].map((b) => b.textContent ?? "");
const typeButton = (label: string): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>(".prod-ref-filter-type")].find((b) => b.textContent === label)!;
/** The type buttons as shown: label, on, greyed. */
const typeButtons = (): Array<[string, boolean, boolean]> =>
  [...document.querySelectorAll<HTMLButtonElement>(".prod-ref-filter-type")].map((b) => [b.textContent ?? "", b.getAttribute("aria-checked") === "true", b.getAttribute("aria-disabled") === "true"]);
const catButton = (): HTMLButtonElement => document.querySelector(".prod-ref-filter-cat") as HTMLButtonElement;
const catEntries = (): string[] => [...document.querySelectorAll(".prod-ref-autocomplete-cats button")].map((b) => b.textContent ?? "");
function pickCategory(name: string): void {
  press(catButton());
  const entry = [...document.querySelectorAll(".prod-ref-autocomplete-cats button")].find((b) => b.querySelector(".prod-ref-filter-cat-label")?.textContent === name);
  expect(entry, `category "${name}" in the list`).toBeTruthy();
  press(entry!);
}
const emptyText = (): string | null => document.querySelector(".prod-ref-autocomplete-empty > span")?.textContent ?? null;
const clearButton = (): HTMLButtonElement | null => document.querySelector(".prod-ref-filter-clear");

afterEach(() => {
  for (const h of mounted.splice(0)) {
    act(() => h.root.unmount());
    h.host.remove();
  }
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the Image Suite's @ menu", () => {
  it("lists no video or sound reference, even when a video filter was remembered; an image reference tags as before", () => {
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ "image-suite": { type: "video", category: null } }));
    const h = renderEditor(REF_TAG_SURFACES.imageSuite);
    type(h, "@");
    expect(names()).toEqual(IMAGES);
    // No "All" (it would mean images too); Video and Audio greyed, saying why.
    expect(typeButtons()).toEqual([
      ["Image", true, false],
      ["Video", false, true],
      ["Audio", false, true],
    ]);
    expect(typeButton("Video").title).toBe(REF_TAG_SURFACES.imageSuite.refusal);
    expect(typeButton("Video").tabIndex).toBe(-1);
    // Greyed is not pickable, by the mouse or the keyboard.
    press(typeButton("Video"));
    expect(names()).toEqual(IMAGES);
    expect(key(h, "ArrowRight", { altKey: true }).defaultPrevented).toBe(true);
    expect(names()).toEqual(IMAGES);
    type(h, "@Har");
    expect(names()).toEqual(["@[Harbor]"]);
    key(h, "Enter");
    expect(h.value()).toBe("@[Harbor]");
    expect(menu()).toBeNull();
  });

  it("when only references it can't send match the text, says why instead of showing nothing, and leaves Enter to the box", () => {
    const h = renderEditor(REF_TAG_SURFACES.imageSuite);
    type(h, "@walk");
    expect(menu()).not.toBeNull();
    expect(names()).toEqual([]);
    expect(emptyText()).toBe('No image references match "walk".');
    expect(document.querySelector(".prod-ref-autocomplete-why")?.textContent).toBe(REF_TAG_SURFACES.imageSuite.refusal);
    expect(clearButton()).toBeNull();
    key(h, "Enter");
    expect(h.value()).not.toBe("@[Hero walk]");
    expect(h.value().startsWith("@walk")).toBe(true);
  });

  it("every picture prompt takes pictures only; every video prompt and the Mograph assistant all three kinds; 3D, Refine and Genjutsu what their submits use", () => {
    const pictures = [REF_TAG_SURFACES.imageSuite, REF_TAG_SURFACES.referenceImage, REF_TAG_SURFACES.characterDescription, REF_TAG_SURFACES.framePrompt, REF_TAG_SURFACES.graphFramePrompt, REF_TAG_SURFACES.graphEditPrompt];
    for (const s of pictures) expect([s.id, s.accepts]).toEqual([s.id, ["image"]]);
    const every = [REF_TAG_SURFACES.graphVideoPrompt, REF_TAG_SURFACES.graphSequencePrompt, REF_TAG_SURFACES.graphEditVideoPrompt, REF_TAG_SURFACES.videoDialog, REF_TAG_SURFACES.mographChat, REF_TAG_SURFACES.mographStoryboard];
    for (const s of every) expect([s.id, s.accepts]).toEqual([s.id, ["image", "video", "audio"]]);
    // 3D Suite and a Refine goal use a picture or a video's still; a sound is only a name to them.
    for (const s of [REF_TAG_SURFACES.model3dChat, REF_TAG_SURFACES.refineBrief]) expect([s.id, s.accepts, !!s.refusal]).toEqual([s.id, ["image", "video"], true]);
    // Genjutsu refuses any video but its source clip.
    expect([REF_TAG_SURFACES.graphGenjutsuPrompt.accepts, !!REF_TAG_SURFACES.graphGenjutsuPrompt.refusal]).toEqual([["image", "audio"], true]);
    const ids = Object.values(REF_TAG_SURFACES).map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the type filter", () => {
  it("a video prompt opens on All; Image, Video and Audio each narrow the list, All brings it back; the menu, the focus and the @ stay", () => {
    const h = renderEditor(REF_TAG_SURFACES.graphVideoPrompt);
    type(h, "@");
    expect(names()).toEqual(ALL);
    expect(typeButtons()).toEqual([
      ["All", true, false],
      ["Image", false, false],
      ["Video", false, false],
      ["Audio", false, false],
    ]);
    expect(press(typeButton("Image")).defaultPrevented).toBe(true);
    expect(names()).toEqual(IMAGES);
    press(typeButton("Video"));
    expect(names()).toEqual(["@[Harbor flyover]", "@[Hero walk]"]);
    press(typeButton("Audio"));
    expect(names()).toEqual(["@[Theme]"]);
    press(typeButton("All"));
    expect(names()).toEqual(ALL);
    expect(h.value()).toBe("@");
    expect(menu()).not.toBeNull();
  });

  it("Alt+Right / Alt+Left step through the types, round the ends", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    const on = (): string => typeButtons().find(([, isOn]) => isOn)![0];
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      expect(key(h, "ArrowRight", { altKey: true }).defaultPrevented).toBe(true);
      seen.push(on());
    }
    expect(seen).toEqual(["Image", "Video", "Audio", "All"]);
    key(h, "ArrowLeft", { altKey: true });
    expect(on()).toBe("Audio");
    expect(names()).toEqual(["@[Theme]"]);
    expect(h.value()).toBe("@");
  });
});

describe("the category filter", () => {
  it("lists the categories in Design order with their counts; one shows only its references, and a type narrows it further", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    expect(catButton().textContent).toBe("All categories▾");
    expect(press(catButton()).defaultPrevented).toBe(true);
    expect(catEntries()).toEqual(["All categories7", "Uncategorized2", "Characters2", "Sets3"]);
    // The list stands in for the references while it is open.
    expect(names()).toEqual([]);
    const sets = [...document.querySelectorAll(".prod-ref-autocomplete-cats button")][3];
    expect(press(sets).defaultPrevented).toBe(true);
    expect(catButton().textContent).toBe("Sets▾");
    expect(names()).toEqual(["@[Harbor]", "@[Harbor flyover]", "@[Theme]"]);
    press(typeButton("Video"));
    expect(names()).toEqual(["@[Harbor flyover]"]);
    press(typeButton("Image"));
    expect(names()).toEqual(["@[Harbor]"]);
    expect(h.value()).toBe("@");
  });

  it("the category list counts what the type and the text leave", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@H");
    press(typeButton("Image"));
    press(catButton());
    expect(catEntries()).toEqual(["All categories3", "Uncategorized0", "Characters2", "Sets1"]);
  });

  it("a picture prompt lists only the categories that hold a picture", () => {
    const h = renderEditor(REF_TAG_SURFACES.imageSuite, [REFS[0], REFS[4], { ...REFS[3], category: { id: "cat-clips", name: "Clips", rank: 3 } }]);
    type(h, "@");
    press(catButton());
    expect(catEntries()).toEqual(["All categories1", "Characters1"]);
  });

  it("Alt+Down / Alt+Up step through the categories; from the keyboard the list is also walked with the arrows and picked with Enter, and Esc closes only the list", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    const label = (): string => catButton().querySelector(".prod-ref-filter-cat-label")!.textContent ?? "";
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      expect(key(h, "ArrowDown", { altKey: true }).defaultPrevented).toBe(true);
      seen.push(label());
    }
    expect(seen).toEqual(["Uncategorized", "Characters", "Sets", "All categories"]);
    key(h, "ArrowUp", { altKey: true });
    expect(label()).toBe("Sets");
    press(catButton());
    expect(document.querySelector(".prod-ref-autocomplete-cats button.selected")?.textContent).toBe("Sets3");
    key(h, "ArrowUp");
    key(h, "Enter");
    expect(label()).toBe("Characters");
    expect(names()).toEqual(["@[Hero]", "@[Heroine]"]);
    press(catButton());
    key(h, "Escape");
    expect(document.querySelector(".prod-ref-autocomplete-cats")).toBeNull();
    expect(names()).toEqual(["@[Hero]", "@[Heroine]"]);
    expect(h.value()).toBe("@");
  });
});

describe("text with filters", () => {
  it("the typed text searches within the filters; an empty result names them, and Clear filters brings back every reference the text names", () => {
    const h = renderEditor(REF_TAG_SURFACES.graphVideoPrompt);
    type(h, "@");
    press(typeButton("Image"));
    pickCategory("Characters");
    type(h, "@Her");
    expect(names()).toEqual(["@[Hero]", "@[Heroine]"]);
    type(h, "@Harb");
    expect(names()).toEqual([]);
    expect(emptyText()).toBe('No image references in Characters match "Harb".');
    expect(press(clearButton()!).defaultPrevented).toBe(true);
    expect(names()).toEqual(["@[Harbor]", "@[Harbor flyover]"]);
    expect(typeButtons()[0]).toEqual(["All", true, false]);
    expect(catButton().textContent).toBe("All categories▾");
    expect(h.value()).toBe("@Harb");
  });

  it("filters that match nothing: 'No video references in Characters.', and Enter clears them as the button does", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    press(typeButton("Video"));
    pickCategory("Characters");
    expect(names()).toEqual([]);
    expect(emptyText()).toBe("No video references in Characters.");
    expect(clearButton()?.textContent).toBe("Clear filters");
    expect(key(h, "Enter").defaultPrevented).toBe(true);
    expect(names()).toEqual(ALL);
    expect(h.value()).toBe("@");
  });
});

describe("what the menu takes stays with it (independent review, 2026-12-18)", () => {
  it("a key the menu takes goes no further: a page listener (the node view's Escape, which blurs the box) never hears it; a key it leaves is heard", () => {
    const heard: string[] = [];
    const onDoc = (e: KeyboardEvent): void => void heard.push(`${e.altKey ? "Alt+" : ""}${e.key}`);
    document.addEventListener("keydown", onDoc);
    try {
      const h = renderEditor(REF_TAG_SURFACES.graphVideoPrompt);
      type(h, "@");
      press(catButton());
      key(h, "Escape"); // the category list
      key(h, "ArrowRight", { altKey: true });
      key(h, "ArrowDown");
      key(h, "Escape"); // the menu
      expect(heard).toEqual([]);
      expect(h.value()).toBe("@");
      key(h, "Escape"); // no menu: the page's
      expect(heard).toEqual(["Escape"]);
    } finally {
      document.removeEventListener("keydown", onDoc);
    }
  });

  it("a press anywhere in the menu, its padding and gaps too, keeps the focus in the box", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    expect(press(menu()!).defaultPrevented).toBe(true);
    expect(press(document.querySelector(".prod-ref-autocomplete-items")!).defaultPrevented).toBe(true);
  });

  it("only the left button works a filter: a right press changes nothing", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 });
    act(() => {
      typeButton("Video").dispatchEvent(e);
    });
    expect(e.defaultPrevented).toBe(true);
    expect(names()).toEqual(ALL);
    act(() => {
      catButton().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 }));
    });
    expect(document.querySelector(".prod-ref-autocomplete-cats")).toBeNull();
  });

  it("with filters on, an empty result where only kinds the box can't send match says why too", () => {
    const h = renderEditor(REF_TAG_SURFACES.imageSuite);
    type(h, "@");
    pickCategory("Characters");
    type(h, "@walk");
    expect(emptyText()).toBe('No image references in Characters match "walk".');
    expect(document.querySelector(".prod-ref-autocomplete-why")?.textContent).toBe(REF_TAG_SURFACES.imageSuite.refusal);
    expect(clearButton()).not.toBeNull();
  });

  it("a Genjutsu prompt greys Video with its reason; 3D Suite greys Audio", () => {
    renderEditor(REF_TAG_SURFACES.graphGenjutsuPrompt);
    type(mounted[0], "@");
    expect(typeButtons()).toEqual([
      ["All", true, false],
      ["Image", false, false],
      ["Video", false, true],
      ["Audio", false, false],
    ]);
    expect(names()).toEqual(["@[Hero]", "@[Heroine]", "@[Harbor]", "@[Theme]", "@[Logo]"]);
    key(mounted[0], "Escape");
    renderEditor(REF_TAG_SURFACES.model3dChat);
    type(mounted[1], "@");
    expect(typeButton("Audio").getAttribute("aria-disabled")).toBe("true");
    expect(typeButton("Audio").title).toBe(REF_TAG_SURFACES.model3dChat.refusal);
    expect(names()).not.toContain("@[Theme]");
  });
});

describe("the keyboard", () => {
  it("@, ArrowDown, Enter inserts the second reference; Esc closes without inserting and leaves the text", () => {
    const h = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(h, "@");
    key(h, "ArrowDown");
    key(h, "Enter");
    expect(h.value()).toBe("@[Heroine]");
    expect(menu()).toBeNull();
    const g = renderEditor(REF_TAG_SURFACES.imageSuite);
    type(g, "@H");
    expect(key(g, "Escape").defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
    expect(g.value()).toBe("@H");
  });

  it("arrows walk the filtered list only", () => {
    const h = renderEditor(REF_TAG_SURFACES.graphSequencePrompt);
    type(h, "@");
    press(typeButton("Video"));
    key(h, "ArrowDown");
    key(h, "ArrowDown"); // round the end
    key(h, "ArrowDown");
    key(h, "Tab");
    expect(h.value()).toBe("@[Hero walk]");
  });

  it("nothing in the bar is a tab stop, and the hint names the keys", () => {
    renderEditor(REF_TAG_SURFACES.videoDialog);
    type(mounted[0], "@");
    for (const b of menu()!.querySelectorAll<HTMLButtonElement>(".prod-ref-autocomplete-filters button")) expect(b.tabIndex).toBe(-1);
    expect([...menu()!.querySelectorAll(".prod-ref-autocomplete-hint > span")].map((s) => s.textContent)).toEqual(["Alt+←→: type · Alt+↑↓: category", "Wheel: picture size · Shift+wheel: scroll"]);
  });
});

describe("remembered filters", () => {
  it("per surface: kept over a close and reopen and in the next box of the same kind, not in another kind of box", () => {
    const a = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(a, "@");
    press(typeButton("Audio"));
    pickCategory("Sets");
    key(a, "Escape");
    expect(menu()).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(FILTERS_KEY)!)).toEqual({ "video-dialog": { type: "audio", category: "cat-sets" } });
    type(a, "@");
    expect(names()).toEqual(["@[Theme]"]);
    expect(catButton().textContent).toBe("Sets▾");
    key(a, "Escape");
    const b = renderEditor(REF_TAG_SURFACES.videoDialog);
    type(b, "@");
    expect(names()).toEqual(["@[Theme]"]);
    key(b, "Escape");
    const c = renderEditor(REF_TAG_SURFACES.graphVideoPrompt);
    type(c, "@");
    expect(names()).toEqual(ALL);
  });

  it("a remembered category this production does not have opens on every category", () => {
    // Stored by another window: a surface this window has not used (its own choice this session would come first).
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ "fresh-elsewhere": { type: "image", category: "cat-elsewhere" } }));
    const h = renderEditor({ id: "fresh-elsewhere", accepts: ["image", "video", "audio"] });
    type(h, "@");
    expect(catButton().textContent).toBe("All categories▾");
    expect(names()).toEqual(IMAGES);
  });

  it("a remembered value that is not a filter is ignored", () => {
    // A surface no other test has used: unreadable storage falls back to this session's choices, by design.
    const fresh: RefTagSurface = { id: "fresh-video", accepts: ["image", "video", "audio"] };
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ "fresh-video": { type: "sound", category: 7 } }));
    const h = renderEditor(fresh);
    type(h, "@");
    expect(names()).toEqual(ALL);
    window.localStorage.setItem(FILTERS_KEY, "not json");
    key(h, "Escape");
    type(h, "@");
    expect(names()).toEqual(ALL);
  });

  it("storage that reads but will not write (full): the filter just picked still lasts the session", () => {
    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    vi.spyOn(proto, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const h = renderEditor(REF_TAG_SURFACES.mographStoryboard);
    type(h, "@");
    press(typeButton("Audio"));
    key(h, "Escape");
    type(h, "@");
    expect(names()).toEqual(["@[Theme]"]);
  });

  it("storage that refuses: the filters still last the session", () => {
    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    vi.spyOn(proto, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(proto, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const h = renderEditor(REF_TAG_SURFACES.graphEditVideoPrompt);
    type(h, "@");
    press(typeButton("Video"));
    key(h, "Escape");
    type(h, "@");
    expect(names()).toEqual(["@[Harbor flyover]", "@[Hero walk]"]);
  });
});

describe("categories on the references (allPromptRefs)", () => {
  const base = {
    meta: { id: "p1" },
    products: [{ id: "pr1", name: "Soda", artwork: "data:image/png;base64,AA" }],
    references: [
      { id: "ref-anna", name: "Anna", imagePath: "references/anna.png", categoryId: "cat-chars" },
      { id: "ref-lamp", name: "Lamp", imagePath: "references/lamp.png", categoryId: "cat-sets" },
      { id: "ref-clip", name: "Clip", media: "video", mediaPath: "references/clip.mp4" },
      { id: "ref-gone", name: "Gone", imagePath: "references/gone.png", categoryId: "cat-deleted" },
    ],
  };
  const cats = (p: unknown): Record<string, PromptRefCategory | undefined> => Object.fromEntries(allPromptRefs(p as Production).map((r) => [r.name, r.category]));

  it("a reference has its own category (Uncategorized, rank 0, when it has none or one that is gone); a character takes its mirrored sheet's", () => {
    const p = {
      ...base,
      characters: [
        { id: "ch1", name: "Anna", imagePath: "references/anna.png" },
        { id: "ch2", name: "Bo", artwork: "data:image/png;base64,AA" },
      ],
      referenceCategories: [
        { id: "cat-sets", name: "Sets" },
        { id: "cat-chars", name: "Characters" },
      ],
    };
    expect(cats(p)).toEqual({
      Anna: { id: "cat-chars", name: "Characters", rank: 2 },
      // No mirror: the production's own "Characters".
      Bo: { id: "cat-chars", name: "Characters", rank: 2 },
      // No mirror and no "Products" category: a group of its own, after the production's.
      Soda: { id: "@products", name: "Products", rank: 4 },
      Lamp: { id: "cat-sets", name: "Sets", rank: 1 },
      Clip: { id: "", name: "Uncategorized", rank: 0 },
      Gone: { id: "", name: "Uncategorized", rank: 0 },
    });
  });

  it("with no Characters category, an unmirrored character is listed under a Characters group after the production's categories", () => {
    const p = { ...base, characters: [{ id: "ch2", name: "Bo", artwork: "data:image/png;base64,AA" }], referenceCategories: [{ id: "cat-sets", name: "Sets" }] };
    expect(cats(p).Bo).toEqual({ id: "@characters", name: "Characters", rank: 2 });
    expect(cats(p).Soda).toEqual({ id: "@products", name: "Products", rank: 3 });
  });
});
