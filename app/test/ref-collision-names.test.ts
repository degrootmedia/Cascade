/**
 * The name a reference ends up with.
 *
 * Reported by Chuck (2026-12-17): "when right click and saving references, the
 * new custom names weren't always respected." Two of the causes were rules
 * about names (the third, the save popup's own race, is in
 * name-prompt-select.test.ts):
 *
 *  - a name that was already taken came back changed in a way nobody had been
 *    told about, and differently depending on where the save was made
 *    ("Hero_dup" from the storyboard, the suites and a rename; "Hero_001" from
 *    a paste or a drop). There is one rule now: `Hero.001`, `Hero.002`, …
 *  - "Save image as…" on a reference offered the name of the file it is stored
 *    in, which is the name it was FIRST given (a rename changes the reference,
 *    not its file) or, for an imported video, the import's own file name.
 */
import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CustomRef, Production, ProductionShot } from "../src/shared/ipc.js";
import { collisionFreeRefName, numberedRenameNames, planReferenceRenames, referenceSaveFileName } from "../src/shared/ref-names.js";
import { uniqueRefName } from "../src/renderer/src/components/production/references.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { renameReference, saveGenerationAsReference, uniqueReferenceName } from "../src/main/pipeline.js";

describe("collisionFreeRefName: the one rule for a name that is taken", () => {
  it("leaves a free name exactly as typed", () => {
    expect(collisionFreeRefName([], "Hero")).toBe("Hero");
    expect(collisionFreeRefName(["Villain", "Car pass"], "Hero")).toBe("Hero");
    expect(collisionFreeRefName(["Hero"], "Hero shot")).toBe("Hero shot");
  });

  it("numbers a taken name .001, .002, … taking the first number free", () => {
    expect(collisionFreeRefName(["Hero"], "Hero")).toBe("Hero.001");
    expect(collisionFreeRefName(["Hero", "Hero.001"], "Hero")).toBe("Hero.002");
    expect(collisionFreeRefName(["Hero", "Hero.002"], "Hero")).toBe("Hero.001");
  });

  it("matches without regard to letter case or outer spaces, and keeps the case typed", () => {
    expect(collisionFreeRefName(["hero"], "HERO")).toBe("HERO.001");
    expect(collisionFreeRefName(["  Hero  "], "Hero")).toBe("Hero.001");
    expect(collisionFreeRefName(["Hero", "HERO.001"], " hero ")).toBe("hero.002");
  });

  it("counts on from a name that already carries a number, never stacking them", () => {
    expect(collisionFreeRefName(["Hero", "Hero.001"], "Hero.001")).toBe("Hero.002");
    expect(collisionFreeRefName(["Hero.001"], "Hero.001")).toBe("Hero.002");
  });

  it("keeps the number inside the 64 character limit", () => {
    const long = "a".repeat(64);
    const named = collisionFreeRefName([long], long);
    expect(named).toBe(`${"a".repeat(60)}.001`);
    expect(named.length).toBe(64);
  });

  it("returns an empty name as it is: the caller names an unnamed reference", () => {
    expect(collisionFreeRefName(["Hero"], "   ")).toBe("");
  });

  it("is the rule main uses and the rule the page uses", () => {
    const p = { references: [{ id: "a", name: "Hero" }, { id: "b", name: "Hero.001" }] } as unknown as Production;
    expect(uniqueReferenceName(p, "new", "Hero")).toBe("Hero.002");
    // A reference keeps its own name: it does not collide with itself.
    expect(uniqueReferenceName(p, "a", "Hero")).toBe("Hero");
    expect(uniqueRefName(["Hero", "Hero.001"], "Hero")).toBe("Hero.002");
    expect(uniqueRefName(["Hero"], "  ")).toBe("Reference");
  });
});

describe("referenceSaveFileName: what Save image as… offers", () => {
  it("offers the reference's name with the stored file's type", () => {
    expect(referenceSaveFileName("Renamed look", "references/Saved Ref_001.png")).toBe("Renamed look.png");
    expect(referenceSaveFileName("Car pass", "references/clip-0042.MP4")).toBe("Car pass.mp4");
    expect(referenceSaveFileName("Hero.001", "references\\Hero_2.jpg")).toBe("Hero.001.jpg");
  });

  it("drops what a file name can't hold, and never ends in a dot or a space", () => {
    expect(referenceSaveFileName("Hero: side/back?", "references/x.png")).toBe("Hero side back.png");
    expect(referenceSaveFileName("Hero v2.", "references/x.png")).toBe("Hero v2.png");
  });

  it("falls back to the stored file's name, then to a plain one", () => {
    expect(referenceSaveFileName("[]@", "references/clip-0042.mp4")).toBe("clip-0042.mp4");
    expect(referenceSaveFileName("", undefined)).toBe("reference.png");
    expect(referenceSaveFileName("Old inline", undefined, ".webp")).toBe("Old inline.webp");
  });
});

