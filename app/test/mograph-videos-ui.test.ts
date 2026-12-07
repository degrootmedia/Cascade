// @vitest-environment jsdom
/**
 * Mograph Suite's videos (tasks/todo.md, B2 first pass):
 *   - the production's videos are a menu in the header row (no left rail): open another one, rename or delete this one;
 *   - "New video" asks for a name, and no video is made on its own ("My first video", "Untitled");
 *   - a production with no video shows one card: the composer, three examples and "Start empty";
 *   - the header names the approach in plain words once the assistant has written the video;
 *   - the cost shows once, under the composer (the Export tab has no cost list);
 *   - "Use production brand", in the header when the production has a brand: on by default, kept per video;
 *   - the Assets tab's "From this production": its files, grouped, put in by "Add to video" or by a drop on the preview.
 * The workspace with its real project hook and panels; main and the name and confirm dialogs are stand-ins.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { PRODUCTION_DRAG } from "../src/renderer/src/mograph/asset-drag.js";
import type { MographMeta, MographProjectView } from "../src/shared/mograph/types.js";
import { MographWorkspace } from "../src/renderer/src/mograph/MographWorkspace.js";
import { titleFrom } from "../src/shared/mograph/title.js";
import type { PickableShot } from "../src/renderer/src/components/production/ShotPicker.js";

vi.mock("../src/renderer/src/mograph/StageView.js", () => ({ StageView: () => null }));
const dialogs = vi.hoisted(() => ({ names: [] as Array<{ title: string; initial: string }>, answer: null as string | null, confirm: true }));
vi.mock("../src/renderer/src/components/NamePromptDialog.js", () => ({
  askName: async (opts: { title: string; initial: string }) => {
    dialogs.names.push({ title: opts.title, initial: opts.initial });
    return dialogs.answer;
  },
}));
vi.mock("../src/renderer/src/components/ConfirmDialog.js", () => ({ confirmDestructive: async () => dialogs.confirm }));

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;
const { Range: DomRange } = window as unknown as { Range: typeof globalThis.Range };
if (!DomRange.prototype.getBoundingClientRect) DomRange.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const view = (id: string, title: string, over: Partial<MographProjectView> = {}): MographProjectView => ({ id, title, updatedAt: "", rev: 1, spec: starterSpec(title), versions: [], display: [], costs: [], exports: [], assets: [], assetBase: `asset://${id}/`, busy: false, storyboard: null, storyboardNeeded: false, useBrand: true, ...over });

let host: HTMLElement;
let root: Root;
/** The production's videos, as main keeps them. */
let videos: MographProjectView[];
let calls: Array<[string, ...unknown[]]>;
/** Specs the editor saved. */
let saved: MographSpec[];
const metas = (): MographMeta[] => videos.map((v) => ({ id: v.id, title: v.title, updatedAt: "" }));

