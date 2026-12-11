import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Production, ProductionShot } from "../src/shared/ipc.js";
import { BoardCard } from "../src/renderer/src/components/production/boards.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";
import { resetBoardThumbSchedulerForTests } from "../src/renderer/src/components/production/board-thumbs.js";

type BoardCardProps = Parameters<typeof BoardCard>[0];

// What is still rendering for a shot lives in the generation log now; the card
// is told through `pending` / `videoPending` / `arrivedTakes`, never the shot.
function makeShot(): ProductionShot {
  return { id: "shot1", number: "0100", audio: "", visual: "A hero walks." };
}

function makeProduction(shot: ProductionShot): Production {
  return {
    meta: {
      id: "prod1", name: "Pending clear", folder: "C:/test", stepDone: 3, shotCount: 1,
      createdAt: "2026-09-27T00:00:00Z", updatedAt: "2026-09-27T00:00:00Z",
    },
    currentStep: 3, visualStyle: "", styles: [], characters: [], products: [], references: [], status: {},
    scenes: [{ number: 1, title: "Scene 1", shots: [shot] }],
    assets: {
      scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music",
      videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models",
    },
  };
}

describe("BoardCard pending clear", () => {
  let host: HTMLDivElement;
  let root: Root;
  let restoreCascade: () => void;
  let prevRaf: unknown;
  let prevObserver: unknown;
  let prevConfirm: unknown;
  let confirmFn: () => boolean;
  const boardThumbnail = vi.fn(async () => null);
  const boardImageFull = vi.fn(async () => null);

  const baseProps = (shot: ProductionShot, extra: Partial<BoardCardProps> = {}): BoardCardProps => ({
    prod: makeProduction(shot), shot, bust: 0, regenerating: false, videoBusy: false,
    pending: false, videoPending: false,
    onRegenerate: vi.fn(), onImport: vi.fn(), onEdit: vi.fn(), onVideo: vi.fn(),
    onTextChange: vi.fn(), showScript: false, selected: false,
    onDropFrame: vi.fn(), onPromoteHistory: vi.fn(), onPromptFocus: vi.fn(),
    onDelete: vi.fn(),
    zoomOpen: null as never, onZoomChange: vi.fn(), onZoomNavigate: vi.fn(),
    ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetBoardThumbSchedulerForTests();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb();
      return 0;
    };
    prevObserver = (globalThis as Record<string, unknown>).IntersectionObserver;
    (globalThis as Record<string, unknown>).IntersectionObserver = class {
      constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.cb([{ isIntersecting: true }]); }
      unobserve() {}
      disconnect() {}
    };
    vi.stubGlobal("HTMLTextAreaElement", window.HTMLTextAreaElement);
    confirmFn = () => true;
    prevConfirm = Object.getOwnPropertyDescriptor(window, "confirm");
    Object.defineProperty(window, "confirm", {
      configurable: true, value: (...args: unknown[]) => confirmFn(...(args as [])),
    });
    const previous = Object.getOwnPropertyDescriptor(window, "cascade");
    Object.defineProperty(window, "cascade", {
      configurable: true, value: { boardThumbnail, boardImageFull },
    });
    restoreCascade = () => {
      if (previous) Object.defineProperty(window, "cascade", previous);
      else Reflect.deleteProperty(window, "cascade");
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    restoreCascade();
    (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as Record<string, unknown>).IntersectionObserver = prevObserver;
    if (prevConfirm) Object.defineProperty(window, "confirm", prevConfirm);
    else Reflect.deleteProperty(window, "confirm");
    vi.unstubAllGlobals();
  });

  async function renderCard(props: BoardCardProps) {
    await act(async () => {
      root.render(createElement("div", null, createElement(BoardCard, props), createElement(ConfirmHost)));
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  function openMenu() {
    const figure = host.querySelector("figure.prod-board");
    expect(figure, "board figure").not.toBeNull();
    act(() => {
      figure!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
  }

  function menuItem(label: string): HTMLButtonElement | null {
    for (const el of host.querySelectorAll<HTMLButtonElement>(".session-context-menu .ctx-item")) {
      if (el.textContent?.trim() === label) return el;
    }
    return null;
  }

  it("shows the pending badge and fetch icon only while the shot is pending", async () => {
    const shot = makeShot();
    await renderCard(baseProps(shot, { pending: true }));
    expect(host.querySelector(".prod-board-pending")?.textContent?.trim()).toBe("pending");
    expect(host.querySelector("button.prod-board-recheck")).not.toBeNull();

    // No row of the shot is left to fetch (the last one landed, failed or was
    // stopped): BOTH the badge and the fetch icon go — they share the one flag.
    await renderCard(baseProps(shot, { pending: false }));
    expect(host.querySelector(".prod-board-pending")).toBeNull();
    expect(host.querySelector("button.prod-board-recheck")).toBeNull();
  });

  it("the fetch icons call back with the shot id (every row of that kind is fetched)", async () => {
    const onRecheck = vi.fn();
    const onRecheckVideo = vi.fn();
    await renderCard(baseProps(makeShot(), { pending: true, videoPending: true, onRecheck, onRecheckVideo }));
    await act(async () => { (host.querySelector("button.prod-board-recheck:not(.prod-board-recheck-video)") as HTMLButtonElement).click(); });
    expect(onRecheck).toHaveBeenCalledWith("shot1");
    expect(onRecheckVideo).not.toHaveBeenCalled();
    await act(async () => { (host.querySelector("button.prod-board-recheck-video") as HTMLButtonElement).click(); });
    expect(onRecheckVideo).toHaveBeenCalledWith("shot1");
  });

  it("right-click offers Stop tracking the frame and calls back with (shotId, image) on confirm", async () => {
    const onClearPending = vi.fn();
    await renderCard(baseProps(makeShot(), { pending: true, onClearPending }));
    openMenu();
    // The old wording said the job was cleared; it is only no longer tracked.
    expect(menuItem("Clear pending frame…")).toBeNull();
    const item = menuItem("Stop tracking the frame…");
    expect(item, "Stop tracking the frame menu item").not.toBeNull();
    await act(async () => { item!.click(); });
    expect(document.body.textContent).toContain("Stop tracking the frame still rendering for Shot 0100?");
    const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Stop tracking");
    expect(confirmBtn, "confirm dialog button").not.toBeNull();
    await act(async () => { confirmBtn!.click(); });
    expect(onClearPending).toHaveBeenCalledWith("shot1", "image");
  });

  it("cancelling the confirm leaves the pending job alone", async () => {
    const onClearPending = vi.fn();
    await renderCard(baseProps(makeShot(), { pending: true, onClearPending }));
    openMenu();
    const item = menuItem("Stop tracking the frame…");
    expect(item, "Stop tracking the frame menu item").not.toBeNull();
    await act(async () => { item!.click(); });
    const cancelBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel");
    expect(cancelBtn, "confirm dialog cancel").not.toBeNull();
    await act(async () => { cancelBtn!.click(); });
    expect(onClearPending).not.toHaveBeenCalled();
  });

  it("a pending video offers Stop tracking the video with the video kind", async () => {
    const onClearPending = vi.fn();
    await renderCard(baseProps(makeShot(), { pending: false, videoPending: true, onClearPending }));
    expect(host.querySelector(".prod-board-pending-video")).not.toBeNull();
    openMenu();
    expect(menuItem("Stop tracking the frame…")).toBeNull();
    const item = menuItem("Stop tracking the video…");
    expect(item, "Stop tracking the video menu item").not.toBeNull();
    await act(async () => { item!.click(); });
    const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Stop tracking");
    expect(confirmBtn, "confirm dialog button").not.toBeNull();
    await act(async () => { confirmBtn!.click(); });
    expect(onClearPending).toHaveBeenCalledWith("shot1", "video");
  });

  it("marks a take that arrived unselected, and a click on the mark says it was seen", async () => {
    const onAcknowledgeArrived = vi.fn();
    const onPromptFocus = vi.fn();
    await renderCard(baseProps(makeShot(), { arrivedTakes: 1, onAcknowledgeArrived, onPromptFocus }));
    const mark = host.querySelector("button.prod-board-arrived") as HTMLButtonElement | null;
    expect(mark, "new take mark").not.toBeNull();
    expect(mark!.textContent?.trim()).toBe("new take");
    expect(mark!.title).toContain("A result that was still rendering came in and joined its node's takes. It was not selected, because something newer was asked of that node since.");
    await act(async () => { mark!.click(); });
    expect(onAcknowledgeArrived).toHaveBeenCalledTimes(1);
    expect(onAcknowledgeArrived).toHaveBeenCalledWith("shot1");
    // The mark is its own control: clicking it does not also select the card.
    expect(onPromptFocus).not.toHaveBeenCalled();

    await renderCard(baseProps(makeShot(), { arrivedTakes: 3, onAcknowledgeArrived }));
    expect(host.querySelector("button.prod-board-arrived")?.textContent?.trim()).toBe("3 new takes");
  });

  it("shows no new take mark when nothing arrived", async () => {
    await renderCard(baseProps(makeShot(), { pending: true, videoPending: true }));
    expect(host.querySelector(".prod-board-arrived")).toBeNull();
  });

  it("right-click Delete shot confirms, then calls onDelete with the shot id", async () => {
    const onDelete = vi.fn();
    await renderCard(baseProps(makeShot(), { onDelete }));
    openMenu();
    const item = menuItem("Delete shot…");
    expect(item, "Delete shot menu item").not.toBeNull();
    await act(async () => { item!.click(); });
    const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete");
    expect(confirmBtn, "confirm dialog Delete button").not.toBeNull();
    await act(async () => { confirmBtn!.click(); });
    expect(onDelete).toHaveBeenCalledWith("shot1");
  });

  it("right-click Delete shot on a blank shot deletes without a confirm", async () => {
    const onDelete = vi.fn();
    const blank = { ...makeShot(), visual: "" };
    await renderCard(baseProps(blank, { pending: false, onDelete }));
    openMenu();
    const item = menuItem("Delete shot…");
    expect(item, "Delete shot menu item").not.toBeNull();
    await act(async () => { item!.click(); });
    expect(onDelete).toHaveBeenCalledWith("shot1");
  });

  it("offers no stop tracking items when nothing is pending", async () => {
    await renderCard(baseProps(makeShot(), { pending: false, videoPending: false, onClearPending: vi.fn() }));
    openMenu();
    expect(menuItem("Stop tracking the frame…")).toBeNull();
    expect(menuItem("Stop tracking the video…")).toBeNull();
    // The menu itself still opens (Delete shot… is always there).
    expect(menuItem("Delete shot…")).not.toBeNull();
  });
});