describe("numberedRenameNames and planReferenceRenames: a batch rename", () => {
  it("numbers the shared name in the order given", () => {
    expect(numberedRenameNames("Hero", 3)).toEqual(["Hero 1", "Hero 2", "Hero 3"]);
    expect(numberedRenameNames("  Hero  ", 1)).toEqual(["Hero"]);
    expect(numberedRenameNames("Hero", 0)).toEqual([]);
    const names = numberedRenameNames("b".repeat(64), 12);
    expect(names[11]).toBe(`${"b".repeat(61)} 12`);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(64);
  });

  it("gives each reference the name asked, numbering only what collides with a reference outside the batch", () => {
    const refs = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }, { id: "c", name: "Hero 2" }, { id: "d", name: "Delta" }];
    const plan = planReferenceRenames(refs, [{ id: "a", name: "Hero 1" }, { id: "b", name: "Hero 2" }, { id: "d", name: "Hero 3" }]);
    expect(plan).toEqual([
      { id: "a", from: "Alpha", asked: "Hero 1", to: "Hero 1" },
      { id: "b", from: "Beta", asked: "Hero 2", to: "Hero 2.001" },
      { id: "d", from: "Delta", asked: "Hero 3", to: "Hero 3" },
    ]);
  });

  it("lets the batch reuse names its own members are giving up", () => {
    const refs = [{ id: "a", name: "Hero 2" }, { id: "b", name: "Hero 1" }];
    expect(planReferenceRenames(refs, [{ id: "a", name: "Hero 1" }, { id: "b", name: "Hero 2" }]).map((p) => p.to)).toEqual(["Hero 1", "Hero 2"]);
  });

  it("numbers two members that ask for the same name, and skips ids that are not references", () => {
    const refs = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    expect(planReferenceRenames(refs, [{ id: "a", name: "Same" }, { id: "gone", name: "Same" }, { id: "b", name: "same" }]).map((p) => p.to)).toEqual(["Same", "same.001"]);
  });
});

// ---- main: every save with a custom name keeps it ---------------------------

function makeShot(number: string, overrides: Partial<ProductionShot> = {}): ProductionShot {
  return { id: `shot-${number}`, number, audio: "", visual: `Visual ${number}`, ...overrides };
}

function makeProduction(folder: string, references: CustomRef[] = []): Production {
  const shots = [makeShot("0100")];
  return {
    meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: shots.map((shot) => ({ number: 1, title: "S1", shots: [shot] })),
    characters: [],
    products: [],
    references,
    referenceCategories: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as Production;
}

function withProject<T>(run: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-ref-names-"));
  try {
    for (const rel of ["boards/0100/frame.jpg", "out/0100/clip.mp4"]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), `bytes of ${rel}`);
    }
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("save as reference with a custom name (main)", () => {
  it("ten saves, pictures and clips in turn, each keep the name typed", () => {
    withProject((root) => {
      const p = makeProduction(root);
      const typed = ["Hero close", "Car pass", "Villain", "Chase wide", "Night street", "Rain clip", "Logo", "Drone", "Kitchen", "Final beat"];
      typed.forEach((name, i) => {
        const ref = saveGenerationAsReference(p, i % 2 === 0 ? "boards/0100/frame.jpg" : "out/0100/clip.mp4", { name });
        expect(ref.name).toBe(name);
        expect(ref.media).toBe(i % 2 === 0 ? undefined : "video");
      });
      expect((p.references ?? []).map((r) => r.name)).toEqual(typed);
    });
  });

  it("a taken name is numbered, never thrown away, for a picture and for a clip", () => {
    withProject((root) => {
      const p = makeProduction(root, [{ id: "r1", name: "Hero", shotIds: [] }]);
      expect(saveGenerationAsReference(p, "boards/0100/frame.jpg", { name: "Hero" }).name).toBe("Hero.001");
      expect(saveGenerationAsReference(p, "out/0100/clip.mp4", { name: "hero" }).name).toBe("hero.002");
      expect(saveGenerationAsReference(p, "boards/0100/frame.jpg", { name: "  Hero  " }).name).toBe("Hero.003");
      // Four references, four different names, four files.
      const refs = p.references ?? [];
      expect(new Set(refs.map((r) => r.name.toLowerCase())).size).toBe(4);
      for (const r of refs.slice(1)) expect(fs.existsSync(path.join(root, r.mediaPath ?? r.imagePath ?? "missing"))).toBe(true);
    });
  });

  // Since 2026-12-18 the automatic name follows the one rule too (it was "Saved Ref_001").
  it("with no name given, the automatic name is Saved Ref, numbered like any other", () => {
    withProject((root) => {
      const p = makeProduction(root);
      expect(saveGenerationAsReference(p, "boards/0100/frame.jpg").name).toBe("Saved Ref");
      expect(saveGenerationAsReference(p, "out/0100/clip.mp4", { name: "   " }).name).toBe("Saved Ref.001");
    });
  });

  it("a rename onto a taken name is numbered the same way", () => {
    withProject((root) => {
      const p = makeProduction(root, [{ id: "r1", name: "Hero", shotIds: [] }, { id: "r2", name: "Spare", shotIds: [] }]);
      renameReference(p, "r2", "Hero", () => {});
      expect(p.references?.find((r) => r.id === "r2")?.name).toBe("Hero.001");
    });
  });
});
