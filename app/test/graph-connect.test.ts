/**
 * connectionToEdge + graph mutation tests (master plan step 03 T6): every
 * effective onConnect branch maps to the same edge the canvas derives, with
 * the same singleton replacements. No branch is deleted from the modal until
 * its test here proves the edge.
 */
import { describe, it, expect } from "vitest";
import {
  addGraphNode,
  applyCameraGridRefs,
  applyConnection,
  applySequenceFrames,
  applyTweenKeys,
  canonicalNodeId,
  connectionToEdge,
  connectTweenKey,
  ensurePromptPipe,
  genOutputRefRoute,
  graphEdgesForDetach,
  nodeKindForId,
  reconcilePromptRefEdges,
  removeGraphEdge,
  removeGraphNode,
  tweenKeyForSource,
  tweenKeyToNode,
  tweenKeysAfterConnect,
  wireComposerRefs,
  type FlowConnection,
} from "../src/shared/graph/connect.js";
import { materializeGraph, storedOrMaterializedGraph } from "../src/shared/graph/materialize.js";
import { normalizeGraph } from "../src/shared/graph/normalize.js";
import { TWEEN_KEY_IMGGEN } from "../src/shared/ipc.js";
import type { Graph, ProductionShot } from "../src/shared/ipc.js";

const REFS = [
  { id: "r1", name: "Gondola", artwork: "g.png" },
  { id: "r2", name: "Marco", media: "video" as const, artwork: "m.png" },
];

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "s1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

/** Rich canvas: video pair, one edit node, one keyframe, imagegen output, tagged r1. */
function baseGraph(): Graph {
  const g = materializeGraph(
    shot({
      prompt: "Base @[Gondola]",
      graphVideoPrompt: "Drift",
      graphImageToVideo: true,
      graphEditNodes: [{ id: "edit0", prompt: "Fix", source: { kind: "imagegen" } }],
      graphTweenRefIds: [TWEEN_KEY_IMGGEN],
      graphOutputSource: "imagegen",
    }),
    REFS
  );
  expect(normalizeGraph(g).issues).toEqual([]);
  return g;
}