beforeEach(() => {
  videos = [];
  calls = [];
  saved = [];
  dialogs.names = [];
  dialogs.answer = null;
  dialogs.confirm = true;
  localStorage.clear();
  (window as unknown as { cascade: unknown }).cascade = {
    listMographs: async () => metas(),
    openMograph: async (id: string) => {
      calls.push(["open", id]);
      return videos.find((v) => v.id === id) ?? null;
    },
    createMograph: async (productionId: string, title: string) => {
      calls.push(["create", productionId, title]);
      const v = view(`v${videos.length + 1}`, title, { storyboardNeeded: true });
      videos = [v, ...videos];
      return v;
    },
    renameMograph: async (id: string, title: string) => {
      calls.push(["rename", id, title]);
      videos = videos.map((v) => (v.id === id ? { ...v, title } : v));
      return metas();
    },
    deleteMograph: async (id: string) => {
      calls.push(["delete", id]);
      videos = videos.filter((v) => v.id !== id);
      return metas();
    },
    sendMograph: async (id: string, text: string) => void calls.push(["send", id, text]),
    saveMographSpec: async (_id: string, rev: number, spec: MographSpec) => {
      saved.push(spec);
      return { ok: true, rev: rev + 1 };
    },
    listMographProductionMedia: async () => [
      { key: "ref:r1", group: "references", name: "Logo", kind: "image", thumb: "cascade-media://prod-1/references%2FLogo.png" },
      { key: "model:chest", group: "models", name: "chest", kind: "model", thumb: null },
      { key: "image:e2", group: "images", name: "A sunset", kind: "image", thumb: "cascade-media://prod-1/suite%2Fsunset.png" },
    ],
    addMographFromProduction: async (id: string, key: string) => {
      calls.push(["fromProduction", id, key]);
      return { rel: "assets/Logo.png", name: "Logo.png", bytes: 1, kind: "image", width: 8, height: 8 };
    },
    setMographUseBrand: async (id: string, on: boolean) => {
      calls.push(["brand", id, on]);
      videos = videos.map((v) => (v.id === id ? { ...v, useBrand: on } : v));
      return on;
    },
    onMographEvent: () => () => undefined,
    stopMograph: () => undefined,
  };
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const $ = <T extends Element = HTMLElement>(sel: string): T | null => host.querySelector<T>(sel);
const testId = <T extends Element = HTMLButtonElement>(id: string): T | null => $<T>(`[data-testid="${id}"]`);
const click = (el: Element | null): Promise<void> =>
  act(async () => {
    expect(el, "the element to click").not.toBeNull();
    (el as HTMLElement).click();
  });
const buttonNamed = (text: string): HTMLButtonElement | null => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text) ?? null;
const menuItems = (): string[] => [...host.querySelectorAll('[role="menu"] button')].map((b) => `${b.textContent}${b.getAttribute("aria-checked") === "true" ? " ✓" : ""}`);

async function mount(props: Partial<Parameters<typeof MographWorkspace>[0]> = {}): Promise<void> {
  await act(async () => root.render(createElement(MographWorkspace, { productionId: "prod-1", active: true, model: "test-model", ...props })));
  await vi.waitFor(() => expect($('[data-testid="mograph-root"], [data-testid="mograph-start"]')).not.toBeNull());
}

describe("a production with no video", () => {
  it("shows one card: the composer, three examples and Start empty; nothing is made on its own", async () => {
    await mount();
    const card = testId<HTMLElement>("mograph-start")!;
    expect(card.querySelector("h2")!.textContent).toBe("Make a video for this production");
    expect(card.querySelector('[role="textbox"][aria-label="Message to Mograph Suite"]')).not.toBeNull();
    expect(card.querySelectorAll(".mg-example")).toHaveLength(3);
    expect(testId("mograph-start-empty")!.textContent).toBe("Start empty");
    expect(card.querySelector(".assistant-status")!.textContent).toBe("Model: test-model");
    expect(calls.filter(([c]) => c === "create")).toEqual([]);
    expect($(".mg-projects")).toBeNull();
  });

  it("a message sent from the card names the video first (from the message), then goes to the assistant", async () => {
    await mount();
    await click(host.querySelector(".mg-example"));
    dialogs.answer = "Northwind title";
    await click(buttonNamed("Send"));
    await vi.waitFor(() => expect(testId("mograph-root")).not.toBeNull());
    expect(dialogs.names).toEqual([{ title: "Name the new video", initial: "A 6-second title card for a product" }]);
    expect(calls.filter(([c]) => c !== "open")).toEqual([
      ["create", "prod-1", "Northwind title"],
      ["send", "v1", expect.stringMatching(/^A 6-second title card for a product called Northwind/)],
    ]);
    expect(testId("mograph-video-menu")!.textContent).toContain("Northwind title");
  });

  it("cancelling the name makes nothing and keeps the message", async () => {
    await mount();
    await click(host.querySelector(".mg-example"));
    dialogs.answer = null;
    await click(buttonNamed("Send"));
    expect(calls).toEqual([]);
    expect(testId("mograph-start")).not.toBeNull();
    expect($('[role="textbox"]')!.textContent).toMatch(/^A 6-second title card/);
  });

  it("Start empty asks for a name and opens the blank video, sending nothing", async () => {
    await mount();
    dialogs.answer = "  Teaser  ";
    await click(testId("mograph-start-empty"));
    await vi.waitFor(() => expect(testId("mograph-root")).not.toBeNull());
    expect(dialogs.names).toEqual([{ title: "Name the new video", initial: "" }]);
    expect(calls).toEqual([["create", "prod-1", "Teaser"]]);
  });
});

describe("the video menu in the header", () => {
  beforeEach(() => {
    videos = [view("a", "Metro"), view("b", "Teaser")];
  });

  it("lists the production's videos with the open one ticked, and opens another", async () => {
    await mount();
    expect(testId("mograph-video-menu")!.textContent).toBe("Metro▾");
    expect($('[role="menu"]')).toBeNull();
    await click(testId("mograph-video-menu"));
    expect(menuItems()).toEqual(["Metro ✓", "Teaser", "Rename this video…", "Delete this video…"]);
    await click([...host.querySelectorAll('[role="menuitemradio"]')][1]);
    await vi.waitFor(() => expect(testId<HTMLElement>("mograph-root")!.dataset.projectId).toBe("b"));
    expect($('[role="menu"]')).toBeNull();
  });

  it("Escape closes it", async () => {
    await mount();
    await click(testId("mograph-video-menu"));
    await act(async () => void $('[role="menu"] button')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect($('[role="menu"]')).toBeNull();
  });

  it("renames the open video", async () => {
    await mount();
    await click(testId("mograph-video-menu"));
    dialogs.answer = "Metro launch";
    await click(buttonNamed("Rename this video…"));
    expect(dialogs.names).toEqual([{ title: "Rename video", initial: "Metro" }]);
    expect(calls).toContainEqual(["rename", "a", "Metro launch"]);
    expect(testId("mograph-video-menu")!.textContent).toBe("Metro launch▾");
  });

  it("deleting a video opens the next; deleting the last shows the start card, not an Untitled video", async () => {
    await mount();
    await click(testId("mograph-video-menu"));
    await click(buttonNamed("Delete this video…"));
    await vi.waitFor(() => expect(testId<HTMLElement>("mograph-root")!.dataset.projectId).toBe("b"));
    await click(testId("mograph-video-menu"));
    expect(menuItems()).toEqual(["Teaser ✓", "Rename this video…", "Delete this video…"]);
    await click(buttonNamed("Delete this video…"));
    await vi.waitFor(() => expect(testId("mograph-start")).not.toBeNull());
    expect(calls.filter(([c]) => c === "create")).toEqual([]);
    // Opened again, the production still has none: the card, and nothing made.
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount();
    expect(testId("mograph-start")).not.toBeNull();
    expect(calls.filter(([c]) => c === "create")).toEqual([]);
  });

  it("New video asks for a name; cancelled, nothing is made", async () => {
    await mount();
    await click(testId("mograph-new-video"));
    expect(dialogs.names).toEqual([{ title: "Name the new video", initial: "" }]);
    expect(calls.filter(([c]) => c === "create")).toEqual([]);
    dialogs.answer = "Outro";
    await click(testId("mograph-new-video"));
    await vi.waitFor(() => expect(testId("mograph-video-menu")!.textContent).toBe("Outro▾"));
    expect(calls).toContainEqual(["create", "prod-1", "Outro"]);
  });
});

describe("the header and the Export tab", () => {
  it("names the approach in plain words once the video is written, with the reason on hover; a new video's starter card has none", async () => {
    const written = starterSpec("Metro");
    written.approach = { id: "screenshots", reason: "Real screenshots of the app are in the assets." };
    videos = [view("a", "Metro", { spec: written, versions: [{ id: "x", at: "", label: "Agent version", source: "agent" }] }), view("b", "Fresh", { storyboardNeeded: true })];
    await mount();
    expect(testId("mograph-facts")!.textContent).toBe("1280 × 720 · 30 fps · Demo from screenshots");
    expect(testId("mograph-facts")!.title).toBe("Real screenshots of the app are in the assets.");
    await click(testId("mograph-video-menu"));
    await click([...host.querySelectorAll('[role="menuitemradio"]')][1]);
    await vi.waitFor(() => expect(testId("mograph-facts")!.textContent).toBe("1280 × 720 · 30 fps"));
    expect(testId("mograph-facts")!.title).toBe("");
  });

  it("the Export tab has no cost list: the cost shows once, under the composer", async () => {
    videos = [view("a", "Metro", { costs: [{ at: "2026-12-07T10:00:00.000Z", provider: "openrouter", model: "m", modelCalls: 2, inputTokens: 1000, outputTokens: 100, cachedTokens: 0, costUsd: 0.05, fixPasses: 0, issuesLeft: 0 }] })];
    (window as unknown as { cascade: Record<string, unknown> }).cascade.getMographTts = async () => ({ hasKey: false, keyHint: null });
    await mount();
    expect(testId("mograph-cost")!.textContent).toBe("Last request: $0.05");
    expect(testId("mograph-cost")!.title).toBe("$0.05 · 1,000 tokens in, 100 out · 2 model calls · 0 of 3 fix passes · m via openrouter");
    await click(buttonNamed("Export"));
    expect(host.textContent).not.toContain("Generation costs");
    expect($(".mg-costs")).toBeNull();
  });
});

describe("Use in storyboard, in the Export tab", () => {
  const exported = { file: "Metro 20261207-101500.mp4", at: "2026-12-07T10:00:00.000Z", bytes: 2_097_152, durationMs: 4000, hasAudio: false };
  const shots: PickableShot[] = [
    { id: "s1", number: "0100", visual: "The city at night.", scene: "Opening", thumb: "cascade-media://prod-1/boards%2F0100.jpg?thumb=1", hasClip: false },
    { id: "s2", number: "0200", visual: "A train arrives.", scene: "Opening", thumb: null, hasClip: true },
  ];
  const picker = (): HTMLElement | null => document.querySelector('[data-testid="shot-picker"]');
  const tile = (shotId: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`.shot-pick-tile[data-shot="${shotId}"]`)!;
  let answer: () => Promise<{ shot: string; reference: string }>;
  beforeEach(() => {
    videos = [view("a", "Metro", { exports: [exported] })];
    answer = async () => ({ shot: "0200", reference: "Metro" });
    const cascade = (window as unknown as { cascade: Record<string, unknown> }).cascade;
    cascade.getMographTts = async () => ({ hasKey: false, keyHint: null });
    cascade.useMographInStoryboard = async (id: string, file: string, shotId: string) => {
      calls.push(["useInStoryboard", id, file, shotId]);
      return answer();
    };
  });

  it("is off, saying why, when the production has no shots", async () => {
    await mount();
    await click(buttonNamed("Export"));
    const use = testId("mograph-use-in-storyboard")!;
    expect(use.textContent).toBe("Use in storyboard…");
    expect(use.disabled).toBe(true);
    expect(use.title).toBe("This production has no shots yet.");
  });

  it("opens the production's shots; picking one puts the export on it and says where it plays", async () => {
    await mount({ shots });
    await click(buttonNamed("Export"));
    await click(testId("mograph-use-in-storyboard"));
    expect(picker()!.getAttribute("aria-label")).toBe("Use this video on a shot");
    expect(picker()!.querySelector(".shot-pick-note")!.textContent).toBe("Metro 20261207-101500.mp4 becomes the shot's clip. What the shot showed stays in its node graph.");
    expect([...document.querySelectorAll(".shot-pick-tile")].map((t) => t.textContent)).toEqual(["Shot 0100The city at night.", "Shot 0200Has a clipA train arrives."]);
    await act(async () => tile("s2").click());
    await vi.waitFor(() => expect(picker()).toBeNull());
    expect(calls.filter(([c]) => c === "useInStoryboard")).toEqual([["useInStoryboard", "a", "Metro 20261207-101500.mp4", "s2"]]);
    expect(testId("mograph-placed")!.textContent).toBe("Shot 0200 plays Metro now, in Animatic and Assembly.");
  });

  it("an error stays in the picker, which can be cancelled", async () => {
    answer = async () => {
      throw new Error("Error invoking remote method 'mograph:useInStoryboard': Error: That shot is no longer in the production.");
    };
    await mount({ shots });
    await click(buttonNamed("Export"));
    await click(testId("mograph-use-in-storyboard"));
    await act(async () => tile("s1").click());
    await vi.waitFor(() => expect(picker()!.querySelector('[role="alert"]')!.textContent).toBe("That shot is no longer in the production."));
    expect(tile("s1").disabled).toBe(false);
    await act(async () => [...picker()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click());
    expect(picker()).toBeNull();
    expect(testId("mograph-placed")).toBeNull();
  });
});

describe("Use production brand", () => {
  const brand = { colors: ["#0d1117", "#a371f7"], font: "Inter", styles: [{ name: "Heroic 3D", prompt: "A glossy 3D look." }] };
  const box = (): HTMLInputElement => testId<HTMLElement>("mograph-brand")!.querySelector("input")!;

  it("is not shown when the production has no brand", async () => {
    videos = [view("a", "Metro")];
    await mount();
    expect(testId("mograph-brand")).toBeNull();
  });

  it("shows the palette, is on by default, and is kept per video", async () => {
    videos = [view("a", "Metro"), view("b", "Teaser", { useBrand: false })];
    await mount({ brand });
    const label = testId<HTMLElement>("mograph-brand")!;
    expect(label.textContent).toBe("Use production brand");
    expect([...label.querySelectorAll<HTMLElement>(".mg-swatches span")].map((s) => s.style.background)).toEqual(["rgb(13, 17, 23)", "rgb(163, 113, 247)"]);
    expect(label.title).toBe("On: the assistant uses the production's colors (#0d1117, #a371f7), font (Inter) and Design styles (Heroic 3D), set in Design. Off: it chooses its own.");
    expect(box().checked).toBe(true);
    await click(box());
    expect(calls).toContainEqual(["brand", "a", false]);
    expect(box().checked).toBe(false);
    await click(testId("mograph-video-menu"));
    await click([...host.querySelectorAll('[role="menuitemradio"]')][1]);
    await vi.waitFor(() => expect(testId<HTMLElement>("mograph-root")!.dataset.projectId).toBe("b"));
    expect(box().checked).toBe(false);
    await click(box());
    expect(calls).toContainEqual(["brand", "b", true]);
    expect(box().checked).toBe(true);
  });
});

describe("From this production, in the Assets tab", () => {
  const inVideo = (): string[] => (saved.at(-1)?.elements ?? []).flatMap((e) => ("src" in e && e.src ? [String(e.src)] : []));

  it("lists the production's files by group; Add to video copies one in and puts it in the video", async () => {
    videos = [view("a", "Metro")];
    await mount();
    await click([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.startsWith("Assets"))!);
    await vi.waitFor(() => expect(testId("mograph-from-production")).not.toBeNull());
    const section = testId<HTMLElement>("mograph-from-production")!;
    expect([...section.querySelectorAll("h5")].map((h) => h.textContent)).toEqual(["References", "3D models", "Image Suite"]);
    expect([...section.querySelectorAll(".mg-from-tile figcaption")].map((f) => f.textContent)).toEqual(["Logo", "chest", "A sunset"]);
    expect(section.querySelector('[data-key="model:chest"] .mg-from-kind')!.textContent).toBe("3D");
    await click(section.querySelector('[data-key="ref:r1"] button'));
    expect(calls).toContainEqual(["fromProduction", "a", "ref:r1"]);
    await vi.waitFor(() => expect(inVideo()).toEqual(["assets/Logo.png"]));
  });

  it("dropped on the preview, a production's file is copied in and put in the video", async () => {
    videos = [view("a", "Metro")];
    await mount();
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { types: [PRODUCTION_DRAG], getData: (t: string) => (t === PRODUCTION_DRAG ? "image:e2" : ""), dropEffect: "" } });
    await act(async () => void $(".mg-stages")!.dispatchEvent(drop));
    expect(calls).toContainEqual(["fromProduction", "a", "image:e2"]);
    await vi.waitFor(() => expect(inVideo()).toEqual(["assets/Logo.png"]));
  });
});

describe("titleFrom: a new video's name from its first message", () => {
  it("takes the first sentence, tags as their names, cut at a word near 40 characters", () => {
    expect(titleFrom("A teaser for @[Logo]. Dark, fast.")).toBe("A teaser for Logo");
    expect(titleFrom("Intro: the team")).toBe("Intro");
    expect(titleFrom("v1.2 release notes\nwith three lines")).toBe("v1.2 release notes");
    expect(titleFrom("A 12-second explainer in three steps with icons and lines")).toBe("A 12-second explainer in three steps");
    expect(titleFrom("Supercalifragilisticexpialidociousandmorewordsjoined")).toBe("Supercalifragilisticexpialidociousandmor");
  });
});
