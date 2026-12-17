/**
 * Shot Sequence storyboard flow (Spec 06): shift-click range selection over the
 * board cards, the "Create Shot Sequence" strip that pops up underneath, and
 * the accent bar that appears under the created span (Open Sequence, enable/
 * disable, right-click accent, delete with its preserve-the-video confirm).
 *
 * The bar layer positions from measured card rects, so the card geometry is
 * stubbed here (jsdom returns zeroed rects) — two columns, two rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

// Card geometry: [s1 s2 / s3 s4] as a 2-column grid of 180x120 cards with 20px
// gaps — enough for `sequenceBarSpans` to derive real per-row spans.
const CARD_RECTS: Record<string, { left: number; top: number; right: number; bottom: number }> = {
  s1: { left: 0, top: 0, right: 180, bottom: 120 },
  s2: { left: 200, top: 0, right: 380, bottom: 120 },
  s3: { left: 0, top: 140, right: 180, bottom: 260 },
  s4: { left: 200, top: 140, right: 380, bottom: 260 },
};
const ZERO = { left: 0, top: 0, right: 0, bottom: 0 };
(HTMLElement.prototype as unknown as { getBoundingClientRect(): DOMRect }).getBoundingClientRect = function (this: HTMLElement) {
  const r = CARD_RECTS[this.dataset?.shotId ?? ""] ?? ZERO;
  return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) } as DOMRect;
};

let disk: Record<string, unknown> | null = null;
const savedProds: Array<Record<string, unknown>> = [];
const deletedSequenceIds: string[] = [];
const styleFrameExportCalls: Array<{ productionId: string; shotIds: string[] }> = [];

function freshProd(): Record<string, unknown> {
  return {
    meta: { id: "p1", name: "Test production", folder: "C:/test", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stepDone: 3, shotCount: 4 },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "Scene 1", shots: [
      { id: "s1", number: "0100", audio: "", visual: "A hero walks." },
      { id: "s2", number: "0200", audio: "", visual: "The door opens." },
      { id: "s3", number: "0300", audio: "", visual: "A storm gathers." },
      { id: "s4", number: "0400", audio: "", visual: "Dawn breaks." },
    ] }],
    characters: [],
    products: [],
    references: [],
    referenceCategories: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicEnabled: false,
    magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
  };
}

function cascadeMock(): Record<string, unknown> {
  const stub = () => Promise.resolve();
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    videoEndFrameModels: async () => [],
    getOpenArtCredits: async () => null,
    listProductions: async () => [{ id: "p1", name: "Test production", folder: "C:/test", shotCount: 4, stepDone: 3, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async () => disk,
    saveProduction: async (p: Record<string, unknown>) => { disk = JSON.parse(JSON.stringify(p)) as Record<string, unknown>; savedProds.push(disk); },
    deleteShotSequence: async (_id: string, sequenceId: string) => {
      deletedSequenceIds.push(sequenceId);
      if (disk) {
        const seqs = (disk.shotSequences as Array<{ id: string }> | undefined) ?? [];
        (disk as { shotSequences?: unknown }).shotSequences = seqs.filter((s) => s.id !== sequenceId);
      }
      return disk;
    },
    addReferenceImage: async (_id: string, name: string) => ({ path: `references/${name}` }),
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    getBoardPrompt: async () => "",
    updateBoardPrompt: async () => null,
    generateBoards: stub, regenerateBoards: stub, exportBoardPrompts: stub, saveBoardPrompts: stub,
    importBoards: stub, pickBoardImages: stub, editBoard: stub,
    generateFrameNode: stub, generateVideoNode: stub, generateEditNode: stub,
    applyGraphOutput: stub, applyGraphRefOutput: stub,
    addReferenceMedia: stub, removeReferenceFile: stub,
    importVoiceover: stub, voiceoverFile: stub, importMusic: stub, musicFile: stub,
    pickReferenceImage: stub, refineStylePrompt: stub, styleFromImage: stub,
    generateMagicPrompts: stub, setMagicEnabled: stub, ingestScript: stub, createProduction: stub,
    removeProduction: stub, pickProductionFolder: stub, pickScriptFile: stub,
    reorderShot: stub, promoteBoardHistory: stub, recheckBoard: stub, removeVideo: stub,
    exportStyleFramePdf: async (productionId: string, opts: { shotIds: string[] }) => {
      styleFrameExportCalls.push({ productionId, shotIds: [...opts.shotIds] });
      return { filePath: "C:/test/out/Test-production-style-frames.pdf", exported: opts.shotIds.length, skipped: 0 };
    },
  };
}

async function renderWorkspace(): Promise<{ host: HTMLElement; root: Root }> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Fragment, null, createElement(ProductionWorkspace, {}), createElement(ConfirmHost)));
    await new Promise((r) => setTimeout(r, 0));
  });
  const openBtn = host.querySelector(".prod-card-open") as HTMLButtonElement;
  await act(async () => { openBtn.click(); await new Promise((r) => setTimeout(r, 0)); });
  return { host, root };
}

async function clickFrame(host: HTMLElement, shotId: string, shift = false): Promise<void> {
  const card = host.querySelector(`[data-shot-id="${shotId}"]`) as HTMLElement;
  const frame = card.querySelector(".prod-board-frame") as HTMLElement;
  await act(async () => {
    frame.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: shift }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function ctrlClickFrame(host: HTMLElement, shotId: string): Promise<void> {
  const card = host.querySelector(`[data-shot-id="${shotId}"]`) as HTMLElement;
  const frame = card.querySelector(".prod-board-frame") as HTMLElement;
  await act(async () => {
    frame.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

function styleFrameButton(host: HTMLElement): HTMLButtonElement {
  return [...host.querySelectorAll(".prod-boards-actions button")]
    .find((b) => (b.textContent ?? "").includes("Export style frames")) as HTMLButtonElement;
}

function cards(host: HTMLElement, cls: string): string[] {
  return Array.from(host.querySelectorAll(`.prod-board.${cls}`)).map((c) => c.getAttribute("data-shot-id") ?? "?");
}

function sequencesOnDisk(): Array<Record<string, unknown>> {
  return (disk?.shotSequences as Array<Record<string, unknown>> | undefined) ?? [];
}

describe("shot sequence storyboard flow", () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(async () => {
    disk = freshProd();
    savedProds.length = 0;
    deletedSequenceIds.length = 0;
    styleFrameExportCalls.length = 0;
    (globalThis as Record<string, unknown>).confirm = () => true;
    (globalThis.window as unknown as Record<string, unknown>).confirm = () => true;
    (globalThis.window as unknown as Record<string, unknown>).cascade = cascadeMock();
    ({ host, root } = await renderWorkspace());
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); await new Promise((r) => setTimeout(r, 0)); });
    host.remove();
  });

  it("shift-click builds a contiguous range and the create strip pops up underneath", async () => {
    await clickFrame(host, "s1");
    expect(cards(host, "selected")).toEqual(["s1"]);
    expect(host.querySelector(".seq-create-strip")).toBeNull();

    await clickFrame(host, "s3", true);
    expect(cards(host, "in-range").sort()).toEqual(["s1", "s2", "s3"]);
    // The prompt panel stays on the anchor (the plain-clicked frame).
    expect(cards(host, "selected")).toEqual(["s1"]);
    const strip = host.querySelector(".seq-create-strip") as HTMLElement;
    expect(strip).toBeTruthy();
    expect(strip.textContent).toContain("Create Shot Sequence");
    expect(strip.textContent).toContain("3 frames selected");
  });

  it("creates a sequence over the range and shows its accent bar", async () => {
    await clickFrame(host, "s1");
    await clickFrame(host, "s3", true);
    await act(async () => {
      (host.querySelector(".seq-create-button") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(sequencesOnDisk()).toHaveLength(1);
    const seq = sequencesOnDisk()[0];
    expect(seq).toMatchObject({ name: "Sequence 01", shotIds: ["s1", "s2", "s3"], enabled: true });
    // Pre-populated: a video generator node plus a timed timeline (one segment
    // per member frame). Unbound until the user pipes the output node (so the
    // animatic starts as the slate).
    const graph = seq.graph as { graphVideoNodes?: Array<{ prompt?: string }>; graphSequence?: { segments?: Array<{ shotId: string; durationSec: number }> }; graphOutputSource?: string };
    expect(graph.graphVideoNodes![0].prompt).toBe("");
    expect(graph.graphSequence!.segments).toEqual([
      { shotId: "s1", durationSec: 3, prompt: "" },
      { shotId: "s2", durationSec: 3, prompt: "" },
      { shotId: "s3", durationSec: 3, prompt: "" },
    ]);
    expect(graph.graphOutputSource).toBeUndefined();
    expect(typeof seq.accent).toBe("string");
    // The strip is gone, the bar is under the span.
    expect(host.querySelector(".seq-create-strip")).toBeNull();
    const bar = host.querySelector(".seq-bar") as HTMLElement;
    expect(bar).toBeTruthy();
    expect(bar.textContent).toContain("Sequence 01");
    expect(bar.textContent).toContain("3 frames");
    expect(host.querySelector(".seq-bar-open")).toBeTruthy();
    // Cards open the bottom slot for the bar.
    expect(cards(host, "seq-slot").sort()).toEqual(["s1", "s2", "s3"]);
  });

  it("disables and recolors a sequence from the bar", async () => {
    await clickFrame(host, "s1");
    await clickFrame(host, "s2", true);
    await act(async () => {
      (host.querySelector(".seq-create-button") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });

    await act(async () => {
      (host.querySelector(".seq-bar-toggle") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sequencesOnDisk()[0].enabled).toBe(false);
    expect((host.querySelector(".seq-bar") as HTMLElement).className).toContain("disabled");

    const bar = host.querySelector(".seq-bar") as HTMLElement;
    await act(async () => {
      bar.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    const swatches = host.querySelectorAll(".seq-accent-swatch");
    expect(swatches.length).toBeGreaterThan(1);
    await act(async () => {
      (swatches[2] as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sequencesOnDisk()[0].accent).toBeTruthy();
    expect(sequencesOnDisk()[0].accent).not.toBe("blue");
    expect(host.querySelector(".seq-accent-menu")).toBeNull();
  });

  it("deletes a sequence through the main-side op (clip preserved there)", async () => {
    await clickFrame(host, "s1");
    await clickFrame(host, "s2", true);
    await act(async () => {
      (host.querySelector(".seq-create-button") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
    const seqId = sequencesOnDisk()[0].id as string;

    await act(async () => {
      (host.querySelector(".seq-bar-delete") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
    // The in-app confirm dialog asks first; nothing is deleted yet.
    expect(deletedSequenceIds).toEqual([]);
    const confirmBtn = [...document.body.querySelectorAll(".modal-actions button")]
      .find((b) => b.textContent && b.textContent !== "Cancel") as HTMLButtonElement;
    await act(async () => { confirmBtn.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(deletedSequenceIds).toEqual([seqId]);
    expect(sequencesOnDisk()).toHaveLength(0);
    expect(host.querySelector(".seq-bar")).toBeNull();
  });

  it("refuses a span that overlaps an existing sequence", async () => {
    await clickFrame(host, "s1");
    await clickFrame(host, "s2", true);
    await act(async () => {
      (host.querySelector(".seq-create-button") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });

    await clickFrame(host, "s2");
    await clickFrame(host, "s3", true);
    const strip = host.querySelector(".seq-create-strip") as HTMLElement;
    expect(strip.textContent).toContain("already belongs");
    expect(host.querySelector(".seq-create-button")).toBeNull();
  });

  it("Esc clears the range and a plain click re-anchors", async () => {
    await clickFrame(host, "s1");
    await clickFrame(host, "s3", true);
    expect(cards(host, "in-range")).toHaveLength(3);

    await act(async () => {
      const ev = new Event("keydown", { bubbles: true, cancelable: true }) as Event & { key: string };
      ev.key = "Escape";
      window.dispatchEvent(ev);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(cards(host, "in-range")).toHaveLength(0);
    expect(host.querySelector(".seq-create-strip")).toBeNull();

    await clickFrame(host, "s1");
    await clickFrame(host, "s3", true);
    await clickFrame(host, "s4");
    expect(cards(host, "in-range")).toHaveLength(0);
    expect(cards(host, "selected")).toEqual(["s4"]);
    expect(host.querySelector(".seq-create-strip")).toBeNull();
  });

  it("ctrl-click toggles individual panels without moving the prompt focus", async () => {
    await clickFrame(host, "s1");
    await ctrlClickFrame(host, "s3");
    // Both panels are in the selection; the prompt panel stays on s1.
    expect(cards(host, "in-range").sort()).toEqual(["s1", "s3"]);
    expect(cards(host, "selected")).toEqual(["s1"]);
    // A gappy (non-contiguous) selection cannot become a shot sequence.
    expect(host.querySelector(".seq-create-strip")).toBeNull();

    // Ctrl-clicking a selected panel again removes just that panel.
    await ctrlClickFrame(host, "s3");
    expect(cards(host, "in-range")).toEqual([]);
    expect(cards(host, "selected")).toEqual(["s1"]);
  });

  it("export style frames sends the selection in storyboard order", async () => {
    expect(styleFrameButton(host)).toBeTruthy();
    expect(styleFrameButton(host).disabled).toBe(true);

    // Build the selection out of order: s3 first, then toggle s1 in.
    await clickFrame(host, "s3");
    await ctrlClickFrame(host, "s1");
    const btn = styleFrameButton(host);
    expect(btn.disabled).toBe(false);
    // Feature #20: the action's one name everywhere is "Export style frames".
    expect(btn.textContent).toBe("Export style frames (2)");
    expect(btn.textContent).not.toContain("selected");

    await act(async () => { btn.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(styleFrameExportCalls).toEqual([{ productionId: "p1", shotIds: ["s1", "s3"] }]);
  });
});

describe("a sequence Generate refused while its canvas is open", () => {
  let host: HTMLElement;
  let root: Root;
  const REFUSAL = "Shot 0200's frame can't be read (boards/0200/f2.jpg is missing or damaged). Generate or import it again, then try once more. Nothing was submitted.";

  beforeEach(async () => {
    disk = freshProd();
    const shots = (disk.scenes as Array<{ shots: Array<Record<string, unknown>> }>)[0].shots;
    shots[0].artwork = "boards/0100/f1.jpg";
    shots[1].artwork = "boards/0200/f2.jpg";
    disk.shotSequences = [{
      id: "sq1", name: "Sequence 01", shotIds: ["s1", "s2"], enabled: true, accent: "blue",
      graph: { id: "sq1", number: "Sequence 01", audio: "", visual: "", prompt: "", styleNone: true,
        graphVideoNodes: [{ id: "vid0", prompt: "Dawn light.", model: "v1" }],
        graphSequence: { segments: [{ shotId: "s1", durationSec: 3, prompt: "Pier walk" }, { shotId: "s2", durationSec: 4, prompt: "Boat leaves" }] } },
    }];
    const cascade = cascadeMock();
    cascade.listOpenArtModels = async () => [{ id: "v1", displayName: "V1", description: "", imageInput: true, videoInput: true, cost: null }];
    // As Electron hands a main-side throw to the renderer.
    cascade.generateSequenceVideo = async () => { throw new Error(`Error invoking remote method 'production:generateSequenceVideo': Error: Error: ${REFUSAL}`); };
    (globalThis.window as unknown as Record<string, unknown>).cascade = cascade;
    ({ host, root } = await renderWorkspace());
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); await new Promise((r) => setTimeout(r, 0)); });
    host.remove();
  });

  it("shows the refusal over the canvas, in its own words", async () => {
    // The bar layer measures the cards; jsdom has no ResizeObserver, so re-measure as a resize would.
    await act(async () => { window.dispatchEvent(new Event("resize")); await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { (host.querySelector(".seq-bar-open") as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
    const go = host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement;
    expect(go).toBeTruthy();
    expect(go.disabled).toBe(false);
    await act(async () => { go.click(); await new Promise((r) => setTimeout(r, 0)); });
    // One error line: the step's own, floated above the canvas while it is open.
    const errors = [...host.querySelectorAll(".prod-error")];
    expect(errors).toHaveLength(1);
    expect(errors[0].classList.contains("over-canvas")).toBe(true);
    expect(errors[0].querySelector(".error-text")?.textContent).toBe(REFUSAL);

    // Closing the canvas puts the line back in the step.
    await act(async () => {
      ([...host.querySelectorAll(".prod-graph-panel button")].find((b) => b.textContent === "Close") as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
    const after = host.querySelector(".prod-error");
    expect(after?.classList.contains("over-canvas")).toBe(false);
    expect(after?.querySelector(".error-text")?.textContent).toBe(REFUSAL);
  });
});
