/**
 * materializeGraph tests (master plan step 03 T3): every flag/text-derived
 * wire converts to nodes/edges, and normalize(materialize(x)) is stable.
 */
import { describe, it, expect } from "vitest";
import { materializeGraph, videoNodesFor, videoPairActive, tweenActive, editVideoActive, type GraphRefView } from "../src/shared/graph/materialize.js";
import { normalizeGraph } from "../src/shared/graph/normalize.js";
import { TWEEN_KEY_IMGGEN } from "../src/shared/ipc.js";
import type { Graph, ProductionShot } from "../src/shared/ipc.js";

const REFS: GraphRefView[] = [
  { id: "r1", name: "Gondola", artwork: "g.png" },
  { id: "r2", name: "Marco", media: "video", artwork: "m.png" },
];

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "s1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

const edgeIds = (g: Graph): string[] => g.edges.map((e) => e.id);
const nodeIds = (g: Graph): string[] => g.nodes.map((n) => n.id);

function stable(g: Graph): Graph {
  const { graph, issues } = normalizeGraph(g);
  expect(issues).toEqual([]);
  return graph;
}

describe("materializeGraph basics", () => {
  it("a bare shot yields the structural nodes + composer pipe only", () => {
    const g = stable(materializeGraph(shot(), REFS));
    expect(nodeIds(g)).toEqual(["composer", "style", "brand", "output", "imagegen"]);
    expect(edgeIds(g)).toEqual(["e-cmp-img"]);
  });

  it("style flag wins over the paragraph (remembered plug)", () => {
    const withPara = stable(materializeGraph(shot({ prompt: "Style: vivid\n\nA shot" }), REFS));
    expect(edgeIds(withPara)).toContain("e-style");
    const unplugged = stable(
      materializeGraph(shot({ prompt: "Style: vivid\n\nA shot", graphStyleConnected: false }), REFS)
    );
    expect(edgeIds(unplugged)).not.toContain("e-style");
  });

  it("brand paragraph plugs the brand node (composer + video)", () => {
    const g = stable(
      materializeGraph(
        shot({ prompt: "A shot\n\nBrand identity: auto", graphVideoPrompt: "Move\n\nBrand identity: auto", graphImageToVideo: true }),
        REFS
      )
    );
    expect(edgeIds(g)).toContain("e-brand");
    expect(edgeIds(g)).toContain("e-brand-vp");
  });

  it("camera-grid wiring materializes its source + reference edges", () => {
    const g = stable(
      materializeGraph(
        shot({ graphCameraGrid: { cols: 4, rows: 4, source: { kind: "imagegen" }, refIds: ["r1"] } }),
        REFS,
      )
    );
    expect(nodeIds(g)).toContain("cameraGrid");
    expect(nodeIds(g)).toContain("ref:r1");
    expect(edgeIds(g)).toContain("e-img-camgrid");
    expect(edgeIds(g)).toContain("e-ref:r1-cameraGrid-0");
  });

  it("camera-grid materializes a reference source and restores its ref node", () => {
    const g = stable(
      materializeGraph(
        shot({ graphCameraGrid: { cols: 4, rows: 4, source: { kind: "ref", refId: "r2" } } }),
        REFS,
      )
    );
    expect(nodeIds(g)).toContain("ref:r2");
    expect(edgeIds(g)).toContain("e-ref-camgrid");
  });

  it("camera-grid grid-image wiring materializes its own socket edge", () => {
    const g = stable(
      materializeGraph(
        shot({ graphCameraGrid: { cols: 4, rows: 4, gridSource: { kind: "ref", refId: "r2" } } }),
        REFS,
      )
    );
    expect(nodeIds(g)).toContain("cameraGrid");
    expect(nodeIds(g)).toContain("ref:r2");
    expect(edgeIds(g)).toContain("e-ref-camgrid-grid");
    // The grid-image socket is distinct from the source socket.
    expect(edgeIds(g)).not.toContain("e-ref-camgrid");
  });

  it("camera-grid style plug materializes from the styleConnected flag", () => {
    const g = stable(
      materializeGraph(
        shot({ graphCameraGrid: { cols: 4, rows: 4, styleConnected: true } }),
        REFS,
      )
    );
    expect(edgeIds(g)).toContain("e-style-camgrid");
    const unplugged = stable(
      materializeGraph(shot({ graphCameraGrid: { cols: 4, rows: 4 } }), REFS)
    );
    expect(edgeIds(unplugged)).not.toContain("e-style-camgrid");
  });

  it("upscale node materializes its source + output feed from domain state", () => {
    const g = stable(
      materializeGraph(
        shot({ graphUpscale: { source: { kind: "imagegen" } }, graphOutputSource: "upscale" }),
        REFS,
      )
    );
    expect(nodeIds(g)).toContain("upscale");
    expect(edgeIds(g)).toContain("e-img-upscale");
    expect(edgeIds(g)).toContain("e-upscale-out");
  });

  it("upscale node materializes a reference source and restores its ref node", () => {
    const g = stable(
      materializeGraph(
        shot({ graphUpscale: { source: { kind: "ref", refId: "r1" } } }),
        REFS,
      )
    );
    expect(nodeIds(g)).toContain("ref:r1");
    expect(edgeIds(g)).toContain("e-ref-upscale");
    // Not piped to the output → no output edge.
    expect(edgeIds(g)).not.toContain("e-upscale-out");
  });

  it("tags become ref nodes + ordered sockets; dangling tags become missing nodes", () => {
    const g = stable(materializeGraph(shot({ prompt: "See @[Gondola] then @[Marco] and @[Ghost]" }), REFS));
    expect(nodeIds(g)).toContain("ref:r1");
    expect(nodeIds(g)).toContain("ref:r2");
    expect(nodeIds(g)).toContain("ref:missing-2");
    expect(edgeIds(g)).toContain("e-ref:r1-composer-0");
    expect(edgeIds(g)).toContain("e-ref:r2-composer-1");
    expect(edgeIds(g)).toContain("e-ref:missing-2-composer-2");
  });
});

