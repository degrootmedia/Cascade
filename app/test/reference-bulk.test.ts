/**
 * Bulk actions for references on the Design page. Asked by Chuck (2026-12-17):
 * "selecting multiple and right click and saving saves them all. Maybe also
 * bulk renaming and bulk deleting."
 *
 * Two layers:
 *  - main (a real project folder, the real Trash and undo history): a batch
 *    rename and a batch delete are each one save, so one undo step; names that
 *    collide are numbered, tags follow their reference; one reference that
 *    can't be deleted does not stop the others.
 *  - the page (jsdom, `window.cascade` doing what main's handlers do): the
 *    selection gestures, the right-click menu and its counts, and the three
 *    dialogs. The built app is checked with a real mouse by
 *    scripts/ref-bulk-verify.mjs.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createElement, Fragment, act } from "react";
import { createRoot } from "react-dom/client";
import type { CustomRef, Production } from "../src/shared/ipc.js";

const { dataDir, prodParent, exportDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-ref-bulk-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws`, exportDir: `${root}/exported` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";
import { NamePromptHost } from "../src/renderer/src/components/NamePromptDialog.js";
import { referenceMenuLabels } from "../src/renderer/src/components/production/reference-menu.js";
import { renamePreview } from "../src/renderer/src/components/production/reference-bulk.js";
import { shownRefIds } from "../src/renderer/src/components/production/references.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { referenceDeleteReasons, referencesDeleteReasons } from "../src/shared/reference-purge.js";
import { referenceUsage } from "../src/shared/reference-usage.js";
import { renameRefTags } from "../src/shared/prompt-grammar.js";
import { applyRendererState, loadProduction, saveProduction, newProduction, type ProductionFile } from "../src/main/productions.js";
import { historyState, installProductionHistory, redoProduction, resetProductionHistoryForTests, undoProduction } from "../src/main/production-history.js";
import { assetPath, createReferenceCategory, mediaFiles, renameReferences } from "../src/main/pipeline.js";
import { saveReferencesToFolder } from "../src/main/reference-export.js";
import { listReferenceTrash, reconcileReferenceTrash, resetReferenceTrashForTests, saveOrRollBack, trashReferences, trashReferencesEach } from "../src/main/reference-trash.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;

const W = globalThis.window as unknown as {
  KeyboardEvent: typeof KeyboardEvent;
  MouseEvent: typeof MouseEvent;
  HTMLInputElement: typeof HTMLInputElement;
  localStorage: Storage;
  cascade: Record<string, unknown>;
};

afterAll(() => fs.rmSync(path.dirname(dataDir), { recursive: true, force: true }));

// ---------------------------------------------------------------- the project

let prod: ProductionFile;
let id: string;
let seq = 0;
const noEmit = (): void => {};
const abs = (rel: string): string => assetPath(prod, rel);
const onDisk = (rel: string): boolean => fs.existsSync(abs(rel));
function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.writeFileSync(abs(rel), content, "utf8");
}
const doc = (): ProductionFile => loadProduction(id)!;
const refNames = (): string[] => (doc().references ?? []).map((r) => r.name);
const refById = (refId: string): CustomRef | undefined => (doc().references ?? []).find((r) => r.id === refId);
/** Load, change, save: what a main handler does. */
function commit<T>(change: (p: ProductionFile) => T): T {
  const p = doc();
  const out = change(p);
  saveProduction(p);
  return out;
}
const trashedFiles = (): string[] => {
  let folders: string[] = [];
  try { folders = fs.readdirSync(abs("trash/references")); } catch { /* no Trash yet */ }
  return folders.flatMap((f) => fs.readdirSync(abs(`trash/references/${f}`)).filter((n) => n !== "item.json")).sort();
};
/** Undo and redo as main's handlers run them: the Trash follows the document. */
function undo(): void {
  const cur = doc();
  const work = undoProduction(id);
  expect(work, "something to undo").toBeTruthy();
  reconcileReferenceTrash(work!, cur).commit();
}

/** Eight references in three groups, in the order the page shows them. */
const REFS: CustomRef[] = [
  { id: "r-alpha", name: "Alpha", imagePath: "references/alpha.png", shotIds: [], purpose: "subject", visualSummary: "The lead, front view." },
  { id: "r-bravo", name: "Bravo", imagePath: "references/first-name.png", shotIds: [] },
  { id: "r-clip", name: "Charlie clip", media: "video", mediaPath: "references/import-0042.mp4", shotIds: [] },
  { id: "r-delta", name: "Delta", imagePath: "references/delta.png", shotIds: [] },
  { id: "r-echo", name: "Echo", categoryId: "cat-veh", imagePath: "references/echo.png", shotIds: [] },
  { id: "r-fox", name: "Foxtrot clip", categoryId: "cat-veh", media: "video", mediaPath: "references/foxtrot.mp4", shotIds: [] },
  { id: "r-golf", name: "Golf", categoryId: "cat-loc", imagePath: "references/golf.png", shotIds: [] },
  { id: "r-hero2", name: "Hero 2", categoryId: "cat-loc", imagePath: "references/hero-two.png", shotIds: [] },
];
const FILES: Record<string, string> = {
  "references/alpha.png": "ALPHA",
  "references/first-name.png": "BRAVO, SAVED UNDER ANOTHER NAME",
  "references/import-0042.mp4": "CHARLIE CLIP BYTES",
  "references/delta.png": "DELTA",
  "references/echo.png": "ECHO",
  "references/foxtrot.mp4": "FOXTROT CLIP BYTES",
  "references/golf.png": "GOLF",
  "references/hero-two.png": "HERO TWO",
};
const SIX = ["r-alpha", "r-bravo", "r-clip", "r-delta", "r-echo", "r-fox"];

beforeEach(() => {
  fs.mkdirSync(prodParent, { recursive: true });
  fs.rmSync(exportDir, { recursive: true, force: true });
  fs.mkdirSync(exportDir, { recursive: true });
  installProductionHistory();
  resetProductionHistoryForTests();
  resetReferenceTrashForTests();
  prod = newProduction(`Bulk ${++seq}`, prodParent);
  id = prod.meta.id;
  for (const [rel, content] of Object.entries(FILES)) write(rel, content);
  commit((p) => {
    p.currentStep = 2;
    p.referenceCategories = [{ id: "cat-veh", name: "Vehicles" }, { id: "cat-loc", name: "Locations" }];
    p.references = REFS.map((r) => ({ ...r }));
    // Alpha and Bravo are cited in a prompt; Echo is attached to the shot.
    p.scenes = [{ number: 1, title: "One", shots: [{ id: "s1", number: "0100", audio: "", visual: "", prompt: "@[Alpha] meets @[Bravo], then @[alpha] leaves. @[Golf] stays.", refIds: ["r-echo"] }] }] as never;
  });
});

// ---------------------------------------------------------------- shared rules

