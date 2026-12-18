/**
 * Reference names the way Blender names things (asked by Chuck, 2026-12-18):
 * a taken name is numbered ".001", ".002", … (the first number free), and a
 * rename that asks for a name of its own family takes it: the reference that
 * held it is numbered to make room, so "Hero.001" renamed to "Hero" turns the
 * old "Hero" into "Hero.001".
 *
 * What Blender does was measured, not remembered: Blender 5.3 headless,
 * `ID.rename(name, mode="SAME_ROOT")` (the mode its UI uses). The cases in
 * "the rename plan" below are that run's cases, with its results.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CustomRef, Production, ProductionShot, ShotSequence } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-blender-names-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { collisionFreeRefName, compareRefNames, distinctRefNames, legacyDupBase, planReferenceRenames, sameRefNameRoot, splitRefNameNumber } from "../src/shared/ref-names.js";
import { BulkRenameDialog, renamePreview } from "../src/renderer/src/components/production/reference-bulk.js";
import { RefFigure } from "../src/renderer/src/components/production/references.js";
import { autoLayoutNodes } from "../src/renderer/src/features/moodboard/moodboard-layout.js";
import {
  deleteReference,
  importBoardDataUrl,
  importBoardVideo,
  pipeVideoFileToShot,
  renameReference,
  renameReferences,
  saveGenerationAsReference,
  saveSequenceVideoAsReference,
  savedRefName,
  upgradeLegacyDupNames,
} from "../src/main/pipeline.js";
import { videoStillName } from "../src/main/video-still.js";
import { loadProduction, PRODUCTION_SCHEMA_VERSION, saveProduction } from "../src/main/productions.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const noop = (): void => {};
const names = (p: Production): string[] => (p.references ?? []).map((r) => r.name);
const named = (p: Production, id: string): string | undefined => (p.references ?? []).find((r) => r.id === id)?.name;
/** The plan as "id: from → to" lines, a reference that only moved marked. */
const lines = (plan: ReturnType<typeof planReferenceRenames>): string[] =>
  plan.map((c) => `${c.id}: ${c.from} → ${c.to}${c.madeRoomFor ? ` (room for ${c.madeRoomFor})` : ""}${c.follows ? ` (copy of ${c.follows})` : ""}`);

function makeShot(number: string, overrides: Partial<ProductionShot> = {}): ProductionShot {
  return { id: `shot-${number}`, number, audio: "", visual: `Visual ${number}`, ...overrides };
}

