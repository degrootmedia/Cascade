// @vitest-environment jsdom
/**
 * The Storyboard tab in the Mograph editor. The workspace with its real project hook and real panels; only the
 * preview (StageView) and main (window.cascade) are stand-ins. The cards in order with their times, ▲▼ re-timing a
 * local preview with no IPC until "Keep this order", Approve (saves a hand edit first, the app's message shown as
 * the user's, busy), Request changes, Discard change, the empty state, the tab's dot and auto-open, the chat's
 * "waits for your approval" line, and the page's data-storyboard. The real clicks are in scripts/mograph-verify.mjs.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { COLOR_TAGS, starterSpec } from "../src/shared/mograph/spec.js";
import type { MographStoryboard, StoryboardDraft, StoryboardRevision } from "../src/shared/mograph/storyboard.js";
import type { MographEvent, MographEventIpc, MographProjectView } from "../src/shared/mograph/types.js";
import { MographWorkspace } from "../src/renderer/src/mograph/MographWorkspace.js";

vi.mock("../src/renderer/src/mograph/StageView.js", () => ({ StageView: () => null }));

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
// (jsdom has no scrolling; the transcript keeps its newest line in view.)
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;

const BOARD: StoryboardDraft = {
  shots: [
    { id: "intro", startMs: 0, endMs: 1200, read: "Metro lines light up", visual: "A dark map; the lines draw in" },
    { id: "route", startMs: 1200, endMs: 5000, read: "Your route in one line", say: "Pick a start and a goal." },
    { id: "logo", startMs: 5000, endMs: 7000, read: "Metro: get there" },
  ],
  hookMs: 600,
  holdMs: 1000,
  style: "#101418 background, 64 px titles, lines 6 px, power2.out over 600 ms",
};
/** The same board with the route first. */
const SWAPPED: StoryboardDraft = {
  ...BOARD,
  shots: [
    { ...BOARD.shots[1], startMs: 0, endMs: 3800 },
    { ...BOARD.shots[0], startMs: 3800, endMs: 5000 },
    BOARD.shots[2],
  ],
};
const revision = (rev: number, d: StoryboardDraft = BOARD, by: "agent" | "artist" = "agent"): StoryboardRevision => ({ ...d, rev, at: "2026-12-05T10:00:00.000Z", by });
const proposed = (rev = 1): MographStoryboard => ({ status: "proposed", revisions: [revision(rev)] });
/** Approved, and the video built to it. */
const approved = (rev = 1): MographStoryboard => ({ status: "approved", revisions: [revision(rev)], approved: revision(rev), built: revision(rev) });
/** Approved, and the build stopped before it wrote anything. */
const unbuilt = (rev = 1): MographStoryboard => ({ status: "approved", revisions: [revision(rev)], approved: revision(rev) });
const changed = (): MographStoryboard => ({ status: "changed", revisions: [revision(1), revision(2, SWAPPED, "artist")], approved: revision(1), built: revision(1) });

function view(over: Partial<MographProjectView> = {}): MographProjectView {
  return { id: "p1", title: "Metro", updatedAt: "", rev: 1, spec: starterSpec("Metro"), versions: [], display: [], costs: [], exports: [], assets: [], assetBase: "asset://p1/", busy: false, storyboard: null, storyboardNeeded: true, useBrand: true, ...over };
}
/** A project whose video the assistant has built (7 s, like the board). */
function built(storyboard: MographStoryboard): MographProjectView {
  const spec = starterSpec("Metro");
  spec.meta.durationMs = 7000;
  return view({ spec, storyboard, storyboardNeeded: false, versions: [{ id: "v1", at: "2026-12-05T10:00:00.000Z", label: "Agent version", source: "agent" }] });
}