describe("renaming several tags at once", () => {
  it("each tag follows its own name, also when two names trade places", () => {
    const swap = new Map([["hero 1", "Hero 2"], ["hero 2", "Hero 1"]]);
    expect(renameRefTags("@[Hero 1] then @[Hero 2] then @[HERO 1].", swap)).toBe("@[Hero 2] then @[Hero 1] then @[Hero 2].");
    expect(renameRefTags("@[Other] stays, and so does plain Hero 1.", swap)).toBe("@[Other] stays, and so does plain Hero 1.");
    expect(renameRefTags("no tags", new Map())).toBe("no tags");
  });
});

describe("the menu's wording", () => {
  it("names the count for a selection, and the action for one reference", () => {
    expect(referenceMenuLabels(6)).toEqual({ save: "Save 6 references…", rename: "Rename 6 references…", move: "Move 6 references to", remove: "Delete 6 references…" });
    expect(referenceMenuLabels(1, "image").save).toBe("Save image as…");
    expect(referenceMenuLabels(1, "video").save).toBe("Save video as…");
    expect(referenceMenuLabels(1, "image")).toMatchObject({ rename: "Rename…", remove: "Delete reference" });
  });
});

describe("the rename preview", () => {
  it("is the plan main carries out: numbered in page order, a taken name numbered again", () => {
    const all = REFS.map((r) => ({ id: r.id, name: r.name }));
    const selected = SIX.map((refId) => all.find((r) => r.id === refId)!);
    expect(renamePreview(all, selected, "Hero").map((p) => `${p.from} → ${p.to}`)).toEqual([
      "Alpha → Hero 1",
      "Bravo → Hero 2.001", // "Hero 2" is a reference that is not selected
      "Charlie clip → Hero 3",
      "Delta → Hero 4",
      "Echo → Hero 5",
      "Foxtrot clip → Hero 6",
    ]);
  });
});

describe("the IPC contract checks what the page sends", () => {
  it("accepts well-formed calls and refuses the rest", () => {
    expect(() => validateIpcArgs("production:renameReferences", ["p1", [{ id: "a", name: "Hero 1" }]])).not.toThrow();
    expect(() => validateIpcArgs("production:renameReferences", ["p1", [{ id: "a" }]])).toThrow(/rename name/);
    expect(() => validateIpcArgs("production:renameReferences", ["p1", "nope"])).toThrow(/list/);
    expect(() => validateIpcArgs("production:deleteReferences", ["p1", ["a", "b"]])).not.toThrow();
    expect(() => validateIpcArgs("production:deleteReferences", ["p1", [7]])).toThrow();
    expect(() => validateIpcArgs("production:referencesDeleteReasons", ["p1"])).toThrow();
    expect(() => validateIpcArgs("production:saveReferencesAs", ["p1", ["a"]])).not.toThrow();
    expect(() => validateIpcArgs("production:saveReferencesAs", ["p1", ["a"], "C:/out"])).not.toThrow();
    expect(() => validateIpcArgs("production:saveReferencesAs", ["p1", ["a"], 5])).toThrow();
  });
});

// ---------------------------------------------------------------- main: rename