function makeProduction(folder: string, references: CustomRef[] = [], shots: ProductionShot[] = [makeShot("0100")]): Production {
  return {
    meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: shots.map((shot) => ({ number: 1, title: "S1", shots: [shot] })),
    characters: [],
    products: [],
    references,
    referenceCategories: [{ id: "cat-people", name: "People" }, { id: "cat-sets", name: "Sets" }],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as Production;
}

function withProject<T>(run: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-blender-names-"));
  try {
    for (const rel of ["boards/0100/frame.jpg", "out/0100/clip.mp4", "out/seq/take.mp4"]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), `bytes of ${rel}`);
    }
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("a name as root and number", () => {
  it("reads the number the app gives, and nothing else, as a number", () => {
    expect(splitRefNameNumber("Hero")).toEqual({ root: "Hero", number: null });
    expect(splitRefNameNumber("Hero.001")).toEqual({ root: "Hero", number: 1 });
    expect(splitRefNameNumber(" Hero.012 ")).toEqual({ root: "Hero", number: 12 });
    expect(splitRefNameNumber("Hero.1000")).toEqual({ root: "Hero", number: 1000 });
    // Not the app's numbers: a version, a decimal, a bare number.
    expect(splitRefNameNumber("Take 2.5")).toEqual({ root: "Take 2.5", number: null });
    expect(splitRefNameNumber("Hero.01")).toEqual({ root: "Hero.01", number: null });
    expect(splitRefNameNumber(".001")).toEqual({ root: ".001", number: null });
  });

  it("knows a family by its root, whatever the letter case", () => {
    expect(sameRefNameRoot("Hero.001", "Hero")).toBe(true);
    expect(sameRefNameRoot("hero.002", "HERO.001")).toBe(true);
    expect(sameRefNameRoot("Hero", "Hero 2")).toBe(false);
    expect(sameRefNameRoot("Villain", "Hero")).toBe(false);
    expect(sameRefNameRoot("Villain.001", "Hero.001")).toBe(false);
  });

  it("numbers a taken name from its root, past .999 too, and never makes a _dup", () => {
    const taken = ["Hero", ...Array.from({ length: 999 }, (_, i) => `Hero.${String(i + 1).padStart(3, "0")}`)];
    expect(collisionFreeRefName(taken, "Hero")).toBe("Hero.1000");
    expect(collisionFreeRefName([...taken, "Hero.1000"], "Hero.1000")).toBe("Hero.1001");
    expect(collisionFreeRefName(["Hero"], "Hero")).not.toMatch(/_dup/);
  });
});

describe("the order of names wherever references are sorted by name", () => {
  it("keeps a family together and in counting order", () => {
    const shuffled = ["Hero.002", "Heroic", "Hero 2", "Villain", "hero.001", "Hero", "Hero.010", "Anna"];
    expect([...shuffled].sort(compareRefNames)).toEqual(["Anna", "Hero", "hero.001", "Hero.002", "Hero.010", "Hero 2", "Heroic", "Villain"]);
    // What a plain text sort does with the same names: "Hero 2" lands inside the family.
    expect([...shuffled].sort((a, b) => a.localeCompare(b)).indexOf("Hero 2")).toBeLessThan([...shuffled].sort((a, b) => a.localeCompare(b)).indexOf("Hero.002"));
  });

  it("is the order of the moodboard's shelf", () => {
    const refs = ["Hero.002", "Hero 2", "Hero", "Hero.001"].map((name, i) => ({ id: `r${i}`, name }));
    const placed = autoLayoutNodes(refs).map((n) => refs.find((r) => r.id === n.refId)!.name);
    expect(placed).toEqual(["Hero", "Hero.001", "Hero.002", "Hero 2"]);
  });
});

describe("the rename plan: Blender's rule for a name that is in use", () => {
  const refs = (...list: string[]): Array<{ id: string; name: string }> => list.map((name, i) => ({ id: "abcdefgh"[i], name }));
  const plan = (list: string[], id: string, name: string): string[] => lines(planReferenceRenames(refs(...list), [{ id, name }]));

  it("the number taken off: the renamed one gets the name, the old holder gets the number", () => {
    expect(plan(["Hero", "Hero.001"], "b", "Hero")).toEqual(["b: Hero.001 → Hero", "a: Hero → Hero.001 (room for b)"]);
    expect(plan(["Hero", "Hero.001", "Hero.002"], "c", "Hero")).toEqual(["c: Hero.002 → Hero", "a: Hero → Hero.002 (room for c)"]);
  });

  it("the holder takes the first number free, which is the swap unless a lower one is free", () => {
    expect(plan(["Hero", "Hero.003"], "b", "Hero")).toEqual(["b: Hero.003 → Hero", "a: Hero → Hero.001 (room for b)"]);
  });

  it("an unrelated name in use: the renamed one is numbered, the holder is untouched", () => {
    expect(plan(["Hero", "Villain"], "b", "Hero")).toEqual(["b: Villain → Hero.001"]);
    expect(plan(["Hero", "Hero.001", "Villain"], "c", "Hero")).toEqual(["c: Villain → Hero.002"]);
    expect(plan(["Hero.001", "Villain.001"], "b", "Hero.001")).toEqual(["b: Villain.001 → Hero.002"]);
  });

  it("any two names of one family: the name asked for is taken, the holder counts on", () => {
    expect(plan(["Hero", "Hero.001"], "a", "Hero.001")).toEqual(["a: Hero → Hero.001", "b: Hero.001 → Hero.002 (room for a)"]);
    expect(plan(["Hero", "Hero.001", "Hero.002"], "b", "Hero.002")).toEqual(["b: Hero.001 → Hero.002", "c: Hero.002 → Hero.001 (room for b)"]);
  });

  it("matches without regard to letter case, and keeps the case typed", () => {
    expect(plan(["Hero", "hero.001"], "b", "hero")).toEqual(["b: hero.001 → hero", "a: Hero → Hero.001 (room for b)"]);
  });

  it("a free name, and a name only its own, need nobody to move", () => {
    expect(plan(["Hero", "Hero.001"], "b", "Champion")).toEqual(["b: Hero.001 → Champion"]);
    expect(plan(["Hero", "Hero.001"], "b", "hero.001")).toEqual(["b: Hero.001 → hero.001"]);
    expect(plan(["Hero", "Hero.001"], "b", "Hero.002")).toEqual(["b: Hero.001 → Hero.002"]);
  });

  it("in a batch: an earlier member is never moved, a holder outside it is, once", () => {
    // b and c both ask for "Hero"; a holds it and is not in the batch.
    const batch = planReferenceRenames(refs("Hero", "Hero.001", "Hero.002"), [{ id: "b", name: "Hero" }, { id: "c", name: "Hero" }]);
    expect(lines(batch)).toEqual(["b: Hero.001 → Hero", "c: Hero.002 → Hero.001", "a: Hero → Hero.002 (room for b)"]);
    expect(new Set(batch.map((c) => c.to.toLowerCase())).size).toBe(3);
  });

  it("the bulk dialog's numbered names resolve the same way, and the preview lists the reference that made room", () => {
    const all = [{ id: "a", name: "Hero 1" }, { id: "b", name: "Hero 1.001" }, { id: "c", name: "Spare" }, { id: "d", name: "Hero 2" }];
    // "Hero" for b and c: b asks for "Hero 1" (its own family: taken from a), c asks for "Hero 2" (unrelated: numbered).
    expect(lines(renamePreview(all, [all[1], all[2]], "Hero"))).toEqual(["b: Hero 1.001 → Hero 1", "c: Spare → Hero 2.001", "a: Hero 1 → Hero 1.001 (room for b)"]);
  });

  it("a video's 720p copy is renamed with it, so a swap cannot hand it to the other video", () => {
    const all = refs("Hero", "Hero.001", "Hero_720p", "Hero.001_720p").map((r) => ({ ...r, media: "video" }));
    expect(lines(planReferenceRenames(all, [{ id: "b", name: "Hero" }]))).toEqual([
      "b: Hero.001 → Hero",
      "a: Hero → Hero.001 (room for b)",
      "d: Hero.001_720p → Hero_720p (copy of b)",
      "c: Hero_720p → Hero.001_720p (copy of a)",
    ]);
  });

  it("never ends with two references of one name, whatever is asked (5,000 random renames)", () => {
    let seed = 20261218;
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const pool = ["Hero", "Hero.001", "Hero.002", "Hero.003", "hero", "Villain", "Villain.001", "Hero 1", "Hero 2", "Hero_720p", "Hero.001_720p", "Ref", "Ref.001"];
    let list = ["Hero", "Hero.001", "Hero.002", "Villain", "Hero 1", "Hero_720p", "Ref"].map((name, i) => ({ id: `r${i}`, name }));
    for (let step = 0; step < 5000; step++) {
      const count = 1 + rand(3);
      const picked = [...list].sort(() => rand(3) - 1).slice(0, count);
      const planned = planReferenceRenames(list, picked.map((r) => ({ id: r.id, name: pool[rand(pool.length)] })));
      const to = new Map(planned.map((c) => [c.id, c.to]));
      list = list.map((r) => ({ id: r.id, name: to.get(r.id) ?? r.name }));
      const keys = list.map((r) => r.name.toLowerCase());
      expect(new Set(keys).size, `step ${step}: ${keys.join(", ")}`).toBe(list.length);
      // Everyone asked got the name asked for, or that name numbered.
      for (const c of planned) if (!c.madeRoomFor && !c.follows) expect(sameRefNameRoot(c.to, c.asked), `${c.asked} became ${c.to}`).toBe(true);
    }
  });
});

describe("the bulk rename dialog", () => {
  it("lists the reference that makes room, says why, and asks main only for the selection", async () => {
    const all = [{ id: "a", name: "Take 1" }, { id: "b", name: "Take 1.001" }, { id: "c", name: "Spare" }].map((r) => ({ ...r, shotIds: [] })) as CustomRef[];
    const sent: Array<Array<{ id: string; name: string }>> = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(BulkRenameDialog, { refs: [all[1], all[2]], allRefs: all, busy: false, onConfirm: (r) => sent.push(r), onClose: () => {} }));
    });
    const box = document.querySelector('[role="dialog"][aria-label="Rename 2 references"]')!;
    const field = box.querySelector("#prod-ref-bulk-name") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, "Take");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const rows = Array.from(box.querySelectorAll('ul[aria-label="Old name and new name of each reference"] li')).map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());
    expect(rows).toEqual(["Take 1.001→Take 1", "Spare→Take 2", "Take 1→Take 1.001not selected: its name goes to “Take 1.001”"]);
    expect(box.querySelector(".name-prompt-taken")!.textContent).toContain("One name here is taken from a reference of the same name that is not selected");
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(sent).toEqual([[{ id: "b", name: "Take 1" }, { id: "c", name: "Take 2" }]]);
    await act(async () => { root.unmount(); });
    host.remove();
  });
});