let host: HTMLElement;
let root: Root;
let listeners: Array<(e: MographEventIpc) => void>;
let current: MographProjectView;
const api = {
  listMographs: vi.fn(async () => [{ id: current.id, title: current.title, updatedAt: "" }]),
  openMograph: vi.fn(async () => current),
  createMograph: vi.fn(async () => current),
  onMographEvent: (fn: (e: MographEventIpc) => void) => {
    listeners.push(fn);
    return () => void (listeners = listeners.filter((l) => l !== fn));
  },
  saveMographSpec: vi.fn(async () => ({ ok: true, rev: 2 })),
  sendMograph: vi.fn(async () => true),
  stopMograph: vi.fn(),
  // As main answers: the board approved, and not built yet (the build request it starts builds it).
  approveMographStoryboard: vi.fn(async (_id: string, rev: number) => ({ storyboard: unbuilt(rev), sent: `Storyboard approved. Revision ${rev}: 3 shots, 7 s.` })),
  reorderMographStoryboard: vi.fn(async (_id: string, rev: number, order: string[]): Promise<MographStoryboard> => ({ status: "proposed", revisions: [revision(rev), revision(rev + 1, order[0] === "route" ? SWAPPED : BOARD, "artist")] })),
  discardMographStoryboardChange: vi.fn(async (): Promise<MographStoryboard> => ({ status: "approved", revisions: [revision(1), revision(2, SWAPPED, "artist"), revision(3, BOARD, "artist")], approved: revision(3, BOARD, "artist"), built: revision(1) })),
};