describe("renameReferences (main)", () => {
  const sixAsHero = (): Array<{ id: string; name: string }> => SIX.map((refId, i) => ({ id: refId, name: `Hero ${i + 1}` }));

  it("renames all six in one save: one undo step puts every name back", () => {
    const depth = historyState(id).depth;
    const renamed = commit((p) => renameReferences(p, sixAsHero(), noEmit));
    expect(renamed.map((r) => r.to)).toEqual(["Hero 1", "Hero 2.001", "Hero 3", "Hero 4", "Hero 5", "Hero 6"]);
    expect(refNames()).toEqual(["Hero 1", "Hero 2.001", "Hero 3", "Hero 4", "Hero 5", "Hero 6", "Golf", "Hero 2"]);
    expect(historyState(id).depth).toBe(depth + 1);
    undo();
    expect(refNames()).toEqual(REFS.map((r) => r.name));
    expect(doc().scenes[0].shots[0].prompt).toBe("@[Alpha] meets @[Bravo], then @[alpha] leaves. @[Golf] stays.");
  });

  it("changes names only: ids, order, files, categories, cards and links stay", () => {
    commit((p) => renameReferences(p, sixAsHero(), noEmit));
    const after = doc().references ?? [];
    expect(after.map((r) => r.id)).toEqual(REFS.map((r) => r.id));
    for (const before of REFS) {
      const now = after.find((r) => r.id === before.id)!;
      expect({ ...now, name: "", aliases: undefined }).toEqual({ ...before, name: "", aliases: undefined });
    }
    expect((doc().scenes[0].shots[0] as { refIds?: string[] }).refIds).toEqual(["r-echo"]);
    for (const [rel, content] of Object.entries(FILES)) expect(fs.readFileSync(abs(rel), "utf8")).toBe(content);
  });

  it("every prompt that cited a reference cites it under its new name, and the old name still finds it", () => {
    commit((p) => renameReferences(p, sixAsHero(), noEmit));
    expect(doc().scenes[0].shots[0].prompt).toBe("@[Hero 1] meets @[Hero 2.001], then @[Hero 1] leaves. @[Golf] stays.");
    expect(refById("r-alpha")?.aliases).toEqual(["Alpha"]);
    expect(refById("r-golf")?.aliases).toBeUndefined();
  });

  it("names that trade places stay with their own reference, tags included, and take no alias another now owns", () => {
    commit((p) => { p.scenes[0].shots[0].prompt = "@[Alpha] and @[Bravo]"; });
    commit((p) => renameReferences(p, [{ id: "r-alpha", name: "Bravo" }, { id: "r-bravo", name: "Alpha" }], noEmit));
    expect(refById("r-alpha")?.name).toBe("Bravo");
    expect(refById("r-bravo")?.name).toBe("Alpha");
    expect(doc().scenes[0].shots[0].prompt).toBe("@[Bravo] and @[Alpha]");
    expect(refById("r-alpha")?.aliases).toBeUndefined();
    expect(refById("r-bravo")?.aliases).toBeUndefined();
  });

  it("names that trade places take their Story Bible bindings, character text and style prompts with them", () => {
    // These are the places a single rename leaves to the old name's alias.
    // When "Alpha" passes to another reference, the alias no longer answers.
    commit((p) => {
      p.characters = [{ id: "c1", name: "Lead", key: "Wears the coat of @[Alpha].", builder: { description: "Stands beside @[Bravo].", view: "front", model: "auto", resolution: "2K" } }] as never;
      p.styles = [{ id: "st1", name: "Look", prompt: "Lit like @[Alpha], never like @[Golf]." }] as never;
      p.magicBible = {
        version: 1, inputHash: "h", synopsis: "", assumptions: [], scenes: [],
        entities: [
          { name: "The lead", kind: "character", descriptor: "tall", refName: "Alpha", refNames: ["Alpha", "Golf"] },
          { name: "The rival", kind: "character", descriptor: "short", refName: "bravo" },
        ],
        shotPlans: [{ number: "0100", purpose: "meet", present: ["The lead"], mustCite: ["Alpha", "Bravo", "Golf"] }],
      } as never;
    });
    const bound = (): unknown => {
      const b = doc().magicBible!;
      return { entities: b.entities.map((e) => [e.refName, e.refNames]), mustCite: b.shotPlans.map((sp) => sp.mustCite) };
    };
    const before = bound();
    expect(before).toEqual({ entities: [["Alpha", ["Alpha", "Golf"]], ["bravo", undefined]], mustCite: [["Alpha", "Bravo", "Golf"]] });

    commit((p) => renameReferences(p, [{ id: "r-alpha", name: "Bravo" }, { id: "r-bravo", name: "Alpha" }], noEmit));
    expect(bound()).toEqual({ entities: [["Bravo", ["Bravo", "Golf"]], ["Alpha", undefined]], mustCite: [["Bravo", "Alpha", "Golf"]] });
    expect(doc().characters[0].key).toBe("Wears the coat of @[Bravo].");
    expect(doc().characters[0].builder?.description).toBe("Stands beside @[Alpha].");
    expect(doc().styles[0].prompt).toBe("Lit like @[Bravo], never like @[Golf].");
    // The page's in-use verdict still credits the reference that was bound, by id.
    const uses = referenceUsage(doc());
    expect(uses.get("r-alpha")?.other.join(" ")).toMatch(/bound to "The lead"/);
    expect(uses.get("r-bravo")?.other.join(" ")).toMatch(/bound to "The rival"/);
    expect(uses.get("r-bravo")?.other.join(" ")).not.toMatch(/The lead/);

    undo();
    expect(bound()).toEqual(before);
    expect(doc().styles[0].prompt).toBe("Lit like @[Alpha], never like @[Golf].");
  });

  it("is all or nothing: an unusable name or an unknown id changes nothing", () => {
    const before = JSON.stringify(doc().references);
    expect(() => renameReferences(doc(), [{ id: "r-alpha", name: "Fine" }, { id: "r-bravo", name: "Not [ok]" }], noEmit)).toThrow(/"Bravo" can't be renamed/);
    expect(() => renameReferences(doc(), [{ id: "r-alpha", name: "Fine" }, { id: "nobody", name: "Also fine" }], noEmit)).toThrow(/Reference not found/);
    expect(() => renameReferences(doc(), [{ id: "r-alpha", name: "   " }], noEmit)).toThrow(/required/);
    expect(JSON.stringify(doc().references)).toBe(before);
  });

  it("asked for the names they already have, nothing changes and nothing is reported", () => {
    const p = doc();
    expect(renameReferences(p, [{ id: "r-alpha", name: "Alpha" }, { id: "r-golf", name: "Golf" }], noEmit)).toEqual([]);
    expect(JSON.stringify(p.references)).toBe(JSON.stringify(doc().references));
  });
});

// ---------------------------------------------------------------- main: delete

describe("trashReferencesEach (main)", () => {
  /** What the handler does: one save, the file moves rolled back if it fails. */
  const deleteMany = (ids: string[]) => {
    const p = doc();
    const done = trashReferencesEach(p, ids, noEmit);
    if (done.deleted.length) saveOrRollBack(() => saveProduction(p), done.rollback);
    return done;
  };

  it("all six go to the Trash in one save; one Undo brings back every reference and file", () => {
    const depth = historyState(id).depth;
    const done = deleteMany(SIX);
    expect(done.deleted.map((d) => d.name)).toEqual(["Alpha", "Bravo", "Charlie clip", "Delta", "Echo", "Foxtrot clip"]);
    expect(done.failed).toEqual([]);
    expect(refNames()).toEqual(["Golf", "Hero 2"]);
    expect(trashedFiles()).toEqual(["alpha.png", "delta.png", "echo.png", "first-name.png", "foxtrot.mp4", "import-0042.mp4"]);
    expect(listReferenceTrash(doc()).items).toHaveLength(6);
    // Deleted as a single delete deletes: the tag and the shot's link are scrubbed.
    expect(doc().scenes[0].shots[0].prompt).not.toContain("@[Alpha]");
    expect(historyState(id).depth).toBe(depth + 1);

    undo();
    expect(refNames().sort()).toEqual(REFS.map((r) => r.name).sort());
    for (const [rel, content] of Object.entries(FILES)) expect(fs.readFileSync(abs(rel), "utf8"), rel).toBe(content);
    expect(trashedFiles()).toEqual([]);
    expect(doc().scenes[0].shots[0].prompt).toBe("@[Alpha] meets @[Bravo], then @[alpha] leaves. @[Golf] stays.");

    const cur = doc();
    reconcileReferenceTrash(redoProduction(id)!, cur).commit();
    expect(refNames()).toEqual(["Golf", "Hero 2"]);
    expect(trashedFiles()).toHaveLength(6);
  });

  it("one whose file can't be moved stays, named with the reason; the other five still go", () => {
    const real = mediaFiles.moveFile.bind(mediaFiles);
    const spy = vi.spyOn(mediaFiles, "moveFile").mockImplementation((p, from, to) => (from === "references/delta.png" ? null : real(p, from, to)));
    let done: ReturnType<typeof deleteMany>;
    try {
      done = deleteMany(SIX);
    } finally {
      spy.mockRestore();
    }
    expect(done.deleted.map((d) => d.id)).toEqual(["r-alpha", "r-bravo", "r-clip", "r-echo", "r-fox"]);
    expect(done.failed).toEqual([{ id: "r-delta", name: "Delta", reason: expect.stringMatching(/can't be moved/) }]);
    expect(refNames()).toEqual(["Delta", "Golf", "Hero 2"]);
    expect(fs.readFileSync(abs("references/delta.png"), "utf8")).toBe("DELTA");
    expect(trashedFiles()).toHaveLength(5);
  });

  it("an id that is already gone is passed over, and an id asked twice is deleted once", () => {
    const done = deleteMany(["r-alpha", "nobody", "r-alpha"]);
    expect(done.deleted).toEqual([{ id: "r-alpha", name: "Alpha" }]);
    expect(done.failed).toEqual([]);
  });

  it("a save that fails puts every file back", () => {
    const p = doc();
    const done = trashReferencesEach(p, SIX, noEmit);
    expect(onDisk("references/alpha.png")).toBe(false);
    expect(() => saveOrRollBack(() => { throw new Error("disk full"); }, done.rollback)).toThrow(/disk full/);
    for (const rel of Object.keys(FILES)) expect(onDisk(rel), rel).toBe(true);
    expect(refNames()).toEqual(REFS.map((r) => r.name));
  });

  it("the reasons asked for a selection are each reference's own", () => {
    const p = doc();
    const all = referencesDeleteReasons(p, [], REFS.map((r) => r.id));
    for (const r of REFS) expect(all[r.id], r.name).toEqual(referenceDeleteReasons(p, [], r.id));
    expect(all["r-alpha"].length).toBeGreaterThan(0);
    expect(all["r-echo"].length).toBeGreaterThan(0);
    expect(all["r-delta"]).toEqual([]);
  });
});

// ---------------------------------------------------------------- the page

const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
function mountInto(element: ReturnType<typeof createElement>): HTMLDivElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => { root.render(element); });
  return host;
}
afterEach(async () => {
  for (const m of mounted.splice(0)) {
    await act(async () => { m.root.unmount(); });
    document.body.removeChild(m.host);
  }
  W.localStorage.clear();
});

const flush = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function waitFor(what: string, cond: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await flush(5);
  }
  expect(cond(), what).toBe(true);
}
const wire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** What the page asked main, in order. */
const calls: Array<{ method: string; args: unknown[] }> = [];
/** The folder the "folder dialog" answers with; null = the person closed it. */
let folderAnswer: string | null = null;
let moveFails: string | null = null;

/** `window.cascade` as the page sees it, each call doing what the main handler does. */
function cascadeOverMain(): Record<string, unknown> {
  const load = (pid: string): ProductionFile => {
    const p = loadProduction(pid);
    if (!p) throw new Error("Production not found.");
    return p;
  };
  const record = (method: string, ...args: unknown[]): void => { calls.push({ method, args: wire(args) }); };
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    videoEndFrameModels: async () => [],
    getOpenArtCredits: async () => null,
    listProductions: async () => [wire(doc().meta)],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async (pid: string) => wire(load(pid)),
    readProduction: async (pid: string) => wire(load(pid)),
    saveProduction: async (p: Production) => {
      const next = applyRendererState(load(p.meta.id), p);
      saveProduction(next);
      return wire(next);
    },
    removeReferenceFile: async () => {},
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    getBoardPrompt: async () => "",
    updateBoardPrompt: async () => null,
    listReferenceTrash: async (pid: string) => wire(listReferenceTrash(load(pid))),
    referenceDeleteReasons: async (pid: string, refId: string) => referenceDeleteReasons(load(pid), [], refId),
    deleteReference: async (pid: string, refId: string) => {
      record("deleteReference", refId);
      const p = load(pid);
      const done = trashReferences(p, [refId], noEmit);
      saveOrRollBack(() => saveProduction(p), done.rollback);
      return wire(p);
    },
    referencesDeleteReasons: async (pid: string, refIds: string[]) => {
      record("referencesDeleteReasons", refIds);
      return referencesDeleteReasons(load(pid), [], refIds);
    },
    deleteReferences: async (pid: string, refIds: string[]) => {
      record("deleteReferences", refIds);
      const p = load(pid);
      const real = mediaFiles.moveFile.bind(mediaFiles);
      const spy = moveFails ? vi.spyOn(mediaFiles, "moveFile").mockImplementation((pp, from, to) => (from === moveFails ? null : real(pp, from, to))) : null;
      try {
        const done = trashReferencesEach(p, refIds, noEmit);
        if (done.deleted.length) saveOrRollBack(() => saveProduction(p), done.rollback);
        return wire({ production: p, deleted: done.deleted, failed: done.failed, trash: listReferenceTrash(p) });
      } finally {
        spy?.mockRestore();
      }
    },
    renameReferences: async (pid: string, renames: Array<{ id: string; name: string }>) => {
      record("renameReferences", renames);
      const p = load(pid);
      const renamed = renameReferences(p, renames, noEmit);
      if (renamed.length) saveProduction(p);
      return wire({ production: p, renamed });
    },
    saveReferencesAs: async (pid: string, refIds: string[], folder?: string) => {
      record("saveReferencesAs", refIds, folder ?? null);
      const target = folder ?? folderAnswer;
      if (!target) return { folder: null, items: [] };
      return { folder: target, items: saveReferencesToFolder(load(pid), refIds, target) };
    },
    createReferenceCategory: async (pid: string, name: string) => {
      record("createReferenceCategory", name);
      const p = load(pid);
      const made = createReferenceCategory(p, name);
      if (!made.existed) saveProduction(p);
      return wire({ category: made.category, existed: made.existed, production: p });
    },
    copyImage: async (...args: unknown[]) => record("copyImage", ...args),
    editImageExternally: async (...args: unknown[]) => record("editImageExternally", ...args),
    showInFolder: async (...args: unknown[]) => record("showInFolder", ...args),
    getExternalEditorLabel: async () => "Edit externally",
  };
}

async function openDesignPage(): Promise<HTMLElement> {
  calls.length = 0;
  folderAnswer = exportDir;
  moveFails = null;
  W.cascade = cascadeOverMain();
  const host = mountInto(createElement(Fragment, null, createElement(ProductionWorkspace, {}), createElement(ConfirmHost), createElement(NamePromptHost)));
  await flush();
  await act(async () => { (host.querySelector(".prod-card-open") as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); });
  await waitFor("the Design page's references", () => host.querySelectorAll("figure[data-ref-id]").length === REFS.length);
  return host;
}

const tiles = (host: ParentNode): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>("figure[data-ref-id]"));
const nameOf = (tile: HTMLElement): string => (tile.querySelector(".prod-ref-edit-name") as HTMLInputElement | null)?.value ?? "???";
const tileNames = (host: ParentNode): string[] => tiles(host).map(nameOf);
const tile = (host: ParentNode, refId: string): HTMLElement => {
  const found = tiles(host).find((t) => t.dataset.refId === refId);
  expect(found, `tile ${refId}`).toBeTruthy();
  return found!;
};
const selected = (host: ParentNode): string[] => tiles(host).filter((t) => t.classList.contains("selected")).map((t) => t.dataset.refId!);
const bar = (host: ParentNode): string | null => host.querySelector(".prod-ref-selection")?.textContent ?? null;
const count = (host: ParentNode): string | null => host.querySelector(".prod-ref-selection-count")?.textContent ?? null;