describe("video / edit / tween / edit-video wires", () => {
  it("video pair, source pipes, and video output", () => {
    const g = stable(
      materializeGraph(
        shot({
          prompt: "A @[Gondola]",
          graphVideoPrompt: "Drift",
          graphImageToVideo: true,
          graphOutputSource: "videogen",
        }),
        REFS
      )
    );
    expect(nodeIds(g)).toContain("videoprompt");
    expect(nodeIds(g)).toContain("videogen");
    for (const id of ["e-vp-vid", "e-img-vid", "e-vid-out", "e-ref:r1-composer-0"]) {
      expect(edgeIds(g)).toContain(id);
    }
  });

  it("reference video source needs a node (tagged or placed)", () => {
    const tagged = stable(materializeGraph(shot({ prompt: "@[Gondola]", graphVideoPrompt: "x", graphVideoSourceRefId: "r1" }), REFS));
    expect(edgeIds(tagged)).toContain("e-ref-vid");
    const unplaced = materializeGraph(shot({ graphVideoPrompt: "x", graphVideoSourceRefId: "r1" }), REFS);
    // No dangling edge: the source ref has no node, so no wire (normalize-stable).
    expect(edgeIds(unplaced)).not.toContain("e-ref-vid");
    expect(normalizeGraph(unplaced).issues).toEqual([]);
  });

  it("edit chains: pairs, source pipes, style plugs, output", () => {
    const g = stable(
      materializeGraph(
        shot({
          prompt: "Base",
          graphEditNodes: [
            { id: "edit0", prompt: "Fix @[Gondola]", source: { kind: "imagegen" }, styleConnected: true },
            { id: "edit1", prompt: "More", source: { kind: "editgen", nodeId: "edit0" } },
          ],
          graphOutputSource: "editgen",
          graphOutputEditNodeId: "edit1",
        }),
        REFS
      )
    );
    for (const id of ["editprompt:edit0", "editgen:edit0", "editprompt:edit1", "editgen:edit1"]) {
      expect(nodeIds(g)).toContain(id);
    }
    for (const id of ["e-ep-edit:edit0", "e-ep-edit:edit1", "e-img-edit:edit0", "e-edit-edit:edit1", "e-style-ep:edit0", "e-ref:r1-editprompt:edit0-0", "e-edit-out"]) {
      expect(edgeIds(g)).toContain(id);
    }
  });

  it("tween keyframes in timeline order + tween output", () => {
    const g = stable(
      materializeGraph(shot({ graphTweenRefIds: [TWEEN_KEY_IMGGEN, "r1"], graphOutputSource: "tween", prompt: "@[Gondola]" }), REFS)
    );
    expect(nodeIds(g)).toContain("tween");
    expect(edgeIds(g)).toContain("e-tween-0");
    expect(edgeIds(g)).toContain("e-tween-1");
    expect(edgeIds(g)).toContain("e-tween-out");
    const e0 = g.edges.find((e) => e.id === "e-tween-0")!;
    expect(e0.from).toEqual({ node: "imagegen", port: "out" });
    expect(e0.to).toEqual({ node: "tween", port: "in-tween-0" });
  });

  it("edit-video source wires and output (multi-instance graphVideoNodes)", () => {
    const g = stable(
      materializeGraph(
        shot({
          graphVideoNodes: [
            { id: "vid0", prompt: "x", source: { kind: "imagegen" } },
            { id: "ev0", mode: "edit", prompt: "Cut", source: { kind: "video", nodeId: "vid0" } },
          ],
          graphOutputSource: "videogen",
          graphOutputVideoNodeId: "ev0",
        }),
        REFS
      )
    );
    expect(nodeIds(g)).toContain("editvideo");
    expect(nodeIds(g)).toContain("editvideoprompt");
    expect(edgeIds(g)).toContain("e-vid-ev");
    expect(edgeIds(g)).toContain("e-evp-ev");
    expect(edgeIds(g)).toContain("e-editvideo-out");
  });

  it("direct generation→edit-video-prompt wires rebuild from refIds sentinels (no saved reference)", () => {
    const g = stable(
      materializeGraph(
        shot({
          graphVideoNodes: [{ id: "ev0", mode: "edit", prompt: "Grade it", refIds: ["imagegen", "editgen:edit0"] }],
          graphEditNodes: [{ id: "edit0", prompt: "Fix" }],
        }),
        REFS
      )
    );
    expect(edgeIds(g)).toContain("e-imagegen-editvideoprompt-0");
    expect(edgeIds(g)).toContain("e-editgen:edit0-editvideoprompt-1");
    const e0 = g.edges.find((e) => e.id === "e-imagegen-editvideoprompt-0")!;
    expect(e0.to).toEqual({ node: "editvideoprompt", port: "in-ref-0" });
  });

  it("reference output feed", () => {
    const g = stable(materializeGraph(shot({ prompt: "@[Gondola]", graphOutputSource: "ref", graphOutputRefId: "r1" }), REFS));
    expect(edgeIds(g)).toContain("e-ref-out");
  });

  it("reference output feed: an untagged, unplaced video ref still gets its node + edge", () => {
    const g = stable(materializeGraph(shot({ graphOutputSource: "ref", graphOutputRefId: "r2" }), REFS));
    expect(nodeIds(g)).toContain("ref:r2");
    expect(edgeIds(g)).toContain("e-ref-out");
  });

  it("direct generation→video-prompt wires rebuild from refIds sentinels (no saved reference)", () => {
    const g = stable(
      materializeGraph(
        shot({
          graphVideoNodes: [{ id: "vid0", prompt: "Drift", refIds: ["imagegen", "editgen:edit0"] }],
          graphEditNodes: [{ id: "edit0", prompt: "Fix" }],
        }),
        REFS
      )
    );
    expect(edgeIds(g)).toContain("e-imagegen-videoprompt-0");
    expect(edgeIds(g)).toContain("e-editgen:edit0-videoprompt-1");
    const e0 = g.edges.find((e) => e.id === "e-imagegen-videoprompt-0")!;
    expect(e0.to).toEqual({ node: "videoprompt", port: "in-ref-0" });
  });

  /** The wires into one prompt node's reference sockets, in socket order. */
  const refWires = (g: Graph, target: string): [string, string][] =>
    g.edges
      .filter((e) => e.to.node === target && /^in-ref-\d+$/.test(e.to.port))
      .sort((a, b) => a.to.port.localeCompare(b.to.port))
      .map((e) => [e.from.node, e.to.port]);

  it("a video node's clip wire rebuilds from refIds, after the tag wires, in either spelling of the first node", () => {
    const g = stable(
      materializeGraph(
        shot({
          graphVideoNodes: [
            { id: "vid0", prompt: "Drift" },
            { id: "vid1", prompt: "Follow @[Gondola]", refIds: ["videogen:vid0", "imagegen", "editvideo"] },
            { id: "ev0", mode: "edit", prompt: "Grade it", refIds: ["videogen", "videogen:vid1"] },
          ],
        }),
        REFS
      )
    );
    expect(refWires(g, "videoprompt:vid1")).toEqual([
      ["ref:r1", "in-ref-0"],
      ["videogen", "in-ref-1"],
      ["imagegen", "in-ref-2"],
      ["editvideo", "in-ref-3"],
    ]);
    expect(refWires(g, "editvideoprompt")).toEqual([
      ["videogen", "in-ref-0"],
      ["videogen:vid1", "in-ref-1"],
    ]);
    expect(edgeIds(g)).toContain("e-videogen-videoprompt:vid1-1");
    expect(edgeIds(g)).toContain("e-videogen:vid1-editvideoprompt-1");
  });

  it("a wire to a node that is gone, and a node's own clip, draw nothing and leave no gap in the sockets", () => {
    const g = stable(
      materializeGraph(
        shot({
          graphVideoNodes: [
            { id: "vid0", prompt: "Drift", refIds: ["videogen:vid7", "videogen", "editgen:edit9", "videogen:vid1", "imagegen"] },
            { id: "vid1", prompt: "Follow" },
          ],
        }),
        REFS
      )
    );
    expect(refWires(g, "videoprompt")).toEqual([
      ["videogen:vid1", "in-ref-0"],
      ["imagegen", "in-ref-1"],
    ]);
  });
});

