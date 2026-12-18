/**
 * migrateShotGraph tests (master plan step 03 T4): loading a legacy
 * production file builds a valid stored graph while leaving every old field
 * untouched. The migration is idempotent and re-runnable.
 */
import { afterAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import type { Production, ProductionShot } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/opencode/cascade-graph-migrate-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { loadProduction, saveProduction, PRODUCTION_SCHEMA_VERSION } from "../src/main/productions.js";
import { normalizeGraph } from "../src/shared/graph/normalize.js";
import { renderShotPrompt } from "../src/shared/graph/render.js";

afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "shot-1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

function legacyProduction(): Production {
  return {
    meta: { id: "pmig", name: "Mig", folder: "C:/workspace/mig", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
    currentStep: 3,
    visualStyle: "",
    styles: [],
    scenes: [{ id: "sc1", ordinal: 1, shots: [shot({
      prompt: "Style: vivid\n\nHold @[Gondola]\n\nBrand identity: auto",
      graphStyleConnected: true,
      graphImageToVideo: true,
      graphVideoPrompt: "Drift",
      graphOutputSource: "imagegen",
    })] }],
    characters: [{ id: "c1", name: "Gondola", key: "g", artwork: "g.png" }],
    products: [],
    references: [],
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    schemaVersion: 1,
  } as unknown as Production;
}

describe("migrateShotGraph (load path)", () => {
  it("builds a valid graph from flags/text; old fields untouched", () => {
    saveProduction(legacyProduction());
    const loaded = loadProduction("pmig");
    const s = loaded!.scenes[0].shots[0];
    expect(s.graph?.migrated).toBe(true);
    expect(s.graph?.version).toBe(1);
    expect(normalizeGraph(s.graph!).issues).toEqual([]);
    const ids = s.graph!.edges.map((e) => e.id);
    for (const id of ["e-cmp-img", "e-style", "e-brand", "e-vp-vid", "e-img-vid", "e-img-out", "e-ref:c1-composer-0"]) {
      expect(ids).toContain(id);
    }
    // Old flag fields intact; pasted shared copies strip (step 04 — the new
    // edges cover them, and the render stays byte-identical via the edge).
    expect(s.graphStyleConnected).toBe(true);
    // The video node's flat fields migrate into `graphVideoNodes[0]` (the
    // multi-node model); the composer style plug stays a flag.
    expect(s.graphVideoNodes?.[0]?.source).toEqual({ kind: "imagegen" });
    expect(s.graphImageToVideo).toBeUndefined();
    expect(s.prompt).toBe("Hold @[Gondola]");
    expect(s.prompt).toContain("@[Gondola]");
  });

  it("is idempotent: a second load keeps the identical graph", () => {
    saveProduction(legacyProduction());
    const first = loadProduction("pmig")!.scenes[0].shots[0].graph;
    const second = loadProduction("pmig")!.scenes[0].shots[0].graph;
    expect(second).toEqual(first);
  });

  it("round-trips through save/load (T7)", () => {
    saveProduction(legacyProduction());
    const once = loadProduction("pmig")!;
    saveProduction(once);
    const twice = loadProduction("pmig")!.scenes[0].shots[0].graph;
    expect(twice).toEqual(once.scenes[0].shots[0].graph);
  });
});

describe("migrateEditVideoNodes (load path)", () => {
  it("folds the legacy flat edit-video fields into an ev0 edit-mode entry", () => {
    const prod = legacyProduction();
    prod.meta.id = "pedit";
    prod.meta.name = "Edit";
    prod.scenes[0].shots[0] = shot({
      graphEditVideoGens: [{ path: "boards/0100/video/shot-0100-edit.mp4", prompt: "grade", model: "m", at: "" }],
      graphEditVideoGenIndex: 0,
      graphEditVideoPrompt: "grade",
      graphEditVideoModel: "m",
      graphEditVideoResolution: "720p",
      graphEditVideoParams: { quality: "high" },
      graphEditVideoRefIds: ["r1"],
      graphVideoToEditVideo: true,
      graphOutputSource: "editvideo",
    });
    saveProduction(prod as unknown as Production);
    const s = loadProduction("pedit")!.scenes[0].shots[0];
    const ev = (s.graphVideoNodes ?? []).find((n) => n.id === "ev0");
    expect(ev?.mode).toBe("edit");
    expect(ev?.prompt).toBe("grade");
    expect(ev?.model).toBe("m");
    expect(ev?.resolution).toBe("720p");
    expect(ev?.params).toEqual({ quality: "high" });
    expect(ev?.refIds).toEqual(["r1"]);
    expect(ev?.source).toEqual({ kind: "video", nodeId: "vid0" });
    expect(ev?.gens?.[0].path).toBe("boards/0100/video/shot-0100-edit.mp4");
    // The output pipe is re-expressed as a video-node output.
    expect(s.graphOutputSource).toBe("videogen");
    expect(s.graphOutputVideoNodeId).toBe("ev0");
    // Flat fields are read once and cleared (one-way migration).
    expect(s.graphEditVideoGens).toBeUndefined();
    expect(s.graphEditVideoPrompt).toBeUndefined();
    expect(s.graphVideoToEditVideo).toBeUndefined();
    expect(normalizeGraph(s.graph!).issues).toEqual([]);
  });
});

describe("migrateShotGraph strips shared copies (step 04)", () => {
  const styledProd = (prompt: string): Production => ({
    ...legacyProduction(),
    styles: [{ id: "s1", index: 1, name: "Heroic", prompt: "vivid" }],
    scenes: [{ id: "sc1", ordinal: 1, shots: [shot({ prompt, graphStyleConnected: true })] }] as unknown as Production["scenes"],
  });

  it("exact style copies strip; render is byte-identical to the old text", () => {
    const legacy = "Style: vivid\n\nHold @[Gondola]";
    saveProduction(styledProd(legacy));
    const loaded = loadProduction("pmig")!;
    const s = loaded.scenes[0].shots[0];
    // Storage no longer carries the copy…
    expect(s.prompt).toBe("Hold @[Gondola]");
    // …but the edge covers it, so the render matches the pre-migration bytes.
    expect(renderShotPrompt(loaded as unknown as Production, s, "composer")).toBe(legacy);
  });

  it("brand markers strip when the edge covers them", () => {
    saveProduction(styledProd("Hold @[Gondola]\n\nBrand identity: auto"));
    const s = loadProduction("pmig")!.scenes[0].shots[0];
    expect(s.prompt).toBe("Hold @[Gondola]");
    expect(s.graph!.edges.some((e) => e.id === "e-brand")).toBe(true);
  });

  it("custom prose that merely looks shared is kept in storage", () => {
    saveProduction(styledProd("Style: my own words\n\nAction"));
    const s = loadProduction("pmig")!.scenes[0].shots[0];
    expect(s.prompt).toBe("Style: my own words\n\nAction");
  });
});

describe("migration fixtures: migrate and render identically (step 10 T2/T3)", () => {
  /** A rich legacy production exercising style + brand + refs + video + edit +
   *  tween + output in one shot. */
  function richLegacy(): Production {
    return {
      meta: { id: "prich", name: "Rich", folder: "C:/workspace/rich", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
      currentStep: 3,
      visualStyle: "",
      styles: [{ id: "s1", index: 1, name: "Heroic", prompt: "vivid" }],
      brand: { colors: ["#112233"], font: "Baskerville" },
      scenes: [{ id: "sc1", ordinal: 1, shots: [shot({
        prompt: "Style: vivid\n\nHold @[Gondola] on the @[Rig]\n\nBrand identity: Color palette: #112233. Font: Baskerville.",
        graphStyleConnected: true,
        includeBrandIdentity: true,
        graphVideoPrompt: "Drift @[Rig]",
        graphImageToVideo: true,
        graphEditNodes: [{ id: "edit0", prompt: "Fix the light", source: { kind: "imagegen" }, styleConnected: true }],
        graphTweenRefIds: ["imagegen", "c1"],
        graphOutputSource: "editgen",
        graphOutputEditNodeId: "edit0",
      })] }],
      characters: [{ id: "c1", name: "Gondola", key: "g", artwork: "g.png" }],
      products: [],
      references: [{ id: "r1", name: "Rig", imagePath: "r.png" }],
      openArt: { model: "auto", resolution: "1k" },
      status: {},
      assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
      schemaVersion: 1,
    } as unknown as Production;
  }

  it("renders byte-identically before and after migration", () => {
    const fixture = richLegacy();
    const before = renderShotPrompt(fixture, fixture.scenes[0].shots[0], "composer");
    saveProduction(fixture);
    const loaded = loadProduction("prich")!;
    const after = renderShotPrompt(loaded, loaded.scenes[0].shots[0], "composer");
    expect(after).toBe(before);
    expect(normalizeGraph(loaded.scenes[0].shots[0].graph!).issues).toEqual([]);
  });

  it("migrating the whole document twice is a fixed point", () => {
    saveProduction(richLegacy());
    const once = loadProduction("prich")!;
    saveProduction(once);
    const twice = loadProduction("prich")!;
    expect(JSON.stringify(twice.scenes)).toBe(JSON.stringify(once.scenes));
  });
});

describe("stored graph: the canvas's sole read path (phase 3)", () => {
  it("a v3 shot created without a graph gains one at load (no live derivation needed)", () => {
    const doc = {
      meta: { id: "pguarantee", name: "Guarantee", folder: "C:/workspace/g", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
      currentStep: 3,
      visualStyle: "",
      styles: [],
      scenes: [{ id: "sc1", ordinal: 1, shots: [shot({ prompt: "A hero walks" })] }],
      characters: [],
      products: [],
      references: [],
      openArt: { model: "auto", resolution: "1k" },
      status: {},
      assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
      schemaVersion: PRODUCTION_SCHEMA_VERSION,
    } as unknown as Production;
    saveProduction(doc);
    const loaded = loadProduction("pguarantee")!;
    const g = loaded.scenes[0].shots[0].graph;
    expect(g).toBeDefined();
    expect(g!.migrated).toBe(true);
    expect(g!.nodes.map((n) => n.id)).toContain("composer");
    // Second load is a fixed point (no re-materialization churn).
    saveProduction(loaded);
    const again = loadProduction("pguarantee")!;
    expect(JSON.stringify(again.scenes)).toBe(JSON.stringify(loaded.scenes));
  });

  it("an unknown future node survives normalization with its serialized data", () => {
    const futureNode = {
      id: "futurewidget", kind: "futurewidget", pos: { x: 1, y: 2 }, data: { custom: "keep-me" },
    };
    const futureEdge = {
      id: "e-future", from: { node: "composer", port: "out" }, to: { node: "futurewidget", port: "in-future" },
    };
    const doc = {
      meta: { id: "pfuture", name: "Future", folder: "C:/workspace/f", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
      currentStep: 3,
      visualStyle: "",
      styles: [],
      scenes: [{ id: "sc1", ordinal: 1, shots: [shot({
        prompt: "A hero walks",
        // A stored graph from a future build: a kind today's registry doesn't
        // know, plus an edge into it.
        graph: normalizeGraph({
          version: 1,
          nodes: [
            { id: "composer", kind: "composer", pos: { x: 0, y: 0 } },
            { ...futureNode },
          ],
          edges: [futureEdge],
        } as unknown as Parameters<typeof normalizeGraph>[0]).graph,
      })] }],
      characters: [],
      products: [],
      references: [],
      openArt: { model: "auto", resolution: "1k" },
      status: {},
      assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
      schemaVersion: 1,
    } as unknown as Production;
    saveProduction(doc);
    const loaded = loadProduction("pfuture")!;
    const g = loaded.scenes[0].shots[0].graph!;
    // The unknown node AND its data survive the migration (the materializer
    // never emits it, so it must be carried, not rebuilt).
    const carried = g.nodes.find((n) => n.id === "futurewidget");
    expect(carried).toMatchObject({ kind: "futurewidget", pos: { x: 1, y: 2 }, data: { custom: "keep-me" } });
    // Its wiring survives too (kept unvalidated — today's ports can't judge
    // a future kind, but dropping it would lose serialized data).
    expect(g.edges.some((e) => e.id === "e-future")).toBe(true);
  });
});