/** A press and release on a tile's picture, as a click is: the section hears the press too. */
function clickTile(host: ParentNode, refId: string, keys: { ctrlKey?: boolean; shiftKey?: boolean } = {}): void {
  const el = tile(host, refId);
  act(() => {
    el.dispatchEvent(new W.MouseEvent("mousedown", { bubbles: true, cancelable: true, ...keys }));
    el.dispatchEvent(new W.MouseEvent("click", { bubbles: true, cancelable: true, ...keys }));
  });
}
function mouse(el: Element, type: "mousedown" | "click" | "contextmenu"): void {
  act(() => { el.dispatchEvent(new W.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
}
function key(k: string, mods: { ctrlKey?: boolean } = {}, target: EventTarget = document.body): void {
  act(() => { target.dispatchEvent(new W.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods })); });
}
function rightClick(host: ParentNode, refId: string): void {
  const el = tile(host, refId);
  mouse(el.firstElementChild ?? el, "mousedown");
  mouse(el.firstElementChild ?? el, "contextmenu");
}
const menu = (): HTMLElement | null => document.body.querySelector(".prod-ref-menu");
const menuItems = (): string[] => Array.from(menu()?.querySelectorAll<HTMLElement>(".ctx-item") ?? []).map((b) => (b.querySelector("span")?.textContent ?? b.textContent ?? "").trim());
async function menuClick(label: string | RegExp): Promise<void> {
  const item = Array.from(menu()?.querySelectorAll<HTMLButtonElement>(".ctx-item") ?? []).find((b) => (typeof label === "string" ? (b.textContent ?? "").trim().startsWith(label) : label.test(b.textContent ?? "")));
  expect(item, `menu item ${label}`).toBeTruthy();
  await act(async () => { item!.click(); await new Promise((r) => setTimeout(r, 0)); });
}
const dialog = (label: string | RegExp): HTMLElement | null =>
  Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find((d) => (typeof label === "string" ? d.getAttribute("aria-label") === label : label.test(d.getAttribute("aria-label") ?? ""))) ?? null;
async function press(root: ParentNode | null, text: string | RegExp): Promise<void> {
  const button = Array.from(root?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => (typeof text === "string" ? b.textContent?.trim() === text : text.test(b.textContent ?? "")));
  expect(button, `button ${text}`).toBeTruthy();
  expect(button!.disabled, `button ${text} is enabled`).toBe(false);
  await act(async () => { button!.click(); await new Promise((r) => setTimeout(r, 0)); });
}
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const listed = (root: ParentNode | null, list: string): string[] =>
  Array.from(root?.querySelectorAll(`ul[aria-label="${list}"] li`) ?? []).map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());