describe("a list of names with every repeat numbered", () => {
  it("the first holder keeps the name, later ones take the first number free", () => {
    expect(distinctRefNames(["Hero", "hero", "Villain", "Hero"])).toEqual(["Hero", "hero.001", "Villain", "Hero.002"]);
    // The second "Hero" must not take the ".001" a later entry already has.
    expect(distinctRefNames(["Hero", "Hero", "Hero.001"])).toEqual(["Hero", "Hero.002", "Hero.001"]);
  });

  it("gives back the same names when they are already all different", () => {
    const list = ["Hero", "Hero.001", "Villain", ""];
    expect(distinctRefNames(list)).toEqual(list);
  });
});

describe("the acceptance checks, in main", () => {
  it("three references all named Hero end up Hero, Hero.001, Hero.002", () => {
    withProject((root) => {
      const p = makeProduction(root);
      for (const rel of ["boards/0100/frame.jpg", "out/0100/clip.mp4", "boards/0100/frame.jpg"]) saveGenerationAsReference(p, rel, { name: "Hero" });
      expect(names(p)).toEqual(["Hero", "Hero.001", "Hero.002"]);
      expect(JSON.stringify(p)).not.toContain("_dup");
    });
  });

  it("with Hero.001 deleted, another Hero becomes Hero.001: the lowest number free", () => {
    withProject((root) => {
      const p = makeProduction(root);
      for (let i = 0; i < 3; i++) saveGenerationAsReference(p, "boards/0100/frame.jpg", { name: "Hero" });
      deleteReference(p, p.references!.find((r) => r.name === "Hero.001")!.id, noop);
      expect(names(p)).toEqual(["Hero", "Hero.002"]);
      expect(saveGenerationAsReference(p, "boards/0100/frame.jpg", { name: "Hero" }).name).toBe("Hero.001");
      expect(names(p)).toEqual(["Hero", "Hero.002", "Hero.001"]);
    });
  });

  /** Two Heroes, each with a card, a category, a picture, prompts that cite it and wires that hold it. */
  function twoHeroes(): { p: Production; shot: ProductionShot } {
    const shot = makeShot("0100", {
      prompt: "@[Hero] meets @[Hero.001] at dawn",
      graphVideoPrompt: "@[Hero.001] turns to @[hero]",
      graphVideoNodes: [{ id: "vid0", prompt: "push in on @[Hero]", refIds: ["r-first"] }, { id: "vid1", prompt: "@[Hero.001] alone", refIds: ["r-second"] }],
      graphEditNodes: [{ id: "edit0", prompt: "relight @[Hero.001]", source: { kind: "ref", refId: "r-second" } }],
      graphTweenRefIds: ["r-first", "r-second"],
      graphTweenBlocks: [{ id: "tw0", startRefId: "r-first", endRefId: "r-second", prompt: "from @[Hero] to @[Hero.001]", startSec: 0, durationSec: 2 }],
      graphVideoRefIds: ["r-second", "r-first"],
      graphVideoSourceRefId: "r-first",
      refIds: ["r-first", "r-second"],
      graphLayout: { positions: { "ref:r-first": { x: 10, y: 20 }, "ref:r-second": { x: 300, y: 40 } } },
    });
    const p = makeProduction("C:/test", [
      { id: "r-first", name: "Hero", imagePath: "references/hero.png", categoryId: "cat-people", purpose: "subject", visualSummary: "tall, red coat", shotIds: ["shot-0100"] },
      { id: "r-second", name: "Hero.001", imagePath: "references/hero-night.png", categoryId: "cat-sets", purpose: "environment", visualSummary: "the same street at night", aliases: ["Night hero"], shotIds: [] },
      { id: "r-other", name: "Villain", imagePath: "references/villain.png", shotIds: [] },
    ] as CustomRef[], [shot]);
    p.characters = [{ id: "c1", name: "Ada", key: "stands beside @[Hero], never @[Hero.001]", builder: { description: "as tall as @[Hero.001]" } } as Production["characters"][number]];
    p.styles = [{ id: "st1", name: "Look", prompt: "lit like @[Hero]" } as Production["styles"][number]];
    p.magicBible = {
      version: 1, synopsis: "s", assumptions: [], scenes: [],
      entities: [{ name: "Lead", kind: "character", descriptor: "d", refName: "Hero" }, { name: "Street", kind: "location", descriptor: "d", refName: "Hero.001", refNames: ["Hero.001", "Villain"] }],
      shotPlans: [{ number: "0100", mustCite: ["Hero", "Hero.001"] }],
      inputHash: "h", generatedAt: "2026-01-01",
    } as unknown as Production["magicBible"];
    (p as unknown as Record<string, unknown>).magicPrompts = { "shot-0100": "@[Hero.001] then @[Hero]" };
    return { p, shot };
  }

  it("Hero.001 renamed to Hero: it becomes Hero, the old Hero becomes Hero.001, in one step", () => {
    const { p } = twoHeroes();
    const said: string[] = [];
    renameReference(p, "r-second", "Hero", (m) => said.push(m));
    expect(names(p)).toEqual(["Hero.001", "Hero", "Villain"]);
    expect(said).toEqual(['Renamed reference "Hero.001" to "Hero". The reference that was called "Hero" is now "Hero.001".']);
    expect(JSON.stringify(p)).not.toContain("_dup");
  });

  it("…and each keeps its card, category, picture, id and place in the list", () => {
    const { p } = twoHeroes();
    const before = structuredClone(p.references!);
    renameReference(p, "r-second", "Hero", noop);
    const strip = (r: CustomRef): Record<string, unknown> => ({ ...r, name: undefined, aliases: undefined });
    expect(p.references!.map(strip)).toEqual(before.map(strip));
    expect(p.references!.map((r) => [r.id, r.categoryId, r.imagePath, r.visualSummary])).toEqual([
      ["r-first", "cat-people", "references/hero.png", "tall, red coat"],
      ["r-second", "cat-sets", "references/hero-night.png", "the same street at night"],
      ["r-other", undefined, "references/villain.png", undefined],
    ]);
    // An alias of its own stays; neither takes the name the other now has as an alias.
    expect(p.references!.map((r) => r.aliases)).toEqual([undefined, ["Night hero"], undefined]);
  });

  it("…and its chips and wiring: every prompt cites the same reference as before, every wire holds the same id", () => {
    const { p, shot } = twoHeroes();
    const wires = JSON.stringify([shot.graphVideoNodes!.map((n) => n.refIds), shot.graphEditNodes![0].source, shot.graphTweenRefIds, shot.graphTweenBlocks!.map((b) => [b.startRefId, b.endRefId]), shot.graphVideoRefIds, shot.graphVideoSourceRefId, shot.refIds, shot.graphLayout]);
    renameReference(p, "r-second", "Hero", noop);
    expect(JSON.stringify([shot.graphVideoNodes!.map((n) => n.refIds), shot.graphEditNodes![0].source, shot.graphTweenRefIds, shot.graphTweenBlocks!.map((b) => [b.startRefId, b.endRefId]), shot.graphVideoRefIds, shot.graphVideoSourceRefId, shot.refIds, shot.graphLayout])).toBe(wires);
    // Each tag keeps its place in the text and now says its own reference's new name.
    expect(shot.prompt).toBe("@[Hero.001] meets @[Hero] at dawn");
    expect(shot.graphVideoPrompt).toBe("@[Hero] turns to @[Hero.001]");
    expect(shot.graphVideoNodes!.map((n) => n.prompt)).toEqual(["push in on @[Hero.001]", "@[Hero] alone"]);
    expect(shot.graphEditNodes![0].prompt).toBe("relight @[Hero]");
    expect(shot.graphTweenBlocks![0].prompt).toBe("from @[Hero.001] to @[Hero]");
    expect((p as unknown as Record<string, Record<string, string>>).magicPrompts["shot-0100"]).toBe("@[Hero] then @[Hero.001]");
  });

  it("…and what else is bound by name: character and style text, and the Story Bible", () => {
    const { p } = twoHeroes();
    renameReference(p, "r-second", "Hero", noop);
    expect(p.characters[0].key).toBe("stands beside @[Hero.001], never @[Hero]");
    expect(p.characters[0].builder?.description).toBe("as tall as @[Hero]");
    expect(p.styles![0].prompt).toBe("lit like @[Hero.001]");
    expect(p.magicBible!.entities.map((e) => e.refName)).toEqual(["Hero.001", "Hero"]);
    expect(p.magicBible!.entities[1].refNames).toEqual(["Hero", "Villain"]);
    expect(p.magicBible!.shotPlans[0].mustCite).toEqual(["Hero.001", "Hero"]);
  });

  it("an unrelated reference renamed to a taken name gets the next number free; the holder is untouched", () => {
    const { p, shot } = twoHeroes();
    const before = JSON.stringify(p.references!.filter((r) => r.id !== "r-other"));
    renameReference(p, "r-other", "Hero", noop);
    expect(named(p, "r-other")).toBe("Hero.002");
    expect(JSON.stringify(p.references!.filter((r) => r.id !== "r-other"))).toBe(before);
    expect(shot.prompt).toBe("@[Hero] meets @[Hero.001] at dawn");
  });

  it("a bulk rename that takes a name of its own family moves the holder too, in the same step", () => {
    const { p, shot } = twoHeroes();
    const renamed = renameReferences(p, [{ id: "r-second", name: "Hero" }, { id: "r-other", name: "Hero" }], noop);
    expect(renamed).toEqual([{ id: "r-second", from: "Hero.001", to: "Hero" }, { id: "r-other", from: "Villain", to: "Hero.001" }, { id: "r-first", from: "Hero", to: "Hero.002" }]);
    expect(names(p)).toEqual(["Hero.002", "Hero", "Hero.001"]);
    expect(shot.prompt).toBe("@[Hero.002] meets @[Hero] at dawn");
  });

  it("a video's 720p copy stays with its video through the swap", () => {
    const p = makeProduction("C:/test", [
      { id: "v1", name: "Hero", media: "video", mediaPath: "references/a.mp4", shotIds: [] },
      { id: "v1-720", name: "Hero_720p", media: "video", mediaPath: "references/a_720p.mp4", shotIds: [] },
      { id: "v2", name: "Hero.001", media: "video", mediaPath: "references/b.mp4", shotIds: [] },
    ] as CustomRef[], [makeShot("0100", { graphVideoPrompt: "@[Hero_720p] runs" })]);
    renameReference(p, "v2", "Hero", noop);
    expect(p.references!.map((r) => [r.id, r.name])).toEqual([["v1", "Hero.001"], ["v1-720", "Hero.001_720p"], ["v2", "Hero"]]);
    expect(p.scenes[0].shots[0].graphVideoPrompt).toBe("@[Hero.001_720p] runs");
  });
});