beforeEach(() => {
  listeners = [];
  for (const f of Object.values(api)) if (vi.isMockFunction(f)) f.mockClear();
  (window as unknown as { cascade: unknown }).cascade = api;
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function mount(v: MographProjectView): Promise<void> {
  current = v;
  await act(async () => root.render(createElement(MographWorkspace, { productionId: "prod-1", active: true, model: "test" })));
  await vi.waitFor(() => expect(host.querySelector('[data-testid="mograph-root"]')).not.toBeNull());
}
/** An event from main, as it arrives while the test's own click is being handled. */
const deliver = (event: MographEvent): void => listeners.forEach((l) => l({ projectId: "p1", event }));
/** An event from main, and what it starts (a project list reload when a request ends). */
const emit = (event: MographEvent): Promise<void> => act(async () => deliver(event));
const $ = <T extends Element = HTMLElement>(sel: string): T | null => host.querySelector<T>(sel);
const testId = <T extends Element = HTMLButtonElement>(id: string): T | null => $<T>(`[data-testid="${id}"]`);
const sideTab = (name: string): HTMLButtonElement => [...host.querySelectorAll<HTMLButtonElement>(".mg-side-tab")].find((b) => b.textContent!.startsWith(name))!;
const openBoard = (): void => act(() => sideTab("Storyboard").click());
const click = async (el: Element | null): Promise<void> => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
};
const cards = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="mograph-storyboard-shot"]')];
/** Each card as "id start–end (length): read". */
const shown = (): string[] => cards().map((c) => `${c.dataset.shot} ${c.querySelector(".mg-board-time")!.textContent} (${c.querySelector(".mg-board-len")!.textContent}): ${c.querySelector(".mg-board-read")!.textContent}`);
const cardOf = (id: string): HTMLElement => cards().find((c) => c.dataset.shot === id)!;
const typeInto = (el: HTMLTextAreaElement | HTMLInputElement, value: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** The Storyboard tab's "Request changes" box (the Assistant tab's composer): its words, typing in it, its button. */
const changesBox = (): HTMLElement => testId<HTMLElement>("mograph-storyboard-changes")!.querySelector<HTMLElement>('[role="textbox"]')!;
const changesText = (): string => changesBox().textContent ?? "";
const typeChanges = (value: string): void =>
  act(() => {
    const box = changesBox();
    box.textContent = value;
    const r = document.createRange();
    r.setStart(box.firstChild as Node, value.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const requestBtn = (): HTMLButtonElement => testId<HTMLElement>("mograph-storyboard-changes")!.querySelector<HTMLButtonElement>("button.send")!;

describe("the shot cards", () => {
  it("in the board's order, with their times, lengths, ids and reads; visual, say and the style are shown", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    expect(shown()).toEqual(["intro 0:00.00–0:01.20 (1.2 s): Metro lines light up", "route 0:01.20–0:05.00 (3.8 s): Your route in one line", "logo 0:05.00–0:07.00 (2 s): Metro: get there"]);
    expect(cardOf("intro").querySelector(".mg-board-id")!.textContent).toBe("intro");
    expect(cardOf("intro").textContent).toContain("A dark map; the lines draw in");
    expect(cardOf("route").textContent).toContain("Pick a start and a goal.");
    expect(testId("mograph-storyboard")!.textContent).toContain(BOARD.style!);
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Revision 1 · waiting for your approval");
  });

  it("▲▼ move a shot in a preview re-timed from 0; nothing is saved; Undo moves puts it back", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    expect(cardOf("intro").querySelector('[data-testid="mograph-storyboard-up"]')!.hasAttribute("disabled")).toBe(true);
    expect(cardOf("logo").querySelector('[data-testid="mograph-storyboard-down"]')!.hasAttribute("disabled")).toBe(true);
    expect(cardOf("intro").querySelector('[data-testid="mograph-storyboard-down"]')!.getAttribute("aria-label")).toBe("Move intro down");
    await click(cardOf("intro").querySelector('[data-testid="mograph-storyboard-down"]'));
    expect(shown()).toEqual(["route 0:00.00–0:03.80 (3.8 s): Your route in one line", "intro 0:03.80–0:05.00 (1.2 s): Metro lines light up", "logo 0:05.00–0:07.00 (2 s): Metro: get there"]);
    expect(api.reorderMographStoryboard).not.toHaveBeenCalled();
    // The route now opens the video: the hook warning says so.
    expect(testId("mograph-storyboard")!.textContent).toContain('"route" now opens the video');
    await click(testId("mograph-storyboard-undo-moves"));
    expect(shown().map((s) => s.split(" ")[0])).toEqual(["intro", "route", "logo"]);
    expect(testId("mograph-storyboard-keep-order")).toBeNull();
    expect(testId("mograph-storyboard-undo-moves")).toBeNull();
  });

  it("moved back to where it was: the same as the saved order again", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-up"]'));
    expect(testId("mograph-storyboard-keep-order")).not.toBeNull();
    await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-down"]'));
    expect(testId("mograph-storyboard-keep-order")).toBeNull();
    expect(testId("mograph-storyboard-approve")!.disabled).toBe(false);
  });

  it("Keep this order saves the new order once, as one revision", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-up"]'));
    await click(testId("mograph-storyboard-keep-order"));
    expect(api.reorderMographStoryboard).toHaveBeenCalledTimes(1);
    expect(api.reorderMographStoryboard).toHaveBeenCalledWith("p1", 1, ["route", "intro", "logo"]);
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Revision 2 · waiting for your approval");
    expect(shown().map((s) => s.split(" ")[0])).toEqual(["route", "intro", "logo"]);
    expect(testId("mograph-storyboard-keep-order")).toBeNull();
  });

  it("an order whose last shot is too short for the final hold is said, and cannot be kept", async () => {
    const short: StoryboardDraft = { ...BOARD, shots: [{ ...BOARD.shots[0], endMs: 700 }, { ...BOARD.shots[1], startMs: 700 }, BOARD.shots[2]] };
    await mount(view({ storyboard: { status: "proposed", revisions: [revision(1, short)] }, storyboardNeeded: false }));
    openBoard();
    await click(cardOf("logo").querySelector('[data-testid="mograph-storyboard-up"]'));
    expect(testId("mograph-storyboard-keep-order")!.disabled).toBe(false);
    await click(cardOf("intro").querySelector('[data-testid="mograph-storyboard-down"]'));
    await click(cardOf("intro").querySelector('[data-testid="mograph-storyboard-down"]'));
    expect(cards().map((c) => c.dataset.shot)).toEqual(["logo", "route", "intro"]);
    expect(testId("mograph-storyboard")!.textContent).toContain('"intro" now ends the video, but it lasts 0.7 s');
    expect(testId("mograph-storyboard-keep-order")!.disabled).toBe(true);
    expect(api.reorderMographStoryboard).not.toHaveBeenCalled();
  });

  it("a click on a card puts the playhead at the shot's start once there is a video", async () => {
    await mount(built(approved()));
    openBoard();
    await click(cardOf("route"));
    expect(testId("mograph-time")!.textContent).toMatch(/^0:01\.20 \/ 0:07\.00/);
  });

  it("before there is a video, a card is not a way to the timeline", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    expect(cardOf("route").classList.contains("seekable")).toBe(false);
    await click(cardOf("route"));
    expect(testId("mograph-time")!.textContent).toMatch(/^0:00\.00/);
  });
});