/** Ctrl+click the first three, then Shift+click the sixth: the acceptance check's own gesture. */
function selectSix(host: ParentNode): void {
  clickTile(host, "r-alpha", { ctrlKey: true });
  clickTile(host, "r-bravo", { ctrlKey: true });
  clickTile(host, "r-clip", { ctrlKey: true });
  clickTile(host, "r-fox", { shiftKey: true });
}

describe("selecting references on the Design page", () => {
  it("Ctrl+click three, Shift+click to the sixth: six selected, across a category, and the count says so", async () => {
    const host = await openDesignPage();
    expect(shownRefIds(host)).toEqual(REFS.map((r) => r.id));
    clickTile(host, "r-alpha", { ctrlKey: true });
    clickTile(host, "r-bravo", { ctrlKey: true });
    clickTile(host, "r-clip", { ctrlKey: true });
    expect(count(host)).toBe("3 selected");
    clickTile(host, "r-fox", { shiftKey: true });
    // Charlie clip to Foxtrot clip in page order: Delta (same group), then Echo and Foxtrot in Vehicles.
    expect(selected(host)).toEqual(SIX);
    expect(count(host)).toBe("6 selected");
    expect(tile(host, "r-fox").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".prod-ref-selection button")?.textContent).toBe("Clear");
  });

  it("a plain click selects one, Ctrl+click takes one out again, and Clear empties it", async () => {
    const host = await openDesignPage();
    selectSix(host);
    clickTile(host, "r-bravo", { ctrlKey: true });
    expect(selected(host)).toEqual(SIX.filter((s) => s !== "r-bravo"));
    clickTile(host, "r-golf");
    expect(selected(host)).toEqual(["r-golf"]);
    await press(host.querySelector(".prod-ref-selection"), "Clear");
    expect(selected(host)).toEqual([]);
    expect(bar(host)).toBeNull();
  });

  it("Esc clears, and so does a click on empty space; a click in a field or on a button does not", async () => {
    const host = await openDesignPage();
    selectSix(host);
    key("Escape");
    expect(selected(host)).toEqual([]);

    selectSix(host);
    mouse(host.querySelector(".prod-ref-filters")!, "click");
    expect(selected(host), "a click on the filter row's empty space").toEqual([]);

    selectSix(host);
    mouse(tile(host, "r-golf").querySelector(".prod-ref-edit-name")!, "click");
    mouse(host.querySelector(".prod-category-name")!, "click");
    mouse(host.querySelector(".prod-category-toggle span")!, "mousedown");
    expect(selected(host), "fields and buttons keep the selection").toEqual(SIX);
    // (The character builder above has a grid of its own: this is the references' one.)
    mouse(host.querySelector(".prod-category-list .prod-ref-grid")!, "click");
    expect(selected(host), "the grid's own empty space").toEqual([]);
  });

  it("Ctrl+A selects every reference shown, and only while the references are what is being worked in", async () => {
    const host = await openDesignPage();
    // Nothing pressed in the section yet: Ctrl+A is not the references'.
    key("a", { ctrlKey: true });
    expect(selected(host)).toEqual([]);
    clickTile(host, "r-alpha");
    key("a", { ctrlKey: true });
    expect(selected(host)).toEqual(REFS.map((r) => r.id));
    expect(count(host)).toBe("8 selected");

    // Typing in a field: Ctrl+A is the field's.
    key("Escape");
    const field = tile(host, "r-alpha").querySelector(".prod-ref-edit-name") as HTMLInputElement;
    mouse(field, "mousedown");
    field.focus();
    key("a", { ctrlKey: true }, field);
    expect(selected(host)).toEqual([]);
    field.blur();

    // A press elsewhere on the page hands the keys back.
    clickTile(host, "r-alpha");
    mouse(host.querySelector(".prod-workspace")!, "mousedown");
    key("a", { ctrlKey: true });
    expect(selected(host)).toEqual(["r-alpha"]);
  });

  it("Ctrl+A under a filter takes only what the filter shows", async () => {
    const host = await openDesignPage();
    const videos = Array.from(host.querySelectorAll<HTMLButtonElement>('.prod-ref-seg[aria-label="Media type"] [role="radio"]')).find((b) => b.textContent === "Videos")!;
    await act(async () => { videos.click(); });
    mouse(host.querySelector(".prod-category-list")!, "mousedown");
    key("a", { ctrlKey: true });
    expect(selected(host)).toEqual(["r-clip", "r-fox"]);
    expect(count(host)).toBe("2 selected");
  });

  it("a filter that hides selected references takes them out of the selection, and the bar says how many", async () => {
    const host = await openDesignPage();
    selectSix(host);
    const images = Array.from(host.querySelectorAll<HTMLButtonElement>('.prod-ref-seg[aria-label="Media type"] [role="radio"]')).find((b) => b.textContent === "Images")!;
    await act(async () => { images.click(); });
    await flush();
    // Charlie clip and Foxtrot clip are videos: not shown, so no longer selected.
    expect(selected(host)).toEqual(["r-alpha", "r-bravo", "r-delta", "r-echo"]);
    expect(count(host)).toBe("4 selected");
    expect(bar(host)).toContain("2 references left the selection because they are no longer shown.");
    // The menu acts on the four that are shown, and says four.
    rightClick(host, "r-alpha");
    expect(menuItems()[0]).toBe("Save 4 references…");
    await menuClick("Save 4 references");
    await waitFor("the save", () => calls.some((c) => c.method === "saveReferencesAs"));
    expect(calls.find((c) => c.method === "saveReferencesAs")!.args[0]).toEqual(["r-alpha", "r-bravo", "r-delta", "r-echo"]);
    // Showing everything again does not put them back: the selection is what was last seen selected.
    const all = Array.from(host.querySelectorAll<HTMLButtonElement>('.prod-ref-seg[aria-label="Media type"] [role="radio"]')).find((b) => b.textContent === "All")!;
    await act(async () => { all.click(); });
    await flush();
    expect(selected(host)).toEqual(["r-alpha", "r-bravo", "r-delta", "r-echo"]);
  });

  it("a category folded away takes its references out of the selection too", async () => {
    const host = await openDesignPage();
    selectSix(host);
    const vehicles = Array.from(host.querySelectorAll<HTMLElement>(".prod-category")).find((c) => (c.querySelector(".prod-category-name") as HTMLInputElement).value === "Vehicles")!;
    await act(async () => { (vehicles.querySelector(".prod-category-toggle") as HTMLElement).click(); });
    await flush();
    expect(selected(host)).toEqual(["r-alpha", "r-bravo", "r-clip", "r-delta"]);
    expect(count(host)).toBe("4 selected");
    expect(bar(host)).toContain("2 references left the selection");
  });
});

