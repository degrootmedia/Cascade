/**
 * Design references: the purge accounting, purge, and the project Trash.
 *
 *  - Usage accounting (`shared/reference-purge.ts`): one fixture per way a
 *    reference can be in use. Each keeps "Hero" and leaves "Spare" purgeable.
 *    Whatever the in-use icon counts, purge counts too (never the reverse).
 *  - The Trash (`main/reference-trash.ts`) against a real project folder:
 *    delete moves the file, restore brings record and file back, a taken
 *    filename is never overwritten, a missing file deletes cleanly, the Trash
 *    is on disk (survives a reload), Empty Trash is the only permanent delete.
 *  - Purge: the plan names exactly the unused references, purging moves their
 *    files to the Trash, a reference that came into use since is skipped.
 *  - Undo and redo keep the document and the Trash agreeing.
 */
import { afterAll, beforeEach, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import type { CustomRef, Production, ProductionShot } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-ref-trash-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { formatReferenceUsage, referenceUsage } from "../src/shared/reference-usage.js";
import { pictureNamesIn, purgeableReferences, referenceDeleteReasons, referencePurgeAccounting, stringsIn, type ExternalUsageSource } from "../src/shared/reference-purge.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { ipcContract } from "../src/shared/ipc.js";
import * as productionsModule from "../src/main/productions.js";
import { applyReferenceDelta, loadProduction, saveProduction, newProduction, resetProductionLoadCacheForTests, type ProductionFile } from "../src/main/productions.js";
import { installProductionHistory, redoProduction, resetProductionHistoryForTests, undoProduction } from "../src/main/production-history.js";
import { applyRefToOutput, assetPath, mediaFiles, pipedReferencePictureChanges, referencePictures, refreshRefCopyFromFile, resolveOutputRef, setReferenceImage } from "../src/main/pipeline.js";
import {
  collectExternalUsage,
  dropTrashItem,
  emptyReferenceTrash,
  externalUsageFromFile,
  externalUsageFromValue,
  listReferenceTrash,
  planReferencePurge,
  purgeReferences,
  referenceTrashDir,
  reservedReferencePaths,
  resetReferenceTrashForTests,
  restoreReferenceFromTrash,
  saveOrRollBack,
  trashReferences,
  trashReplacedPicture,
} from "../src/main/reference-trash.js";

afterAll(() => fs.rmSync(path.dirname(dataDir), { recursive: true, force: true }));

// ---------------------------------------------------------------- fixtures

const HERO: CustomRef = { id: "ref-hero", name: "Hero", imagePath: "references/hero.png", shotIds: [] };
const CLIP: CustomRef = { id: "ref-clip", name: "Car pass", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] };
const SPARE: CustomRef = { id: "ref-spare", name: "Spare", imagePath: "references/spare.png", shotIds: [] };

function shot(over: Partial<ProductionShot> = {}): ProductionShot {
  return { id: "s1", number: "0100", audio: "", visual: "", prompt: "A street at night.", ...over } as ProductionShot;
}

