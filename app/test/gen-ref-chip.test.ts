/**
 * Bug #46 — an image plugged into a prompt straight from an image generator
 * gets a reference chip.
 *
 * A generator's output wired directly into a video or edit-video prompt
 * (no saved reference) is cited by a chip named for its node
 * (`@[Image node frame]`, `@[Edit node #2 frame]`, `@[Video node #2 clip]`).
 * The chip has its own place like any reference chip, follows the wire
 * (connect adds it, disconnect removes only it, reconnect never duplicates
 * it), stands for the node's selected take at submit time, and is cited as
 * the reference image it is uploaded as.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  citedGenSources,
  planPromptWireChange,
  promptRefSlots,
  promptWiresAfterConnect,
  reconcilePromptRefEdges,
  withPromptRefWires,
} from "../src/shared/graph/connect.js";
import { materializeGraph } from "../src/shared/graph/materialize.js";
import { renderShotPrompt } from "../src/shared/graph/render.js";
import { genRefLabel, genRefTakePath, isGenRefChipName, videoPromptNodeId, wiredGenChipNames, type Graph, type Production, type ProductionShot } from "../src/shared/ipc.js";
import { citePrompt, citeWiredGenRefs, resolvePromptRefs } from "../src/main/providers/refs.js";
import { planVideoInputs } from "../src/shared/video-inputs.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-gen-ref-chip-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }),
    createFromPath: () => ({ isEmpty: () => true }),
  },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
}));

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const REFS = [
  { id: "ra", name: "Alpha", artwork: "a.png" },
  { id: "rb", name: "Bravo", artwork: "b.png" },
];
const VP = videoPromptNodeId("vid0");
const TEXT = "@[Alpha] walks in.\n@[Bravo] waits.";

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "s1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

/** A video prompt wired to Alpha and Bravo, with the image node on the canvas. */
function videoGraph(): Graph {
  const g = materializeGraph(shot({ graphVideoNodes: [{ id: "vid0", prompt: TEXT }] }), REFS);
  return { ...g, nodes: g.nodes.some((n) => n.id === "imagegen") ? g.nodes : [...g.nodes, { id: "imagegen", kind: "imagegen", pos: { x: 0, y: 0 } }] };
}

describe("Bug #46: the chip's name", () => {
  it("names each generator node's chip as its node, numbered like its canvas title", () => {
    expect(genRefLabel("imagegen")).toBe("Image node frame");
    expect(genRefLabel("editgen:edit0")).toBe("Edit node #1 frame");
    expect(genRefLabel("editgen:edit1")).toBe("Edit node #2 frame");
    expect(isGenRefChipName("Image node frame")).toBe(true);
    expect(isGenRefChipName("edit node #2 frame")).toBe(true);
    expect(isGenRefChipName("Video node #2 clip")).toBe(true);
    expect(isGenRefChipName("Alpha")).toBe(false);
  });

  it("the two Genjutsu kinds never share a chip (each is named like its canvas title)", () => {
    // The canvas titles them "Genjutsu Motion Transfer #1" and "Genjutsu Object Swap #1".
    const motion = genRefLabel("editvideo:gm0"), swap = genRefLabel("editvideo:gs0");
    expect(motion).toBe("Genjutsu Motion Transfer node #1 clip");
    expect(swap).toBe("Genjutsu Object Swap node #1 clip");
    expect(isGenRefChipName(motion) && isGenRefChipName(swap)).toBe(true);
    // Both wired into one video prompt: two chips, and deleting one chip
    // from the text unwires only its own node.
    const base = materializeGraph(shot({ graphVideoNodes: [{ id: "vid0", prompt: "" }, { id: "gm0", mode: "genjutsu-motion", prompt: "" }, { id: "gs0", mode: "genjutsu-swap", prompt: "" }] }), REFS);
    const g = withPromptRefWires(base, VP, ["editvideo:gm0", "editvideo:gs0"]);
    expect(promptRefSlots(g, VP)).toEqual(["editvideo:gm0", "editvideo:gs0"]);
    expect(citedGenSources(g, VP, [swap])).toEqual(["editvideo:gs0"]);
    expect(promptRefSlots(reconcilePromptRefEdges(g, VP, [], { genSources: citedGenSources(g, VP, [swap]) }), VP)).toEqual([null, "editvideo:gs0"]);
  });
});

