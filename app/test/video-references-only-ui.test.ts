/**
 * Storyboard (classic) side of "Generate video from the prompt's references
 * alone": the board card's video button no longer waits for a frame, and the
 * Generate video dialog follows the shared rule (`planVideoInputs`) — a shot
 * with no frame can submit once its prompt plugs in a reference, and says why
 * it can't otherwise, before anything is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BoardCard, VideoGenModal } from "../src/renderer/src/components/production/boards.js";
import type { OpenArtModelChoice, Production, ProductionShot, VideoGenOptions } from "../src/shared/ipc.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

// Every bridge call the dialog makes on mount resolves to "nothing to say".
(window as unknown as { cascade: unknown }).cascade = new Proxy({}, { get: () => () => Promise.resolve(null) });

let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  container.remove();
});

const prod = {
  meta: { id: "p1", name: "T", folder: "", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
  currentStep: 3,
  scenes: [],
  characters: [],
  products: [],
  references: [{ id: "r1", name: "Hero", imagePath: "references/hero.png", shotIds: [] }],
} as unknown as Production;

const models: OpenArtModelChoice[] = [{ id: "omni-x", displayName: "Omni X", description: "", videoInput: true } as OpenArtModelChoice];

const frameless = (): ProductionShot => ({ id: "shot-1", number: "0100", audio: "", visual: "" });
const framed = (): ProductionShot => ({ ...frameless(), artwork: "boards/0100.jpg" });

function renderDialog(shot: ProductionShot, prompt: string, onSubmit = vi.fn()) {
  root = createRoot(container);
  act(() => {
    root!.render(createElement(VideoGenModal, { shot, prod, models, prompt, onShotField: () => {}, onClose: () => {}, onSubmit }));
  });
  return {
    go: container.querySelector("button.prod-edit-go") as HTMLButtonElement,
    label: container.querySelector(".prod-video-frame-label")?.textContent ?? "",
    refusal: container.querySelector(".prod-video-refusal")?.textContent ?? null,
    onSubmit,
  };
}

describe("Generate video dialog, shot with no frame", () => {
  it("submits once the prompt plugs in a reference, and says the video is made from the references alone", () => {
    const d = renderDialog(frameless(), "@[Hero] waves at the camera");
    expect(d.label).toContain("No source frame — this shot has no frame yet, so the video is made from the prompt's references alone");
    expect(d.refusal).toBeNull();
    expect(d.go.disabled).toBe(false);
    act(() => { d.go.click(); });
    expect(d.onSubmit).toHaveBeenCalledTimes(1);
    const sent = d.onSubmit.mock.calls[0][0] as VideoGenOptions;
    expect(sent.prompt).toBe("@[Hero] waves at the camera");
    // The renderer never decides "no source": main does, from the same rule.
    expect(sent).not.toHaveProperty("withoutSource");
  });

  it("with no reference in the prompt, keeps Generate off and says what's missing", () => {
    const d = renderDialog(frameless(), "camera pans left, leaves drift");
    expect(d.go.disabled).toBe(true);
    expect(d.refusal).toBe("Generate or import a frame for this shot first — the frame is the video's source — or add a reference (@) to the prompt to make the video from references alone.");
  });

  it("a chip that names no reference doesn't count", () => {
    const d = renderDialog(frameless(), "@[Nobody] waves");
    expect(d.go.disabled).toBe(true);
    expect(d.refusal).toContain("add a reference (@)");
  });

  it("@[source] with no frame behind it is called out", () => {
    const d = renderDialog(frameless(), "@[source]\n\n@[Hero] recreates this");
    expect(d.go.disabled).toBe(true);
    expect(d.refusal).toBe("The video prompt cites @[source], but this shot has no frame for it to stand for. Remove @[source] to make the video from the prompt's references alone, or generate or import a frame first.");
  });
});

describe("Generate video dialog, shot with a frame (unchanged)", () => {
  it("the frame is the source and a prompt with no reference still submits", () => {
    const d = renderDialog(framed(), "camera pans left, leaves drift");
    expect(d.label).toContain("Source frame — the full-resolution version is sent as the video's primary reference.");
    expect(d.refusal).toBeNull();
    expect(d.go.disabled).toBe(false);
  });
});

describe("board card video button", () => {
  function renderCard(shot: ProductionShot, onVideo = vi.fn()) {
    root = createRoot(container);
    act(() => {
      root!.render(createElement(BoardCard, {
        prod, shot, bust: 0, regenerating: false, videoBusy: false,
        onRegenerate: () => {}, onImport: () => {}, onEdit: () => {}, onVideo,
        onTextChange: () => {}, showScript: false, onPromptFocus: () => {}, selected: false,
        onDropFrame: () => {}, onPromoteHistory: () => {},
      }));
    });
    return { button: container.querySelector("button.prod-board-video") as HTMLButtonElement, onVideo };
  }

  it("opens the dialog for a shot with no frame yet, and says what the video will be made from", () => {
    const c = renderCard(frameless());
    expect(c.button.disabled).toBe(false);
    expect(c.button.title).toBe("Generate a video from the prompt's references (this shot has no frame yet)");
    act(() => { c.button.click(); });
    expect(c.onVideo).toHaveBeenCalledWith("shot-1");
  });

  it("is still off while the frame is generating", () => {
    root = createRoot(container);
    act(() => {
      root!.render(createElement(BoardCard, {
        prod, shot: frameless(), bust: 0, regenerating: true, videoBusy: false,
        onRegenerate: () => {}, onImport: () => {}, onEdit: () => {}, onVideo: () => {},
        onTextChange: () => {}, showScript: false, onPromptFocus: () => {}, selected: false,
        onDropFrame: () => {}, onPromoteHistory: () => {},
      }));
    });
    expect((container.querySelector("button.prod-board-video") as HTMLButtonElement).disabled).toBe(true);
  });
});