function production(over: Partial<Production> = {}, shots: ProductionShot[] = [shot()]): Production {
  return {
    meta: { id: "p1", name: "Prod", folder: "C:/ws/prod", createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 2,
    visualStyle: "",
    styles: [],
    scenes: [{ number: 1, title: "One", shots }],
    characters: [],
    products: [],
    references: [structuredClone(HERO), structuredClone(CLIP), structuredClone(SPARE)],
    referenceCategories: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", outDir: "out", referencesDir: "references", assemblyDir: "assembly" },
    ...over,
  } as Production;
}

/** One way a reference can be in use: which reference it keeps, and whether the in-use icon tracks it. */
interface Source {
  name: string;
  keeps: string;
  icon: boolean;
  /** The icon's whole line for it (its tooltip, and what a delete names). */
  iconSays?: RegExp;
  prod: () => Production;
  external?: ExternalUsageSource[];
  reason?: RegExp;
}

const SOURCES: Source[] = [
  // ---- what the in-use icon already tracks ----
  { name: "an @[Name] tag in a shot prompt", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ prompt: "@[Hero] walks in." })]) },
  { name: "an @[Alias] tag", keeps: "ref-hero", icon: true, prod: () => production({ references: [{ ...HERO, aliases: ["Protagonist"] }, CLIP, SPARE] }, [shot({ prompt: "@[Protagonist] walks in." })]) },
  { name: "a shot's attached references (refIds)", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ refIds: ["ref-hero"] })]) },
  { name: "a per-reference prompt override", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ refPromptOverrides: { "ref-hero": "as a statue" } })]) },
  { name: "the reference piped to a shot's frame output", keeps: "ref-clip", icon: true, prod: () => production({}, [shot({ graphOutputSource: "ref", graphOutputRefId: "ref-clip", videoPath: "references/car-pass.mp4" })]) },
  { name: "a video node's source", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphVideoNodes: [{ id: "vid0", source: { kind: "ref", refId: "ref-hero" } }] as never })]) },
  { name: "a video node's reference sockets", keeps: "ref-clip", icon: true, prod: () => production({}, [shot({ graphVideoNodes: [{ id: "vid0", refIds: ["ref-clip"] }] as never })]) },
  { name: "a video node's prompt tag", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphVideoNodes: [{ id: "vid0", prompt: "Follow @[Hero]." }] as never })]) },
  { name: "an edit node's source", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphEditNodes: [{ id: "edit0", source: { kind: "ref", refId: "ref-hero" } }] as never })]) },
  { name: "an in-betweener keyframe", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphTweenRefIds: ["ref-hero", "imagegen"] })]) },
  { name: "an in-betweener block", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphTweenBlocks: [{ id: "b1", startRefId: "imagegen", endRefId: "ref-hero" }] as never })]) },
  { name: "the camera grid's source", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphCameraGrid: { source: { kind: "ref", refId: "ref-hero" } } as never })]) },
  { name: "the upscale source", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graphUpscale: { source: { kind: "ref", refId: "ref-hero" } } as never })]) },
  { name: "a stored graph wire from its node", keeps: "ref-hero", icon: true, prod: () => production({}, [shot({ graph: { version: 1, nodes: [], edges: [{ id: "e1", from: { node: "ref:ref-hero", port: "image" }, to: { node: "imagegen", port: "refs" } }] } as never })]) },
  { name: "a shot sequence's canvas (prompt tag)", keeps: "ref-hero", icon: true, prod: () => production({ shotSequences: [{ id: "q1", name: "Chase", shotIds: [], graph: shot({ id: "q1g", prompt: "@[Hero] runs." }) }] as never }) },
  { name: "a shot sequence's parked prompt mode (wire)", keeps: "ref-clip", icon: true, prod: () => production({ shotSequences: [{ id: "q1", name: "Chase", shotIds: [], graph: shot({ id: "q1g", graphSequence: { parked: { scenes: { prompt: "", wires: ["ref:ref-clip"] } } } as never }) }] as never }) },
  { name: "the reference's own shot list (shotIds)", keeps: "ref-hero", icon: true, prod: () => production({ references: [{ ...HERO, shotIds: ["s1"] }, CLIP, SPARE] }) },
  { name: "a Magic prompt", keeps: "ref-hero", icon: true, prod: () => production({ magicPrompts: { s1: "@[Hero] in the rain." } }) },
  { name: "character text", keeps: "ref-hero", icon: true, prod: () => production({ characters: [{ id: "c1", name: "Villain", key: "Taller than @[Hero]." }] as never }) },
  { name: "a style prompt", keeps: "ref-hero", icon: true, prod: () => production({ styles: [{ id: "st1", index: 1, name: "Master", prompt: "Lit like @[Hero]." }] as never }) },
  { name: "Magic's cast (magicRefDecisions)", keeps: "ref-hero", icon: true, prod: () => production({ magicRefDecisions: { hero: { entityName: "Hero", refIds: ["ref-hero"], updatedAt: "t" } } }) },
  { name: "style tagging (context only)", keeps: "ref-hero", icon: true, prod: () => production({ references: [{ ...HERO, styleOnly: true }, CLIP, SPARE] }) },
  { name: "a moodboard placement", keeps: "ref-hero", icon: true, prod: () => production({ moodboard: { version: 1, nodes: [{ refId: "ref-hero", x: 0, y: 0, w: 10, h: 10, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } } }) },
  { name: "a moodboard placement that is hidden", keeps: "ref-hero", icon: true, prod: () => production({ moodboard: { version: 1, nodes: [{ refId: "ref-hero", x: 0, y: 0, w: 10, h: 10, z: 1, hidden: true }], viewport: { x: 0, y: 0, zoom: 1 } } }) },
  { name: "a moodboard frame", keeps: "ref-hero", icon: true, prod: () => production({ moodboard: { version: 1, nodes: [], viewport: { x: 0, y: 0, zoom: 1 }, frames: [{ id: "f1", x: 0, y: 0, w: 1, h: 1, label: "Cast", color: "blue", refIds: ["ref-hero"] }] } }) },
  { name: "a same-name character that is cited (twin)", keeps: "ref-hero", icon: true, prod: () => production({ characters: [{ id: "c1", name: "Hero", key: "" }] as never }, [shot({ prompt: "@[Hero] walks in." })]) },
  { name: "an outdated shot's prompt", keeps: "ref-hero", icon: true, prod: () => production({ outdatedShots: [shot({ id: "old1", number: "0900", prompt: "@[Hero] before the rewrite." })] }) },

  // ---- what the icon tracks beyond tags and wires: placement, the file, a plain name ----
  { name: "a node placed on a shot's canvas and wired to nothing (saved position)", keeps: "ref-hero", icon: true, iconSays: /^on the canvas of Shot 0100$/, reason: /canvas of Shot 0100/, prod: () => production({}, [shot({ graphLayout: { positions: { "ref:ref-hero": { x: 5, y: 5 } } } })]) },
  { name: "a stored graph node with no wire", keeps: "ref-hero", icon: true, iconSays: /^on the canvas of Shot 0100$/, reason: /canvas of Shot 0100/, prod: () => production({}, [shot({ graph: { version: 1, nodes: [{ id: "ref:ref-hero", kind: "ref", pos: { x: 0, y: 0 } }], edges: [] } as never })]) },
  { name: "a canvas frame's member", keeps: "ref-hero", icon: true, iconSays: /^on the canvas of Shot 0100$/, prod: () => production({}, [shot({ graphLayout: { frames: { f1: { id: "f1", name: "Cast", color: "blue", members: ["ref:ref-hero"], x: 0, y: 0, width: 1, height: 1 } } } })]) },
  { name: "a shot still playing the clip after it was unpiped (videoPath)", keeps: "ref-clip", icon: true, iconSays: /^plays in Shot 0100$/, reason: /its file is used by Shot 0100/, prod: () => production({}, [shot({ videoPath: "references/car-pass.mp4" })]) },
  { name: "an animatic timeline clip (srcRel)", keeps: "ref-clip", icon: true, iconSays: /^on the animatic timeline$/, reason: /animatic timeline/, prod: () => production({ timeline: { clips: [{ id: "k1", trackId: "v1", sourceKind: "video", srcRel: "references/car-pass.mp4", timelineStartSec: 0 }] } as never }) },
  { name: "an animatic timeline clip (mediaId of its file)", keeps: "ref-clip", icon: true, iconSays: /^on the animatic timeline$/, reason: /animatic timeline/, prod: () => production({ media: [{ id: "m-77", path: "references/car-pass.mp4", kind: "video", origin: "imported", state: "present" }], timeline: { clips: [{ id: "k1", trackId: "v1", sourceKind: "video", mediaId: "m-77", timelineStartSec: 0 }] } as never }) },
  { name: "a character that shares its file (a sheet mirrored as a reference, then renamed)", keeps: "ref-hero", icon: true, iconSays: /^shares its file with character "Captain"$/, reason: /character "Captain"/, prod: () => production({ characters: [{ id: "c1", name: "Captain", key: "", imagePath: "references/hero.png" }] as never }) },
  { name: "another reference that shares its file", keeps: "ref-hero", icon: true, iconSays: /^shares its file with reference "Hero copy"$/, reason: /reference "Hero copy"/, prod: () => production({ references: [HERO, CLIP, SPARE, { id: "ref-copy", name: "Hero copy", imagePath: "references/hero.png", shotIds: ["s1"] }] }) },
  { name: "a product, or a style, that shares its file", keeps: "ref-hero", icon: true, iconSays: /^shares its file with product "Bottle" · shares its file with style "Master"$/, prod: () => production({ products: [{ id: "pr1", name: "Bottle", key: "", imagePath: "references/hero.png" }] as never, styles: [{ id: "st1", index: 1, name: "Master", prompt: "", imagePath: "references/HERO.png" }] as never }) },
  { name: "a Story Bible entity bound to it by name", keeps: "ref-hero", icon: true, iconSays: /^bound to "The lead" in the Story Bible$/, reason: /Story Bible/, prod: () => production({ magicBible: { entities: [{ name: "The lead", kind: "character", descriptor: "", refName: "Hero" }], scenes: [], shotPlans: [] } as never }) },
  { name: "a Story Bible entity's group binding (refNames)", keeps: "ref-clip", icon: true, iconSays: /^bound to "Cars" in the Story Bible$/, reason: /Story Bible/, prod: () => production({ magicBible: { entities: [{ name: "Cars", kind: "prop", descriptor: "", refNames: ["Hero x", "Car pass"] }], scenes: [], shotPlans: [] } as never }) },
  { name: "a Story Bible shot plan that must cite it", keeps: "ref-hero", icon: true, iconSays: /^the Story Bible has Shot 0100 cite it$/, reason: /Story Bible has Shot 0100 cite it/, prod: () => production({ magicBible: { entities: [], scenes: [], shotPlans: [{ number: "0100", purpose: "establish", mustCite: ["Hero"] }] } as never }) },
  { name: "the 720p copy of a reference that is in use", keeps: "ref-720", icon: true, iconSays: /^the 720p copy of "Car pass", which is in use$/, reason: /720p copy of "Car pass"/, prod: () => production({ references: [HERO, CLIP, SPARE, { id: "ref-720", name: "Car pass_720p", media: "video", mediaPath: "references/car-pass_720p.mp4", shotIds: [] }] }, [shot({ refIds: ["ref-clip"] })]) },

  // ---- what only the purge accounting finds: what might be a use ----
  { name: "a stashed manual prompt (promptOverrides)", keeps: "ref-hero", icon: false, reason: /stashed shot prompt/, prod: () => production({ promptOverrides: { "0100": "@[Hero] from the old script." } }) },
  { name: "the deprecated video prompt field", keeps: "ref-hero", icon: false, prod: () => production({}, [shot({ graphVideoPrompt: "Track @[Hero]." })]) },
  { name: "the deprecated edit-video prompt field", keeps: "ref-hero", icon: false, prod: () => production({}, [shot({ graphEditVideoPrompt: "Recolor @[Hero]." })]) },
  { name: "the legacy style text", keeps: "ref-hero", icon: false, reason: /style text/, prod: () => production({ visualStyle: "Graded like @[Hero]." }) },
  { name: "a moodboard note", keeps: "ref-hero", icon: false, reason: /moodboard/, prod: () => production({ moodboard: { version: 1, nodes: [], viewport: { x: 0, y: 0, zoom: 1 }, notes: [{ id: "n1", x: 0, y: 0, w: 1, h: 1, text: "Compare with @[Hero]" }] } }) },
  { name: "a field nobody enumerated (its id anywhere in the document)", keeps: "ref-hero", icon: false, reason: /project's "futureFeature"/, prod: () => production({ futureFeature: { pins: [{ target: "ref-hero" }] } } as never) },
  { name: "a field nobody enumerated (its file's path anywhere in the document)", keeps: "ref-hero", icon: false, prod: () => production({}, [shot({ someNewStill: "references/hero.png" } as never)]) },

  // ---- stores outside the project document ----
  { name: "the Image Suite: a draft's source reference", keeps: "ref-hero", icon: false, reason: /the Image Suite/, prod: () => production(), external: [externalUsageFromValue("the Image Suite", { draft: { sourceRefId: "ref-hero", refIds: [] }, entries: [] })] },
  { name: "the Image Suite: an entry's reference inputs", keeps: "ref-clip", icon: false, reason: /the Image Suite/, prod: () => production(), external: [externalUsageFromValue("the Image Suite", { entries: [{ id: "e1", refIds: ["ref-clip"] }] })] },
  { name: "the Image Suite: a prompt tag", keeps: "ref-hero", icon: false, reason: /cited in the Image Suite/, prod: () => production(), external: [externalUsageFromValue("the Image Suite", { draft: { prompt: "More like @[Hero]" } })] },
  { name: "the 3D Suite: a chat message that tags it", keeps: "ref-hero", icon: false, reason: /the 3D Suite/, prod: () => production(), external: [externalUsageFromValue("the 3D Suite", { display: [{ kind: "user", text: "Model @[Hero] as a bust" }], gallery: {} })] },
  { name: "the 3D Suite: a gallery model's goal picture, by name", keeps: "ref-hero", icon: false, reason: /named in the 3D Suite/, prod: () => production(), external: [externalUsageFromValue("the 3D Suite", { gallery: { bust: { asked: [{ text: "a bust", pictures: [{ name: "Hero" }] }] } } })] },
  { name: "a queued job that names it", keeps: "ref-hero", icon: false, reason: /queued or running job/, prod: () => production(), external: [externalUsageFromValue("a queued or running job", [{ id: "j1", state: "queued", settings: [{ refIds: ["ref-hero"] }] }])] },
  { name: "a running job holding its file by absolute path", keeps: "ref-clip", icon: false, reason: /queued or running job/, prod: () => production(), external: [externalUsageFromValue("a queued or running job", [{ id: "j1", state: "running", settings: [{ input: "C:\\ws\\prod\\references\\car-pass.mp4" }] }])] },
];

describe("purge accounting: one fixture per usage source", () => {
  it("a project that uses nothing keeps nothing", () => {
    const p = production();
    expect(referencePurgeAccounting(p).size).toBe(0);
    expect(purgeableReferences(p).map((r) => r.id)).toEqual(["ref-hero", "ref-clip", "ref-spare"]);
  });

  for (const source of SOURCES) {
    it(`keeps a reference used by ${source.name}`, () => {
      const p = source.prod();
      const keep = referencePurgeAccounting(p, source.external);
      expect(keep.has(source.keeps), `kept: ${JSON.stringify([...keep])}`).toBe(true);
      if (source.reason) expect(keep.get(source.keeps)!.join(" | ")).toMatch(source.reason);
      expect(keep.has("ref-spare"), "the unused control stays purgeable").toBe(false);
      expect(purgeableReferences(p, source.external).some((r) => r.id === source.keeps)).toBe(false);
      // The icon and the purge check differ only one way: purge keeps more.
      const usage = referenceUsage(p).get(source.keeps);
      expect(!!usage, "the in-use icon's verdict").toBe(source.icon);
      if (source.iconSays) expect(formatReferenceUsage(usage!)).toMatch(source.iconSays);
      expect(referenceUsage(p).has("ref-spare"), "the unused control carries no icon").toBe(false);
    });
  }

  it("the icon's new sources leave characters alone, and say nothing twice", () => {
    // A character whose sheet is mirrored as a reference: the reference is in use (it shares the file), the character is not.
    const mirrored = production({ characters: [{ id: "c1", name: "Hero", key: "", imagePath: "references/hero.png" }] as never });
    const usage = referenceUsage(mirrored);
    expect(usage.get("ref-hero")?.other).toEqual(['shares its file with character "Hero"']);
    expect(usage.has("c1")).toBe(false);
    // A wired or tagged reference is on that shot's canvas already: one line, not two.
    const wired = production({}, [shot({ refIds: ["ref-hero"], prompt: "@[Car pass] drives by.", graphLayout: { positions: { "ref:ref-hero": { x: 0, y: 0 }, "ref:ref-clip": { x: 0, y: 9 } } } })]);
    expect(formatReferenceUsage(referenceUsage(wired).get("ref-hero")!)).toBe("wired into Shot 0100");
    expect(formatReferenceUsage(referenceUsage(wired).get("ref-clip")!)).toBe("tagged in Shot 0100");
    // A piped clip plays in its shot because it is wired there: one line.
    const piped = production({}, [shot({ graphOutputSource: "ref", graphOutputRefId: "ref-clip", videoPath: "references/car-pass.mp4" })]);
    expect(formatReferenceUsage(referenceUsage(piped).get("ref-clip")!)).toBe("wired into Shot 0100");
    // A sequence's canvas, and a path in another letter case.
    const seq = production({ shotSequences: [{ id: "q1", name: "Chase", shotIds: [], graph: shot({ id: "q1g", graphLayout: { positions: { "ref:ref-hero": { x: 0, y: 0 } } } }) }] as never, timeline: { clips: [{ id: "k1", trackId: "v1", srcRel: "References\\Car-Pass.MP4" }] } as never });
    expect(referenceUsage(seq).get("ref-hero")?.other).toEqual(["used in Chase"]);
    expect(referenceUsage(seq).get("ref-clip")?.other).toEqual(["on the animatic timeline"]);
    // A position left for a reference that no longer exists counts for nobody.
    expect(referenceUsage(production({}, [shot({ graphLayout: { positions: { "ref:ref-gone": { x: 0, y: 0 } } } })])).size).toBe(0);
    // The 720p copy of an unused reference is unused.
    expect(referenceUsage(production({ references: [HERO, CLIP, SPARE, { id: "ref-720", name: "Car pass_720p", media: "video", mediaPath: "references/car-pass_720p.mp4", shotIds: [] }] })).size).toBe(0);
  });

  it("what a delete names: the icon's line, plus only what the document could not have told it", () => {
    const suite = [externalUsageFromValue("the Image Suite", { draft: { sourceRefId: "ref-hero" } })];
    // Unused anywhere: nothing to name.
    expect(referenceDeleteReasons(production(), [], "ref-spare")).toEqual([]);
    // Icon only: the icon's own words, once (the wide check found the same use in other words).
    const tagged = production({}, [shot({ prompt: "@[Hero] walks in." })]);
    expect(referenceDeleteReasons(tagged, [], "ref-hero")).toEqual(["tagged in Shot 0100"]);
    // Icon and an outside store: both.
    expect(referenceDeleteReasons(tagged, suite, "ref-hero")).toEqual(["tagged in Shot 0100", "named in the Image Suite"]);
    // No icon, but the wide check keeps it: every reason it found.
    expect(referenceDeleteReasons(production(), suite, "ref-hero")).toEqual(["named in the Image Suite"]);
    expect(referenceDeleteReasons(production({ promptOverrides: { "0100": "@[Hero] from the old script." } }), [], "ref-hero")).toEqual(["cited in a stashed shot prompt"]);
    // A timeline-only clip is named now, where it used to delete without a word.
    const onTimeline = production({ timeline: { clips: [{ id: "k1", trackId: "v1", srcRel: "references/car-pass.mp4" }] } as never });
    expect(referenceDeleteReasons(onTimeline, [], "ref-clip")).toEqual(["on the animatic timeline"]);
    expect(referenceDeleteReasons(onTimeline, [], "ref-nope")).toEqual([]);
  });

  it("never calls unused what the in-use icon marks, across every fixture", () => {
    for (const source of SOURCES) {
      const p = source.prod();
      const keep = referencePurgeAccounting(p, source.external);
      const custom = new Set((p.references ?? []).map((r) => r.id));
      for (const id of referenceUsage(p).keys()) if (custom.has(id)) expect(keep.has(id), `${source.name}: ${id}`).toBe(true);
    }
  });

  it("does not count what is not a use: the reference's own record, the media registry, an exclusion list", () => {
    const p = production({
      references: [{ ...HERO, aliases: ["Lead"], visualSummary: "The lead, also called @[Hero]." }, CLIP, SPARE],
      media: [{ id: "m-1", path: "references/hero.png", kind: "image", origin: "imported", state: "present" }],
    }, [shot({ refExcluded: ["ref-hero"] })]);
    expect(referencePurgeAccounting(p).size).toBe(0);
  });

  it("a 720p copy whose source is unused is unused too, and the source does not ride its copy", () => {
    const copy: CustomRef = { id: "ref-720", name: "Car pass_720p", media: "video", mediaPath: "references/car-pass_720p.mp4", shotIds: [] };
    expect(referencePurgeAccounting(production({ references: [HERO, CLIP, SPARE, copy] })).size).toBe(0);
    const used = referencePurgeAccounting(production({ references: [HERO, CLIP, SPARE, copy] }, [shot({ refIds: ["ref-720"] })]));
    expect([...used.keys()]).toEqual(["ref-720"]);
  });

  it("two references that share a name are kept together", () => {
    const p = production({ references: [HERO, CLIP, SPARE, { id: "ref-hero-2", name: "hero", imagePath: "references/hero-2.png", shotIds: [] }] }, [shot({ prompt: "@[Hero] walks in." })]);
    const keep = referencePurgeAccounting(p);
    expect(keep.has("ref-hero") && keep.has("ref-hero-2")).toBe(true);
  });

  it("a reference with no id is never offered for purge", () => {
    const p = production({ references: [HERO, { name: "Broken", imagePath: "references/broken.png" } as CustomRef] });
    expect(purgeableReferences(p).map((r) => r.name)).toEqual(["Hero"]);
  });

  it("collects a store's strings (keys too) and the names it holds outright", () => {
    const value = { a: ["x", { "ref:ref-hero": 1 }], pictures: [{ name: "Hero" }, { name: "Shot", path: "3d/pictures/shot.png" }, { nope: 1 }] };
    expect(stringsIn(value)).toEqual(expect.arrayContaining(["a", "x", "ref:ref-hero", "Hero", "3d/pictures/shot.png"]));
    expect(pictureNamesIn(value)).toEqual(["Hero", "Shot"]);
  });
});

// ---------------------------------------------------------------- the Trash, on disk

let prod: ProductionFile;
let id: string;
let seq = 0;

/** The one `fs` object every module's `import * as fs` reads through: a test
 *  that needs a delete to fail swaps `rmSync` here and syncs the exports. */
const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;

const abs = (rel: string): string => assetPath(prod, rel);
const onDisk = (rel: string): boolean => fs.existsSync(abs(rel));
const read = (rel: string): string => fs.readFileSync(abs(rel), "utf8");
function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.writeFileSync(abs(rel), content, "utf8");
}
/** load → mutate → save: one handler-style write. Returns what the mutation returned. */
function commit<T>(mutate: (p: ProductionFile) => T): T {
  const fresh = loadProduction(id)!;
  const out = mutate(fresh);
  saveProduction(fresh);
  return out;
}
const doc = (): ProductionFile => loadProduction(id)!;
const refNames = (): string[] => (doc().references ?? []).map((r) => r.name);
const trashFolders = (): string[] => {
  try { return fs.readdirSync(abs(referenceTrashDir())); } catch { return []; }
};
const noEmit = (): void => {};

