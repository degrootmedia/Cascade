/**
 * Bug #44 — the Cast & Sets review's "Write prompts" in the real workspace,
 * every entry left unmarked.
 *
 * - Write asks main to write every shot's prompt AND to save the entries left
 *   with no reference as text only (before: a bare prompt run, so those
 *   entries stayed "No reference matched" and counted "to review").
 * - Main's snapshot is applied: the badge stops counting them, and the
 *   reopened review shows them as text only.
 * - A failed run shows its error and leaves the entries as they were.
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
let disk: Doc | null = null;
let writeCalls: unknown[][] = [];
let failWrite: Error | null = null;

const ENTITIES = [
  { name: "Ada", kind: "character", descriptor: "small girl in a yellow raincoat" },
  { name: "Matchbox Alley", kind: "location", descriptor: "narrow alley of stacked matchboxes" },
  { name: "Rusty Key", kind: "prop", descriptor: "an old iron key" },
];

function freshProd(): Doc {
  return {
    meta: { id: "p1", name: "Junk Drawer", folder: "C:/test", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stepDone: 0, shotCount: 2 },
    currentStep: 3,
    rev: 1,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "Alley", shots: [
      { id: "s1", number: "0100", audio: "", visual: "Ada steps into the alley." },
      { id: "s2", number: "0200", audio: "", visual: "Ada finds the rusty key." },
    ] }],
    characters: [],
    products: [],
    referenceCategories: [],
    references: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    magicEnabled: false,
    magicPrompts: {},
    magicBible: {
      version: 1, synopsis: "Ada finds the key.", assumptions: [], scenes: [],
      entities: ENTITIES,
      shotPlans: [
        { number: "0100", purpose: "establish", present: ["Ada", "Matchbox Alley"], mustCite: [] },
        { number: "0200", purpose: "find", present: ["Ada", "Rusty Key"], mustCite: [] },
      ],
      inputHash: "h", generatedAt: "2026-12-15",
    },
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
  };
}

/** Stand-in for main's run: writes both prompts; with `unmappedTextOnly`, saves the three entries as text only. */
async function mockGenerateMagicPrompts(...args: unknown[]): Promise<Doc> {
  writeCalls.push(args);
  if (failWrite) throw failWrite;
  const [id, opts] = args as [string, { unmappedTextOnly?: boolean } | undefined];
  if (!disk || (disk.meta as Doc).id !== id) throw new Error("Production not found.");
  const decisions: Record<string, unknown> = {};
  if (opts?.unmappedTextOnly) {
    for (const e of ENTITIES) decisions[e.name.toLowerCase()] = { entityName: e.name, refIds: [], textOnly: true, confirmed: false, updatedAt: "2026-12-15" };
  }
  const bible = disk.magicBible as Doc;
  disk = {
    ...disk,
    magicEnabled: true,
    magicPrompts: { s1: "WRITTEN 0100", s2: "WRITTEN 0200" },
    magicRefDecisions: decisions,
    magicBible: { ...bible, entities: (bible.entities as Doc[]).map((e) => (opts?.unmappedTextOnly ? { ...e, boundBy: "user", confidence: "high", confirmed: false, bindReason: "You marked this text-only" } : e)) },
    rev: ((disk.rev as number) ?? 0) + 1,
  };
  return JSON.parse(JSON.stringify(disk)) as Doc;
}

function cascadeMock(): Record<string, unknown> {
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    videoEndFrameModels: async () => [],
    getOpenArtCredits: async () => null,
    listProductions: async () => [{ id: "p1", name: "Junk Drawer", folder: "C:/test", shotCount: 2, stepDone: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async () => disk,
    saveProduction: async (p: Doc) => { disk = JSON.parse(JSON.stringify(p)) as Doc; return disk; },
    generateMagicPrompts: mockGenerateMagicPrompts,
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
  await act(async () => { (host.querySelector(".prod-card-open") as HTMLButtonElement).click(); await tick(); });
  return { host, root };
}
async function click(el: Element | null | undefined): Promise<void> {
  if (!el) throw new Error("nothing to click");
  await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); await tick(); });
}
const castButton = (host: HTMLElement) => [...host.querySelectorAll("button.prod-magic-refresh")].find((b) => b.textContent?.startsWith("Cast & sets"));
const modal = () => document.body.querySelector(".prod-cast-modal");
const writeButton = () => modal()?.querySelector(".modal-actions button.primary");
const statusLines = () => [...document.body.querySelectorAll(".prod-cast-modal .prod-cast-status")].map((s) => s.textContent);

describe("Cast & Sets review → Write prompts with every entry unmarked", () => {
  it("writes the prompts and saves the unmapped entries as text only, shown at once", async () => {
    disk = freshProd();
    writeCalls = [];
    failWrite = null;
    const { host, root } = await renderWorkspace();
    expect(castButton(host)?.textContent).toBe("Cast & sets · 3 to review");
    await click(castButton(host));
    expect(statusLines()).toEqual(Array(3).fill("No reference matched. Map one of yours, create it, or mark text-only."));
    expect(writeButton()?.textContent).toBe("Write prompts (3 unreviewed — text only where unmapped)");

    await click(writeButton());
    expect(writeCalls).toEqual([["p1", { unmappedTextOnly: true }]]);
    expect(modal()).toBeNull();
    // Main's snapshot is applied: nothing left to review, prompts on.
    expect(castButton(host)?.textContent).toBe("Cast & sets");
    expect(host.querySelector(".prod-magic-btn")?.textContent).toContain("Magic On");
    // The reopened review lists them as text only (Ready), not "No reference matched".
    await click(castButton(host));
    expect(modal()?.textContent).toContain("Everything is mapped.");
    await click([...document.body.querySelectorAll(".prod-cast-ready-toggle")][0]);
    expect(statusLines()).toEqual(Array(3).fill("Text only — no reference will upload."));
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("a failed run shows its error and leaves the entries as they were", async () => {
    disk = freshProd();
    writeCalls = [];
    failWrite = new Error("Error invoking remote method 'production:generateMagicPrompts': Error: Magic Prompt generation produced no replies — check the API key and try again.");
    const { host, root } = await renderWorkspace();
    await click(castButton(host));
    await click(writeButton());
    expect(writeCalls).toHaveLength(1);
    expect(host.textContent).toContain("Magic Prompt generation produced no replies");
    expect(castButton(host)?.textContent).toBe("Cast & sets · 3 to review");
    expect(disk!.magicRefDecisions).toBeUndefined();
    await act(async () => { root.unmount(); });
    host.remove();
  });
});