describe("approving", () => {
  it("Approve is off while the assistant works and while the order shown is not saved", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    const approve = (): HTMLButtonElement => testId("mograph-storyboard-approve")!;
    expect(approve().disabled).toBe(false);
    await emit({ type: "busy", busy: true });
    expect(approve().disabled).toBe(true);
    expect(cardOf("route").querySelector<HTMLButtonElement>('[data-testid="mograph-storyboard-up"]')!.disabled).toBe(true);
    // The box shows Stop in place of Request changes, as the Assistant tab's does.
    expect(testId<HTMLElement>("mograph-storyboard-changes")!.querySelector("button.send")).toBeNull();
    expect(testId<HTMLElement>("mograph-storyboard-changes")!.querySelector("button.stop")!.textContent).toBe("Stop");
    await emit({ type: "busy", busy: false });
    expect(approve().disabled).toBe(false);
    await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-up"]'));
    expect(approve().disabled).toBe(true);
  });

  it("an approved board has nothing to approve", async () => {
    await mount(built(approved()));
    openBoard();
    expect(testId("mograph-storyboard-approve")!.disabled).toBe(true);
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Approved (revision 1)");
  });

  it("saves a hand edit first, then approves; the app's message is the user's bubble and the assistant is working", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    typeInto(testId<HTMLInputElement>("mograph-length")!, "6");
    openBoard();
    await click(testId("mograph-storyboard-approve"));
    expect(api.saveMographSpec).toHaveBeenCalledTimes(1);
    expect(api.approveMographStoryboard).toHaveBeenCalledWith("p1", 1);
    expect(api.saveMographSpec.mock.invocationCallOrder[0]).toBeLessThan(api.approveMographStoryboard.mock.invocationCallOrder[0]);
    expect($(".mg-chat")!.textContent).toContain("Storyboard approved. Revision 1: 3 shots, 7 s.");
    expect($(".mg-composer .stop")).not.toBeNull();
    // (Main answers with the board not built yet: the request it started builds it. Review 2, 2026-12-05.)
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Approved (revision 1) · being built");
  });

  it("the message goes before what the assistant says, even when that arrives before the answer", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    api.approveMographStoryboard.mockImplementationOnce(async (_id: string, rev: number) => {
      deliver({ type: "busy", busy: true });
      deliver({ type: "agent", event: { type: "text-delta", text: "Building it now." } });
      return { storyboard: approved(rev), sent: "Storyboard approved. Revision 1." };
    });
    await click(testId("mograph-storyboard-approve"));
    const text = $(".mg-chat")!.textContent!;
    expect(text.indexOf("Storyboard approved. Revision 1.")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Storyboard approved. Revision 1.")).toBeLessThan(text.indexOf("Building it now."));
  });

  it("a request that ended before the answer arrived: the transcript main sends is shown, once, and nothing stays busy", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    api.approveMographStoryboard.mockImplementationOnce(async (_id: string, rev: number) => {
      const sent = "Storyboard approved. Revision 1.";
      current = { ...current, storyboard: approved(rev), display: [{ kind: "user", text: sent }, { kind: "notice", text: "No model is selected." }] };
      deliver({ type: "busy", busy: true });
      deliver({ type: "busy", busy: false });
      return { storyboard: approved(rev), sent };
    });
    await click(testId("mograph-storyboard-approve"));
    // (No cost event: main sends one only when a model was called. Review 2026-12-05.)
    await vi.waitFor(() => expect($(".mg-chat")!.textContent).toContain("No model is selected."));
    expect($(".mg-chat")!.textContent!.split("Storyboard approved. Revision 1.").length - 1).toBe(1);
    expect($(".mg-composer .stop")).toBeNull();
  });

  it("an approved board the video is not built to yet: Approve builds it again (review 2026-12-05)", async () => {
    await mount(built(unbuilt()));
    openBoard();
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Approved (revision 1) · not built yet");
    const approve = testId("mograph-storyboard-approve")!;
    expect(approve.disabled).toBe(false);
    expect(approve.textContent).toBe("Build it");
    expect(approve.title).toBe("The video was not built to this storyboard yet (the build stopped or failed). Build it now.");
    await click(approve);
    expect(api.approveMographStoryboard).toHaveBeenCalledWith("p1", 1);
  });

  it("while the build runs, the board says it is being built, not that the build stopped or failed (review 2, 2026-12-05)", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    api.approveMographStoryboard.mockImplementationOnce(async (_id: string, rev: number) => {
      deliver({ type: "busy", busy: true });
      return { storyboard: unbuilt(rev), sent: "Storyboard approved. Revision 1." };
    });
    await click(testId("mograph-storyboard-approve"));
    const status = (): HTMLElement => testId<HTMLElement>("mograph-storyboard-status")!;
    const approve = (): HTMLButtonElement => testId("mograph-storyboard-approve")!;
    expect(status().textContent).toBe("Approved (revision 1) · being built");
    expect(status().className).not.toBe("mg-warn");
    expect([approve().textContent, approve().disabled]).toEqual(["Approve", true]);
    expect(approve().title).not.toMatch(/stopped or failed/);
    // It ended without a build: now it says so, and Build it is there.
    await emit({ type: "busy", busy: false });
    expect(status().textContent).toBe("Approved (revision 1) · not built yet");
    expect(status().className).toBe("mg-warn");
    expect([approve().textContent, approve().disabled]).toEqual(["Build it", false]);
    // Built by the next one.
    await click(approve());
    await emit({ type: "busy", busy: true });
    await emit({ type: "storyboard", storyboard: approved(1), storyboardNeeded: false });
    await emit({ type: "busy", busy: false });
    expect(status().textContent).toBe("Approved (revision 1)");
    expect([approve().textContent, approve().disabled]).toEqual(["Approve", true]);
  });

  it("refused (the board changed): the reason in the panel, no bubble, not busy", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    api.approveMographStoryboard.mockRejectedValueOnce(new Error("Error invoking remote method 'mograph:approveStoryboard': Error: The storyboard changed. Look at the new one first."));
    await click(testId("mograph-storyboard-approve"));
    expect(testId("mograph-storyboard")!.querySelector(".mg-error")!.textContent).toBe("The storyboard changed. Look at the new one first.");
    expect($(".mg-chat")!.textContent).not.toContain("Storyboard approved");
    expect($(".mg-composer .stop")).toBeNull();
    expect(testId("mograph-storyboard-approve")!.disabled).toBe(false);
  });
});

