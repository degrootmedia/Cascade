/**
 * Bug #43 — importing a picture into an EXISTING reference card from the
 * Design page, through the card's own buttons in the real workspace.
 *
 * - Cancel: nothing changes and nothing is said.
 * - A file that can't be read, or that main refuses (not a picture, damaged,
 *   can't be written or saved): the error shows on the page and the card is
 *   as it was. (Before: an unhandled rejection, or a console line only.)
 * - A valid picture: that same card shows it at once (main's snapshot is
 *   applied), with its id, place and fields.
 * - A card with a picture offers Replace (before: no way to import at all,
 *   so a card holding a broken picture was stuck).
 * - A double-click opens one picker and imports once.
 */
import { describe, it, expect } from "vitest";
import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;

type Doc = Record<string, unknown>;
type Ref = Record<string, unknown>;
let disk: Doc | null = null;
/** What the picker answers next: a data URL, null (Cancel) or an Error (unreadable). */
let picks: Array<string | null | Error> = [];
let pickerOpened = 0;
let setCalls: Array<{ refId: string; dataUrl: string }> = [];
/** Lets a test hold main's answer (the double-click window). */
let holdSet: Promise<void> | null = null;

const VALID = "data:image/png;base64,VALIDPICTURE";
const NOT_A_PICTURE = "data:image/png;base64,TEXTNOTES";

function freshProd(): Doc {
  return {
    meta: { id: "p1", name: "Test production", folder: "C:/test", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stepDone: 0, shotCount: 0 },
    currentStep: 2,
    rev: 1,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    referenceCategories: [{ id: "cat-sets", name: "Sets" }],
    references: [
      { id: "r-empty", name: "Empty Card", categoryId: "cat-sets", purpose: "environment", visualSummary: "A narrow alley", aliases: ["Alley"], shotIds: [] },
      { id: "r-full", name: "Full Card", categoryId: "cat-sets", imagePath: "references/full.png", purpose: "subject", visualSummary: "A brass key", shotIds: [] },
    ],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicEnabled: false,
    magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
  };
}

const refsOf = (p: Doc): Ref[] => p.references as Ref[];
/** Faithful stand-in for main's atomic op (pipeline.setReferenceImage + save):
 *  refuses what isn't a picture, else points THAT card at a new file, bumps rev. */
async function mockSetReferenceImage(id: string, refId: string, dataUrl: string): Promise<Doc> {
  setCalls.push({ refId, dataUrl });
  if (holdSet) await holdSet;
  if (!disk || (disk.meta as Ref).id !== id) throw new Error("Production not found.");
  if (dataUrl !== VALID) throw new Error("Error invoking remote method 'production:setReferenceImage': Error: That file isn't a picture Cascade can use. Pick a PNG, JPEG, WebP or GIF image.");
  const target = refsOf(disk).find((r) => r.id === refId);
  if (!target) throw new Error("That reference card no longer exists.");
  const rel = `references/${String(target.name)} (${setCalls.length}).png`;
  disk = { ...disk, references: refsOf(disk).map((r) => (r.id === refId ? { ...r, imagePath: rel } : r)), rev: ((disk.rev as number) ?? 0) + 1 };
  return JSON.parse(JSON.stringify(disk)) as Doc;
}

function cascadeMock(): Record<string, unknown> {
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    videoEndFrameModels: async () => [],
    getOpenArtCredits: async () => null,
    listProductions: async () => [{ id: "p1", name: "Test production", folder: "C:/test", shotCount: 0, stepDone: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async () => disk,
    saveProduction: async (p: Doc) => { disk = JSON.parse(JSON.stringify(p)) as Doc; return disk; },
    pickReferenceImage: async () => {
      pickerOpened++;
      const next = picks.shift();
      if (next instanceof Error) throw next;
      return next ?? null;
    },
    setReferenceImage: mockSetReferenceImage,
    addReferenceImage: async () => { throw new Error("an existing card's import must not write a loose file"); },
    removeReferenceFile: async () => {},
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    getBoardPrompt: async () => "",
    updateBoardPrompt: async () => null,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
function card(host: HTMLElement, name: string): HTMLElement {
  const fig = Array.from(host.querySelectorAll("figure.prod-ref")).find((f) => (f.querySelector(".prod-ref-edit-name") as HTMLInputElement)?.value === name);
  if (!fig) throw new Error(`no card ${name}`);
  return fig as HTMLElement;
}
const pictureOf = (host: HTMLElement, name: string): string | null => {
  const img = card(host, name).querySelector(":scope > img");
  return img ? decodeURIComponent(img.getAttribute("src") ?? "") : null;
};
/** The import's error, which shows beside the cards (References section), not at the page top. */
const errorText = (host: HTMLElement): string => {
  const all = Array.from(host.querySelectorAll(".prod-error"));
  const beside = host.querySelector(".prod-ref-import-error .prod-error");
  if (all.length && !beside) throw new Error(`an error showed, but not beside the cards: ${all.map((e) => e.textContent).join(" | ")}`);
  return beside?.textContent ?? "";
};

async function renderWorkspace(): Promise<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> {
  (globalThis as Record<string, unknown>).window = (globalThis as Record<string, unknown>).window ?? {};
  (globalThis.window as unknown as Record<string, unknown>).cascade = cascadeMock();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Fragment, null, createElement(ProductionWorkspace, {}), createElement(ConfirmHost)));
    await tick();
  });
  const openBtn = host.querySelector(".prod-card-open") as HTMLButtonElement;
  await act(async () => { openBtn.click(); await tick(); });
  return { host, root };
}
async function click(el: Element | null): Promise<void> {
  if (!el) throw new Error("nothing to click");
  await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); });
}
function reset(): void {
  disk = freshProd();
  picks = [];
  pickerOpened = 0;
  setCalls = [];
  holdSet = null;
}