describe("every path that names a reference by itself uses the one rule", () => {
  it("the automatic names: the plain name first, then .001", () => {
    expect(savedRefName([])).toBe("Saved Ref");
    expect(savedRefName(["Saved Ref"])).toBe("Saved Ref.001");
    expect(savedRefName(["saved ref", "Saved Ref.001"])).toBe("Saved Ref.002");
    expect(videoStillName([])).toBe("Video still");
    expect(videoStillName(["Video still", "Video still.001"])).toBe("Video still.002");
    // Names an earlier build gave stay as they are, and take no number away.
    expect(savedRefName(["Saved Ref_001", "Saved Ref_002"])).toBe("Saved Ref");
  });

  it("a save nobody named", () => {
    withProject((root) => {
      const p = makeProduction(root);
      expect(saveGenerationAsReference(p, "boards/0100/frame.jpg").name).toBe("Saved Ref");
      expect(saveGenerationAsReference(p, "out/0100/clip.mp4", { name: "   " }).name).toBe("Saved Ref.001");
    });
  });

  it("a picture and a clip dropped on a shot under a name that is taken", () => {
    withProject((root) => {
      const p = makeProduction(root, [{ id: "r1", name: "Hero", shotIds: [] }]);
      const png = `data:image/png;base64,${Buffer.from("png bytes").toString("base64")}`;
      importBoardDataUrl(p, "shot-0100", "Hero.png", png, noop);
      importBoardVideo(p, "shot-0100", "hero.mp4", "video/mp4", Buffer.from("clip bytes"), noop);
      expect(names(p)).toEqual(["Hero", "Hero.001", "hero.002"]);
    });
  });

  it("Mograph's Use in storyboard, and the clip a deleted sequence leaves behind", () => {
    withProject((root) => {
      const p = makeProduction(root, [{ id: "r1", name: "Title card", shotIds: [] }, { id: "r2", name: "Sequence 01", shotIds: [] }]);
      const exported = path.join(root, "out/0100/clip.mp4");
      expect(pipeVideoFileToShot(p, "shot-0100", exported, "Title card", noop).refName).toBe("Title card.001");
      const seq = {
        id: "sq1", name: "Sequence 01", shotIds: ["shot-0100"], enabled: true, accent: "blue",
        graph: { id: "sq1", number: "Sequence 01", audio: "", visual: "", graphVideoNodes: [{ id: "vid0", prompt: "", gens: [{ path: "out/seq/take.mp4" }], genIndex: 0 }] },
      } as unknown as ShotSequence;
      expect(saveSequenceVideoAsReference(p, seq)?.name).toBe("Sequence 01.001");
      expect(names(p).filter((n) => /_\d{3}$| \(\d+\)$|_dup/.test(n))).toEqual([]);
    });
  });
});