describe("the right-click menu", () => {
  it("on a selection of six says six for every action", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-clip");
    expect(selected(host), "the selection is kept").toEqual(SIX);
    expect(menuItems()).toEqual(["Save 6 references…", "Rename 6 references…", "Move 6 references to", "Delete 6 references…"]);
  });

  it("on a reference outside the selection selects just that one and offers the same actions for it", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-golf");
    expect(selected(host)).toEqual(["r-golf"]);
    expect(count(host)).toBe("1 selected");
    expect(menuItems()).toEqual(["Save image as…", "Copy image", "Edit externally", "Open file folder", "Rename…", "Move to", "Delete reference"]);
  });

  it("for one video offers Save video as…, and no picture actions", async () => {
    const host = await openDesignPage();
    rightClick(host, "r-clip");
    expect(menuItems()).toEqual(["Save video as…", "Open file folder", "Rename…", "Move to", "Delete reference"]);
    await menuClick("Save video as");
    await waitFor("the save", () => calls.some((c) => c.method === "saveReferencesAs"));
    expect(calls.find((c) => c.method === "saveReferencesAs")!.args).toEqual([["r-clip"], null]);
    // One reference saved through the save dialog: no report to dismiss.
    expect(dialog("Save references")).toBeNull();
    expect(menu()).toBeNull();
  });

  it("Esc closes the menu and leaves the selection; a press elsewhere closes it too", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-alpha");
    expect(menu()).toBeTruthy();
    key("Escape");
    expect(menu()).toBeNull();
    expect(selected(host)).toEqual(SIX);
    rightClick(host, "r-alpha");
    mouse(host.querySelector(".prod-label")!, "mousedown");
    expect(menu()).toBeNull();
  });

  it("the name field keeps the text menu: a right-click in it opens nothing here", async () => {
    const host = await openDesignPage();
    mouse(tile(host, "r-alpha").querySelector(".prod-ref-edit-name")!, "contextmenu");
    expect(menu()).toBeNull();
    expect(selected(host)).toEqual([]);
  });

  it("Rename… for one reference puts the caret in its own name field", async () => {
    const host = await openDesignPage();
    rightClick(host, "r-delta");
    await menuClick("Rename");
    expect(document.activeElement).toBe(tile(host, "r-delta").querySelector(".prod-ref-edit-name"));
    expect(dialog(/^Rename/)).toBeNull();
  });

  it("Move to: the selection goes into the category picked, in one save", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Move 6 references to");
    expect(menuItems()).toEqual(["‹ Move 6 references to", "Uncategorized", "Vehicles", "Locations", "New category…"]);
    const depth = historyState(id).depth;
    await menuClick("Locations");
    await waitFor("the move to be saved", () => SIX.every((s) => refById(s)?.categoryId === "cat-loc"));
    expect(historyState(id).depth).toBe(depth + 1);
    expect(refNames()).toEqual(REFS.map((r) => r.name));
    expect(refById("r-golf")?.categoryId).toBe("cat-loc");
  });

  it("Move to ▸ New category…: asks the name, makes the category, moves the selection in; Cancel changes nothing", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Move 6 references to");
    await menuClick("New category");
    await waitFor("the name question", () => !!document.querySelector(".name-prompt-input"));
    const before = JSON.stringify(doc().references);
    await press(document.body.querySelector("form.modal"), "Cancel");
    expect(JSON.stringify(doc().references)).toBe(before);
    expect(doc().referenceCategories).toHaveLength(2);

    rightClick(host, "r-alpha");
    await menuClick("Move 6 references to");
    await menuClick("New category");
    await waitFor("the name question", () => !!document.querySelector(".name-prompt-input"));
    await type(document.querySelector(".name-prompt-input") as HTMLInputElement, "Night shoot");
    await press(document.body.querySelector("form.modal"), "Create and move");
    await waitFor("the category", () => (doc().referenceCategories ?? []).some((c) => c.name === "Night shoot"));
    const made = (doc().referenceCategories ?? []).find((c) => c.name === "Night shoot")!;
    await waitFor("the move", () => SIX.every((s) => refById(s)?.categoryId === made.id));
    expect(refById("r-golf")?.categoryId).toBe("cat-loc");
  });
});