/** Base canvas plus the edit-video pair and a placed r2 (shelf drag). */
function videoEditGraph(): Graph {
  let g = materializeGraph(
    shot({
      prompt: "Base @[Gondola]",
      graphVideoNodes: [
        { id: "vid0", prompt: "Drift", source: { kind: "imagegen" } },
        { id: "ev0", mode: "edit", prompt: "Cut" },
      ],
      graphOutputSource: "imagegen",
    }),
    REFS
  );
  g = addGraphNode(g, { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Marco" } });
  expect(normalizeGraph(g).issues).toEqual([]);
  return g;
}

const conn = (source: string, target: string, targetHandle?: string): FlowConnection => ({ source, target, targetHandle });
const keysOf = (g: Graph): string[] => g.edges.map((e) => e.id);

function connect(g: Graph, c: FlowConnection): Graph {
  const op = connectionToEdge(c, g);
  expect(op, `${c.source}→${c.target}:${c.targetHandle}`).not.toBeNull();
  const next = applyConnection(g, op!);
  expect(normalizeGraph(next).issues).toEqual([]);
  return next;
}

describe("nodeKindForId / canonicalNodeId", () => {
  it("resolves structural, prefixed, and legacy bare ids", () => {
    expect(nodeKindForId("composer")).toBe("composer");
    expect(nodeKindForId("editgen:edit3")).toBe("editgen");
    expect(nodeKindForId("editprompt:edit0")).toBe("editprompt");
    expect(nodeKindForId("ref:r1")).toBe("ref");
    expect(nodeKindForId("editgen")).toBe("editgen");
    expect(nodeKindForId("nope")).toBeNull();
    expect(canonicalNodeId("editgen")).toBe("editgen:edit0");
    expect(canonicalNodeId("editprompt")).toBe("editprompt:edit0");
    expect(canonicalNodeId("ref:r1")).toBe("ref:r1");
  });
});

describe("tween key helpers mirror wireTweenKeyframe", () => {
  it("maps sources to key ids", () => {
    expect(tweenKeyForSource("imagegen")).toBe(TWEEN_KEY_IMGGEN);
    expect(tweenKeyForSource("editgen:edit2")).toBe("editgen:edit2");
    expect(tweenKeyForSource("editgen")).toBe("editgen:edit0");
    expect(tweenKeyForSource("ref:r1")).toBe("r1");
    expect(tweenKeyForSource("composer")).toBeNull();
  });

  it("move-or-inserts with slot clamp and a 5-key cap", () => {
    expect(tweenKeysAfterConnect(["a", "b"], "c", 1)).toEqual(["a", "c", "b"]);
    expect(tweenKeysAfterConnect(["a", "b"], "a", 1)).toEqual(["b", "a"]);
    expect(tweenKeysAfterConnect(["a"], "b", 9)).toEqual(["a", "b"]);
    expect(tweenKeysAfterConnect(["1", "2", "3", "4", "5"], "6", 4)).toHaveLength(5);
  });
});

describe("connectionToEdge: edit-video source", () => {
  it("videogen→editvideo:in-video yields e-vid-ev, replacing a ref source", () => {
    let g = connect(videoEditGraph(), conn("ref:r2", "editvideo", "in-video"));
    expect(keysOf(g)).toContain("e-ref-ev");
    g = connect(g, conn("videogen", "editvideo", "in-video"));
    expect(keysOf(g)).toContain("e-vid-ev");
    expect(keysOf(g)).not.toContain("e-ref-ev");
  });
});

describe("connectionToEdge: imagegen fan-out", () => {
  it("imagegen→videogen replaces an edit source (singleton sink)", () => {
    let g = connect(baseGraph(), conn("editgen:edit0", "videogen", "in-image"));
    expect(keysOf(g)).toContain("e-edit-vid");
    expect(keysOf(g)).not.toContain("e-img-vid");
    g = connect(g, conn("imagegen", "videogen", "in-image"));
    expect(keysOf(g)).toContain("e-img-vid");
    expect(keysOf(g)).not.toContain("e-edit-vid");
  });

  it("imagegen→output replaces the output feed", () => {
    const g = connect(baseGraph(), conn("videogen", "output", "in-out"));
    expect(keysOf(g)).toContain("e-vid-out");
    expect(keysOf(g)).not.toContain("e-img-out");
  });

  it("imagegen→edit source replaces that node's pipe", () => {
    const g = connect(baseGraph(), conn("imagegen", "editgen:edit0", "in-image"));
    expect(keysOf(g)).toContain("e-img-edit:edit0");
  });

  it("keyframe sockets route through connectTweenKey, not connectionToEdge", () => {
    const g = baseGraph();
    expect(connectionToEdge(conn("imagegen", "tween", "in-tween-1"), g)).toBeNull();
    expect(connectionToEdge(conn("ref:r1", "tween", "in-tween-0"), g)).toBeNull();
    expect(connectionToEdge(conn("editgen:edit0", "tween", "in-tween-0"), g)).toBeNull();
  });
});

describe("connectionToEdge: clips to output", () => {
  it("videogen→output and tween→output yield their feed edges", () => {
    expect(keysOf(connect(baseGraph(), conn("videogen", "output", "in-out")))).toContain("e-vid-out");
    expect(keysOf(connect(baseGraph(), conn("tween", "output", "in-out")))).toContain("e-tween-out");
  });
});

describe("connectionToEdge: edit outputs", () => {
  it("editgen→videogen / output", () => {
    expect(keysOf(connect(baseGraph(), conn("editgen:edit0", "videogen", "in-image")))).toContain("e-edit-vid");
    expect(keysOf(connect(baseGraph(), conn("editgen:edit0", "output", "in-out")))).toContain("e-edit-out");
  });
});

describe("connectTweenKey: keyframe sockets are positional", () => {
  const resolve = (g: Graph) => (key: string) =>
    tweenKeyToNode(key, new Set(["edit0"]), new Set(g.nodes.map((n) => n.id).filter((id) => id.startsWith("ref:"))));

  it("imagegen→slot appends at the clamped position and rebuilds all keyframe edges", () => {
    const g = baseGraph(); // keys: [imagegen]
    const { graph: next, keys } = connectTweenKey(g, "r1", 1, [TWEEN_KEY_IMGGEN], resolve(g));
    expect(keys).toEqual([TWEEN_KEY_IMGGEN, "r1"]);
    const e1 = next.edges.find((x) => x.id === "e-tween-1")!;
    expect(e1.from).toEqual({ node: "ref:r1", port: "out" });
    expect(e1.to).toEqual({ node: "tween", port: "in-tween-1" });
    expect(normalizeGraph(next).issues).toEqual([]);
  });

  it("re-plugging an existing key moves it (editgen sentinel)", () => {
    const g = baseGraph();
    const r1 = connectTweenKey(g, "r1", 1, [TWEEN_KEY_IMGGEN], resolve(g));
    const moved = connectTweenKey(r1.graph, "editgen:edit0", 0, r1.keys, resolve(g));
    expect(moved.keys).toEqual(["editgen:edit0", TWEEN_KEY_IMGGEN, "r1"]);
    expect(moved.graph.edges.find((x) => x.id === "e-tween-0")?.from.node).toBe("editgen:edit0");
    expect(normalizeGraph(moved.graph).issues).toEqual([]);
  });
});

describe("connectionToEdge: references", () => {
  it("ref→output / videogen / edit source", () => {
    expect(keysOf(connect(baseGraph(), conn("ref:r1", "output", "in-out")))).toContain("e-ref-out");
    expect(keysOf(connect(baseGraph(), conn("ref:r1", "videogen", "in-image")))).toContain("e-ref-vid");
    expect(keysOf(connect(baseGraph(), conn("ref:r1", "editgen:edit0", "in-image")))).toContain("e-ref-edit:edit0");
  });

  it("ref→open prompt socket appends; occupied slot replaces", () => {
    const placed = addGraphNode(baseGraph(), { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Marco" } });
    const g = connect(placed, conn("ref:r2", "composer", "in-ref-open"));
    expect(keysOf(g)).toContain("e-ref:r2-composer-1");
    const g2 = connect(g, conn("ref:r2", "composer", "in-ref-0"));
    expect(keysOf(g2)).toContain("e-ref:r2-composer-0");
    expect(keysOf(g2)).not.toContain("e-ref:r1-composer-0");
  });

  it("video ref→output materializes a missing ref node so the wire survives normalization", () => {
    // r2 (Marco, video) is on the canvas as a derived tile (tagged/placed)
    // but has no stored graph node in the base graph. Connecting it must
    // add the node — otherwise normalize/sync drop e-ref-out as dangling
    // and the line disappears even though the pipe took effect.
    const g0 = baseGraph();
    expect(g0.nodes.some((n) => n.id === "ref:r2")).toBe(false);
    const g = connect(g0, conn("ref:r2", "output", "in-out"));
    expect(g.nodes).toContainEqual(expect.objectContaining({ id: "ref:r2", kind: "ref" }));
    expect(keysOf(g)).toContain("e-ref-out");
  });

  it("ref→tween slot routes through connectTweenKey", () => {
    const g = baseGraph();
    expect(connectionToEdge(conn("ref:r1", "tween", "in-tween-0"), g)).toBeNull();
  });

  it("ref→sequence prompt open socket ignores member-frame edges", () => {
    let g = materializeGraph(
      shot({
        graphVideoNodes: [{ id: "vid0", prompt: "" }],
        graphSequence: { segments: [{ shotId: "s1", durationSec: 2, prompt: "" }, { shotId: "s2", durationSec: 2, prompt: "" }] },
      }),
      REFS
    );
    g = applySequenceFrames(g, [{ shotId: "s1" }, { shotId: "s2" }]);
    g = addGraphNode(g, { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Gondola" } });
    const op = connectionToEdge(conn("ref:r1", "videoprompt", "in-ref-open"), g);
    expect(op?.edge.to.port).toBe("in-ref-0");
    const next = applyConnection(g, op!);
    expect(next.edges.find((e) => e.id === op!.edge.id)?.to.port).toBe("in-ref-0");
  });
});

describe("connectionToEdge: generation→video-prompt direct wires (no saved reference)", () => {
  it("imagegen→videoprompt open socket appends past tag edges", () => {
    const g = baseGraph();
    const op = connectionToEdge(conn("imagegen", "videoprompt", "in-ref-open"), g)!;
    // baseGraph's videoprompt has no tags, so the first socket is in-ref-0.
    expect(op.edge.to.port).toBe("in-ref-0");
    expect(op.edge.id).toBe("e-imagegen-videoprompt-0");
    const next = applyConnection(g, op);
    expect(normalizeGraph(next).issues).toEqual([]);
  });

  it("editgen→videoprompt open socket appends; occupied slot replaces", () => {
    let g = connect(baseGraph(), conn("imagegen", "videoprompt", "in-ref-open"));
    expect(keysOf(g)).toContain("e-imagegen-videoprompt-0");
    const g2 = connect(g, conn("editgen:edit0", "videoprompt", "in-ref-0"));
    expect(keysOf(g2)).toContain("e-editgen:edit0-videoprompt-0");
    expect(keysOf(g2)).not.toContain("e-imagegen-videoprompt-0");
  });

  it("imagegen/editgen→editvideoprompt wires directly like the video prompt", () => {
    const g = materializeGraph(
      shot({ graphVideoNodes: [{ id: "ev0", mode: "edit", prompt: "Grade it" }], graphEditNodes: [{ id: "edit0", prompt: "Fix" }] }),
      REFS
    );
    expect(normalizeGraph(g).issues).toEqual([]);
    const op = connectionToEdge(conn("imagegen", "editvideoprompt", "in-ref-open"), g)!;
    expect(op).not.toBeNull();
    expect(op.edge.id).toBe("e-imagegen-editvideoprompt-0");
    expect(op.edge.to.port).toBe("in-ref-0");
    const next = applyConnection(g, op);
    expect(normalizeGraph(next).issues).toEqual([]);
    const g2 = connect(next, conn("editgen:edit0", "editvideoprompt", "in-ref-0"));
    expect(keysOf(g2)).toContain("e-editgen:edit0-editvideoprompt-0");
    expect(keysOf(g2)).not.toContain("e-imagegen-editvideoprompt-0");
  });

  it("generation→composer/editprompt carries no direct wire (still saved as reference)", () => {
    const g = baseGraph();
    expect(connectionToEdge(conn("imagegen", "composer", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("editgen:edit0", "editprompt:edit0", "in-ref-open"), g)).toBeNull();
  });
});

describe("connectionToEdge: a video node's clip → another video prompt's reference socket", () => {
  /** Two Video nodes, two Edit Video nodes, one Edit Image node. */
  function clipGraph(): Graph {
    const g = materializeGraph(
      shot({
        graphVideoNodes: [
          { id: "vid0", prompt: "Drift" },
          { id: "vid1", prompt: "Follow" },
          { id: "ev0", mode: "edit", prompt: "Grade it" },
          { id: "ev1", mode: "edit", prompt: "Cut it" },
        ],
        graphEditNodes: [{ id: "edit0", prompt: "Fix" }],
      }),
      REFS
    );
    expect(normalizeGraph(g).issues).toEqual([]);
    return g;
  }

  it("Video node → another video prompt: the open socket appends, an occupied one is replaced", () => {
    const g1 = connect(clipGraph(), conn("videogen", "videoprompt:vid1", "in-ref-open"));
    expect(keysOf(g1)).toContain("e-videogen-videoprompt:vid1-0");
    const g2 = connect(g1, conn("imagegen", "videoprompt:vid1", "in-ref-open"));
    expect(keysOf(g2)).toContain("e-imagegen-videoprompt:vid1-1");
    const g3 = connect(g2, conn("editvideo", "videoprompt:vid1", "in-ref-0"));
    expect(keysOf(g3)).toContain("e-editvideo-videoprompt:vid1-0");
    expect(keysOf(g3)).not.toContain("e-videogen-videoprompt:vid1-0");
    expect(keysOf(g3)).toContain("e-imagegen-videoprompt:vid1-1");
  });

  it("Video and Edit Video nodes → an edit-video prompt", () => {
    const g1 = connect(clipGraph(), conn("videogen:vid1", "editvideoprompt", "in-ref-open"));
    expect(keysOf(g1)).toContain("e-videogen:vid1-editvideoprompt-0");
    const g2 = connect(g1, conn("editvideo:ev1", "editvideoprompt", "in-ref-open"));
    expect(keysOf(g2)).toContain("e-editvideo:ev1-editvideoprompt-1");
  });

  it("never into its own prompt, in either spelling of the first node", () => {
    const g = clipGraph();
    expect(connectionToEdge(conn("videogen", "videoprompt", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("videogen:vid0", "videoprompt", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("videogen:vid1", "videoprompt:vid1", "in-ref-0"), g)).toBeNull();
    expect(connectionToEdge(conn("editvideo", "editvideoprompt", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("editvideo:ev1", "editvideoprompt:ev1", "in-ref-open"), g)).toBeNull();
  });

  it("never into the Image prompt or an Edit Image prompt", () => {
    const g = clipGraph();
    expect(connectionToEdge(conn("videogen", "composer", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("videogen:vid1", "editprompt:edit0", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("editvideo", "composer", "in-ref-0"), g)).toBeNull();
    expect(connectionToEdge(conn("editvideo:ev1", "editprompt:edit0", "in-ref-open"), g)).toBeNull();
  });

  it("the clip's other wires are unchanged: the output, and an edit-video node's source", () => {
    const g = clipGraph();
    expect(connectionToEdge(conn("videogen:vid1", "output", "in-out"), g)?.edge.id).toBe("e-vid-out:vid1");
    expect(connectionToEdge(conn("videogen", "editvideo:ev1", "in-video"), g)?.edge.id).toBe("e-vid-ev:ev1");
  });
});

describe("genOutputRefRoute: a generation node's output on a prompt's reference socket", () => {
  const videoNodes = [
    { id: "vid0" },
    { id: "vid1" },
    { id: "ev0", mode: "edit" as const },
    { id: "gm0", mode: "genjutsu-motion" as const },
    { id: "gs0", mode: "genjutsu-swap" as const },
  ];
  const route = (source: string, target: string, over: { hasTake?: boolean; sequenceCanvas?: boolean } = {}) =>
    genOutputRefRoute({ source, target, hasTake: true, videoNodes, sequenceCanvas: false, ...over });

  it("a picture node goes onto every prompt: direct into video prompts, as a saved reference elsewhere", () => {
    expect(route("imagegen", "videoprompt")).toBe("direct");
    expect(route("editgen:edit1", "editvideoprompt:ev0")).toBe("direct");
    expect(route("imagegen", "composer")).toBe("reference");
    expect(route("editgen", "editprompt")).toBe("reference");
    expect(route("editgen:edit0", "editprompt:edit1")).toBe("reference");
  });

  it("a clip node goes onto another video or edit-video prompt, directly", () => {
    expect(route("videogen", "videoprompt:vid1")).toBe("direct");
    expect(route("videogen:vid1", "videoprompt")).toBe("direct");
    expect(route("videogen", "editvideoprompt")).toBe("direct");
    expect(route("editvideo", "videoprompt")).toBe("direct");
    // A Genjutsu node's clip is a clip like any other.
    expect(route("editvideo:gm0", "videoprompt:vid1")).toBe("direct");
  });

  it("the Image prompt and Edit Image prompts take no video at all", () => {
    expect(route("videogen", "composer")).toBeNull();
    expect(route("videogen:vid1", "editprompt")).toBeNull();
    expect(route("editvideo", "editprompt:edit1")).toBeNull();
    expect(route("editvideo:gm0", "composer")).toBeNull();
  });

  it("a node never feeds its own prompt, in either spelling of the first node", () => {
    expect(route("videogen", "videoprompt")).toBeNull();
    expect(route("videogen:vid0", "videoprompt")).toBeNull();
    expect(route("videogen", "videoprompt:vid0")).toBeNull();
    expect(route("videogen:vid1", "videoprompt:vid1")).toBeNull();
    expect(route("editvideo", "editvideoprompt")).toBeNull();
    expect(route("editvideo:ev0", "editvideoprompt")).toBeNull();
  });

  it("a Genjutsu prompt refuses every clip, and still takes pictures", () => {
    expect(route("videogen", "editvideoprompt:gm0")).toBeNull();
    expect(route("editvideo", "editvideoprompt:gs0")).toBeNull();
    expect(route("imagegen", "editvideoprompt:gm0")).toBe("direct");
  });

  it("the sequence canvas refuses clips, and keeps what it did for pictures", () => {
    expect(route("videogen:vid1", "videoprompt", { sequenceCanvas: true })).toBeNull();
    expect(route("videogen", "editvideoprompt", { sequenceCanvas: true })).toBeNull();
    expect(route("imagegen", "videoprompt", { sequenceCanvas: true })).toBe("direct");
  });

  it("nothing to send, or not a generation node, or not a prompt: refused", () => {
    expect(route("videogen", "videoprompt:vid1", { hasTake: false })).toBeNull();
    expect(route("imagegen", "composer", { hasTake: false })).toBeNull();
    expect(route("ref:r1", "videoprompt")).toBeNull();
    expect(route("tween", "videoprompt")).toBeNull();
    expect(route("videogen", "output")).toBeNull();
    expect(route("videogen", "editvideo")).toBeNull();
  });
});

describe("connectionToEdge: style / brand plugs", () => {
  it("style→composer / videoprompt / editprompt", () => {
    expect(keysOf(connect(baseGraph(), conn("style", "composer", "in-style")))).toContain("e-style");
    expect(keysOf(connect(baseGraph(), conn("style", "videoprompt", "in-style")))).toContain("e-style-vp");
    expect(keysOf(connect(baseGraph(), conn("style", "editprompt:edit0", "in-style")))).toContain("e-style-ep:edit0");
  });

  it("brand→composer / editprompt", () => {
    expect(keysOf(connect(baseGraph(), conn("brand", "composer", "in-brand")))).toContain("e-brand");
    expect(keysOf(connect(baseGraph(), conn("brand", "editprompt:edit0", "in-brand")))).toContain("e-brand-ep:edit0");
  });
});

describe("connectionToEdge: prompt pipes", () => {
  it("paired prompt pipes carry their canonical edge ids", () => {
    const g = baseGraph();
    expect(connectionToEdge(conn("composer", "imagegen", "in-prompt"), g)?.edge.id).toBe("e-cmp-img");
    expect(connectionToEdge(conn("videoprompt", "videogen", "in-prompt"), g)?.edge.id).toBe("e-vp-vid");
    expect(connectionToEdge(conn("editprompt:edit0", "editgen:edit0", "in-prompt"), g)?.edge.id).toBe("e-ep-edit:edit0");
  });

  it("a cross-wired prompt replaces the generator's paired prompt pipe", () => {
    const g = baseGraph();
    const cross = connect(g, conn("composer", "videogen", "in-prompt"));
    const into = cross.edges.filter((e) => e.to.node === "videogen" && e.to.port === "in-prompt");
    expect(into.map((e) => e.from.node)).toEqual(["composer"]);
    expect(keysOf(cross)).toContain("e-composer-videogen-prompt");
    expect(keysOf(cross)).not.toContain("e-vp-vid");
    // Re-plugging the paired prompt restores the canonical pipe alone.
    const back = connect(cross, conn("videoprompt", "videogen", "in-prompt"));
    expect(back.edges.filter((e) => e.to.node === "videogen" && e.to.port === "in-prompt").map((e) => e.from.node)).toEqual(["videoprompt"]);
    expect(keysOf(back)).toContain("e-vp-vid");
    expect(keysOf(back)).not.toContain("e-composer-videogen-prompt");
  });
});

describe("ensurePromptPipe emits the runtime pair's fixed pipe", () => {
  /** A graph with a placed edit pair but no pipe (the addTool bug). */
  const bareEditPair = (): Graph => {
    let g = addGraphNode({ version: 1, nodes: [], edges: [] }, { id: "editprompt:edit2", kind: "editprompt", pos: { x: 0, y: 0 } });
    g = addGraphNode(g, { id: "editgen:edit2", kind: "editgen", pos: { x: 0, y: 0 } });
    return g;
  };

  it("adds the per-edit-node pipe with the materializer's edge id", () => {
    const g = ensurePromptPipe(bareEditPair(), "editgen:edit2");
    const e = g.edges.find((x) => x.id === "e-ep-edit:edit2");
    expect(e).toEqual({ id: "e-ep-edit:edit2", from: { node: "editprompt:edit2", port: "out" }, to: { node: "editgen:edit2", port: "in-prompt" } });
  });

  it("is idempotent and no-ops when an endpoint is missing", () => {
    const once = ensurePromptPipe(bareEditPair(), "editgen:edit2");
    expect(ensurePromptPipe(once, "editgen:edit2").edges.length).toBe(once.edges.length);
    const orphan = addGraphNode({ version: 1, nodes: [], edges: [] }, { id: "videogen", kind: "videogen", pos: { x: 0, y: 0 } });
    expect(ensurePromptPipe(orphan, "videogen").edges).toEqual([]);
  });

  it("covers the video and edit-video pairs too", () => {
    let g: Graph = { version: 1, nodes: [], edges: [] };
    for (const id of ["videogen", "videoprompt", "editvideo", "editvideoprompt"] as const) {
      g = addGraphNode(g, { id, kind: id, pos: { x: 0, y: 0 } });
    }
    g = ensurePromptPipe(ensurePromptPipe(g, "videogen"), "editvideo");
    expect(g.edges.map((e) => e.id).sort()).toEqual(["e-evp-ev", "e-vp-vid"]);
  });
});

describe("multi-instance video nodes", () => {
  const videoGraph = (): Graph => {
    let g: Graph = { version: 1, nodes: [], edges: [] };
    for (const [id, kind] of [["imagegen", "imagegen"], ["style", "style"], ["videogen:vid1", "videogen"], ["videoprompt:vid1", "videoprompt"], ["output", "output"]] as const) {
      g = addGraphNode(g, { id, kind, pos: { x: 0, y: 0 } });
    }
    return g;
  };

  it("maps a connection to a suffixed video node's edge ids", () => {
    const g = videoGraph();
    const feed = connectionToEdge(conn("imagegen", "videogen:vid1", "in-image"), g)!;
    expect(feed.edge.id).toBe("e-img-vid:vid1");
    expect(feed.edge.to.node).toBe("videogen:vid1");
    const out = connectionToEdge(conn("videogen:vid1", "output", "in-out"), g)!;
    expect(out.edge.id).toBe("e-vid-out:vid1");
    const piped = ensurePromptPipe(g, "videogen:vid1");
    expect(piped.edges.find((e) => e.id === "e-vp-vid:vid1")?.from.node).toBe("videoprompt:vid1");
    const styleEdge = connectionToEdge(conn("style", "videoprompt:vid1", "in-style"), g)!;
    expect(styleEdge.edge.id).toBe("e-style-vp:vid1");
    expect(styleEdge.edge.to.node).toBe("videoprompt:vid1");
  });

  it("keeps vid0 on the historical bare ids", () => {
    const g = baseGraph();
    expect(connectionToEdge(conn("imagegen", "videogen", "in-image"), g)!.edge.id).toBe("e-img-vid");
    expect(connectionToEdge(conn("videogen", "output", "in-out"), g)!.edge.id).toBe("e-vid-out");
  });
});

describe("graph node/edge removal", () => {
  it("removeGraphEdge drops one wire; removeGraphNode drops node + incident wires", () => {
    const g = baseGraph();
    const e1 = removeGraphEdge(g, "e-img-out");
    expect(keysOf(e1)).not.toContain("e-img-out");
    expect(keysOf(e1)).toContain("e-cmp-img");
    const n1 = removeGraphNode(g, "imagegen");
    expect(n1.nodes.some((n) => n.id === "imagegen")).toBe(false);
    expect(n1.edges.some((e) => e.from.node === "imagegen" || e.to.node === "imagegen")).toBe(false);
  });

  it("addGraphNode is idempotent; applyTweenKeys rebuilds keyframe edges", () => {
    const g = baseGraph();
    const again = addGraphNode(g, { id: "tween", kind: "tween", pos: { x: 0, y: 0 } });
    expect(again.nodes.length).toBe(g.nodes.length);
    const rebuilt = applyTweenKeys(g, ["r1", TWEEN_KEY_IMGGEN], (k) => (k === TWEEN_KEY_IMGGEN ? "imagegen" : `ref:${k}`));
    expect(keysOf(rebuilt)).toContain("e-tween-0");
    expect(keysOf(rebuilt)).toContain("e-tween-1");
    expect(rebuilt.edges.find((e) => e.id === "e-tween-0")?.from.node).toBe("ref:r1");
  });
});

describe("graphEdgesForDetach mirrors onConnectEnd strips", () => {
  const ctx = { tweenKeys: [TWEEN_KEY_IMGGEN, "r1"], editIds: new Set(["edit0"]), refNodeIds: new Set(["ref:r1"]) };
  const detach = (type: string, nodeId: string, handleId: string) => ({ type, nodeId, handleId });

  it("prompt sockets drop their wire", () => {
    const g = baseGraph();
    // e-style absent here (no style plug) → null, no useless save.
    expect(graphEdgesForDetach(g, detach("target", "composer", "in-style"), ctx)).toBeNull();
    const styled = applyConnection(g, connectionToEdge(conn("style", "composer", "in-style"), g)!);
    expect(graphEdgesForDetach(styled, detach("target", "composer", "in-style"), ctx)?.edges.map((e) => e.id)).not.toContain("e-style");
    expect(graphEdgesForDetach(g, detach("target", "composer", "in-ref-0"), ctx)?.edges.map((e) => e.id)).not.toContain("e-ref:r1-composer-0");
  });

  it("generator inputs drop their feed", () => {
    const g = baseGraph(); // e-img-vid present
    expect(graphEdgesForDetach(g, detach("target", "videogen", "in-image"), ctx)?.edges.map((e) => e.id)).not.toContain("e-img-vid");
    expect(graphEdgesForDetach(g, detach("target", "output", "in-out"), ctx)?.edges.map((e) => e.id)).not.toContain("e-img-out");
    expect(graphEdgesForDetach(g, detach("target", "editgen:edit0", "in-image"), ctx)?.edges.map((e) => e.id)).not.toContain("e-img-edit:edit0");
  });

  it("tween socket rebuilds positionally", () => {
    const g = baseGraph(); // keys [imagegen]
    const next = graphEdgesForDetach(g, detach("target", "tween", "in-tween-0"), { ...ctx, tweenKeys: [TWEEN_KEY_IMGGEN] });
    expect(next?.edges.map((e) => e.id)).not.toContain("e-tween-0");
    expect(graphEdgesForDetach(g, detach("target", "tween", "in-tween-9"), ctx)).toBeNull();
  });

  it("source (output-socket) drags detach nothing — only input drags unwire", () => {
    const g = applyConnection(baseGraph(), connectionToEdge(conn("videogen", "output", "in-out"), baseGraph())!);
    // Output-socket drag-offs snap back: no edge is dropped.
    expect(graphEdgesForDetach(g, detach("source", "imagegen", ""), ctx)).toBeNull();
    expect(graphEdgesForDetach(g, detach("source", "videogen", ""), ctx)).toBeNull();
    const withEv = applyConnection(g, { edge: { id: "e-vid-ev", from: { node: "videogen", port: "out" }, to: { node: "editvideo", port: "in-video" } }, dropIds: [] });
    expect(graphEdgesForDetach(withEv, detach("source", "videogen", ""), ctx)).toBeNull();
    expect(graphEdgesForDetach(g, detach("source", "style", ""), ctx)).toBeNull();
    expect(graphEdgesForDetach(g, detach("source", "ref:r9", ""), ctx)).toBeNull();
  });

  it("unknown handles map to nothing", () => {
    const g = baseGraph();
    expect(graphEdgesForDetach(g, detach("target", "composer", "nope"), ctx)).toBeNull();
    expect(graphEdgesForDetach(g, detach("target", "editvideo", "in-video"), ctx)).toBeNull();
    expect(graphEdgesForDetach(g, { type: "other", nodeId: "x", handleId: "y" }, ctx)).toBeNull();
  });
});

describe("camera-grid wiring", () => {
  const detach = (type: string, nodeId: string, handleId: string) => ({ type, nodeId, handleId });
  const camCtx = { tweenKeys: [], editIds: new Set<string>(), refNodeIds: new Set(["ref:r1", "ref:r2"]) };

  /** A graph with the camera-grid node, an edit node, and a placed r1. */
  const withGrid = (): Graph => {
    let g = materializeGraph(shot({}), REFS);
    g = addGraphNode(g, { id: "cameraGrid", kind: "cameraGrid", pos: { x: 0, y: 0 } });
    g = addGraphNode(g, { id: "editgen:edit0", kind: "editgen", pos: { x: 0, y: 0 } });
    g = addGraphNode(g, { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Gondola" } });
    return g;
  };

  it("imagegen / editgen / ref feed the source socket", () => {
    expect(keysOf(connect(withGrid(), conn("imagegen", "cameraGrid", "in-image")))).toContain("e-img-camgrid");
    expect(keysOf(connect(withGrid(), conn("editgen:edit0", "cameraGrid", "in-image")))).toContain("e-edit-camgrid");
    expect(keysOf(connect(withGrid(), conn("ref:r1", "cameraGrid", "in-image")))).toContain("e-ref-camgrid");
  });

  it("the source socket is a singleton (new feed replaces the old)", () => {
    const g = connect(withGrid(), conn("ref:r1", "cameraGrid", "in-image"));
    const next = connect(g, conn("imagegen", "cameraGrid", "in-image"));
    expect(keysOf(next)).toContain("e-img-camgrid");
    expect(keysOf(next)).not.toContain("e-ref-camgrid");
  });

  it("imagegen / editgen / ref feed the grid-image socket, independent of the source", () => {
    expect(keysOf(connect(withGrid(), conn("imagegen", "cameraGrid", "in-grid")))).toContain("e-img-camgrid-grid");
    expect(keysOf(connect(withGrid(), conn("editgen:edit0", "cameraGrid", "in-grid")))).toContain("e-edit-camgrid-grid");
    expect(keysOf(connect(withGrid(), conn("ref:r1", "cameraGrid", "in-grid")))).toContain("e-ref-camgrid-grid");
    // Both sockets coexist: wiring the grid image leaves the source wire alone.
    const both = connect(connect(withGrid(), conn("ref:r1", "cameraGrid", "in-image")), conn("imagegen", "cameraGrid", "in-grid"));
    expect(keysOf(both)).toContain("e-ref-camgrid");
    expect(keysOf(both)).toContain("e-img-camgrid-grid");
  });

  it("dragging the grid-image wire off drops only that socket", () => {
    const g = connect(withGrid(), conn("ref:r1", "cameraGrid", "in-grid"));
    const next = graphEdgesForDetach(g, { type: "target", nodeId: "cameraGrid", handleId: "in-grid" }, camCtx);
    expect(next).not.toBeNull();
    expect(keysOf(next!)).not.toContain("e-ref-camgrid-grid");
  });

  it("the style node plugs the style socket (singleton)", () => {
    const g = connect(withGrid(), conn("style", "cameraGrid", "in-style"));
    expect(keysOf(g)).toContain("e-style-camgrid");
    // Re-plugging is idempotent; a non-style source is rejected.
    const again = connect(g, conn("style", "cameraGrid", "in-style"));
    expect(keysOf(again).filter((id) => id === "e-style-camgrid")).toHaveLength(1);
    expect(connectionToEdge(conn("brand", "cameraGrid", "in-style"), g)).toBeNull();
  });

  it("dragging the style wire off drops only that socket", () => {
    const g = connect(withGrid(), conn("style", "cameraGrid", "in-style"));
    const next = graphEdgesForDetach(g, detach("target", "cameraGrid", "in-style"), camCtx);
    expect(next).not.toBeNull();
    expect(keysOf(next!)).not.toContain("e-style-camgrid");
  });

  it("reference sockets route through applyCameraGridRefs, not connectionToEdge", () => {
    const g = withGrid();
    expect(connectionToEdge(conn("ref:r1", "cameraGrid", "in-ref-open"), g)).toBeNull();
    expect(connectionToEdge(conn("ref:r1", "cameraGrid", "in-ref-0"), g)).toBeNull();
  });

  it("applyCameraGridRefs emits positional edges only for placed refs", () => {
    const g = withGrid();
    const next = applyCameraGridRefs(g, ["r1", "r2"]);
    expect(keysOf(next)).toContain("e-ref:r1-cameraGrid-0");
    expect(next.edges.some((e) => e.to.node === "cameraGrid" && e.to.port === "in-ref-1")).toBe(false);
    const withR2 = addGraphNode(next, { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Marco" } });
    const rebuilt = applyCameraGridRefs(withR2, ["r1", "r2"]);
    expect(rebuilt.edges.find((e) => e.id === "e-ref:r2-cameraGrid-1")?.to.port).toBe("in-ref-1");
    expect(rebuilt.edges.find((e) => e.id === "e-ref:r1-cameraGrid-0")?.to.node).toBe("cameraGrid");
    expect(normalizeGraph(rebuilt).issues).toEqual([]);
  });

  it("input detach drops the feed; ref sockets are rebuilt by the caller", () => {
    const g = connect(withGrid(), conn("imagegen", "cameraGrid", "in-image"));
    expect(graphEdgesForDetach(g, detach("target", "cameraGrid", "in-image"), camCtx)?.edges.map((e) => e.id)).not.toContain("e-img-camgrid");
    expect(graphEdgesForDetach(g, detach("target", "cameraGrid", "in-ref-0"), camCtx)).toBeNull();
    // An output-socket drag-off snaps back: camera-grid edges survive it.
    expect(graphEdgesForDetach(g, detach("source", "imagegen", ""), camCtx)).toBeNull();
  });
});

describe("wireComposerRefs reconciles Magic-Prompt tag citations", () => {
  it("adds ref nodes + positional composer edges in tag order", () => {
    const g = materializeGraph(shot({}), REFS); // graph-less → no composer tags
    const next = wireComposerRefs(g, ["r1", "r2"]);
    expect(keysOf(next)).toContain("e-ref:r1-composer-0");
    expect(keysOf(next)).toContain("e-ref:r2-composer-1");
    expect(next.nodes.some((n) => n.id === "ref:r2")).toBe(true);
    expect(normalizeGraph(next).issues).toEqual([]);
  });

  it("a removed tag unwires and empties its place (the others keep theirs), and is idempotent", () => {
    const g = wireComposerRefs(materializeGraph(shot({ prompt: "@[Gondola]" }), REFS), ["r1", "r2"]);
    const removed = wireComposerRefs(g, ["r2"]);
    expect(keysOf(removed)).not.toContain("e-ref:r1-composer-0");
    expect(removed.edges.find((e) => e.id === "e-ref:r2-composer-1")?.to).toEqual({ node: "composer", port: "in-ref-1" });
    expect(wireComposerRefs(removed, ["r2"])).toEqual(removed);
    expect(normalizeGraph(removed).issues).toEqual([]);
  });
});

describe("upscale node wiring", () => {
  const detach = (type: string, nodeId: string, handleId: string) => ({ type, nodeId, handleId });
  const ctx = { tweenKeys: [], editIds: new Set<string>(), refNodeIds: new Set(["ref:r1"]) };

  /** A graph with the upscale node, an edit node, and a placed r1. */
  const withUpscale = (): Graph => {
    let g = materializeGraph(shot({}), REFS);
    g = addGraphNode(g, { id: "upscale", kind: "upscale", pos: { x: 0, y: 0 } });
    g = addGraphNode(g, { id: "editgen:edit0", kind: "editgen", pos: { x: 0, y: 0 } });
    g = addGraphNode(g, { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Gondola" } });
    return g;
  };

  it("imagegen / editgen / ref feed the source socket; the output feeds the output node", () => {
    expect(keysOf(connect(withUpscale(), conn("imagegen", "upscale", "in-image")))).toContain("e-img-upscale");
    expect(keysOf(connect(withUpscale(), conn("editgen:edit0", "upscale", "in-image")))).toContain("e-edit-upscale");
    expect(keysOf(connect(withUpscale(), conn("ref:r1", "upscale", "in-image")))).toContain("e-ref-upscale");
    const out = connect(withUpscale(), conn("upscale", "output", "in-out"));
    expect(keysOf(out)).toContain("e-upscale-out");
  });

  it("the source socket is a singleton (new feed replaces the old)", () => {
    const g = connect(withUpscale(), conn("ref:r1", "upscale", "in-image"));
    const next = connect(g, conn("imagegen", "upscale", "in-image"));
    expect(keysOf(next)).toContain("e-img-upscale");
    expect(keysOf(next)).not.toContain("e-ref-upscale");
  });

  it("input detach drops the source feed; output drags snap back", () => {
    const g = connect(withUpscale(), conn("imagegen", "upscale", "in-image"));
    expect(graphEdgesForDetach(g, detach("target", "upscale", "in-image"), ctx)?.edges.map((e) => e.id)).not.toContain("e-img-upscale");
    const withOut = connect(g, conn("upscale", "output", "in-out"));
    expect(graphEdgesForDetach(withOut, detach("source", "upscale", ""), ctx)).toBeNull();
  });
});

describe("applySequenceFrames", () => {
  it("rebuilds one frame edge per segment and adds the frame nodes", () => {
    let g = materializeGraph(shot({ graphVideoNodes: [{ id: "vid0", prompt: "" }] }), REFS);
    g = applySequenceFrames(g, [{ shotId: "s1" }, { shotId: "s2" }]);
    expect(g.nodes.some((n) => n.id === "ref:seqframe:s1")).toBe(true);
    const frameEdges = g.edges.filter((e) => /^in-frame-/.test(e.to.port));
    expect(frameEdges.map((e) => [e.id, e.from.node, e.to.port])).toEqual([
      ["e-seqframe-0", "ref:seqframe:s1", "in-frame-0"],
      ["e-seqframe-1", "ref:seqframe:s2", "in-frame-1"],
    ]);
    // Re-applying with fewer segments drops the stale wire (positional rebuild).
    const g2 = applySequenceFrames(g, [{ shotId: "s2" }]);
    expect(g2.edges.filter((e) => /^in-frame-/.test(e.to.port)).map((e) => e.to.port)).toEqual(["in-frame-0"]);
  });
});

describe("prompt reference sockets keep their places (bug #45: a chip's place is its own)", () => {
  const REFS3 = [
    { id: "r1", name: "Gondola", artwork: "g.png" },
    { id: "r2", name: "Marco", artwork: "m.png" },
    { id: "r3", name: "Third", artwork: "t.png" },
    { id: "r4", name: "Fourth", artwork: "f.png" },
  ];
  /** Composer tagged Gondola(0), Marco(1), Third(2). */
  function threeRefGraph(): Graph {
    const g = materializeGraph(shot({ prompt: "Scene @[Gondola] @[Marco] @[Third]" }), REFS3);
    expect(normalizeGraph(g).issues).toEqual([]);
    return g;
  }
  const refEdgesInto = (g: Graph, target: string) =>
    g.edges
      .filter((e) => e.to.node === target && /^in-ref-\d+$/.test(e.to.port))
      .map((e) => [e.from.node, e.to.port, e.id] as const)
      .sort((a, b) => a[1].localeCompare(b[1]));

  it("deleting the middle ref wire leaves its place empty; the wires after it keep theirs", () => {
    const g = threeRefGraph();
    expect(refEdgesInto(g, "composer")).toEqual([
      ["ref:r1", "in-ref-0", "e-ref:r1-composer-0"],
      ["ref:r2", "in-ref-1", "e-ref:r2-composer-1"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
    ]);
    const next = removeGraphEdge(g, "e-ref:r2-composer-1");
    expect(refEdgesInto(next, "composer")).toEqual([
      ["ref:r1", "in-ref-0", "e-ref:r1-composer-0"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
    ]);
    expect(normalizeGraph(next).issues).toEqual([]);
  });

  it("dragging the first wire off its socket leaves the rest on their places", () => {
    const g = threeRefGraph();
    const ctx = { tweenKeys: [], editIds: new Set<string>(), refNodeIds: new Set(["ref:r1", "ref:r2", "ref:r3"]) };
    const next = graphEdgesForDetach(g, { type: "target", nodeId: "composer", handleId: "in-ref-0" }, ctx)!;
    expect(refEdgesInto(next, "composer")).toEqual([
      ["ref:r2", "in-ref-1", "e-ref:r2-composer-1"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
    ]);
  });

  it("appending after a removal goes after the last place and never collides on a socket", () => {
    const g = removeGraphEdge(threeRefGraph(), "e-ref:r2-composer-1");
    const placed = addGraphNode(g, { id: "ref:r4", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Fourth" } });
    const next = connect(placed, conn("ref:r4", "composer", "in-ref-open"));
    const edges = refEdgesInto(next, "composer");
    expect(edges.map((e) => e[1])).toEqual(["in-ref-0", "in-ref-2", "in-ref-3"]);
    expect(new Set(edges.map((e) => e[2])).size).toBe(3);
    expect(edges.find((e) => e[0] === "ref:r4")?.[1]).toBe("in-ref-3");
  });

  it("two wires saved on one socket are repaired: the later one moves after the last place", () => {
    const g = threeRefGraph();
    const placed = addGraphNode(g, { id: "ref:r4", kind: "ref", pos: { x: 0, y: 0 }, data: { label: "Fourth" } });
    const clash: Graph = { ...placed, edges: [...placed.edges, { id: "e-ref:r4-composer-1", from: { node: "ref:r4", port: "out" }, to: { node: "composer", port: "in-ref-1" } }] };
    expect(refEdgesInto(storedOrMaterializedGraph(shot({ graph: clash }), REFS3), "composer")).toEqual([
      ["ref:r1", "in-ref-0", "e-ref:r1-composer-0"],
      ["ref:r2", "in-ref-1", "e-ref:r2-composer-1"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
      ["ref:r4", "in-ref-3", "e-ref:r4-composer-3"],
    ]);
  });

  it("deleting a ref node leaves its place empty; its prompt's other wires keep theirs", () => {
    const next = removeGraphNode(threeRefGraph(), "ref:r1");
    expect(refEdgesInto(next, "composer")).toEqual([
      ["ref:r2", "in-ref-1", "e-ref:r2-composer-1"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
    ]);
  });

  it("places are per prompt node (fan-out into two prompts)", () => {
    let g = materializeGraph(
      shot({ prompt: "Scene @[Gondola] @[Marco]", graphVideoNodes: [{ id: "vid0", prompt: "Move @[Marco] @[Third]" }] }),
      REFS3
    );
    g = removeGraphEdge(g, "e-ref:r1-composer-0");
    expect(refEdgesInto(g, "composer")).toEqual([["ref:r2", "in-ref-1", "e-ref:r2-composer-1"]]);
    // The video prompt's wires are untouched.
    expect(refEdgesInto(g, "videoprompt")).toEqual([
      ["ref:r2", "in-ref-0", "e-ref:r2-videoprompt-0"],
      ["ref:r3", "in-ref-1", "e-ref:r3-videoprompt-1"],
    ]);
  });
});

describe("reconcilePromptRefEdges (delete a tag -> drop its wire)", () => {
  const REFS_LOCAL = [
    { id: "r1", name: "Gondola", artwork: "g.png" },
    { id: "r2", name: "Marco", artwork: "m.png" },
    { id: "r3", name: "Third", artwork: "t.png" },
  ];
  const refEdgesIntoLocal = (g: Graph, target: string) =>
    g.edges
      .filter((e) => e.to.node === target && /^in-ref-\d+$/.test(e.to.port))
      .map((e) => [e.from.node, e.to.port, e.id] as const)
      .sort((a, b) => a[1].localeCompare(b[1]));
  it("drops a ref wire whose tag is gone and leaves its place empty; the rest keep their places", () => {
    let g = materializeGraph(
      shot({ prompt: "Scene @[Gondola] @[Marco] @[Third]" }),
      REFS_LOCAL
    );
    // Marco's tag was deleted from the text: only r1 + r3 remain tagged.
    g = reconcilePromptRefEdges(g, "composer", ["r1", "r3"]);
    expect(refEdgesIntoLocal(g, "composer")).toEqual([
      ["ref:r1", "in-ref-0", "e-ref:r1-composer-0"],
      ["ref:r3", "in-ref-2", "e-ref:r3-composer-2"],
    ]);
  });

  it("preserves gen-sourced wires and in-frame-N sequence sockets", () => {
    const g0 = baseGraph();
    const withExtras: Graph = {
      ...g0,
      edges: [
        ...g0.edges,
        { id: "e-imagegen-composer-9", from: { node: "imagegen", port: "out" }, to: { node: "composer", port: "in-ref-9" } },
        { id: "e-ref:r2-composer-frame0", from: { node: "ref:r2", port: "out" }, to: { node: "composer", port: "in-frame-0" } },
      ],
    };
    // Every tag deleted: ref wires into in-ref-N go, the other two stay.
    const g = reconcilePromptRefEdges(withExtras, "composer", []);
    expect(g.edges.some((e) => e.id === "e-ref:r1-composer-0")).toBe(false);
    expect(g.edges.some((e) => e.from.node === "imagegen" && e.to.node === "composer")).toBe(true);
    expect(g.edges.some((e) => e.id === "e-ref:r2-composer-frame0")).toBe(true);
  });

  it("ignores other prompt nodes and is a no-op (same graph) when nothing changes", () => {
    let g = materializeGraph(
      shot({ prompt: "Scene @[Gondola]", graphVideoNodes: [{ id: "vid0", prompt: "Move @[Gondola]" }] }),
      REFS
    );
    const before = g;
    g = reconcilePromptRefEdges(g, "composer", ["r1"]);
    expect(g).toBe(before);
    // Deleting the composer's tag does not touch the video prompt's wire.
    g = reconcilePromptRefEdges(g, "composer", []);
    expect(refEdgesIntoLocal(g, "composer")).toEqual([]);
    expect(refEdgesIntoLocal(g, "videoprompt")).toEqual([["ref:r1", "in-ref-0", "e-ref:r1-videoprompt-0"]]);
  });
});