describe("asking for changes, and discarding them", () => {
  it("Request changes sends the words as a change to the storyboard", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    // The Assistant tab's box, marked with what the message is about.
    const box = testId<HTMLElement>("mograph-storyboard-changes")!;
    expect(box.classList.contains("assistant-composer")).toBe(true);
    expect(box.querySelector(".mg-board-about-chip")!.textContent).toBe("About the storyboard · revision 1");
    expect(requestBtn().textContent).toBe("Request changes");
    expect(requestBtn().disabled).toBe(true);
    typeChanges("  make the logo shot longer ");
    await click(requestBtn());
    expect(api.sendMograph).toHaveBeenCalledTimes(1);
    expect(api.sendMograph.mock.calls[0]).toEqual(["p1", "Change the storyboard: make the logo shot longer"]);
    expect(changesText()).toBe("");
  });

  it("Discard change is there only for a change waiting for approval, and lists what the change does", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    expect(testId("mograph-storyboard-discard")).toBeNull();
    await emit({ type: "storyboard", storyboard: approved(), storyboardNeeded: false });
    expect(testId("mograph-storyboard-discard")).toBeNull();
    await emit({ type: "storyboard", storyboard: changed(), storyboardNeeded: false });
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Revision 2 · changed since approval");
    const diff = testId("mograph-storyboard-diff")!.textContent!;
    expect(diff).toContain("route: moved, 0:01.20–0:05.00 → 0:00.00–0:03.80");
    expect(diff).toContain("intro: moved, 0:00.00–0:01.20 → 0:03.80–0:05.00");
    expect(diff).not.toContain("logo");
    await click(testId("mograph-storyboard-discard"));
    expect(api.discardMographStoryboardChange).toHaveBeenCalledWith("p1");
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Approved (revision 3)");
    expect(testId("mograph-storyboard-discard")).toBeNull();
  });
});