describe("a project read or saved never holds two references of one name", () => {
  const stored = (id: string): Production => JSON.parse(fs.readFileSync(path.join(dataDir, "productions", `${id}.json`), "utf8")) as Production;

  it("a list written with a repeat (a job's result, a window's own copy) is numbered on save", () => {
    const p = makeProduction("C:/test", [
      { id: "r1", name: "Hero", imagePath: "references/a.png", categoryId: "cat-people", shotIds: [] },
      { id: "r2", name: "hero", imagePath: "references/b.png", categoryId: "cat-sets", shotIds: [] },
      { id: "r3", name: "Hero.001", imagePath: "references/c.png", shotIds: [] },
    ], [makeShot("0100", { prompt: "@[Hero] waits" })]);
    p.meta.id = "twins";
    p.schemaVersion = PRODUCTION_SCHEMA_VERSION;
    saveProduction(p);
    const onDisk = stored("twins");
    expect(onDisk.references!.map((r) => [r.id, r.name, r.imagePath, r.categoryId])).toEqual([
      ["r1", "Hero", "references/a.png", "cat-people"],
      ["r2", "hero.002", "references/b.png", "cat-sets"],
      ["r3", "Hero.001", "references/c.png", undefined],
    ]);
    // The tag cited the first holder before, and still does.
    expect(onDisk.scenes[0].shots[0].prompt).toBe("@[Hero] waits");
    expect(loadProduction("twins")!.references!.map((r) => r.name)).toEqual(["Hero", "hero.002", "Hero.001"]);
  });
});