beforeEach(() => {
  fs.mkdirSync(prodParent, { recursive: true });
  installProductionHistory();
  resetProductionHistoryForTests();
  resetReferenceTrashForTests();
  prod = newProduction(`TrashProd ${++seq}`, prodParent);
  id = prod.meta.id;
  write("references/hero.png", "HERO-PICTURE");
  write("references/car-pass.mp4", "CAR-PASS-CLIP-BYTES");
  write("references/spare.png", "SPARE");
  commit((p) => {
    p.referenceCategories = [{ id: "cat-v", name: "Vehicles" }];
    p.references = [
      { ...HERO, categoryId: "cat-v", purpose: "subject", visualSummary: "The lead." },
      { ...CLIP, categoryId: "cat-v" },
      { ...SPARE },
    ];
    p.scenes = [{ number: 1, title: "One", shots: [shot({ prompt: "@[Hero] walks in.", refIds: ["ref-hero"] })] }];
  });
});

describe("the project Trash", () => {
  it("lives in the project folder, outside references/", () => {
    expect(referenceTrashDir()).toBe("trash/references");
  });

  it("deleting a reference moves its file there with its record; nothing is deleted", () => {
    const done = commit((p) => trashReferences(p, ["ref-clip"], noEmit));
    expect(refNames()).toEqual(["Hero", "Spare"]);
    expect(onDisk("references/car-pass.mp4"), "gone from references/").toBe(false);
    const item = done.trashed[0];
    expect(read(`trash/references/${item.itemId}/car-pass.mp4`)).toBe("CAR-PASS-CLIP-BYTES");
    const stored = JSON.parse(read(`trash/references/${item.itemId}/item.json`)) as { ref: CustomRef; files: Array<{ original: string }> };
    expect(stored.ref).toEqual({ ...CLIP, categoryId: "cat-v" });
    expect(stored.files.map((f) => f.original)).toEqual(["references/car-pass.mp4"]);

    const listing = listReferenceTrash(doc());
    expect(listing.items).toEqual([expect.objectContaining({ refId: "ref-clip", name: "Car pass", kind: "video", reason: "delete", sizeBytes: "CAR-PASS-CLIP-BYTES".length })]);
    expect(listing.totalBytes).toBe("CAR-PASS-CLIP-BYTES".length);
    expect(listing.dir).toBe("trash/references");
  });

  it("deleting a reference that is in use still scrubs the document, exactly as before", () => {
    commit((p) => trashReferences(p, ["ref-hero"], noEmit));
    const s = doc().scenes[0].shots[0];
    expect(s.prompt).not.toContain("@[Hero]");
    expect(s.refIds ?? []).toEqual([]);
  });

  // 2026-12-18: the old rule's names ("Hero_dup") are migrated when a project
  // loads; one that was in the Trash at the time is migrated when it comes back.
  it("a reference trashed under an old _dup name comes back under today's rule, and the old name still finds it", () => {
    commit((p) => { p.references!.find((r) => r.id === "ref-clip")!.name = "Hero_dup"; });
    const { trashed } = commit((p) => trashReferences(p, ["ref-clip"], noEmit));
    // As a build from before the upgrade wrote the item: with no mark of today's naming.
    const itemFile = path.join(doc().meta.folder, referenceTrashDir(), trashed[0].itemId, "item.json");
    const item = JSON.parse(fs.readFileSync(itemFile, "utf8")) as Record<string, unknown>;
    expect(item.numberedNames).toBe(true);
    delete item.numberedNames;
    fs.writeFileSync(itemFile, JSON.stringify(item), "utf8");
    const restored = commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    dropTrashItem(doc(), trashed[0].itemId);

    expect(restored.ref.name).toBe("Hero.001");
    expect(restored.ref.aliases).toEqual(["Hero_dup"]);
    expect(doc().references!.map((r) => r.name).filter((n) => /_dup/.test(n))).toEqual([]);
    expect(doc().references!.find((r) => r.id === "ref-clip")?.mediaPath).toBe("references/car-pass.mp4");
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
  });

  it("a name ending in _dup that a person typed since comes back from the Trash as typed", () => {
    commit((p) => { p.references!.find((r) => r.id === "ref-clip")!.name = "Backup_dup"; });
    const { trashed } = commit((p) => trashReferences(p, ["ref-clip"], noEmit));
    const restored = commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    dropTrashItem(doc(), trashed[0].itemId);

    expect(restored.ref.name).toBe("Backup_dup");
    expect(restored.ref.aliases).toBeUndefined();
  });

  it("restore brings the record and the file back, and the item leaves the Trash", () => {
    const before = structuredClone(doc().references!.find((r) => r.id === "ref-clip")!);
    const { trashed } = commit((p) => trashReferences(p, ["ref-clip"], noEmit));
    const restored = commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    dropTrashItem(doc(), trashed[0].itemId);

    expect(restored.ref).toEqual(before);
    expect(doc().references!.find((r) => r.id === "ref-clip")).toEqual(before);
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(trashFolders()).toEqual([]);
    expect(listReferenceTrash(doc())).toEqual({ dir: "trash/references", items: [], totalBytes: 0 });
    // It works again: citing it counts as use, and its file resolves.
    commit((p) => { p.scenes[0].shots[0].prompt = "@[Car pass] passes."; });
    expect(referenceUsage(doc()).has("ref-clip")).toBe(true);
  });

  it("restoring when the old filename is taken renames, and never overwrites", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    write("references/spare.png", "SOMEONE ELSE'S FILE");
    write("references/spare (2).png", "AND THIS ONE");
    const restored = commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    expect(restored.ref.imagePath).toBe("references/spare (3).png");
    expect(read("references/spare (3).png")).toBe("SPARE");
    expect(read("references/spare.png")).toBe("SOMEONE ELSE'S FILE");
    expect(read("references/spare (2).png")).toBe("AND THIS ONE");
    expect(doc().references!.find((r) => r.id === "ref-spare")!.imagePath).toBe("references/spare (3).png");
  });

  it("restoring when the name is taken, or the category is gone, still restores", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-hero"], noEmit));
    commit((p) => {
      p.references = [...(p.references ?? []), { id: "ref-new", name: "hero", shotIds: [] }];
      p.referenceCategories = [];
      p.references = p.references.map((r) => ({ ...r, categoryId: undefined }));
    });
    const restored = commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    expect(restored.ref.name).toBe("Hero.001");
    expect(restored.ref.categoryId).toBeUndefined();
    expect(restored.ref.purpose).toBe("subject");
    expect(restored.ref.visualSummary).toBe("The lead.");
    expect(read("references/hero.png")).toBe("HERO-PICTURE");
  });

  it("a reference whose file is already missing deletes cleanly", () => {
    fs.unlinkSync(abs("references/spare.png"));
    const done = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    expect(refNames()).toEqual(["Hero", "Car pass"]);
    expect(done.trashed).toHaveLength(1);
    const listing = listReferenceTrash(doc());
    expect(listing.items).toEqual([expect.objectContaining({ name: "Spare", sizeBytes: 0 })]);
    // Restoring it gives the card back without a path that leads nowhere.
    const restored = commit((p) => restoreReferenceFromTrash(p, done.trashed[0].itemId, noEmit));
    expect(restored.ref.name).toBe("Spare");
    expect(restored.ref.imagePath).toBeUndefined();
  });

  it("a reference with no file at all (an empty card) goes to the Trash and comes back", () => {
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-empty", name: "Gondola", shotIds: [] }]; });
    const done = commit((p) => trashReferences(p, ["ref-empty"], noEmit));
    expect(listReferenceTrash(doc()).items[0]).toEqual(expect.objectContaining({ name: "Gondola", kind: "none", sizeBytes: 0 }));
    commit((p) => restoreReferenceFromTrash(p, done.trashed[0].itemId, noEmit));
    expect(refNames()).toContain("Gondola");
  });

  it("a file another record still points at stays where it is", () => {
    commit((p) => { p.characters = [{ id: "c1", name: "Captain", key: "", imagePath: "references/hero.png" }] as never; });
    const done = commit((p) => trashReferences(p, ["ref-hero"], noEmit));
    expect(read("references/hero.png"), "the character keeps its sheet").toBe("HERO-PICTURE");
    expect(listReferenceTrash(doc()).items[0].sizeBytes).toBe(0);
    const restored = commit((p) => restoreReferenceFromTrash(p, done.trashed[0].itemId, noEmit));
    expect(restored.ref.imagePath).toBe("references/hero.png");
  });

  it("a file that can't be moved stops the delete: nothing leaves the document or the folder", () => {
    const real = mediaFiles.moveFile.bind(mediaFiles);
    const spy = vi.spyOn(mediaFiles, "moveFile").mockImplementation((p, from, to) => (from === "references/car-pass.mp4" ? null : real(p, from, to)));
    try {
      const fresh = loadProduction(id)!;
      expect(() => trashReferences(fresh, ["ref-spare", "ref-clip"], noEmit)).toThrow(/Couldn't move "Car pass" to the Trash.*Nothing was deleted/);
      expect((fresh.references ?? []).map((r) => r.name)).toEqual(["Hero", "Car pass", "Spare"]);
    } finally {
      spy.mockRestore();
    }
    expect(read("references/spare.png"), "the one already moved is back").toBe("SPARE");
    expect(onDisk("references/car-pass.mp4")).toBe(true);
    expect(trashFolders()).toEqual([]);
  });

  it("a failed save is rolled back: the files return and the Trash is empty", () => {
    const fresh = loadProduction(id)!;
    const done = trashReferences(fresh, ["ref-hero", "ref-clip"], noEmit);
    expect(onDisk("references/hero.png")).toBe(false);
    done.rollback(); // what the handler does when saveProduction throws
    expect(read("references/hero.png")).toBe("HERO-PICTURE");
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(trashFolders()).toEqual([]);
    expect(refNames(), "the document on disk never changed").toEqual(["Hero", "Car pass", "Spare"]);
  });

  it("survives closing and reopening the project: it is read from disk", () => {
    commit((p) => trashReferences(p, ["ref-clip", "ref-spare"], noEmit));
    resetProductionLoadCacheForTests();
    resetReferenceTrashForTests();
    resetProductionHistoryForTests();
    const reopened = loadProduction(id)!;
    const listing = listReferenceTrash(reopened);
    expect(listing.items.map((i) => i.name).sort()).toEqual(["Car pass", "Spare"]);
    expect(listing.totalBytes).toBe("CAR-PASS-CLIP-BYTES".length + "SPARE".length);
    const clip = listing.items.find((i) => i.name === "Car pass")!;
    commit((p) => restoreReferenceFromTrash(p, clip.id, noEmit));
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
  });

  it("Empty Trash permanently removes exactly the items named", () => {
    const first = commit((p) => trashReferences(p, ["ref-clip"], noEmit)).trashed[0];
    const later = commit((p) => trashReferences(p, ["ref-spare"], noEmit)).trashed[0];
    const out = emptyReferenceTrash(doc(), [first.itemId]);
    expect(out).toEqual({ removed: 1, failed: [] });
    expect(onDisk(`trash/references/${first.itemId}`)).toBe(false);
    expect(onDisk("references/car-pass.mp4"), "not back in references/ either").toBe(false);
    // Trashed after the confirmation was counted: still there.
    expect(listReferenceTrash(doc()).items.map((i) => i.id)).toEqual([later.itemId]);
    expect(() => restoreReferenceFromTrash(doc(), first.itemId, noEmit)).toThrow(/no longer in the Trash/);
    expect(emptyReferenceTrash(doc(), ["../../references", "nope"])).toEqual({ removed: 0, failed: [] });
    expect(read("references/hero.png")).toBe("HERO-PICTURE");
  });

  it("ignores stray folders and unreadable items in the Trash folder", () => {
    write("trash/references/stray/readme.txt", "not an item");
    write("trash/references/broken/item.json", "{ not json");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });
});