describe("Save N references…", () => {
  it("asks for the folder once and writes one file per reference, named after the reference", async () => {
    const host = await openDesignPage();
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Save 6 references");
    await waitFor("the report", () => !!dialog("Save references"));
    const saves = calls.filter((c) => c.method === "saveReferencesAs");
    expect(saves, "one call, so one folder question").toHaveLength(1);
    expect(saves[0].args).toEqual([SIX, null]);
    expect(fs.readdirSync(exportDir).sort()).toEqual(["Alpha.png", "Bravo.png", "Charlie clip.mp4", "Delta.png", "Echo.png", "Foxtrot clip.mp4"]);
    // Bravo's stored file is called first-name.png: the copy carries the reference's name and its bytes.
    expect(fs.readFileSync(path.join(exportDir, "Bravo.png"), "utf8")).toBe(FILES["references/first-name.png"]);
    expect(dialog("Save references")!.textContent).toContain("Saved 6 references");
    expect(dialog("Save references")!.textContent).toContain("6 files written to");
    await press(dialog("Save references"), "Done");
    expect(selected(host), "the selection is still there").toEqual(SIX);
    expect(JSON.stringify(doc().references), "the project is unchanged").toBe(JSON.stringify(REFS.map((r) => ({ ...r }))));
  });

  it("saving the same selection again makes no duplicates, and says so", async () => {
    const host = await openDesignPage();
    selectSix(host);
    for (let round = 0; round < 2; round++) {
      rightClick(host, "r-alpha");
      await menuClick("Save 6 references");
      await waitFor("the report", () => !!dialog("Save references"));
      if (round === 1) {
        expect(dialog("Save references")!.textContent).toContain("Nothing new was written");
        expect(dialog("Save references")!.textContent).toContain("6 were already there, the same file, so no second copy was made.");
      }
      await press(dialog("Save references"), "Done");
    }
    expect(fs.readdirSync(exportDir)).toHaveLength(6);
  });

  it("closing the folder question saves nothing and reports nothing", async () => {
    const host = await openDesignPage();
    folderAnswer = null;
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Save 6 references");
    await flush(20);
    expect(dialog("Save references")).toBeNull();
    expect(fs.readdirSync(exportDir)).toEqual([]);
    expect(selected(host)).toEqual(SIX);
  });

  it("one bad item does not stop the other five: it is named with the reason, and Retry tries only that one", async () => {
    const host = await openDesignPage();
    fs.rmSync(abs("references/delta.png"));
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Save 6 references");
    await waitFor("the report", () => !!dialog("Save references"));
    const report = dialog("Save references")!;
    expect(report.querySelector("h3")!.textContent).toBe("1 of 6 references was not saved");
    expect(listed(report, "References that were not saved")).toEqual(["Deltaits file is missing from the project folder (references/delta.png)"]);
    expect(fs.readdirSync(exportDir).sort()).toEqual(["Alpha.png", "Bravo.png", "Charlie clip.mp4", "Echo.png", "Foxtrot clip.mp4"]);

    // The file comes back; the retry goes to the same folder, for that one reference only, with no second question.
    write("references/delta.png", "DELTA");
    await press(report, "Retry the one that failed");
    await waitFor("the retry", () => calls.filter((c) => c.method === "saveReferencesAs").length === 2);
    expect(calls.filter((c) => c.method === "saveReferencesAs")[1].args).toEqual([["r-delta"], exportDir]);
    await waitFor("the report of all six", () => dialog("Save references")?.querySelector("h3")?.textContent === "Saved 6 references");
    expect(fs.readdirSync(exportDir)).toHaveLength(6);
    expect(listed(dialog("Save references"), "References that were not saved")).toEqual([]);
  });
});