describe("names the old rule made (_dup): migrated once, on load", () => {
  const storeDir = (): string => path.join(dataDir, "productions");
  const docFile = (id: string): string => path.join(storeDir(), `${id}.json`);

  it("knows an old name by its ending, and nothing else", () => {
    expect(legacyDupBase("Hero_dup")).toBe("Hero");
    expect(legacyDupBase("Hero_dup_dup")).toBe("Hero");
    expect(legacyDupBase("Angle 3_DUP")).toBe("Angle 3");
    expect(legacyDupBase("Hero")).toBeNull();
    expect(legacyDupBase("Hero_dupe")).toBeNull();
    expect(legacyDupBase("dup")).toBeNull();
    expect(legacyDupBase("_dup")).toBeNull();
    // The old name numbered by today's rule (a second "Hero_dup" in one project).
    expect(legacyDupBase("Hero_dup.001")).toBe("Hero");
    expect(legacyDupBase("Hero.001")).toBeNull();
  });

  /** A project as the build before 2026-12-17 left it. */
  function legacyDoc(id: string): Record<string, unknown> {
    const shot = makeShot("0100", {
      prompt: "@[Hero] and @[Hero_dup] and @[hero_dup_dup]",
      graphVideoNodes: [{ id: "vid0", prompt: "@[Hero_dup] runs", refIds: ["r2", "r3"] }],
      refIds: ["r2"],
      graphLayout: { positions: { "ref:r2": { x: 5, y: 6 } } },
    });
    const p = makeProduction("C:/workspace/legacy", [
      { id: "r1", name: "Hero", imagePath: "references/hero.png", categoryId: "cat-people", shotIds: [] },
      { id: "r2", name: "Hero_dup", imagePath: "references/hero_dup.png", categoryId: "cat-sets", purpose: "subject", visualSummary: "the second hero", aliases: ["Stunt double"], shotIds: ["shot-0100"] },
      { id: "r3", name: "Hero_dup_dup", media: "video", mediaPath: "references/hero3.mp4", shotIds: [] },
      { id: "r3c", name: "Hero_dup_dup_720p", media: "video", mediaPath: "references/hero3_720p.mp4", shotIds: [] },
      // Its first holder is gone, but a character answers to the name: it must not become a twin of her.
      { id: "r4", name: "Ada_dup", imagePath: "references/ada.png", shotIds: [] },
      // Its first holder is gone and nothing answers to the name: it gets the plain name back.
      { id: "r5", name: "Lamp_dup", imagePath: "references/lamp.png", shotIds: [] },
      // Already taken numbers are left alone and stepped over.
      { id: "r6", name: "Car", shotIds: [] }, { id: "r7", name: "Car.001", shotIds: [] }, { id: "r8", name: "Car_dup", shotIds: [] },
    ] as CustomRef[], [shot]);
    p.meta.id = id;
    p.characters = [{ id: "c1", name: "Ada", key: "like @[Hero_dup]" } as Production["characters"][number]];
    p.magicBible = {
      version: 1, synopsis: "s", assumptions: [], scenes: [],
      entities: [{ name: "Lead", kind: "character", descriptor: "d", refName: "Hero_dup" }],
      shotPlans: [{ number: "0100", mustCite: ["Hero", "Hero_dup"] }],
      inputHash: "h", generatedAt: "2026-01-01",
    } as unknown as Production["magicBible"];
    return { ...p, schemaVersion: 3 };
  }

  it("each becomes what today's rule gives it, with everything attached, and the old name still finds it", () => {
    fs.mkdirSync(storeDir(), { recursive: true });
    fs.writeFileSync(docFile("legacy-dup"), JSON.stringify(legacyDoc("legacy-dup")), "utf8");

    const p = loadProduction("legacy-dup")!;
    expect(p.schemaVersion).toBe(4);
    expect(p.references!.map((r) => [r.id, r.name])).toEqual([
      ["r1", "Hero"], ["r2", "Hero.001"], ["r3", "Hero.002"], ["r3c", "Hero.002_720p"],
      ["r4", "Ada.001"], ["r5", "Lamp"], ["r6", "Car"], ["r7", "Car.001"], ["r8", "Car.002"],
    ]);
    expect(new Set(p.references!.map((r) => r.name.toLowerCase())).size).toBe(9);
    expect(p.references!.some((r) => /_dup/i.test(r.name))).toBe(false);

    // Card, category, files, ids and order as they were.
    const r2 = p.references![1];
    expect([r2.imagePath, r2.categoryId, r2.purpose, r2.visualSummary, r2.shotIds]).toEqual(["references/hero_dup.png", "cat-sets", "subject", "the second hero", ["shot-0100"]]);
    expect(p.references![2].mediaPath).toBe("references/hero3.mp4");
    // The old name is an alias, beside the one it had.
    expect(r2.aliases).toEqual(["Stunt double", "Hero_dup"]);
    expect(p.references![2].aliases).toEqual(["Hero_dup_dup"]);

    // Chips and wiring: tags follow, ids are untouched.
    const shot = p.scenes[0].shots[0];
    expect(shot.prompt).toBe("@[Hero] and @[Hero.001] and @[Hero.002]");
    expect(shot.graphVideoNodes![0]).toMatchObject({ prompt: "@[Hero.001] runs", refIds: ["r2", "r3"] });
    expect(shot.refIds).toEqual(["r2"]);
    // The stored canvas: each reference's node is its id, and each chip keeps its socket (bug #45).
    const sockets = (shot.graph?.edges ?? []).filter((e) => e.from.node.startsWith("ref:")).map((e) => `${e.from.node} → ${e.to.node} ${e.to.port}`);
    expect(sockets).toEqual(["ref:r1 → composer in-ref-0", "ref:r2 → composer in-ref-1", "ref:r3 → composer in-ref-2", "ref:r2 → videoprompt in-ref-0"]);
    expect(shot.graphLayout?.positions?.["ref:r2"]).toEqual({ x: 5, y: 6 });
    expect(p.characters[0].key).toBe("like @[Hero.001]");
    expect(p.magicBible!.entities[0].refName).toBe("Hero.001");
    expect(p.magicBible!.shotPlans[0].mustCite).toEqual(["Hero", "Hero.001"]);
  });

  it("keeps the project as it was in a backup, and a second load changes nothing", () => {
    const backup = JSON.parse(fs.readFileSync(path.join(storeDir(), "pre-migration", "legacy-dup-v3.json"), "utf8")) as Production;
    expect(backup.references!.map((r) => r.name)).toContain("Hero_dup");
    const bytes = fs.readFileSync(docFile("legacy-dup"), "utf8");
    const again = loadProduction("legacy-dup")!;
    expect(fs.readFileSync(docFile("legacy-dup"), "utf8")).toBe(bytes);
    expect(again.references!.map((r) => r.name)).toEqual(["Hero", "Hero.001", "Hero.002", "Hero.002_720p", "Ada.001", "Lamp", "Car", "Car.001", "Car.002"]);
  });

  it("a name ending in _dup that a person types afterwards is theirs to keep", () => {
    const p = loadProduction("legacy-dup")!;
    renameReference(p, "r5", "Lamp_dup", noop);
    saveProduction(p);
    expect(loadProduction("legacy-dup")!.references!.find((r) => r.id === "r5")?.name).toBe("Lamp_dup");
  });

  it("a project with no such name is not touched by the upgrade", () => {
    const p = makeProduction("C:/test", [{ id: "r1", name: "Hero", shotIds: [] }, { id: "r2", name: "Hero.001", shotIds: [] }]);
    const before = JSON.stringify(p);
    expect(upgradeLegacyDupNames(p)).toEqual([]);
    expect(JSON.stringify(p)).toBe(before);
  });

  // An old project could hold "Hero_dup" twice (the paths that never checked
  // a name). The save-time rule numbers the second "Hero_dup.001" before the
  // upgrade sees it: that is an old name too.
  it("an old name that was itself numbered is upgraded with the rest", () => {
    const p = makeProduction("C:/test", [{ id: "r1", name: "Hero", shotIds: [] }, { id: "r2", name: "Hero_dup", shotIds: [] }, { id: "r3", name: "Hero_dup.001", shotIds: [] }]);
    upgradeLegacyDupNames(p);
    expect(names(p)).toEqual(["Hero", "Hero.001", "Hero.002"]);
  });

  it("a record with no usable name does not stop the upgrade", () => {
    const p = makeProduction("C:/test", [{ id: "r1", name: 7 as unknown as string, shotIds: [] }, { id: "r2", name: "Hero_dup", shotIds: [] }]);
    expect(() => upgradeLegacyDupNames(p)).not.toThrow();
    expect(named(p, "r2")).toBe("Hero");
  });
});