describe("positions and placement", () => {
  it("carries saved positions; layout-placed refs and tools gain nodes", () => {
    const g = stable(
      materializeGraph(
        shot({ graphLayout: { positions: { composer: { x: 11, y: 22 }, "ref:r2": { x: 5, y: 5 }, tween: { x: 9, y: 9 } } } }),
        REFS
      )
    );
    expect(g.nodes.find((n) => n.id === "composer")?.pos).toEqual({ x: 11, y: 22 });
    expect(nodeIds(g)).toContain("ref:r2");
    expect(nodeIds(g)).toContain("tween");
  });
});

describe("activity predicates mirror the canvas", () => {
  it("video/tween/edit-video activate on the same flags", () => {
    expect(videoPairActive(shot())).toBe(false);
    expect(videoPairActive(shot({ graphImageToVideo: true }))).toBe(true);
    expect(tweenActive(shot({ graphOutputSource: "tween" }))).toBe(true);
    expect(editVideoActive(shot({ graphOutputSource: "editvideo" }))).toBe(true);
    expect(editVideoActive(shot())).toBe(false);
  });

  it("videoPairActive is true for a graphVideoNodes list", () => {
    expect(videoPairActive(shot({ graphVideoNodes: [] }))).toBe(false);
    expect(videoPairActive(shot({ graphVideoNodes: [{ id: "vid0", prompt: "" }] }))).toBe(true);
  });
});