describe("what the panel keeps, and what it says (review 2026-12-05)", () => {
  it("keeps moves not saved yet and the words being typed when the user looks at another tab", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-up"]'));
    typeChanges("longer logo");
    // Not sent while the order shown is not saved, and the button says why.
    expect(requestBtn().disabled).toBe(true);
    expect(requestBtn().title).toBe("Keep or undo your moves first.");
    act(() => sideTab("Assistant").click());
    openBoard();
    expect(cards().map((c) => c.dataset.shot)).toEqual(["route", "intro", "logo"]);
    expect(testId("mograph-storyboard-keep-order")).not.toBeNull();
    expect(changesText()).toBe("longer logo");
  });

  it("does not carry them over to another project", async () => {
    const other: MographProjectView = { ...view({ storyboard: proposed(), storyboardNeeded: false }), id: "p2", title: "Other" };
    const first = view({ storyboard: proposed(), storyboardNeeded: false });
    api.listMographs.mockImplementation(async () => [{ id: "p1", title: "Metro", updatedAt: "" }, { id: "p2", title: "Other", updatedAt: "" }]);
    api.openMograph.mockImplementation(async (id?: string) => (id === "p2" ? other : first));
    try {
      await mount(first);
      // The list is the production's own videos.
      expect(api.listMographs).toHaveBeenCalledWith("prod-1");
      expect(api.listMographs.mock.calls.every((c: unknown[]) => c[0] === "prod-1")).toBe(true);
      openBoard();
      await click(cardOf("route").querySelector('[data-testid="mograph-storyboard-up"]'));
      typeChanges("longer logo");
      // Another video, from the header's video menu.
      await click(testId("mograph-video-menu"));
      const pick = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => b.textContent!.includes("Other"));
      await click(pick!);
      await vi.waitFor(() => expect(testId<HTMLElement>("mograph-root")!.dataset.projectId).toBe("p2"));
      openBoard();
      expect(cards().map((c) => c.dataset.shot)).toEqual(["intro", "route", "logo"]);
      expect(testId("mograph-storyboard-keep-order")).toBeNull();
      expect(changesText()).toBe("");
    } finally {
      api.listMographs.mockImplementation(async () => [{ id: current.id, title: current.title, updatedAt: "" }]);
      api.openMograph.mockImplementation(async () => current);
    }
  });

  it("Request changes answered without a new revision: the tab says so and leads to the answer", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    typeChanges("make the logo shot longer");
    await click(requestBtn());
    expect(testId("mograph-storyboard-answer")).toBeNull();
    await emit({ type: "busy", busy: true });
    expect(testId<HTMLElement>("mograph-storyboard-answer")).toBeNull();
    await emit({ type: "busy", busy: false });
    const answer = testId<HTMLElement>("mograph-storyboard-answer")!;
    expect(answer.textContent).toBe("No new revision: the assistant answered in the Assistant tab. Read it");
    await click(answer.querySelector("button"));
    expect(sideTab("Assistant").getAttribute("aria-selected")).toBe("true");
    // Answered with a new revision: that is the answer, shown here.
    openBoard();
    typeChanges("shorter");
    await click(requestBtn());
    await emit({ type: "busy", busy: true });
    await emit({ type: "storyboard", storyboard: { status: "proposed", revisions: [revision(1), revision(2, SWAPPED)] }, storyboardNeeded: false });
    await emit({ type: "busy", busy: false });
    expect(testId("mograph-storyboard-answer")).toBeNull();
    expect(testId("mograph-storyboard-status")!.textContent).toBe("Revision 2 · waiting for your approval");
  });

  it("the answer's notice goes once another request starts, and does not come back after it (review 2, 2026-12-05)", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    typeChanges("is the logo shot long enough?");
    await click(requestBtn());
    await emit({ type: "busy", busy: true });
    await emit({ type: "busy", busy: false });
    expect(testId("mograph-storyboard-answer")).not.toBeNull();
    // Approved as it is: no new revision, and the build request has nothing to do with the question.
    await click(testId("mograph-storyboard-approve"));
    await emit({ type: "busy", busy: true });
    expect(testId("mograph-storyboard-answer")).toBeNull();
    await emit({ type: "storyboard", storyboard: approved(1), storyboardNeeded: false });
    await emit({ type: "busy", busy: false });
    expect(testId("mograph-storyboard-answer")).toBeNull();
    // A message in the chat is another request too.
    await emit({ type: "busy", busy: true });
    await emit({ type: "busy", busy: false });
    expect(testId("mograph-storyboard-answer")).toBeNull();
  });

  it("colours a shot as the timeline colours its folder: by its tag, or not at all; by its place only before there is a video", async () => {
    const tagged = built(approved());
    tagged.spec.folders = { intro: { out: 1200, colorTag: "red" }, route: { in: 1200, out: 5000 }, logo: { in: 5000 } };
    await mount(tagged);
    openBoard();
    const tag = (id: string): string => cardOf(id).style.getPropertyValue("--tag");
    expect(tag("intro")).toBe(COLOR_TAGS.red);
    expect(tag("route")).toBe("var(--text-dim)");
    expect(tag("logo")).toBe("var(--text-dim)");
    act(() => root.unmount());
    root = createRoot(host);
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    openBoard();
    expect(cards().map((c) => c.style.getPropertyValue("--tag"))).toEqual(Object.values(COLOR_TAGS).slice(0, 3));
  });
});