// ---------------------------------------------------------------- purge

describe("purge unused references", () => {
  beforeEach(() => {
    // A mixed set. In use, with the icon: Hero (cited), Car pass (plays on the
    // animatic timeline), Mood (on the moodboard). Kept without the icon: Old
    // pick (cited only in a stashed prompt). Unused: Spare, Ghost (its file is
    // gone from disk) and Empty card (never had a picture).
    write("references/mood.png", "MOODBOARD-PICTURE");
    write("references/old-pick.png", "OLD-PICK");
    commit((p) => {
      p.references = [
        ...(p.references ?? []),
        { id: "ref-mood", name: "Mood", imagePath: "references/mood.png", shotIds: [] },
        { id: "ref-empty", name: "Empty card", shotIds: [] },
        { id: "ref-ghost", name: "Ghost", imagePath: "references/ghost.png", shotIds: [] },
        { id: "ref-old", name: "Old pick", imagePath: "references/old-pick.png", shotIds: [] },
      ];
      p.moodboard = { version: 1, nodes: [{ refId: "ref-mood", x: 0, y: 0, w: 10, h: 10, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } };
      p.timeline = { version: 1, tracks: [{ id: "v1", kind: "video", name: "Video" }], clips: [{ id: "k1", trackId: "v1", sourceKind: "video", srcRel: "references/car-pass.mp4", timelineStartSec: 0, sourceInSec: 0, sourceOutSec: 1 }] } as never;
      p.promptOverrides = { "0100": "@[Old pick] from the first draft." };
    });
    // The stored document really holds both (a save drops what it can't read).
    expect(doc().timeline?.clips.map((c) => c.srcRel)).toContain("references/car-pass.mp4");
    expect(doc().promptOverrides).toEqual({ "0100": "@[Old pick] from the first draft." });
  });

  it("the preview names exactly the references with no use anywhere, with their sizes", () => {
    const plan = planReferencePurge(doc(), []);
    expect(plan.items.map((i) => i.name)).toEqual(["Spare", "Ghost"]);
    expect(plan.items[0]).toEqual({ id: "ref-spare", name: "Spare", kind: "image", category: "Uncategorized", sizeBytes: "SPARE".length });
    expect(plan.totalBytes).toBe("SPARE".length);
    expect(plan.usedCount).toBe(4);
    // Kept, although it carries no in-use icon — and the preview says why.
    expect(plan.keptWithoutIcon).toEqual([{ id: "ref-old", name: "Old pick", reasons: [expect.stringMatching(/stashed shot prompt/)] }]);
    expect(referenceUsage(doc()).has("ref-old")).toBe(false);
    // The timeline's clip carries the icon now, so it is not in that list.
    expect(referenceUsage(doc()).get("ref-clip")?.other).toEqual(["on the animatic timeline"]);
    // A preview changes nothing.
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare", "Mood", "Empty card", "Ghost", "Old pick"]);
    expect(trashFolders()).toEqual([]);
  });

  it("a card with no picture is left alone and named; one whose file went missing is still purged", () => {
    const plan = planReferencePurge(doc(), []);
    expect(plan.emptyCards).toEqual([{ id: "ref-empty", name: "Empty card" }]);
    expect(plan.items.map((i) => i.id)).toContain("ref-ghost");
    expect(purgeableReferences(doc()).map((r) => r.name)).toEqual(["Spare", "Ghost"]);
    // Asked for by id all the same, it is refused with the reason.
    const done = commit((p) => purgeReferences(p, ["ref-empty", "ref-ghost"], [], noEmit));
    expect(done.purged.map((x) => x.name)).toEqual(["Ghost"]);
    expect(done.skipped).toEqual([{ id: "ref-empty", name: "Empty card", reason: expect.stringMatching(/no picture/) }]);
    expect(refNames()).toContain("Empty card");
    // A card in use is "used", not "empty"; one with only an inline picture has a picture.
    commit((p) => { p.scenes[0].shots[0].prompt = "@[Hero] and @[Empty card]."; });
    expect(planReferencePurge(doc(), []).emptyCards).toEqual([]);
    const inline = production({ references: [{ id: "ref-inline", name: "Inline", artwork: "data:image/png;base64,AAAA", shotIds: [] }] });
    expect(purgeableReferences(inline).map((r) => r.name)).toEqual(["Inline"]);
  });

  it("purging moves the previewed files to the Trash and removes the references; a moodboard reference survives", () => {
    const plan = planReferencePurge(doc(), []);
    const done = commit((p) => purgeReferences(p, plan.items.map((i) => i.id), [], noEmit));
    expect(done.purged.map((x) => x.name)).toEqual(["Spare", "Ghost"]);
    expect(done.skipped).toEqual([]);
    expect(refNames()).toEqual(["Hero", "Car pass", "Mood", "Empty card", "Old pick"]);
    expect(onDisk("references/spare.png")).toBe(false);
    expect(read("references/mood.png"), "the moodboard's reference is untouched").toBe("MOODBOARD-PICTURE");
    expect(read("references/car-pass.mp4"), "the timeline's clip is untouched").toBe("CAR-PASS-CLIP-BYTES");
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => [i.name, i.reason]).sort()).toEqual([["Ghost", "purge"], ["Spare", "purge"]]);
    const spare = listing.items.find((i) => i.name === "Spare")!;
    expect(read(`trash/references/${spare.id}/spare.png`)).toBe("SPARE");
    expect(doc().moodboard!.nodes.map((n) => n.refId)).toEqual(["ref-mood"]);
    // And back again: a purge is recoverable item by item.
    commit((p) => restoreReferenceFromTrash(p, spare.id, noEmit));
    expect(read("references/spare.png")).toBe("SPARE");
    expect(refNames()).toContain("Spare");
  });

  it("checks again at the moment of purging: a reference used since the preview is skipped", () => {
    const plan = planReferencePurge(doc(), []);
    commit((p) => { p.scenes[0].shots[0].prompt = "@[Hero] holds the @[Spare]."; });
    const done = commit((p) => purgeReferences(p, plan.items.map((i) => i.id), [], noEmit));
    expect(done.purged.map((x) => x.name)).toEqual(["Ghost"]);
    expect(done.skipped).toEqual([{ id: "ref-spare", name: "Spare", reason: expect.stringMatching(/^now in use: tagged in Shot 0100/) }]);
    expect(read("references/spare.png")).toBe("SPARE");
  });

  it("never purges an id it was not shown as unused, whatever it is asked", () => {
    const done = commit((p) => purgeReferences(p, ["ref-hero", "ref-mood", "ref-clip", "ref-old", "ref-gone", "ref-spare"], [], noEmit));
    expect(done.purged.map((x) => x.id)).toEqual(["ref-spare"]);
    expect(done.skipped.map((x) => x.id)).toEqual(["ref-hero", "ref-mood", "ref-clip", "ref-old"]);
    expect(refNames()).toEqual(["Hero", "Car pass", "Mood", "Empty card", "Ghost", "Old pick"]);
  });

  it("a use recorded outside the project document keeps the reference too", () => {
    const suite = [externalUsageFromValue("the Image Suite", { draft: { sourceRefId: "ref-spare" } })];
    const plan = planReferencePurge(doc(), suite);
    expect(plan.items.map((i) => i.name)).toEqual(["Ghost"]);
    expect(plan.keptWithoutIcon.find((k) => k.id === "ref-spare")!.reasons).toEqual(["named in the Image Suite"]);
  });

  it("a file that can't be moved is skipped and reported; the rest are purged", () => {
    const real = mediaFiles.moveFile.bind(mediaFiles);
    const spy = vi.spyOn(mediaFiles, "moveFile").mockImplementation((p, from, to) => (from === "references/spare.png" ? null : real(p, from, to)));
    try {
      const done = commit((p) => purgeReferences(p, ["ref-spare", "ref-ghost"], [], noEmit));
      expect(done.purged.map((x) => x.name)).toEqual(["Ghost"]);
      expect(done.skipped).toEqual([{ id: "ref-spare", name: "Spare", reason: expect.stringMatching(/can't be moved/) }]);
    } finally {
      spy.mockRestore();
    }
    expect(refNames()).toContain("Spare");
    expect(read("references/spare.png")).toBe("SPARE");
  });
});

// ---------------------------------------------------------------- undo / redo

describe("undo and redo keep the document and the Trash agreeing", () => {
  it("undo of a delete takes the file back out of the Trash; redo puts it back in", () => {
    commit((p) => trashReferences(p, ["ref-clip"], noEmit));
    expect(onDisk("references/car-pass.mp4")).toBe(false);

    undoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(listReferenceTrash(doc()).items, "no second copy left to restore").toEqual([]);

    redoProduction(id);
    expect(refNames()).toEqual(["Hero", "Spare"]);
    expect(onDisk("references/car-pass.mp4"), "not left unclaimed in references/").toBe(false);
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => i.name)).toEqual(["Car pass"]);
    expect(read(`trash/references/${listing.items[0].id}/car-pass.mp4`)).toBe("CAR-PASS-CLIP-BYTES");
  });

  it("undo of a purge brings every purged reference and file back in one step", () => {
    const plan = planReferencePurge(doc(), []);
    expect(plan.items.map((i) => i.name)).toEqual(["Car pass", "Spare"]);
    commit((p) => purgeReferences(p, plan.items.map((i) => i.id), [], noEmit));
    expect(refNames()).toEqual(["Hero"]);
    undoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read("references/spare.png")).toBe("SPARE");
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(listReferenceTrash(doc()).items).toEqual([]);

    // Redo purges them again, and the Trash still says they were purged.
    redoProduction(id);
    expect(refNames()).toEqual(["Hero"]);
    const again = listReferenceTrash(doc());
    expect(again.items.map((i) => [i.name, i.reason]).sort()).toEqual([["Car pass", "purge"], ["Spare", "purge"]]);
    expect(again.totalBytes).toBe("CAR-PASS-CLIP-BYTES".length + "SPARE".length);
  });

  it("undo of a restore returns the reference to the Trash", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    commit((p) => restoreReferenceFromTrash(p, trashed[0].itemId, noEmit));
    dropTrashItem(doc(), trashed[0].itemId);
    expect(refNames()).toContain("Spare");

    undoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass"]);
    expect(onDisk("references/spare.png")).toBe(false);
    expect(listReferenceTrash(doc()).items.map((i) => i.name)).toEqual(["Spare"]);

    redoProduction(id);
    expect(refNames()).toContain("Spare");
    expect(read("references/spare.png")).toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("undoing an add leaves the Trash alone (it was never trashed)", () => {
    write("references/new.png", "NEW");
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-new", name: "New", imagePath: "references/new.png", shotIds: [] }]; });
    undoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read("references/new.png")).toBe("NEW");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });
});