describe("Bug #46: wiring the image generator straight into a video prompt", () => {
  it("connecting adds the chip at once, after the last place; no other chip moves", () => {
    const g = videoGraph();
    const plan = planPromptWireChange(g, VP, promptWiresAfterConnect(promptRefSlots(g, VP), "imagegen", null), REFS);
    expect(plan.slots).toEqual(["ref:ra", "ref:rb", "imagegen"]);
    expect(plan.genSources).toEqual(["imagegen"]);
    expect(plan.syncText(TEXT)).toBe("@[Alpha] walks in.\n@[Bravo] waits.\n\n@[Image node frame]");
  });

  it("reconnecting never duplicates the chip", () => {
    const g0 = videoGraph();
    const first = planPromptWireChange(g0, VP, promptWiresAfterConnect(promptRefSlots(g0, VP), "imagegen", null), REFS);
    const text = first.syncText(TEXT);
    const again = planPromptWireChange(first.graph, VP, promptWiresAfterConnect(promptRefSlots(first.graph, VP), "imagegen", null), REFS);
    expect(again.graph).toBe(first.graph);
    expect(again.syncText(text)).toBe(text);
  });

  it("disconnecting removes only its chip; the chips before it keep their places and words", () => {
    const g0 = videoGraph();
    // The image placed first, in front of Alpha and Bravo (dropped on place 1 after it was emptied).
    const g1 = withPromptRefWires(g0, VP, ["imagegen", "ref:ra", "ref:rb"]);
    const text = "@[Image node frame] is the backdrop.\n@[Alpha] walks in.\n@[Bravo] waits.";
    const plan = planPromptWireChange(g1, VP, promptRefSlots(g1, VP).map((s) => (s === "imagegen" ? null : s)), REFS);
    expect(plan.slots).toEqual([null, "ref:ra", "ref:rb"]);
    expect(plan.genSources).toEqual([]);
    expect(plan.syncText(text)).toBe("is the backdrop.\n@[Alpha] walks in.\n@[Bravo] waits.");
  });

  it("deleting the chip from the text unwires the generator (and only it)", () => {
    const g1 = withPromptRefWires(videoGraph(), VP, ["ref:ra", "ref:rb", "imagegen"]);
    const kept = reconcilePromptRefEdges(g1, VP, ["ra", "rb"], { genSources: citedGenSources(g1, VP, ["Alpha", "Bravo", "Image node frame"]) });
    expect(kept).toBe(g1);
    const gone = reconcilePromptRefEdges(g1, VP, ["ra", "rb"], { genSources: citedGenSources(g1, VP, ["Alpha", "Bravo"]) });
    expect(promptRefSlots(gone, VP)).toEqual(["ref:ra", "ref:rb"]);
  });

  it("reopening never drops a generator wire whose chip predates this fix", () => {
    const g1 = withPromptRefWires(videoGraph(), VP, ["ref:ra", "ref:rb", "imagegen"]);
    expect(reconcilePromptRefEdges(g1, VP, ["ra", "rb"])).toBe(g1);
  });
});

describe("Bug #46: the prompt the video node shows", () => {
  const prod = { characters: [], products: [], references: REFS.map((r) => ({ id: r.id, name: r.name })), styles: [] } as unknown as Production;

  it("shows the chip of a generator wired in before this fix, at the end", () => {
    const g = withPromptRefWires(videoGraph(), VP, ["ref:ra", "ref:rb", "imagegen"]);
    const shown = renderShotPrompt(prod, shot({ graph: g, graphVideoNodes: [{ id: "vid0", prompt: TEXT }] }), { videoprompt: "vid0" });
    expect(shown).toBe("@[Alpha] walks in.\n@[Bravo] waits.\n\n@[Image node frame]");
  });

  it("drops the chip of a generator that is no longer wired (its node was deleted)", () => {
    const g = videoGraph();
    const shown = renderShotPrompt(prod, shot({ graph: g, graphVideoNodes: [{ id: "vid0", prompt: `${TEXT}\n\n@[Image node frame]` }] }), { videoprompt: "vid0" });
    expect(shown).toBe(TEXT);
  });
});