describe("video nodes (multi-instance)", () => {
  it("emits one pair per graphVideoNode with per-node edges", () => {
    const s = shot({
      graphVideoNodes: [
        { id: "vid0", prompt: "first", source: { kind: "imagegen" } },
        { id: "vid1", prompt: "second @[Gondola]", source: { kind: "ref", refId: "r1" } },
      ],
      graphOutputSource: "videogen",
      graphOutputVideoNodeId: "vid1",
    });
    const g = stable(materializeGraph(s, REFS));
    expect(nodeIds(g)).toContain("videogen");
    expect(nodeIds(g)).toContain("videoprompt");
    expect(nodeIds(g)).toContain("videogen:vid1");
    expect(nodeIds(g)).toContain("videoprompt:vid1");
    const ids = edgeIds(g);
    expect(ids).toContain("e-img-vid");                 // vid0 imagegen source (bare)
    expect(ids).toContain("e-vp-vid");
    expect(ids).toContain("e-ref:r1-videoprompt:vid1-0"); // vid1 ref tag
    expect(ids).toContain("e-vp-vid:vid1");             // vid1 prompt pipe
    expect(ids).toContain("e-ref-vid:vid1");            // vid1 ref source
    expect(ids).toContain("e-vid-out:vid1");            // output follows vid1
    expect(ids).not.toContain("e-vid-out");
  });

  it("videoNodesFor synthesizes a vid0 from legacy flat fields", () => {
    const fromLegacy = videoNodesFor(shot({
      graphVideoPrompt: "Drift",
      graphImageToVideo: true,
      graphVideoGens: [{ path: "c.mp4", prompt: "", model: "auto", at: "" }],
    }));
    expect(fromLegacy).toHaveLength(1);
    expect(fromLegacy[0].id).toBe("vid0");
    expect(fromLegacy[0].source).toEqual({ kind: "imagegen" });
    expect(fromLegacy[0].gens?.[0].path).toBe("c.mp4");
  });
});