// 2026-12-18, found by the review before this was reported: what a rename
// must not do to the things around the reference list.
describe("a rename and what is bound by name around the references", () => {
  // A tag finds a character before a reference of the same name. A reference
  // that took "Anna" from the character sheet's own reference would hand its
  // tags to the character, and the picture it stands for would never be sent.
  function annas(): Production {
    const p = makeProduction("C:/test", [
      { id: "r-sheet", name: "Anna", imagePath: "references/anna-sheet.png", shotIds: [] },
      { id: "r-alt", name: "Anna.001", imagePath: "references/anna-alt.png", shotIds: [] },
      { id: "r-can", name: "Can", imagePath: "references/can.png", shotIds: [] },
      { id: "r-can2", name: "Can.001", imagePath: "references/can-2.png", shotIds: [] },
    ] as CustomRef[], [makeShot("0100", { prompt: "@[Anna] waves at @[Anna.001] over a @[Can.001]" })]);
    p.characters = [{ id: "c1", name: "Anna" } as Production["characters"][number]];
    p.products = [{ id: "pr1", name: "Can" } as Production["products"][number]];
    return p;
  }

  it("a name a character or product goes by is never taken from its reference", () => {
    const p = annas();
    const said: string[] = [];
    renameReference(p, "r-alt", "Anna", (m) => said.push(m));
    renameReference(p, "r-can2", "Can", (m) => said.push(m));
    expect(names(p)).toEqual(["Anna", "Anna.001", "Can", "Can.001"]);
    expect(p.scenes[0].shots[0].prompt).toBe("@[Anna] waves at @[Anna.001] over a @[Can.001]");
    expect(said).toEqual([
      'Reference "Anna.001" keeps its name: "Anna" is the name of a character, and the reference called "Anna" stays with it.',
      'Reference "Can.001" keeps its name: "Can" is the name of a product, and the reference called "Can" stays with it.',
    ]);
  });

  it("…in a bulk rename too, and in its preview", () => {
    const p = annas();
    expect(renameReferences(p, [{ id: "r-alt", name: "Anna" }], noop)).toEqual([]);
    expect(names(p)).toEqual(["Anna", "Anna.001", "Can", "Can.001"]);
    const all = [{ id: "a", name: "Anna 1" }, { id: "b", name: "Anna 1.001" }, { id: "c", name: "Spare" }];
    expect(lines(renamePreview(all, [all[1], all[2]], "Anna", ["Anna 1"]))).toEqual(["b: Anna 1.001 → Anna 1.001", "c: Spare → Anna 2"]);
    expect(lines(renamePreview(all, [all[1], all[2]], "Anna"))).toEqual(["b: Anna 1.001 → Anna 1", "c: Spare → Anna 2", "a: Anna 1 → Anna 1.001 (room for b)"]);
  });

  it("the tile shows the name the reference has when a rename leaves it as it was", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const asked: string[] = [];
    await act(async () => {
      root.render(createElement(RefFigure, {
        prodId: "p1",
        refItem: { id: "r-alt", name: "Anna.001", artwork: "data:image/png;base64,AAAA", shotIds: [] } as CustomRef,
        onAttach: noop, onRemove: noop, onReorder: noop,
        onRename: async (_id: string, name: string) => { asked.push(name); },
      }));
    });
    const field = host.querySelector("input.prod-ref-name") as HTMLInputElement;
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, "Anna");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(field.value).toBe("Anna");
    await act(async () => {
      field.blur();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(asked).toEqual(["Anna"]);
    expect(field.value).toBe("Anna.001");
    await act(async () => { root.unmount(); });
    host.remove();
  });

  // Before the swap a renamed reference kept its old name as an alias, so a
  // prompt the rename did not reach still found it. In a swap the old name is
  // the other reference's name: every prompt in the project has to follow.
  it("an outdated shot, a stashed shot prompt and the style text follow a swap", () => {
    const p = makeProduction("C:/test", [{ id: "r1", name: "Hero", shotIds: [] }, { id: "r2", name: "Hero.001", shotIds: [] }] as CustomRef[]);
    p.outdatedShots = [makeShot("0900", { prompt: "@[Hero] long ago, @[Hero.001] behind", graphVideoPrompt: "@[Hero.001] leaves" })];
    p.promptOverrides = { "0100": "@[Hero.001] first, then @[Hero]" };
    p.visualStyle = "lit like @[Hero]";
    renameReference(p, "r2", "Hero", noop);
    expect(p.outdatedShots[0].prompt).toBe("@[Hero.001] long ago, @[Hero] behind");
    expect(p.outdatedShots[0].graphVideoPrompt).toBe("@[Hero] leaves");
    expect(p.promptOverrides).toEqual({ "0100": "@[Hero] first, then @[Hero.001]" });
    expect(p.visualStyle).toBe("lit like @[Hero.001]");
  });

  it("a tag written loosely (spaces, another letter case) follows its reference through a swap", () => {
    const p = makeProduction("C:/test", [{ id: "r1", name: "Hero", shotIds: [] }, { id: "r2", name: "Hero.001", shotIds: [] }] as CustomRef[], [makeShot("0100", { prompt: "@[ Hero ] and @[HERO.001]" })]);
    renameReference(p, "r2", "Hero", noop);
    expect(p.scenes[0].shots[0].prompt).toBe("@[Hero.001] and @[Hero]");
  });

  // Two names a tag cannot tell apart are one name: "Hero  A" and "Hero: A"
  // both find the reference called "Hero A".
  it("names a tag cannot tell apart count as the same name", () => {
    expect(collisionFreeRefName(["Hero A"], "Hero  A")).toBe("Hero  A.001");
    expect(distinctRefNames(["Hero A", "Hero: A", "hero a"])).toEqual(["Hero A", "Hero: A.001", "hero a.002"]);
    const p = makeProduction("C:/test", [{ id: "r1", name: "Hero A", shotIds: [] }, { id: "r2", name: "Villain", shotIds: [] }] as CustomRef[]);
    renameReference(p, "r2", "Hero  A", noop);
    expect(named(p, "r2")).toBe("Hero  A.001");
  });

  it("only a video's 720p copy follows it: a picture that happens to be called so keeps its name", () => {
    const p = makeProduction("C:/test", [
      { id: "i1", name: "Logo", imagePath: "references/logo.png", shotIds: [] },
      { id: "i2", name: "Logo_720p", imagePath: "references/logo-small.png", shotIds: [] },
    ] as CustomRef[]);
    renameReference(p, "i1", "Brand", noop);
    expect(names(p)).toEqual(["Brand", "Logo_720p"]);
  });
});
