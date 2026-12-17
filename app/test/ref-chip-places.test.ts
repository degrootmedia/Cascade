/**
 * Bug #45 — a prompt's reference chips keep their places.
 *
 * A chip's place belongs to the chip: its socket number on the prompt node
 * (`in-ref-N`) and its spot in the prose. Removing a chip leaves its place
 * empty; the chips after it never move up into it, never inherit its socket
 * number, and never take over the words written around it. A new reference
 * goes after the last place unless the person drops it onto an empty (or
 * occupied) place. At submission the chips are numbered by the order they
 * are uploaded in, so the prompt and the upload always agree.
 */
import { describe, it, expect, vi, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  applyConnection,
  connectionToEdge,
  planPromptWireChange,
  promptRefSlots,
  promptWiresAfterConnect,
  reconcilePromptRefEdges,
  removeGraphEdge,
  removeGraphNode,
  wireComposerRefs,
  withPromptRefWires,
  type FlowConnection,
} from "../src/shared/graph/connect.js";
import { materializeGraph, storedOrMaterializedGraph } from "../src/shared/graph/materialize.js";
import { normalizeGraph } from "../src/shared/graph/normalize.js";
import { syncRefTags } from "../src/shared/prompt-grammar.js";
import { citePrompt, resolvePromptRefs } from "../src/main/providers/refs.js";
import type { Graph, Production, ProductionShot } from "../src/shared/ipc.js";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-ref-chip-places-${process.pid}-${Date.now()}` };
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
  { id: "r1", name: "Alpha", artwork: "a.png" },
  { id: "r2", name: "Bravo", artwork: "b.png" },
  { id: "r3", name: "Charlie", artwork: "c.png" },
  { id: "r4", name: "Delta", artwork: "d.png" },
];
const KNOWN = REFS.map((r) => r.name);

/** Three chips, each with its own words. */
const TEXT = "@[Alpha] is the hero.\n@[Bravo] is the villain.\n@[Charlie] is the backdrop.";

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "s1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

/** The composer wired to Alpha, Bravo and Charlie on places 1, 2 and 3 (Delta on canvas, unwired). */
function three(): Graph {
  const g = materializeGraph(shot({ prompt: TEXT }), REFS);
  const withDelta = { ...g, nodes: [...g.nodes, { id: "ref:r4", kind: "ref" as const, pos: { x: 0, y: 0 } }] };
  expect(placesOf(withDelta)).toEqual({ "in-ref-0": "ref:r1", "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  return withDelta;
}

/** Socket → source for one prompt node's reference wires. */
function placesOf(g: Graph, target = "composer"): Record<string, string> {
  return Object.fromEntries(
    g.edges
      .filter((e) => e.to.node === target && /^in-ref-\d+$/.test(e.to.port))
      .map((e) => [e.to.port, e.from.node])
  );
}

const conn = (source: string, target: string, targetHandle: string): FlowConnection => ({ source, target, targetHandle });

function connect(g: Graph, c: FlowConnection): Graph {
  const op = connectionToEdge(c, g);
  expect(op).not.toBeNull();
  const next = applyConnection(g, op!);
  expect(normalizeGraph(next).issues).toEqual([]);
  return next;
}

describe("Bug #45: the prompt text — each chip keeps its own words", () => {
  it("removing the first chip leaves the others beside their own words", () => {
    expect(syncRefTags(TEXT, ["Bravo", "Charlie"], KNOWN)).toBe(
      "is the hero.\n@[Bravo] is the villain.\n@[Charlie] is the backdrop."
    );
  });

  it("removing a middle chip leaves the chips before and after it in place", () => {
    expect(syncRefTags(TEXT, ["Alpha", "Charlie"], KNOWN)).toBe(
      "@[Alpha] is the hero.\n is the villain.\n@[Charlie] is the backdrop."
    );
  });

  it("the wire order never rewrites which chip stands where in the prose", () => {
    expect(syncRefTags(TEXT, ["Charlie", "Alpha", "Bravo"], KNOWN)).toBe(TEXT);
  });

  it("a replacement dropped onto an occupied place takes that chip's spot, and only that one", () => {
    expect(syncRefTags(TEXT, ["Alpha", "Delta", "Charlie"], KNOWN, new Map([["Bravo", "Delta"]]))).toBe(
      "@[Alpha] is the hero.\n@[Delta] is the villain.\n@[Charlie] is the backdrop."
    );
  });
});

describe("Bug #45: the prompt node's sockets — each chip keeps its place number", () => {
  it("disconnecting the first wire leaves place 1 empty; the others stay on places 2 and 3", () => {
    const g = removeGraphEdge(three(), "e-ref:r1-composer-0");
    expect(placesOf(g)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    expect(promptRefSlots(g, "composer")).toEqual([null, "ref:r2", "ref:r3"]);
  });

  it("disconnecting a middle wire leaves the wires before and after it where they were", () => {
    const g = removeGraphEdge(three(), "e-ref:r2-composer-1");
    expect(placesOf(g)).toEqual({ "in-ref-0": "ref:r1", "in-ref-2": "ref:r3" });
  });

  it("deleting a reference node empties its place without moving the others", () => {
    const g = removeGraphNode(three(), "ref:r1");
    expect(placesOf(g)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });

  it("deleting the first chip from the text empties its place (text → wires)", () => {
    const g = reconcilePromptRefEdges(three(), "composer", ["r2", "r3"]);
    expect(placesOf(g)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });

  it("dragging chips around the text never renumbers the places", () => {
    const g = three();
    expect(reconcilePromptRefEdges(g, "composer", ["r3", "r1", "r2"])).toBe(g);
  });

  it("the empty place and the remaining places survive saving and reopening", () => {
    const removed = removeGraphEdge(three(), "e-ref:r1-composer-0");
    const reopened = storedOrMaterializedGraph(shot({ prompt: "@[Bravo] is the villain. @[Charlie] is the backdrop.", graph: JSON.parse(JSON.stringify(removed)) }), REFS);
    expect(placesOf(reopened)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    // The open-time heal (wires from the stored text) settles to the same places.
    expect(placesOf(reconcilePromptRefEdges(reopened, "composer", ["r2", "r3"]))).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });

  it("a reference added after the removal goes after the last place; no chip moves", () => {
    const g = connect(removeGraphEdge(three(), "e-ref:r1-composer-0"), conn("ref:r4", "composer", "in-ref-open"));
    expect(placesOf(g)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3", "in-ref-3": "ref:r4" });
  });

  it("the empty place fills only when a wire is dropped onto it", () => {
    const g = connect(removeGraphEdge(three(), "e-ref:r1-composer-0"), conn("ref:r4", "composer", "in-ref-0"));
    expect(placesOf(g)).toEqual({ "in-ref-0": "ref:r4", "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });

  it("moving a wired reference onto another place leaves its old place empty", () => {
    expect(promptWiresAfterConnect(["ref:r1", "ref:r2", "ref:r3"], "ref:r1", 2)).toEqual([null, "ref:r2", "ref:r1"]);
  });

  it("the wire list keeps gaps as places (a sparse list, not a compacted one)", () => {
    const g = withPromptRefWires(three(), "composer", [null, "ref:r2", "ref:r3"]);
    expect(placesOf(g)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });
});

describe("Bug #45: the node view's one wire-change path (planPromptWireChange)", () => {
  it("disconnecting the first wire: places, chips, words and media all stay with their chip", () => {
    const g = three();
    const plan = planPromptWireChange(g, "composer", promptRefSlots(g, "composer").map((s) => (s === "ref:r1" ? null : s)), REFS);
    expect(plan.slots).toEqual([null, "ref:r2", "ref:r3"]);
    expect(placesOf(plan.graph)).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
    expect(plan.syncText(TEXT)).toBe("is the hero.\n@[Bravo] is the villain.\n@[Charlie] is the backdrop.");
  });

  it("dropping a new reference onto an occupied place swaps that one chip in place", () => {
    const g = three();
    const plan = planPromptWireChange(g, "composer", promptWiresAfterConnect(promptRefSlots(g, "composer"), "ref:r4", 1), REFS);
    expect(plan.slots).toEqual(["ref:r1", "ref:r4", "ref:r3"]);
    expect(plan.syncText(TEXT)).toBe("@[Alpha] is the hero.\n@[Delta] is the villain.\n@[Charlie] is the backdrop.");
  });
});

describe("Bug #45: submission after removing the first chip", () => {
  function production(): Production {
    const folder = path.join(dataDir, "prod");
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    for (const [file, bytes] of [["a.png", "AAAA"], ["b.png", "BBBB"], ["c.png", "CCCC"]] as const) {
      fs.writeFileSync(path.join(folder, "references", file), Buffer.from(bytes));
    }
    return {
      meta: { id: "prod-1", name: "Test", folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
      currentStep: 3, visualStyle: "", styles: [], scenes: [], characters: [], products: [],
      openArt: { model: "auto", resolution: "1k" }, status: {},
      assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
      references: [
        { id: "r1", name: "Alpha", imagePath: "references/a.png" },
        { id: "r2", name: "Bravo", imagePath: "references/b.png" },
        { id: "r3", name: "Charlie", imagePath: "references/c.png" },
      ],
    } as Production;
  }

  it("each remaining chip is cited as the image it is uploaded as, beside its own words", () => {
    const g = three();
    const plan = planPromptWireChange(g, "composer", promptRefSlots(g, "composer").map((s) => (s === "ref:r1" ? null : s)), REFS);
    const prompt = plan.syncText(TEXT);
    // A video submit: the source frame uploads first, then the chips in text order.
    const refs: { name: string; dataUrl: string }[] = [{ name: "Shot 1 frame", dataUrl: "data:image/png;base64,RlJBTUU=" }];
    const { resolved, extras } = resolvePromptRefs(production(), prompt, refs.length, true);
    refs.push(...extras);
    const submitted = refs.map((r) => r.dataUrl);
    const cited = citePrompt(resolved, refs, submitted);
    expect(cited).toBe("is the hero.\nBravo (reference image 2) is the villain.\nCharlie (reference image 3) is the backdrop.");
    // Upload order agrees with the numbers in the prompt.
    expect(refs.map((r) => r.name)).toEqual(["Shot 1 frame", "Bravo", "Charlie"]);
    expect(Buffer.from(refs[1].dataUrl.split(",")[1], "base64").toString()).toBe("BBBB");
    expect(Buffer.from(refs[2].dataUrl.split(",")[1], "base64").toString()).toBe("CCCC");
  });

  it("with ten or more uploads, each chip is still cited by its own number (@image1 is not the start of @image11)", () => {
    // A removal leaves high places in use, and every wired generator adds an
    // upload: ten-plus is reachable. The tokens are `@image1` … `@image11`.
    const refs = Array.from({ length: 11 }, (_, i) => ({ name: `R${i + 1}`, dataUrl: `data:image/png;base64,${i}` }));
    const cited = citePrompt("@image1 opens. @image10 waits. @image11 leaves.", refs, refs.map((r) => r.dataUrl));
    expect(cited).toBe("R1 (reference image 1) opens. R10 (reference image 10) waits. R11 (reference image 11) leaves.");
  });
});

describe("Bug #45: Magic Prompt's composer wires keep their places too, and its rewrites fill empty places", () => {
  it("a Magic rewrite keeps a still-cited chip's place and puts new chips into the empty places first", () => {
    const g = three();
    // Magic dropped Alpha (place 1) and Charlie (place 3), kept Bravo, cited Delta.
    const once = wireComposerRefs(g, ["r2", "r4"]);
    expect(placesOf(once)).toEqual({ "in-ref-0": "ref:r4", "in-ref-1": "ref:r2" });
    // Rewrite after rewrite, the places never pile up past what is cited.
    let cur = once;
    for (const ids of [["r1", "r3"], ["r2", "r4"], ["r3"], ["r1", "r2", "r4"]]) cur = wireComposerRefs(cur, ids);
    expect(Object.keys(placesOf(cur)).length).toBe(3);
    expect(promptRefSlots(cur, "composer").length).toBe(3);
  });

  it("removing a chip from a Magic prompt still leaves its place empty; no chip moves", () => {
    expect(placesOf(wireComposerRefs(three(), ["r2", "r3"]))).toEqual({ "in-ref-1": "ref:r2", "in-ref-2": "ref:r3" });
  });
});