// ---------------------------------------------------------------- a replaced picture

describe("a picture replaced on a card goes to the Trash, not away", () => {
  const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const BLUE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const bytes = (rel: string): Buffer => fs.readFileSync(abs(rel));
  const pictureOf = (refId: string): string | undefined => (doc().references ?? []).find((r) => r.id === refId)?.imagePath;
  /** The `production:setReferenceImage` handler's steps: replace, save, then trash what was replaced. */
  function replacePicture(refId: string, picture: Buffer): string {
    const p = loadProduction(id)!;
    const before = structuredClone((p.references ?? []).find((r) => r.id === refId)!);
    const { rel, replaced } = setReferenceImage(p, refId, picture, () => ({ isEmpty: () => false }), reservedReferencePaths(p));
    saveProduction(p);
    if (replaced) trashReplacedPicture(p, before);
    return rel;
  }

  it("the replaced picture is in the Trash with its bytes, listed as a picture; the card keeps its new one", () => {
    const rel = replacePicture("ref-spare", RED);
    expect(rel).not.toBe("references/spare.png");
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(rel).equals(RED)).toBe(true);
    expect(onDisk("references/spare.png"), "not left behind in the folder").toBe(false);
    const listing = listReferenceTrash(doc());
    expect(listing.items).toEqual([expect.objectContaining({ refId: "ref-spare", name: "Spare", kind: "image", reason: "picture", sizeBytes: "SPARE".length })]);
    expect(read(`trash/references/${listing.items[0].id}/spare.png`)).toBe("SPARE");
    expect(listing.items[0].picturePath).toBe(`trash/references/${listing.items[0].id}/spare.png`);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    // It is on disk, so it is still there after the project is closed and reopened.
    resetProductionLoadCacheForTests();
    resetReferenceTrashForTests();
    expect(listReferenceTrash(loadProduction(id)!).items.map((i) => i.reason)).toEqual(["picture"]);
  });

  it("a picture something else still uses is not moved", () => {
    commit((p) => { p.characters = [{ id: "c1", name: "Captain", key: "", imagePath: "references/spare.png" }] as never; });
    replacePicture("ref-spare", RED);
    expect(read("references/spare.png"), "the character keeps its file").toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("a first picture on an empty card trashes nothing", () => {
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-empty", name: "Empty card", shotIds: [] }]; });
    replacePicture("ref-empty", RED);
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("Restore brings it back as a reference of its own: the card keeps the picture it has now", () => {
    const rel = replacePicture("ref-spare", RED);
    const item = listReferenceTrash(doc()).items[0];
    const done = commit((p) => restoreReferenceFromTrash(p, item.id, noEmit));
    dropTrashItem(doc(), item.id);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare", "Spare.001"]);
    expect(done.ref.id).not.toBe("ref-spare");
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(rel).equals(RED)).toBe(true);
    expect(pictureOf(done.ref.id)).toBe("references/spare.png");
    expect(read("references/spare.png")).toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("Restore puts it back on the card when the card's picture is gone from disk", () => {
    const rel = replacePicture("ref-spare", RED);
    fs.rmSync(abs(rel));
    const item = listReferenceTrash(doc()).items[0];
    const done = commit((p) => restoreReferenceFromTrash(p, item.id, noEmit));
    dropTrashItem(doc(), item.id);
    expect(done.ref.id).toBe("ref-spare");
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("Restore after the reference itself was deleted brings the reference back with that picture", () => {
    replacePicture("ref-spare", RED);
    const picture = listReferenceTrash(doc()).items[0];
    commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    expect(listReferenceTrash(doc()).items.map((i) => i.reason).sort()).toEqual(["delete", "picture"]);
    const done = commit((p) => restoreReferenceFromTrash(p, picture.id, noEmit));
    dropTrashItem(doc(), picture.id);
    expect(done.ref.id).toBe("ref-spare");
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    expect(listReferenceTrash(doc()).items.map((i) => i.reason)).toEqual(["delete"]);
  });

  it("undo puts the earlier picture back on the card; redo returns it to the Trash", () => {
    const rel = replacePicture("ref-spare", RED);
    undoProduction(id);
    expect(pictureOf("ref-spare")).toBe("references/spare.png");
    expect(read("references/spare.png")).toBe("SPARE");
    expect(listReferenceTrash(doc()).items, "no second copy left in the Trash").toEqual([]);

    redoProduction(id);
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(rel).equals(RED)).toBe(true);
    expect(onDisk("references/spare.png"), "not left unclaimed in references/").toBe(false);
    const again = listReferenceTrash(doc()).items;
    expect(again.map((i) => [i.name, i.reason])).toEqual([["Spare", "picture"]]);
    expect(read(`trash/references/${again[0].id}/spare.png`)).toBe("SPARE");

    undoProduction(id);
    expect(read("references/spare.png"), "and back once more").toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("replaced twice: each undo brings back the picture of its own step", () => {
    const first = replacePicture("ref-spare", RED);
    const second = replacePicture("ref-spare", BLUE);
    expect(second).not.toBe(first);
    expect(listReferenceTrash(doc()).items.map((i) => i.reason)).toEqual(["picture", "picture"]);
    undoProduction(id);
    expect(pictureOf("ref-spare")).toBe(first);
    expect(bytes(first).equals(RED)).toBe(true);
    undoProduction(id);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    // The middle picture came out of the Trash for the first undo and is not
    // shown any more: it is back in the Trash, not loose in the folder.
    const left = listReferenceTrash(doc()).items;
    expect(left.map((i) => i.reason)).toEqual(["picture"]);
    expect(bytes(left[0].picturePath!).equals(RED)).toBe(true);
    expect(onDisk(first)).toBe(false);
  });

  it("a new picture never takes a filename the Trash still holds, so each undo and redo shows its own step's picture", () => {
    // "Solo" already holds the name the app gives a card's picture: once it is
    // in the Trash that name is free on disk, and the third picture must
    // still not take it (the undo history knows the first picture by it).
    write("references/Solo.png", "SOLO-FIRST");
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-solo", name: "Solo", imagePath: "references/Solo.png", shotIds: [] }]; });
    const second = replacePicture("ref-solo", RED);
    expect(reservedReferencePaths(doc()).has("references/solo.png")).toBe(true);
    const third = replacePicture("ref-solo", BLUE);
    expect(new Set(["references/Solo.png", second, third]).size, "three pictures, three names").toBe(3);
    const shows = (): Buffer => bytes(pictureOf("ref-solo")!);
    const inTrash = (): Buffer[] => listReferenceTrash(doc()).items.map((i) => bytes(i.picturePath!));

    undoProduction(id);
    expect(pictureOf("ref-solo")).toBe(second);
    expect(shows().equals(RED)).toBe(true);
    undoProduction(id);
    expect(pictureOf("ref-solo")).toBe("references/Solo.png");
    expect(shows().toString()).toBe("SOLO-FIRST");
    expect(inTrash().map((b) => b.equals(RED)), "the middle picture waits in the Trash").toEqual([true]);

    redoProduction(id);
    expect(shows().equals(RED)).toBe(true);
    expect(inTrash().map((b) => b.toString())).toEqual(["SOLO-FIRST"]);
    redoProduction(id);
    expect(pictureOf("ref-solo")).toBe(third);
    expect(shows().equals(BLUE)).toBe(true);
    expect(listReferenceTrash(doc()).items.map((i) => i.reason)).toEqual(["picture", "picture"]);
    expect(fs.readdirSync(abs("references")).filter((n) => /^solo/i.test(n)), "nothing left unclaimed in the folder").toEqual([path.posix.basename(third)]);

    // And all the way back again.
    undoProduction(id);
    expect(shows().equals(RED)).toBe(true);
    undoProduction(id);
    expect(shows().toString()).toBe("SOLO-FIRST");
  });

  it("a name emptied from the Trash stays off limits for the session too", () => {
    replacePicture("ref-spare", RED);
    emptyReferenceTrash(doc(), [listReferenceTrash(doc()).items[0].id]);
    expect(reservedReferencePaths(doc()).has("references/spare.png")).toBe(true);
  });

  it("another file took the freed filename meanwhile: undo brings the picture back beside it and the card follows", () => {
    replacePicture("ref-spare", RED);
    // An import for some other reference lands on the name the Trash freed.
    write("references/spare.png", "SOMEONE-ELSES-PICTURE");
    undoProduction(id);
    const back = pictureOf("ref-spare")!;
    expect(back).toMatch(/^references\/spare \(\d\)\.png$/);
    expect(read(back)).toBe("SPARE");
    expect(read("references/spare.png"), "the other file is not overwritten").toBe("SOMEONE-ELSES-PICTURE");
    expect(listReferenceTrash(doc()).items).toEqual([]);

    redoProduction(id);
    expect(onDisk(back), "back in the Trash, not loose in the folder").toBe(false);
    const again = listReferenceTrash(doc()).items;
    expect(again.map((i) => i.reason)).toEqual(["picture"]);
    expect(read(again[0].picturePath!)).toBe("SPARE");

    undoProduction(id);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    expect(read("references/spare.png")).toBe("SOMEONE-ELSES-PICTURE");
  });

  it("an undo whose save fails leaves the picture in the Trash", () => {
    replacePicture("ref-spare", RED);
    const real = productionsModule.saveProduction;
    const spy = vi.spyOn(productionsModule, "saveProduction").mockImplementation(() => { throw new Error("disk full"); });
    try {
      expect(() => undoProduction(id)).toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(real).toBeTypeOf("function");
    expect(onDisk("references/spare.png")).toBe(false);
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => i.reason)).toEqual(["picture"]);
    expect(read(`trash/references/${listing.items[0].id}/spare.png`)).toBe("SPARE");
  });

  it("Empty Trash, then undo: the card comes back empty, not pointing at a file that is gone", () => {
    replacePicture("ref-spare", RED);
    const item = listReferenceTrash(doc()).items[0];
    expect(emptyReferenceTrash(doc(), [item.id])).toEqual({ removed: 1, failed: [] });
    undoProduction(id);
    expect(pictureOf("ref-spare")).toBeUndefined();
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(onDisk("references/spare.png")).toBe(false);
  });

  it("deleting the reference and undoing it is not confused by its replaced picture in the Trash", () => {
    const rel = replacePicture("ref-spare", RED);
    commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    undoProduction(id);
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(rel).equals(RED), "the reference returns with the picture it had when deleted").toBe(true);
    expect(listReferenceTrash(doc()).items.map((i) => i.reason)).toEqual(["picture"]);
  });

  // ---- a storyboard frame piped from the reference is a copy of its picture

  /** What main does with those changes: re-make the copy of every shot piped from each reference. */
  const remakeFrames = (changes: Array<{ id: string; rel: string }>): void => {
    const p = loadProduction(id)!;
    for (const change of changes) {
      for (const s of p.scenes.flatMap((scene) => scene.shots)) {
        if (s.graphOutputSource === "ref" && s.graphOutputRefId === change.id) refreshRefCopyFromFile(p, s, change.rel);
      }
    }
  };
  /** The undo and redo handlers' steps: note the pictures, restore, re-make what the step changed. */
  const restoreStep = (step: (id: string) => ProductionFile | null): void => {
    const before = referencePictures(doc());
    remakeFrames(pipedReferencePictureChanges(before, step(id)!));
  };

  it("a storyboard frame piped from the reference follows its picture through undo and redo", () => {
    const frame = commit((p) => applyRefToOutput(p, p.scenes[0].shots[0], resolveOutputRef(p, "ref-spare")!))!;
    expect(read(frame), "the frame is a copy of the reference's picture").toBe("SPARE");

    const rel = replacePicture("ref-spare", RED);
    remakeFrames([{ id: "ref-spare", rel }]); // the replace handler's own refresh
    expect(bytes(frame).equals(RED)).toBe(true);
    expect(doc().scenes[0].shots[0].artwork, "the same board file: the document does not show the change").toBe(frame);

    restoreStep(undoProduction);
    expect(pictureOf("ref-spare")).toBe("references/spare.png");
    expect(read(frame), "the frame shows the earlier picture again, as the card does").toBe("SPARE");

    restoreStep(redoProduction);
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(frame).equals(RED)).toBe(true);
  });

  it("only a reference a shot pipes from, that was there before, with another file as its picture, has its frames re-made", () => {
    commit((p) => { applyRefToOutput(p, p.scenes[0].shots[0], resolveOutputRef(p, "ref-spare")!); });
    const p = doc();
    const now = referencePictures(p);
    expect(pipedReferencePictureChanges(now, p), "nothing changed").toEqual([]);
    expect(pipedReferencePictureChanges(new Map([...now, ["ref-spare", "references/earlier.png"]]), p)).toEqual([{ id: "ref-spare", rel: "references/spare.png" }]);
    expect(pipedReferencePictureChanges(new Map([...now, ["ref-hero", "references/earlier.png"]]), p), "Hero changed, but no shot pipes from it").toEqual([]);
    const withoutSpare = new Map(now);
    withoutSpare.delete("ref-spare");
    expect(pipedReferencePictureChanges(withoutSpare, p), "a reference the step brought back: its frames were never re-made").toEqual([]);
    p.references = (p.references ?? []).map((r) => (r.id === "ref-spare" ? { ...r, imagePath: undefined } : r));
    expect(pipedReferencePictureChanges(now, p), "no picture to copy from").toEqual([]);
  });

  // ---- found in review: steps of the history that still name a path another file has taken

  /** Any edit that is a step of its own. */
  const someEdit = (): void => commit((p) => { p.referenceCategories = [...(p.referenceCategories ?? []), { id: `cat-${++seq}`, name: `Group ${seq}` }]; });
  /** Another reference imported under a file name the Trash has freed. */
  const importOther = (rel: string): void => {
    write(rel, "OTHER");
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-other", name: "Other", imagePath: rel, shotIds: [] }]; });
  };
  /** Every file in references/ belongs to a record: none is left loose. */
  const looseFiles = (): string[] => {
    const claimed = new Set((doc().references ?? []).flatMap((r) => [r.imagePath, r.mediaPath]).filter(Boolean).map((rel) => rel!.toLowerCase()));
    return fs.readdirSync(abs("references")).map((name) => `references/${name}`).filter((rel) => !claimed.has(rel.toLowerCase()));
  };

  it("an older step still names the path another file took: the card keeps its own picture through every undo", () => {
    someEdit();
    const rel = replacePicture("ref-spare", RED);
    importOther("references/spare.png");

    undoProduction(id); // the import
    undoProduction(id); // the replace: the earlier picture comes back beside the other file
    const beside = pictureOf("ref-spare")!;
    expect(beside).not.toBe("references/spare.png");
    expect(read(beside)).toBe("SPARE");
    undoProduction(id); // the edit: this step still says references/spare.png
    expect(pictureOf("ref-spare"), "the card is not pointed at the file that took the name").toBe(beside);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    expect(read("references/spare.png")).toBe("OTHER");
    expect(listReferenceTrash(doc()).items, "its picture is on the card, not in the Trash").toEqual([]);

    redoProduction(id);
    redoProduction(id);
    redoProduction(id);
    expect(pictureOf("ref-spare")).toBe(rel);
    expect(bytes(rel).equals(RED)).toBe(true);
    expect((doc().references ?? []).find((r) => r.id === "ref-other")?.imagePath).toBe("references/spare.png");
    expect(read("references/spare.png")).toBe("OTHER");
    const again = listReferenceTrash(doc()).items;
    expect(again.map((i) => i.reason)).toEqual(["picture"]);
    expect(read(again[0].picturePath!)).toBe("SPARE");
  });

  it("the same for a deleted reference: after the undos it shows its own file, and no file is left without a record", () => {
    someEdit();
    commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    importOther("references/spare.png");

    undoProduction(id);
    undoProduction(id);
    undoProduction(id);
    const back = pictureOf("ref-spare")!;
    expect(read(back), "its own bytes, not the other file's").toBe("SPARE");
    expect(back).not.toBe("references/spare.png");
    expect(looseFiles().filter((rel) => read(rel) === "SPARE"), "its file is not left beside it without a record").toEqual([]);
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("a path an undo had to give up is not handed to a new picture later", () => {
    replacePicture("ref-spare", RED);
    write("references/spare.png", "OTHER");
    undoProduction(id);
    fs.rmSync(abs("references/spare.png")); // the other file goes away again
    expect(reservedReferencePaths(doc()).has("references/spare.png"), "the history still means the earlier picture by it").toBe(true);
  });

  it("an undo whose save fails forgets the name it tried: the next undo still finds the picture in the Trash", () => {
    replacePicture("ref-spare", RED);
    write("references/spare.png", "OTHER");
    const spy = vi.spyOn(productionsModule, "saveProduction").mockImplementation(() => { throw new Error("disk full"); });
    try {
      expect(() => undoProduction(id)).toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(listReferenceTrash(doc()).items.map((i) => i.reason)).toEqual(["picture"]);
    undoProduction(id);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    expect(read("references/spare.png")).toBe("OTHER");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("replace, Restore, then undo twice and redo twice: the restored reference has its file again", () => {
    const rel = replacePicture("ref-spare", RED);
    const item = listReferenceTrash(doc()).items[0];
    const done = commit((p) => restoreReferenceFromTrash(p, item.id, noEmit));
    dropTrashItem(doc(), item.id);

    undoProduction(id); // the Restore: the copy leaves, with the file
    undoProduction(id); // the replace: the card shows the earlier picture again
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    redoProduction(id);
    redoProduction(id);

    expect(refNames()).toEqual(["Hero", "Car pass", "Spare", "Spare.001"]);
    expect(bytes(pictureOf("ref-spare")!).equals(RED)).toBe(true);
    expect(pictureOf("ref-spare")).toBe(rel);
    const copy = pictureOf(done.ref.id)!;
    expect(onDisk(copy), "not a card pointing at a file that sits in the Trash").toBe(true);
    expect(read(copy)).toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);

    // And once more round: nothing is lost on the way.
    undoProduction(id);
    undoProduction(id);
    expect(read(pictureOf("ref-spare")!)).toBe("SPARE");
    redoProduction(id);
    redoProduction(id);
    expect(read(pictureOf(done.ref.id)!)).toBe("SPARE");
    expect(bytes(pictureOf("ref-spare")!).equals(RED)).toBe(true);
  });

  it("a card whose stored file is missing takes a picture under the same name in other case: the new picture stays on the card", () => {
    // A rescan adopted `DSC_0001.PNG`; the file has since gone. The new file is named after the card: `DSC_0001.png`.
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-cam", name: "DSC_0001", imagePath: "references/DSC_0001.PNG", shotIds: [] }]; });
    const rel = replacePicture("ref-cam", RED);
    expect(pictureOf("ref-cam")).toBe(rel);
    expect(onDisk(rel), "the picture just imported is not sent to the Trash as the one it replaced").toBe(true);
    expect(bytes(rel).equals(RED)).toBe(true);
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("Empty Trash that can't delete a file keeps the item: listed, restorable, emptied on the next try", () => {
    commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    const item = listReferenceTrash(doc()).items[0];
    const real = nodeFs.rmSync;
    // Another program holds the picture open: deleting it fails; everything else deletes.
    nodeFs.rmSync = ((target: fs.PathLike, options?: fs.RmOptions) => {
      if (String(target).endsWith("spare.png")) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return real(target, options);
    }) as typeof fs.rmSync;
    syncBuiltinESMExports();
    try {
      expect(emptyReferenceTrash(doc(), [item.id])).toEqual({ removed: 0, failed: ["Spare"] });
    } finally {
      nodeFs.rmSync = real;
      syncBuiltinESMExports();
    }
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => [i.id, i.name, i.sizeBytes]), "still an item, with its file").toEqual([[item.id, "Spare", "SPARE".length]]);
    expect(read(`trash/references/${item.id}/spare.png`)).toBe("SPARE");
    expect(emptyReferenceTrash(doc(), [item.id])).toEqual({ removed: 1, failed: [] });
    expect(trashFolders()).toEqual([]);
  });
});

// ---------------------------------------------------------------- stores outside the document

describe("stores outside the project document", () => {
  it("an absent store counts nothing; a present one is swept", () => {
    expect(externalUsageFromFile("the 3D Suite", path.join(dataDir, "model3d", "nope.json"))).toBeNull();
    const file = path.join(dataDir, "model3d", "p1.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ display: [{ text: "Make @[Hero] a bust" }], gallery: { bust: { asked: [{ text: "", pictures: [{ name: "Spare" }] }] } } }), "utf8");
    const source = externalUsageFromFile("the 3D Suite", file)!;
    const keep = referencePurgeAccounting(production(), [source]);
    expect([...keep.keys()].sort()).toEqual(["ref-hero", "ref-spare"]);
  });

  it("a store that can't be parsed can only keep references, never release them", () => {
    const file = path.join(dataDir, "model3d", "torn.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"gallery":{"x":{"source":"ref-hero","file":"C:\\\\ws\\\\prod\\\\references\\\\car-pass.mp4","text":"use @[Spare]"', "utf8");
    const keep = referencePurgeAccounting(production(), [externalUsageFromFile("the 3D Suite", file)!]);
    expect([...keep.keys()].sort()).toEqual(["ref-clip", "ref-hero", "ref-spare"]);
  });

  it("a store that is there but can't be read stops the purge", () => {
    const dir = path.join(dataDir, "model3d", "a-folder.json");
    fs.mkdirSync(dir, { recursive: true });
    expect(() => externalUsageFromFile("the 3D Suite", dir)).toThrow(/Couldn't read the 3D Suite.*nothing was purged/);
  });
});

describe("everything outside the document, as the purge collects it", () => {
  const none = (name: string): string => path.join(dataDir, "nowhere", `${name}.json`);
  const kept = (sources: ExternalUsageSource[]): Map<string, string[]> => referencePurgeAccounting(production(), sources);

  it("no stores and no jobs: nothing to count", () => {
    expect(collectExternalUsage({ suiteFile: none("suite"), model3dFile: none("model3d"), jobs: [] })).toEqual([]);
  });

  it("reads the Image Suite's file and the 3D Suite's file", () => {
    const suiteFile = path.join(dataDir, "suites", "ok.json");
    const model3dFile = path.join(dataDir, "model3d", "ok.json");
    fs.mkdirSync(path.dirname(suiteFile), { recursive: true });
    fs.mkdirSync(path.dirname(model3dFile), { recursive: true });
    fs.writeFileSync(suiteFile, JSON.stringify({ productionId: "p1", session: { entries: [{ id: "e1", prompt: "Relight @[Hero]" }], draft: { refIds: ["ref-clip"] } } }), "utf8");
    fs.writeFileSync(model3dFile, JSON.stringify({ gallery: { bust: { asked: [{ pictures: [{ name: "Spare" }] }] } } }), "utf8");
    const keep = kept(collectExternalUsage({ suiteFile, model3dFile, jobs: [] }));
    expect([...keep.keys()].sort()).toEqual(["ref-clip", "ref-hero", "ref-spare"]);
    expect(keep.get("ref-hero")!.join()).toMatch(/the Image Suite/);
    expect(keep.get("ref-spare")!.join()).toMatch(/the 3D Suite/);
  });

  it("an Image Suite file it can't parse still keeps what the file names (it is never read as empty)", () => {
    const suiteFile = path.join(dataDir, "suites", "torn.json");
    fs.mkdirSync(path.dirname(suiteFile), { recursive: true });
    fs.writeFileSync(suiteFile, '{"productionId":"p1","session":{"entries":[{"refIds":["ref-spare"],"prompt":"Relight @[Hero]"', "utf8");
    const keep = kept(collectExternalUsage({ suiteFile, model3dFile: none("model3d"), jobs: [] }));
    expect([...keep.keys()].sort()).toEqual(["ref-hero", "ref-spare"]);
  });

  it("an Image Suite file that is there but can't be read stops the purge", () => {
    const suiteFile = path.join(dataDir, "suites", "a-folder.json");
    fs.mkdirSync(suiteFile, { recursive: true });
    expect(() => collectExternalUsage({ suiteFile, model3dFile: none("model3d"), jobs: [] })).toThrow(/Couldn't read the Image Suite.*nothing was purged/);
  });

  it("every job the queue still holds counts, finished ones too: a retry sends the same references", () => {
    for (const state of ["queued", "running", "interrupted", "failed", "cancelled", "succeeded"]) {
      const jobs = [{ id: "j1", productionId: "p1", state, channel: "production:generateBoard", settings: ["s1", { refIds: ["ref-spare"] }] }];
      const keep = kept(collectExternalUsage({ suiteFile: none("suite"), model3dFile: none("model3d"), jobs }));
      expect([...keep.keys()], state).toEqual(["ref-spare"]);
      expect(keep.get("ref-spare")!.join(), state).toMatch(/a job in the queue/);
    }
  });
});

describe("purge accounting: every way a file can be named", () => {
  /** The references kept because a field nobody enumerated holds `value`. */
  const keptBy = (value: unknown): string[] => [...referencePurgeAccounting(production({ somethingNew: value } as never)).keys()];

  it("its path in another letter case, or with backslashes", () => {
    expect(keptBy("References/HERO.PNG")).toEqual(["ref-hero"]);
    expect(keptBy("references\\Car-Pass.mp4")).toEqual(["ref-clip"]);
  });
  it("an absolute path, however deep the project sits", () => {
    expect(keptBy("D:\\Work\\Clients\\2026\\Spring\\Films\\Prod\\references\\hero.png")).toEqual(["ref-hero"]);
    expect(keptBy("/Volumes/Work/a/b/c/d/e/prod/references/spare.png")).toEqual(["ref-spare"]);
  });
  it("its path inside a sentence or a URL (percent-encoded too)", () => {
    expect(keptBy("Timing as in references/car-pass.mp4, second half")).toEqual(["ref-clip"]);
    expect(keptBy("cascade-media://p1/references%2Fhero.png?v=3")).toEqual(["ref-hero"]);
    expect(keptBy("file:///C:/ws/prod/references/spare.png#t=2")).toEqual(["ref-spare"]);
  });
  it("its file's bare name, when that is the whole string", () => {
    const keep = referencePurgeAccounting(production({ somethingNew: { picture: "Spare.png" } } as never));
    expect([...keep.keys()]).toEqual(["ref-spare"]);
    expect(keep.get("ref-spare")!.join()).toMatch(/its file is named in the project's "somethingNew"/);
  });
  it("but not a different file that merely looks alike", () => {
    expect(keptBy("superhero.png")).toEqual([]);
    expect(keptBy("boards/0100/hero.png")).toEqual([]);
    expect(keptBy("references/hero-2.png")).toEqual([]);
    expect(keptBy("the hero.png we talked about")).toEqual([]);
    expect(keptBy("100% of references")).toEqual([]);
  });
});

// ---------------------------------------------------------------- nothing is lost when a step fails

describe("a file is never lost when a step fails", () => {
  /** `moveFile` failing for chosen moves, as a file held by another program does. */
  function failMoves(when: (from: string, to: string) => boolean): { mockRestore(): void } {
    const real = mediaFiles.moveFile.bind(mediaFiles);
    return vi.spyOn(mediaFiles, "moveFile").mockImplementation((p, from, to) => (when(from, to) ? null : real(p, from, to)));
  }
  const failingSave = (): void => { throw new Error("the disk is full"); };

  it("a delete whose save fails: every file returns, and it says nothing changed", () => {
    const fresh = loadProduction(id)!;
    const done = trashReferences(fresh, ["ref-hero", "ref-clip"], noEmit);
    expect(() => saveOrRollBack(failingSave, done.rollback)).toThrow("Couldn't save the production, so nothing was changed: the disk is full");
    expect(read("references/hero.png")).toBe("HERO-PICTURE");
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(trashFolders()).toEqual([]);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
  });

  it("a purge whose save fails: every purged file returns", () => {
    const fresh = loadProduction(id)!;
    const done = purgeReferences(fresh, ["ref-clip", "ref-spare"], [], noEmit);
    expect(done.purged.map((r) => r.name)).toEqual(["Car pass", "Spare"]);
    expect(() => saveOrRollBack(failingSave, done.rollback)).toThrow(/nothing was changed/);
    expect(read("references/spare.png")).toBe("SPARE");
    expect(read("references/car-pass.mp4")).toBe("CAR-PASS-CLIP-BYTES");
    expect(trashFolders()).toEqual([]);
  });

  it("a restore whose save fails: the file returns to the Trash, still listed", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    const fresh = loadProduction(id)!;
    const done = restoreReferenceFromTrash(fresh, trashed[0].itemId, noEmit);
    expect(read("references/spare.png")).toBe("SPARE");
    expect(() => saveOrRollBack(failingSave, done.rollback)).toThrow(/nothing was changed/);
    expect(onDisk("references/spare.png")).toBe(false);
    expect(listReferenceTrash(doc()).items).toEqual([expect.objectContaining({ id: trashed[0].itemId, name: "Spare", sizeBytes: 5 })]);
    expect(refNames()).toEqual(["Hero", "Car pass"]);
  });

  it("a save that fails AND a file that can't be moved back: the file stays in the Trash, listed, and the message says so", () => {
    const fresh = loadProduction(id)!;
    const done = trashReferences(fresh, ["ref-hero", "ref-spare"], noEmit);
    const spy = failMoves((_from, to) => to === "references/hero.png");
    let message = "";
    try {
      saveOrRollBack(failingSave, done.rollback);
    } catch (e) {
      message = (e as Error).message;
    } finally {
      spy.mockRestore();
    }
    expect(message).toMatch(/^Couldn't save the production: the disk is full\. references\/hero\.png couldn't be moved back and is in the Trash: restore it from there\.$/);
    expect(read("references/spare.png"), "the one that could go back did").toBe("SPARE");
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => i.name)).toEqual(["Hero"]);
    expect(read(`trash/references/${listing.items[0].id}/hero.png`), "never deleted").toBe("HERO-PICTURE");

    // The document never changed, so Hero's record is still there: Restore hands it its file, no second record.
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    const restored = commit((p) => restoreReferenceFromTrash(p, listing.items[0].id, noEmit));
    dropTrashItem(doc(), listing.items[0].id);
    expect(restored.ref.id).toBe("ref-hero");
    expect(read("references/hero.png")).toBe("HERO-PICTURE");
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(trashFolders()).toEqual([]);
  });

  it("a second file that can't go in and a first that can't come back: both are still on disk", () => {
    write("references/both.png", "POSTER");
    write("references/both.mp4", "MOVIE");
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-both", name: "Both", media: "video", imagePath: "references/both.png", mediaPath: "references/both.mp4", shotIds: [] }]; });
    const spy = failMoves((from, to) => from === "references/both.mp4" || to === "references/both.png");
    const fresh = loadProduction(id)!;
    let message = "";
    try {
      trashReferences(fresh, ["ref-both"], noEmit);
    } catch (e) {
      message = (e as Error).message;
    } finally {
      spy.mockRestore();
    }
    expect(message).toMatch(/Couldn't move "Both" to the Trash.*references\/both\.png couldn't be moved back and is in the Trash/);
    expect((fresh.references ?? []).map((r) => r.name), "the document was not touched").toContain("Both");
    expect(read("references/both.mp4")).toBe("MOVIE");
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => i.name)).toEqual(["Both"]);
    expect(read(`trash/references/${listing.items[0].id}/both.png`)).toBe("POSTER");
  });

  it("finishing a restore never clears an item that still holds its file", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    dropTrashItem(doc(), trashed[0].itemId); // asked to finish, but the file never left
    expect(read(`trash/references/${trashed[0].itemId}/spare.png`)).toBe("SPARE");
    expect(listReferenceTrash(doc()).items.map((i) => i.name)).toEqual(["Spare"]);
  });

  it("a new item never reuses a folder that is already there", () => {
    const at = 1_700_000_000_000;
    const taken = `${at.toString(36)}-${(0.5).toString(36).slice(2, 8)}`;
    write(`trash/references/${taken}/item.json`, JSON.stringify({ version: 1, id: taken, refId: "ref-old", deletedAt: "2026-01-01T00:00:00.000Z", reason: "delete", ref: { id: "ref-old", name: "Old", imagePath: "references/old.png", shotIds: [] }, files: [{ field: "imagePath", original: "references/old.png", name: "old.png" }] }));
    write(`trash/references/${taken}/old.png`, "OLD");
    const now = vi.spyOn(Date, "now").mockReturnValue(at);
    const random = vi.spyOn(Math, "random").mockReturnValueOnce(0.5).mockReturnValue(0.25);
    let itemId = "";
    try {
      itemId = trashReferences(loadProduction(id)!, ["ref-spare"], noEmit).trashed[0].itemId;
    } finally {
      now.mockRestore();
      random.mockRestore();
    }
    expect(itemId).not.toBe(taken);
    expect(read(`trash/references/${taken}/old.png`)).toBe("OLD");
    expect((JSON.parse(read(`trash/references/${taken}/item.json`)) as { refId: string }).refId).toBe("ref-old");
    expect(read(`trash/references/${itemId}/spare.png`)).toBe("SPARE");
    expect(listReferenceTrash(doc()).items.map((i) => i.name).sort()).toEqual(["Old", "Spare"]);
  });

  it("an item's file list can't name its way out of the item's folder", () => {
    write("trash/references/crafted/item.json", JSON.stringify({
      version: 1, id: "crafted", refId: "ref-x", deletedAt: "2026-01-01T00:00:00.000Z", reason: "delete",
      ref: { id: "ref-x", name: "Crafted", media: "video", imagePath: "references/x.png", mediaPath: "references/y.mp4", shotIds: [] },
      files: [{ field: "imagePath", original: "references/x.png", name: ".." }, { field: "mediaPath", original: "references/y.mp4", name: "item.json" }, { field: "mediaPath", original: "references/z.mp4", name: "../../hero.png" }],
    }));
    expect(listReferenceTrash(doc()).items).toEqual([expect.objectContaining({ name: "Crafted", sizeBytes: 0 })]);
    const restored = commit((p) => restoreReferenceFromTrash(p, "crafted", noEmit));
    expect(restored.ref.imagePath).toBeUndefined();
    expect(restored.ref.mediaPath).toBeUndefined();
    expect(onDisk("references/x.png")).toBe(false);
    expect(onDisk("references/y.mp4")).toBe(false);
    expect(read("references/hero.png"), "nothing else moved").toBe("HERO-PICTURE");
    expect(onDisk("trash/references")).toBe(true);
  });
});

describe("restoring an item whose reference is still in the project", () => {
  it("a record that lost its file gets it back; no second record", () => {
    // The app closed between the file move and the save.
    const done = trashReferences(loadProduction(id)!, ["ref-spare"], noEmit);
    expect(refNames(), "the save never happened").toContain("Spare");
    expect(onDisk("references/spare.png")).toBe(false);

    const restored = commit((p) => restoreReferenceFromTrash(p, done.trashed[0].itemId, noEmit));
    dropTrashItem(doc(), done.trashed[0].itemId);
    expect(restored.ref.id).toBe("ref-spare");
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read("references/spare.png")).toBe("SPARE");
    expect(trashFolders()).toEqual([]);
  });

  it("a record that has a working file keeps it: the trashed picture returns as a reference of its own", () => {
    const done = trashReferences(loadProduction(id)!, ["ref-spare"], noEmit); // never saved: the record stays
    write("references/spare.png", "A NEWER PICTURE"); // …and it was given a picture again

    const restored = commit((p) => restoreReferenceFromTrash(p, done.trashed[0].itemId, noEmit));
    dropTrashItem(doc(), done.trashed[0].itemId);
    expect(read("references/spare.png"), "the record's own picture is untouched").toBe("A NEWER PICTURE");
    expect(restored.ref.id).not.toBe("ref-spare");
    expect(restored.ref.name).toBe("Spare.001");
    expect(restored.ref.imagePath).toBe("references/spare (2).png");
    expect(read("references/spare (2).png"), "the trashed picture, byte for byte").toBe("SPARE");
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare", "Spare.001"]);
    expect((doc().references ?? []).find((r) => r.id === "ref-spare")!.imagePath).toBe("references/spare.png");
    expect(trashFolders(), "nothing left behind, nothing deleted").toEqual([]);
  });

  it("two references sharing one file: whichever is restored first gets the file, and they share it again", () => {
    commit((p) => { p.references = [...(p.references ?? []), { id: "ref-twin", name: "Twin", imagePath: "references/spare.png", shotIds: [] }]; });
    const first = commit((p) => trashReferences(p, ["ref-twin"], noEmit)).trashed[0];
    expect(read("references/spare.png"), "Spare still needs it").toBe("SPARE");
    const second = commit((p) => trashReferences(p, ["ref-spare"], noEmit)).trashed[0];
    expect(onDisk("references/spare.png"), "now nobody does: it moved").toBe(false);

    const twin = commit((p) => restoreReferenceFromTrash(p, first.itemId, noEmit));
    dropTrashItem(doc(), first.itemId);
    expect(twin.ref.imagePath).toBe("references/spare.png");
    expect(read("references/spare.png")).toBe("SPARE");

    const spare = commit((p) => restoreReferenceFromTrash(p, second.itemId, noEmit));
    dropTrashItem(doc(), second.itemId);
    expect(spare.ref.imagePath).toBe("references/spare.png");
    expect(read("references/spare.png")).toBe("SPARE");
    expect(refNames()).toEqual(["Hero", "Car pass", "Twin", "Spare"]);
    expect(trashFolders()).toEqual([]);
  });
});

describe("undo and redo, when the Trash or the folder changed in between", () => {
  it("undo of a delete after another file took the old name: the file comes back beside it and the record follows", () => {
    commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    write("references/spare.png", "SOMEONE ELSE'S");

    undoProduction(id);
    const back = (doc().references ?? []).find((r) => r.id === "ref-spare")!;
    expect(back.imagePath).toBe("references/spare (2).png");
    expect(read("references/spare (2).png"), "its own picture, not the other file").toBe("SPARE");
    expect(read("references/spare.png")).toBe("SOMEONE ELSE'S");
    expect(listReferenceTrash(doc()).items, "nothing left in the Trash to restore twice").toEqual([]);

    redoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass"]);
    expect(onDisk("references/spare (2).png")).toBe(false);
    expect(read("references/spare.png")).toBe("SOMEONE ELSE'S");
    const listing = listReferenceTrash(doc());
    expect(listing.items.map((i) => i.name)).toEqual(["Spare"]);
    expect(listing.totalBytes).toBe("SPARE".length);
  });

  it("Empty Trash, then undo: the reference returns as a card with no file; the file stays deleted", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    expect(emptyReferenceTrash(doc(), [trashed[0].itemId]).removed).toBe(1);

    undoProduction(id);
    const back = (doc().references ?? []).find((r) => r.id === "ref-spare")!;
    expect(back.name).toBe("Spare");
    expect(back.imagePath, "the document does not name a file that is gone").toBeUndefined();
    expect(onDisk("references/spare.png")).toBe(false);
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });

  it("an undo whose save fails puts the file back in the Trash", () => {
    const { trashed } = commit((p) => trashReferences(p, ["ref-spare"], noEmit));
    const save = vi.spyOn(productionsModule, "saveProduction").mockImplementation(() => { throw new Error("the disk is full"); });
    try {
      expect(() => undoProduction(id)).toThrow("the disk is full");
    } finally {
      save.mockRestore();
    }
    expect(refNames(), "the document on disk is as it was").toEqual(["Hero", "Car pass"]);
    expect(onDisk("references/spare.png"), "not left with no record in references/").toBe(false);
    expect(listReferenceTrash(doc()).items).toEqual([expect.objectContaining({ id: trashed[0].itemId, name: "Spare", sizeBytes: 5 })]);

    // And the undo still works once the save does.
    undoProduction(id);
    expect(refNames()).toEqual(["Hero", "Car pass", "Spare"]);
    expect(read("references/spare.png")).toBe("SPARE");
    expect(listReferenceTrash(doc()).items).toEqual([]);
  });
});

// ---------------------------------------------------------------- a job landing after the list changed

describe("a job that finishes after the reference list changed (applyReferenceDelta)", () => {
  const A = { id: "a", name: "A" };
  const B = { id: "b", name: "B" };
  const C = { id: "c", name: "C" };
  const C2 = { id: "c", name: "C", imagePath: "references/c.png" };
  const N = { id: "n", name: "Made by the job" };

  it("does not bring back a reference trashed while it ran", () => {
    expect(applyReferenceDelta([A, C], [A, B, C], [A, B, C2])).toEqual([A, C2]);
  });
  it("does not drop a reference restored or imported while it ran, and adds its own", () => {
    expect(applyReferenceDelta([A, B], [A], [A, N])).toEqual([A, B, N]);
  });
  it("its change to a reference deleted meanwhile brings that one back with the result", () => {
    expect(applyReferenceDelta([A], [A, C], [A, C2])).toEqual([A, C2]);
  });
  it("keeps the order the list has on disk", () => {
    expect(applyReferenceDelta([C, B, A], [A, B, C], [A, B, C2])).toEqual([C2, B, A]);
  });
  it("removes what the job removed, and only that", () => {
    expect(applyReferenceDelta([A, B, C], [A, B], [A])).toEqual([A, C]);
  });
  // 2026-12-18: a job holds the list as it was when it started. Two references
  // that traded names while it ran ("Hero.001" renamed to "Hero") must not get
  // the old names back with the job's result: the prompts already say the new ones.
  it("a rename made while it ran stands: the job's result lands under the name the reference has now", () => {
    const before = [{ id: "h", name: "Hero" }, { id: "h1", name: "Hero.001", aliases: ["Night"] }];
    const fresh = [{ id: "h", name: "Hero.001" }, { id: "h1", name: "Hero", aliases: ["Night"] }];
    const after = [{ id: "h", name: "Hero", imagePath: "references/h.png" }, before[1]];
    expect(applyReferenceDelta(fresh, before, after)).toEqual([{ id: "h", name: "Hero.001", imagePath: "references/h.png" }, fresh[1]]);
    // A reference renamed meanwhile kept its old name as an alias: that stays too.
    const renamed = [{ id: "h", name: "Lead", aliases: ["Hero"] }, before[1]];
    expect(applyReferenceDelta(renamed, before, after)).toEqual([{ id: "h", name: "Lead", aliases: ["Hero"], imagePath: "references/h.png" }, before[1]]);
  });
  it("a job that renames a reference itself still does", () => {
    const before = [{ id: "h", name: "Hero" }];
    expect(applyReferenceDelta([{ id: "h", name: "Hero" }], before, [{ id: "h", name: "Anna", imagePath: "references/h.png" }])).toEqual([{ id: "h", name: "Anna", imagePath: "references/h.png" }]);
  });
  it("with nothing changed meanwhile it is simply the job's list", () => {
    expect(applyReferenceDelta([A, B], [A, B], [A, B, N])).toEqual([A, B, N]);
    expect(applyReferenceDelta(undefined, undefined, [N])).toEqual([N]);
  });
  it("a list it can't match up by id is copied whole, as before", () => {
    const noId = { name: "No id" } as unknown as { id: string };
    expect(applyReferenceDelta([A], [A, noId], [A, noId, N])).toEqual([A, noId, N]);
  });
});

// ---------------------------------------------------------------- IPC contract

describe("IPC contract", () => {
  it("has the five channels, with validated arguments", () => {
    const methods = Object.fromEntries(Object.entries(ipcContract).map(([channel, entry]) => [channel, (entry as { method: string }).method]));
    expect(methods["production:referencePurgePreview"]).toBe("referencePurgePreview");
    expect(methods["production:purgeReferences"]).toBe("purgeReferences");
    expect(methods["production:listReferenceTrash"]).toBe("listReferenceTrash");
    expect(methods["production:restoreReferenceFromTrash"]).toBe("restoreReferenceFromTrash");
    expect(methods["production:emptyReferenceTrash"]).toBe("emptyReferenceTrash");

    expect(() => validateIpcArgs("production:referencePurgePreview", ["p1"])).not.toThrow();
    expect(() => validateIpcArgs("production:purgeReferences", ["p1", ["ref-a", "ref-b"]])).not.toThrow();
    expect(() => validateIpcArgs("production:purgeReferences", ["p1", "ref-a"])).toThrow(/refIds/);
    expect(() => validateIpcArgs("production:purgeReferences", ["p1", [1]])).toThrow();
    expect(() => validateIpcArgs("production:purgeReferences", ["p1"])).toThrow(/2 arguments/);
    expect(() => validateIpcArgs("production:listReferenceTrash", ["p1"])).not.toThrow();
    expect(() => validateIpcArgs("production:restoreReferenceFromTrash", ["p1", "abc-123"])).not.toThrow();
    expect(() => validateIpcArgs("production:restoreReferenceFromTrash", ["p1", ""])).toThrow();
    expect(() => validateIpcArgs("production:emptyReferenceTrash", ["p1", ["abc-123"]])).not.toThrow();
    expect(() => validateIpcArgs("production:emptyReferenceTrash", ["p1", {}])).toThrow(/itemIds/);
  });
});