describe("the tab, the chat and the page", () => {
  it("the dot and the counts are kept whole; in a narrow panel the tab's name gives way (review 2026-12-05)", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    const parts = (name: string): [string, string] => [sideTab(name).querySelector(".mg-side-tab-name")!.textContent!, sideTab(name).querySelector(".mg-side-tab-badge")?.textContent ?? ""];
    expect(parts("Storyboard")).toEqual(["Storyboard", " •"]);
    expect(parts("Versions")).toEqual(["Versions", " (0)"]);
    expect(parts("Assets")).toEqual(["Assets", " (0)"]);
    expect(parts("Export")).toEqual(["Export", ""]);
    const css = fs.readFileSync(path.resolve(__dirname, "../src/renderer/src/mograph/mograph.css"), "utf8");
    expect(css).toMatch(/\.mg-side-tab-name \{[^}]*text-overflow: ellipsis/);
    expect(css).toMatch(/\.mg-side-tab-badge \{[^}]*flex-shrink: 0/);
  });

  it("no storyboard yet: the empty state says where it comes from", async () => {
    await mount(view());
    openBoard();
    expect(testId("mograph-storyboard")!.textContent).toContain("No storyboard yet. Describe the video in the Assistant tab; it proposes a shot list here for your approval.");
    expect(testId("mograph-storyboard-approve")).toBeNull();
    expect(cards()).toEqual([]);
  });

  it("the tab follows Assistant; a dot and a title while a revision waits; it opens when a request ends with a new one", async () => {
    await mount(view());
    expect([...host.querySelectorAll(".mg-side-tab")].map((t) => t.textContent)).toEqual(["Assistant", "Storyboard", "Assets (0)", "Versions (0)", "Export", "Refine"]);
    await emit({ type: "busy", busy: true });
    await emit({ type: "storyboard", storyboard: proposed(), storyboardNeeded: false });
    expect(sideTab("Storyboard").textContent).toBe("Storyboard •");
    expect(sideTab("Storyboard").title).toBe("Storyboard: waiting for your approval");
    expect(sideTab("Assistant").getAttribute("aria-selected")).toBe("true");
    await emit({ type: "busy", busy: false });
    expect(sideTab("Storyboard").getAttribute("aria-selected")).toBe("true");
    expect(testId("mograph-storyboard")).not.toBeNull();
    // Back in the chat, a request that adds no revision leaves the tabs alone.
    act(() => sideTab("Assistant").click());
    await emit({ type: "busy", busy: true });
    await emit({ type: "busy", busy: false });
    expect(sideTab("Assistant").getAttribute("aria-selected")).toBe("true");
    await emit({ type: "storyboard", storyboard: approved(), storyboardNeeded: false });
    expect(sideTab("Storyboard").textContent).toBe("Storyboard");
  });

  it("a project opened with a revision waiting does not jump to the tab", async () => {
    await mount(view({ storyboard: proposed(), storyboardNeeded: false }));
    await emit({ type: "busy", busy: true });
    await emit({ type: "busy", busy: false });
    expect(sideTab("Assistant").getAttribute("aria-selected")).toBe("true");
  });

  it("the chat says a revision waits, and Review opens it", async () => {
    await mount(view({ storyboard: proposed(2), storyboardNeeded: false }));
    const line = testId<HTMLElement>("mograph-storyboard-waiting")!;
    expect(line.textContent).toBe("Storyboard revision 2 waits for your approval · Review");
    await click(line.querySelector("button"));
    expect(sideTab("Storyboard").getAttribute("aria-selected")).toBe("true");
    await emit({ type: "storyboard", storyboard: approved(2), storyboardNeeded: false });
    expect(testId("mograph-storyboard-waiting")).toBeNull();
  });

  it("the chat's first screen says the first answer is a storyboard to approve", async () => {
    await mount(view());
    expect($(".mg-chat-empty")!.textContent).toMatch(/storyboard/i);
  });

  it("data-storyboard says where the board is, with the project's id", async () => {
    await mount(view());
    const page = (): HTMLElement => testId<HTMLElement>("mograph-root")!;
    expect([page().dataset.storyboard, page().dataset.projectId]).toEqual(["needed", "p1"]);
    await emit({ type: "storyboard", storyboard: proposed(), storyboardNeeded: false });
    expect(page().dataset.storyboard).toBe("proposed");
    await emit({ type: "storyboard", storyboard: approved(), storyboardNeeded: false });
    expect(page().dataset.storyboard).toBe("approved");
    await emit({ type: "storyboard", storyboard: changed(), storyboardNeeded: false });
    expect(page().dataset.storyboard).toBe("changed");
  });

  it("a video made before storyboards: none", async () => {
    await mount(view({ storyboard: null, storyboardNeeded: false }));
    expect(testId<HTMLElement>("mograph-root")!.dataset.storyboard).toBe("none");
  });
});