describe("shot-sequence timeline wiring", () => {
  const SEQ_REFS: GraphRefView[] = [
    ...REFS,
    { id: "seqframe:s1", name: "Shot 0100", artwork: "f1.png" },
    { id: "seqframe:s2", name: "Shot 0200", artwork: "f2.png" },
  ];

  it("emits one member-frame edge per timeline segment, wired to its frame node", () => {
    const g = stable(materializeGraph(shot({
      graphVideoNodes: [{ id: "vid0", prompt: "Visuals @[Gondola]" }],
      graphSequence: { segments: [
        { shotId: "s1", durationSec: 3, prompt: "" },
        { shotId: "s2", durationSec: 3, prompt: "" },
      ] },
    }), SEQ_REFS));
    // The frame nodes the locked refs resolve to are on the canvas.
    expect(nodeIds(g)).toContain("ref:seqframe:s1");
    expect(nodeIds(g)).toContain("ref:seqframe:s2");
    // One structural socket per segment on the video prompt node.
    const frameEdges = g.edges.filter((e) => e.to.node === "videoprompt" && /^in-frame-/.test(e.to.port));
    expect(frameEdges.map((e) => [e.id, e.from.node, e.to.port])).toEqual([
      ["e-seqframe-0", "ref:seqframe:s1", "in-frame-0"],
      ["e-seqframe-1", "ref:seqframe:s2", "in-frame-1"],
    ]);
  });

  it("is deterministic and normalize-stable (so a reopen never strips it)", () => {
    const s = shot({
      graphVideoNodes: [{ id: "vid0", prompt: "Visuals" }],
      graphSequence: { segments: [{ shotId: "s1", durationSec: 3, prompt: "slow push" }] },
    });
    const a = materializeGraph(s, SEQ_REFS);
    expect(materializeGraph(s, SEQ_REFS)).toEqual(a);
    expect(stable(a)).toEqual(a);
  });
});

describe("idempotence", () => {
  it("materialize is deterministic and normalize-stable on a rich shot", () => {
    const s = shot({
      prompt: "Style: vivid\n\nSee @[Gondola]\n\nBrand identity: auto",
      graphVideoPrompt: "Drift @[Marco]",
      graphImageToVideo: true,
      graphEditNodes: [{ id: "edit0", prompt: "Fix", source: { kind: "ref", refId: "r1" } }],
      graphTweenRefIds: [TWEEN_KEY_IMGGEN],
      graphOutputSource: "imagegen",
    });
    const a = materializeGraph(s, REFS);
    const b = materializeGraph(s, REFS);
    expect(a).toEqual(b);
    expect(stable(a)).toEqual(a);
  });
});