describe("Bug #46: submission", () => {
  function production(): Production {
    const folder = path.join(dataDir, "prod");
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    fs.writeFileSync(path.join(folder, "references", "a.png"), Buffer.from("AAAA"));
    fs.writeFileSync(path.join(folder, "references", "b.png"), Buffer.from("BBBB"));
    return {
      meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      currentStep: 3, visualStyle: "", styles: [], scenes: [], characters: [], products: [],
      openArt: { model: "auto", resolution: "1k" }, status: {},
      assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
      references: [
        { id: "ra", name: "Alpha", imagePath: "references/a.png" },
        { id: "rb", name: "Bravo", imagePath: "references/b.png" },
      ],
    } as Production;
  }

  it("the chip is cited as the image the take is uploaded as, wherever it stands in the text", () => {
    const prompt = "@[Image node frame] is the backdrop.\n@[Alpha] walks in.\n@[Bravo] waits.";
    // A video node submit: the source frame first, then the node's wired
    // generations (their takes), then the chips' references in text order.
    const refs: { name: string; dataUrl: string }[] = [
      { name: "Shot 1 frame", dataUrl: "data:image/png;base64,RlJBTUU=" },
      { name: "Image node frame", dataUrl: "data:image/png;base64,VEFLRQ==" },
    ];
    const { resolved, extras } = resolvePromptRefs(production(), prompt, refs.length, true, refs);
    refs.push(...extras);
    const cited = citePrompt(resolved, refs, refs.map((r) => r.dataUrl));
    expect(cited).toBe("Image node frame (reference image 2) is the backdrop.\nAlpha (reference image 3) walks in.\nBravo (reference image 4) waits.");
    expect(refs.map((r) => r.name)).toEqual(["Shot 1 frame", "Image node frame", "Alpha", "Bravo"]);
    expect(Buffer.from(refs[1].dataUrl.split(",")[1], "base64").toString()).toBe("TAKE");
  });

  it("main cites every sent take once, names an unsent one plainly, and drops a chip with no wire", () => {
    // Wired and sent, but its chip was never written (wired before this fix): cited at the end.
    expect(citeWiredGenRefs("Alpha walks.", ["Image node frame"], [])).toBe("Alpha walks.\n\n@[Image node frame]");
    // Already cited: unchanged.
    expect(citeWiredGenRefs("@[Image node frame] behind.", ["Image node frame"], [])).toBe("@[Image node frame] behind.");
    // Wired, but the node has no take to send: its chip becomes plain words.
    expect(citeWiredGenRefs("@[Image node frame] behind.", [], ["Image node frame"])).toBe("Image node frame behind.");
    // Not wired at all (the node was deleted): the chip goes.
    expect(citeWiredGenRefs("@[Edit node #2 frame] behind @[Alpha].", [], [])).toBe("behind @[Alpha].");
  });

  it("the chip stands for the generator's selected take, so a new selection is what is sent", () => {
    const gens = [{ path: "boards/0001/a.jpg" }, { path: "boards/0001/b.jpg" }] as never;
    expect(genRefTakePath({ graphImageGens: gens, graphImageGenIndex: 0 }, "imagegen")).toBe("boards/0001/a.jpg");
    expect(genRefTakePath({ graphImageGens: gens, graphImageGenIndex: 1 }, "imagegen")).toBe("boards/0001/b.jpg");
  });
});

// The storyboard's Generate video dialog edits the same video prompt (vid0's),
// so it shows the same generator chip and must send what the node view sends
// for it — never the bare `@[Image node frame]` tag, never a refusal for a
// shot whose only reference is that chip. (main's entry cannot be imported
// in a test: its handler is pinned by source, as test/video-references-only
// does.)
describe("Bug #46: the storyboard's Generate video dialog sends a wired generator as the node view does", () => {
  const source = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), "utf8").replace(/\r\n/g, "\n");
  const inOrder = (code: string, needles: string[]): void => {
    let at = -1;
    for (const needle of needles) {
      const next = code.indexOf(needle, at + 1);
      expect(next, needle).toBeGreaterThan(at);
      at = next;
    }
  };

  it("a chip naming a generator wired into the prompt counts as a reference, so a shot with no frame is not refused", () => {
    const names = wiredGenChipNames(["imagegen", "ra", "videogen:vid1"]);
    expect(names).toEqual(["Image node frame", "Video node #2 clip"]);
    const isReference = (n: string) => names.some((m) => m.toLowerCase() === n.trim().toLowerCase());
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: "slow push in on @[Image node frame]", isReference }).mode).toBe("references");
    // A chip whose generator is not wired is no reference.
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: "slow push in on @[Edit node #1 frame]", isReference }).mode).toBe("refused");
    // The dialog asks with the shot's own wired generators.
    const dialog = source("../src/renderer/src/components/production/boards.tsx");
    expect(dialog).toMatch(/wiredGenChipNames\(shot\.graphVideoNodes\?\.find\(\(n\) => n\.id === "vid0"\)\?\.refIds\)/);
    expect(dialog).toMatch(/isReference: \(name\) => !!resolveRefByTagName\(references, name\) \|\| wiredGens\.has\(name\.trim\(\)\.toLowerCase\(\)\)/);
  });

  it("main's storyboard handler uploads each wired generator's take and cites it by its chip, before deciding what the clip is made from", () => {
    const main = source("../src/main/index.ts");
    const start = main.indexOf('handle("production:generateVideo"');
    expect(start).toBeGreaterThanOrEqual(0);
    const code = main.slice(start, main.indexOf('\n  handle("', start + 10));
    inOrder(code, [
      "clean.prompt = withNoMusicInstruction(clean.prompt);",
      'const classicNode = (shot.graphVideoNodes ?? []).find((n) => n.id === "vid0");',
      "const classicGenIds = (classicNode?.refIds ?? []).filter(isVideoGenRef);",
      "const classicGens = resolveGenRefIds(p, shot, classicGenIds, classicClipFiles);",
      "clean.prompt = citeWiredGenRefs(clean.prompt, classicGens.refs.map((r) => r.name), classicGens.unsent);",
      'const classicPlan = planVideoInputs({ surface: "classic", hasSource: !!frameRel, prompt: clean.prompt, wiredReferences: classicGens.refs.length, unsentReferences: classicGens.unsent });',
      "classicProvider.generateVideoClip(p, shot, { ...clean, onPending }, emit, undefined, classicGens.refs)",
    ]);
  });
});