describe("Rename N references…", () => {
  async function openRename(host: HTMLElement): Promise<HTMLElement> {
    selectSix(host);
    rightClick(host, "r-alpha");
    await menuClick("Rename 6 references");
    await waitFor("the rename dialog", () => !!dialog("Rename 6 references"));
    return dialog("Rename 6 references")!;
  }

  it("shows every old name beside its new one before anything changes, and flags a taken name", async () => {
    const host = await openDesignPage();
    const box = await openRename(host);
    expect(listed(box, "Old name and new name of each reference")).toEqual([]);
    expect(Array.from(box.querySelectorAll("button")).find((b) => /^Rename/.test(b.textContent ?? ""))!.disabled, "nothing to rename yet").toBe(true);
    await type(box.querySelector("#prod-ref-bulk-name") as HTMLInputElement, "Hero");
    expect(listed(box, "Old name and new name of each reference")).toEqual([
      "Alpha→Hero 1",
      "Bravo→Hero 2.001“Hero 2” is another reference’s name",
      "Charlie clip→Hero 3",
      "Delta→Hero 4",
      "Echo→Hero 5",
      "Foxtrot clip→Hero 6",
    ]);
    expect(box.querySelector(".name-prompt-taken")!.textContent).toContain("One of these names belongs to a reference that is not selected");
    // Still only a preview.
    expect(refNames()).toEqual(REFS.map((r) => r.name));
    expect(calls.some((c) => c.method === "renameReferences")).toBe(false);
  });

  it("a name that can't be used is refused in the dialog", async () => {
    const host = await openDesignPage();
    const box = await openRename(host);
    await type(box.querySelector("#prod-ref-bulk-name") as HTMLInputElement, "Hero [x]");
    expect(box.querySelector(".name-prompt-error")!.textContent).toMatch(/can't contain \[ \] or @/);
    expect(Array.from(box.querySelectorAll("button")).find((b) => /^Rename/.test(b.textContent ?? ""))!.disabled).toBe(true);
    expect(listed(box, "Old name and new name of each reference")).toEqual([]);
  });

  it("Cancel changes nothing", async () => {
    const host = await openDesignPage();
    const before = JSON.stringify(doc());
    const box = await openRename(host);
    await type(box.querySelector("#prod-ref-bulk-name") as HTMLInputElement, "Hero");
    await press(box, "Cancel");
    expect(dialog("Rename 6 references")).toBeNull();
    expect(JSON.stringify(doc())).toBe(before);
    expect(tileNames(host)).toEqual(REFS.map((r) => r.name));
    expect(selected(host)).toEqual(SIX);
  });

  it("Rename: Hero 1 to Hero 6 in page order, in one undo step, with categories, cards, files and links as they were", async () => {
    const host = await openDesignPage();
    const depth = historyState(id).depth;
    const box = await openRename(host);
    await type(box.querySelector("#prod-ref-bulk-name") as HTMLInputElement, "Take");
    await press(box, "Rename 6 references");
    await waitFor("the dialog to close", () => dialog("Rename 6 references") === null);
    expect(tileNames(host)).toEqual(["Take 1", "Take 2", "Take 3", "Take 4", "Take 5", "Take 6", "Golf", "Hero 2"]);
    expect(refNames()).toEqual(["Take 1", "Take 2", "Take 3", "Take 4", "Take 5", "Take 6", "Golf", "Hero 2"]);
    expect(historyState(id).depth).toBe(depth + 1);
    const after = doc().references ?? [];
    expect(after.map((r) => r.id)).toEqual(REFS.map((r) => r.id));
    for (const before of REFS) {
      const now = after.find((r) => r.id === before.id)!;
      expect({ ...now, name: "", aliases: undefined }, before.name).toEqual({ ...before, name: "", aliases: undefined });
    }
    expect(doc().scenes[0].shots[0].prompt).toBe("@[Take 1] meets @[Take 2], then @[Take 1] leaves. @[Golf] stays.");
    // Still the same six tiles selected, under their new names.
    expect(selected(host)).toEqual(SIX);
    // One Undo puts all six names back.
    undo();
    expect(refNames()).toEqual(REFS.map((r) => r.name));
  });
});

describe("Delete N references", () => {
  it("the Delete key asks once, naming the count and which are in use, in a single delete's words", async () => {
    const host = await openDesignPage();
    selectSix(host);
    key("Delete");
    await waitFor("the question", () => !!dialog("Delete 6 references"));
    const ask = dialog("Delete 6 references")!;
    expect(ask.querySelector("h3")!.textContent).toBe("Delete 6 references?");
    await waitFor("the usage check", () => listed(ask, "References in use").length > 0);
    expect(ask.textContent).toContain("They move to the Trash, with their files unless something else in the project shares a file, and can be restored from there.");
    expect(ask.textContent).toContain("3 of them are in use.");
    expect(ask.textContent).toContain("Deleting removes them from those places, or leaves them without it. Restoring does not put them back where they were used.");
    expect(listed(ask, "References in use").map((l) => l.replace(/(Alpha|Bravo|Echo).*/, "$1"))).toEqual(["Alpha", "Bravo", "Echo"]);
    expect(calls.filter((c) => c.method === "referencesDeleteReasons")).toHaveLength(1);
    // Nothing has moved, and Cancel keeps it that way.
    expect(trashedFiles()).toEqual([]);
    await press(ask, "Cancel");
    expect(dialog("Delete 6 references")).toBeNull();
    expect(refNames()).toEqual(REFS.map((r) => r.name));
    expect(selected(host)).toEqual(SIX);
    expect(calls.some((c) => c.method === "deleteReferences")).toBe(false);
  });

  it("when the usage check fails it says so, and still names what the page itself knows to be in use", async () => {
    const host = await openDesignPage();
    W.cascade.referencesDeleteReasons = async () => { throw new Error("the Image Suite file could not be read"); };
    selectSix(host);
    key("Delete");
    await waitFor("the question", () => !!dialog("Delete 6 references"));
    const ask = dialog("Delete 6 references")!;
    await waitFor("the page's own verdict", () => listed(ask, "References in use").length > 0);
    expect(ask.textContent).toContain("Cascade couldn't check every place they might be used (the Image Suite file could not be read).");
    expect(listed(ask, "References in use").map((l) => l.replace(/(Alpha|Bravo|Echo).*/, "$1"))).toEqual(["Alpha", "Bravo", "Echo"]);
    await press(ask, "Cancel");
    expect(refNames()).toEqual(REFS.map((r) => r.name));
  });

  it("confirmed from the menu: one call, all six in the Trash, one Undo brings them back", async () => {
    const host = await openDesignPage();
    const depth = historyState(id).depth;
    selectSix(host);
    rightClick(host, "r-echo");
    await menuClick("Delete 6 references");
    await waitFor("the question", () => !!dialog("Delete 6 references"));
    await waitFor("the usage check", () => !Array.from(dialog("Delete 6 references")!.querySelectorAll("button")).find((b) => /^Delete/.test(b.textContent ?? ""))!.disabled);
    await press(dialog("Delete 6 references"), "Delete 6 references");
    await waitFor("the six to leave the page", () => tileNames(host).length === 2);
    expect(tileNames(host)).toEqual(["Golf", "Hero 2"]);
    expect(dialog(/Delete/)).toBeNull();
    expect(calls.filter((c) => c.method === "deleteReferences")).toHaveLength(1);
    expect(calls.some((c) => c.method === "deleteReference"), "not six single deletes").toBe(false);
    expect(trashedFiles()).toHaveLength(6);
    expect(historyState(id).depth).toBe(depth + 1);
    expect(bar(host), "nothing is selected any more").toBeNull();
    await waitFor("the Trash button's count", () => /Trash \(6/.test(host.querySelector(".prod-ref-trash-btn")?.textContent ?? ""));
    undo();
    expect(refNames().sort()).toEqual(REFS.map((r) => r.name).sort());
  });

  it("one that can't be deleted is reported by name; the other five are in the Trash", async () => {
    const host = await openDesignPage();
    moveFails = "references/delta.png";
    selectSix(host);
    key("Delete");
    await waitFor("the question", () => !!dialog("Delete 6 references"));
    await waitFor("the usage check", () => !Array.from(dialog("Delete 6 references")!.querySelectorAll("button")).find((b) => /^Delete/.test(b.textContent ?? ""))!.disabled);
    await press(dialog("Delete 6 references"), "Delete 6 references");
    await waitFor("the report", () => !!dialog("Delete references"));
    const report = dialog("Delete references")!;
    expect(report.querySelector("h3")!.textContent).toBe("One reference was not deleted");
    expect(report.textContent).toContain("Moved 5 references to the Trash.");
    expect(listed(report, "References that were not deleted")[0]).toMatch(/^Delta.*can't be moved/);
    expect(tileNames(host)).toEqual(["Delta", "Golf", "Hero 2"]);
    expect(trashedFiles()).toHaveLength(5);
    await press(report, "Done");
    expect(dialog(/Delete/)).toBeNull();
  });

  it("the Delete key asks for one reference too, and does nothing while a name is being typed", async () => {
    const host = await openDesignPage();
    clickTile(host, "r-delta");
    const field = tile(host, "r-delta").querySelector(".prod-ref-edit-name") as HTMLInputElement;
    field.focus();
    key("Delete", {}, field);
    expect(dialog(/^Delete/)).toBeNull();
    field.blur();
    key("Delete");
    await waitFor("the question", () => !!dialog("Delete 1 reference"));
    expect(dialog("Delete 1 reference")!.querySelector("h3")!.textContent).toBe("Delete 1 reference?");
    expect(refNames()).toContain("Delta");
  });

  it("the menu's Delete reference for one keeps the single delete: an unused one goes straight to the Trash", async () => {
    const host = await openDesignPage();
    rightClick(host, "r-delta");
    await menuClick("Delete reference");
    await waitFor("Delta to leave", () => !tileNames(host).includes("Delta"));
    expect(calls.filter((c) => c.method === "deleteReference").map((c) => c.args[0])).toEqual(["r-delta"]);
    expect(trashedFiles()).toEqual(["delta.png"]);
  });
});

describe("gestures that were there before still work with a selection", () => {
  it("dragging one of the selected tiles carries the whole selection; dragging another tile carries just it", async () => {
    const host = await openDesignPage();
    selectSix(host);
    const carried = (refId: string): { one: string; many: string | undefined } => {
      const data = new Map<string, string>();
      const event = new W.MouseEvent("dragstart", { bubbles: true, cancelable: true }) as MouseEvent & { dataTransfer: unknown };
      Object.defineProperty(event, "dataTransfer", { value: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: "" } });
      const el = tile(host, refId);
      act(() => { (el.querySelector("[draggable='true']") ?? el).dispatchEvent(event); });
      return { one: data.get("application/x-cascade-reference") ?? "", many: data.get("application/x-cascade-references") };
    };
    const group = carried("r-bravo");
    expect(group.one).toBe("r-bravo");
    expect(JSON.parse(group.many ?? "[]").sort()).toEqual([...SIX].sort());
    const single = carried("r-golf");
    expect(single).toEqual({ one: "r-golf", many: undefined });
    expect(selected(host), "an unselected tile picked up becomes the selection").toEqual(["r-golf"]);
  });
});