describe("Design page: a picture into an existing reference card", () => {
  it("Cancel changes nothing and shows nothing", async () => {
    reset();
    const { host, root } = await renderWorkspace();
    const before = JSON.stringify(refsOf(disk!));
    picks = [null];
    await click(card(host, "Empty Card").querySelector(".prod-ref-addimg"));
    expect(pickerOpened).toBe(1);
    expect(setCalls).toHaveLength(0);
    expect(errorText(host)).toBe("");
    expect(pictureOf(host, "Empty Card")).toBeNull();
    expect(JSON.stringify(refsOf(disk!))).toBe(before);
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("a file that can't be read, or isn't a picture, shows an error and leaves the card as it was", async () => {
    reset();
    const { host, root } = await renderWorkspace();
    const before = JSON.stringify(refsOf(disk!));
    picks = [new Error("Error invoking remote method 'production:pickReferenceImage': Error: Couldn't read that image: ENOENT: no such file or directory")];
    await click(card(host, "Empty Card").querySelector(".prod-ref-addimg"));
    expect(errorText(host)).toContain(`Couldn't import the picture into "Empty Card": Couldn't read that image: ENOENT`);
    expect(errorText(host)).not.toContain("invoking remote method");
    expect(pictureOf(host, "Empty Card")).toBeNull();

    picks = [NOT_A_PICTURE];
    await click(card(host, "Empty Card").querySelector(".prod-ref-addimg"));
    expect(errorText(host)).toContain(`Couldn't import the picture into "Empty Card": That file isn't a picture Cascade can use`);
    expect(pictureOf(host, "Empty Card")).toBeNull();
    // The card still offers its import, so the next try can work.
    expect(card(host, "Empty Card").querySelector(".prod-ref-addimg")).not.toBeNull();
    expect(JSON.stringify(refsOf(disk!))).toBe(before);
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("a valid picture lands on that same card at once, which keeps its id, place and fields", async () => {
    reset();
    const { host, root } = await renderWorkspace();
    picks = [VALID];
    await click(card(host, "Empty Card").querySelector(".prod-ref-addimg"));
    expect(setCalls).toEqual([{ refId: "r-empty", dataUrl: VALID }]);
    expect(pictureOf(host, "Empty Card")).toContain("references/Empty Card (1).png");
    expect(errorText(host)).toBe("");
    const saved = refsOf(disk!);
    expect(saved.map((r) => r.id)).toEqual(["r-empty", "r-full"]);
    expect(saved[0]).toMatchObject({ id: "r-empty", name: "Empty Card", categoryId: "cat-sets", purpose: "environment", visualSummary: "A narrow alley", aliases: ["Alley"], imagePath: "references/Empty Card (1).png" });
    // The import button gives way to Replace once the card has a picture.
    expect(card(host, "Empty Card").querySelector(".prod-ref-addimg")).toBeNull();
    expect(card(host, "Empty Card").querySelector(".prod-ref-replace")).not.toBeNull();
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("a populated card offers Replace, which swaps the picture on the same card", async () => {
    reset();
    const { host, root } = await renderWorkspace();
    expect(pictureOf(host, "Full Card")).toContain("references/full.png");
    picks = [VALID];
    await click(card(host, "Full Card").querySelector(".prod-ref-replace"));
    expect(setCalls).toEqual([{ refId: "r-full", dataUrl: VALID }]);
    expect(pictureOf(host, "Full Card")).toContain("references/Full Card (1).png");
    expect(refsOf(disk!)[1]).toMatchObject({ id: "r-full", name: "Full Card", purpose: "subject", visualSummary: "A brass key" });
    expect(refsOf(disk!)).toHaveLength(2);
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("a double-click opens one picker and imports once", async () => {
    reset();
    const { host, root } = await renderWorkspace();
    let release!: () => void;
    holdSet = new Promise<void>((r) => { release = r; });
    picks = [VALID, VALID];
    const btn = card(host, "Full Card").querySelector(".prod-ref-replace") as HTMLButtonElement;
    await click(btn);
    await click(btn);
    release();
    await act(async () => { await tick(); await tick(); });
    expect(pickerOpened).toBe(1);
    expect(setCalls).toHaveLength(1);
    expect(refsOf(disk!)).toHaveLength(2);
    // Once it has landed, the card takes another import.
    holdSet = null;
    picks = [VALID];
    await click(card(host, "Full Card").querySelector(".prod-ref-replace"));
    expect(pickerOpened).toBe(2);
    await act(async () => { root.unmount(); });
    host.remove();
  });
});
