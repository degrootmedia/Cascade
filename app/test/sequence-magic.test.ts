/**
 * Magic Sequence Prompt / Scene References: the pure rules both sides use —
 * the length the user types, the timecode check a written (or hand-edited)
 * prompt is held to, the toggle that parks one mode's prompt while the other
 * shows, and landing a written prompt in whichever mode is showing.
 */
import { describe, it, expect } from "vitest";
import type { Graph, ProductionShot, SequenceGraphData } from "../src/shared/ipc.js";
import { normalizeShotSequences, type ShotSequence } from "../src/shared/ipc.js";
import {
  checkSequenceTimecodes,
  formatSequenceLength,
  modelMaxDurationSec,
  parseSequenceBeats,
  parseSequenceLength,
  sequenceModeFields,
  sequencePromptMode,
  sequenceRunCaption,
  SEQUENCE_LENGTH_MAX_SEC,
} from "../src/shared/sequence-magic.js";
import { applySequenceMagicResult, sequenceMagicSlot, switchSequencePromptMode } from "../src/shared/graph/sequence-mode.js";
import { promptRefWires } from "../src/shared/graph/connect.js";

describe("parseSequenceLength", () => {
  const ok = (raw: string, sec: number) => expect(parseSequenceLength(raw)).toEqual({ ok: true, sec });
  it("reads plain seconds, seconds with a unit, m:ss, minutes and minutes+seconds", () => {
    ok("45", 45);
    ok(" 45 ", 45);
    ok("45s", 45);
    ok("45 sec", 45);
    ok("45 seconds", 45);
    ok("1:30", 90);
    ok("0:45", 45);
    ok("10:00", 600);
    ok("2m", 120);
    ok("2 min", 120);
    ok("2 minutes", 120);
    ok("1m30s", 90);
    ok("1m 30s", 90);
    ok("1 min 30 sec", 90);
    ok("1m30", 90);
  });
  it("refuses what it can't read, with a reason", () => {
    for (const raw of ["", "  ", "abc", "1:3", "1:75", "1.5", "45.5s", "-5", "1:30:00", "5h"]) {
      const r = parseSequenceLength(raw);
      expect(r.ok, raw).toBe(false);
      if (!r.ok) expect(r.error.length, raw).toBeGreaterThan(5);
    }
    const colon = parseSequenceLength("1:75");
    expect(!colon.ok && colon.error).toMatch(/59/);
    const dec = parseSequenceLength("1.5");
    expect(!dec.ok && dec.error).toMatch(/whole seconds/i);
  });
  it("holds the length between 1 second and 10:00", () => {
    const zero = parseSequenceLength("0");
    expect(!zero.ok && zero.error).toMatch(/at least 1 second/);
    const long = parseSequenceLength("10:01");
    expect(!long.ok && long.error).toMatch(/10:00/);
    expect(SEQUENCE_LENGTH_MAX_SEC).toBe(600);
  });
});

describe("formatSequenceLength", () => {
  it("writes m:ss", () => {
    expect(formatSequenceLength(0)).toBe("0:00");
    expect(formatSequenceLength(5)).toBe("0:05");
    expect(formatSequenceLength(45)).toBe("0:45");
    expect(formatSequenceLength(90)).toBe("1:30");
    expect(formatSequenceLength(600)).toBe("10:00");
  });
  it("round-trips through the parser", () => {
    for (const s of [1, 9, 59, 60, 61, 125, 599, 600]) expect(parseSequenceLength(formatSequenceLength(s))).toEqual({ ok: true, sec: s });
  });
});

describe("parseSequenceBeats / checkSequenceTimecodes", () => {
  const good = [
    "[0:00–0:04] Wide shot: the harbour at dawn, @[Mara] walks the pier.",
    "[0:04–0:09] Close on Mara's hands untying the rope.",
    "[0:09–0:15] The boat pulls away; camera rises.",
  ].join("\n");

  it("reads beats in order with their text, accepting -, – and —, brackets or none, and bullets", () => {
    const beats = parseSequenceBeats("Intro line\n- 0:00 - 0:03: one\ncontinued\n**[0:03—0:05]** two\n(0:05–0:08) three");
    expect(beats.map((b) => [b.startSec, b.endSec])).toEqual([[0, 3], [3, 5], [5, 8]]);
    expect(beats[0].text).toBe("one\ncontinued");
    expect(beats[1].text).toBe("two");
  });

  it("passes contiguous beats from 0:00 to the exact target", () => {
    const r = checkSequenceTimecodes(good, 15);
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.endSec).toBe(15);
    expect(r.beats).toHaveLength(3);
  });

  it("names a wrong total, a late start, a gap, an overlap and a backwards range", () => {
    expect(checkSequenceTimecodes(good, 20).issues).toEqual(["The timecodes end at 0:15; the sequence is 0:20."]);
    expect(checkSequenceTimecodes("[0:02–0:05] a\n[0:05–0:10] b", 10).issues).toEqual(["The first scene starts at 0:02, not 0:00."]);
    expect(checkSequenceTimecodes("[0:00–0:05] a\n[0:07–0:10] b", 10).issues).toEqual(["Gap between 0:05 and 0:07."]);
    expect(checkSequenceTimecodes("[0:00–0:06] a\n[0:05–0:10] b", 10).issues).toEqual(["0:05–0:10 overlaps the scene before it (which ends at 0:06)."]);
    expect(checkSequenceTimecodes("[0:00–0:05] a\n[0:05–0:04] b\n[0:04–0:10] c", 10).issues[0]).toBe("0:05–0:04 ends before it starts.");
  });

  it("says when there are no timecodes at all", () => {
    const r = checkSequenceTimecodes("A harbour at dawn. Mara unties the boat.", 15);
    expect(r.ok).toBe(false);
    expect(r.endSec).toBeNull();
    expect(r.issues[0]).toMatch(/No timecodes/);
  });

  it("checks the order only when no length is set", () => {
    expect(checkSequenceTimecodes(good, undefined).ok).toBe(true);
    expect(checkSequenceTimecodes("[0:00–0:05] a\n[0:07–0:10] b", undefined).issues).toEqual(["Gap between 0:05 and 0:07."]);
  });
});

describe("modelMaxDurationSec", () => {
  it("reads the longest clip a model publishes, or null when it publishes none", () => {
    expect(modelMaxDurationSec({ resolutions: [], durations: [5, 10, 15] })).toBe(15);
    expect(modelMaxDurationSec({ resolutions: [], durations: [], durationRange: { min: 4, max: 12 } })).toBe(12);
    expect(modelMaxDurationSec({ resolutions: [], durations: [], durationRange: { min: 4 } })).toBeNull();
    expect(modelMaxDurationSec({ resolutions: [], durations: [] })).toBeNull();
    expect(modelMaxDurationSec(null)).toBeNull();
  });
});

describe("sequencePromptMode / sequenceModeFields", () => {
  it("is Scene References unless Magic was chosen", () => {
    expect(sequencePromptMode(undefined)).toBe("scenes");
    expect(sequencePromptMode({ segments: [] })).toBe("scenes");
    expect(sequencePromptMode({ mode: "magic" })).toBe("magic");
    expect(sequencePromptMode({ mode: "bogus" } as unknown as SequenceGraphData)).toBe("scenes");
  });
  it("keeps well-formed mode fields and drops malformed ones", () => {
    expect(sequenceModeFields({
      mode: "magic",
      magic: { targetSec: 45, writtenAt: "2026-12-15T10:00:00.000Z" },
      parked: { scenes: { prompt: "Visuals", wires: ["ref:r1"], refIds: ["r9"] } },
    })).toEqual({
      mode: "magic",
      magic: { targetSec: 45, writtenAt: "2026-12-15T10:00:00.000Z" },
      parked: { scenes: { prompt: "Visuals", wires: ["ref:r1"], refIds: ["r9"] } },
    });
    expect(sequenceModeFields({
      mode: "nope",
      magic: { targetSec: 4.5 },
      parked: { scenes: { prompt: 3, wires: "x" }, magic: { prompt: "ok", wires: ["ref:a", 4] } },
    } as unknown as SequenceGraphData)).toEqual({ parked: { magic: { prompt: "ok", wires: ["ref:a"] } } });
    expect(sequenceModeFields(undefined)).toEqual({});
  });
});

/* ---------- the toggle ---------- */

const refEdge = (from: string, i: number) => ({ id: `e-${from}-videoprompt-${i}`, from: { node: from, port: "out" }, to: { node: "videoprompt", port: `in-ref-${i}` } });
const frameEdge = (shotId: string, i: number) => ({ id: `e-seqframe-${i}`, from: { node: `ref:seqframe:${shotId}`, port: "out" }, to: { node: "videoprompt", port: `in-frame-${i}` } });
const outEdge = { id: "e-videogen-out", from: { node: "videogen", port: "out" }, to: { node: "output", port: "in" } };

function sceneShot(): ProductionShot {
  const graph: Graph = {
    version: 1,
    nodes: [
      { id: "videoprompt", kind: "videoprompt", pos: { x: 0, y: 0 } },
      { id: "videogen", kind: "videogen", pos: { x: 0, y: 0 } },
      { id: "output", kind: "output", pos: { x: 0, y: 0 } },
      { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:seqframe:s1", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:seqframe:s2", kind: "ref", pos: { x: 0, y: 0 } },
    ],
    edges: [refEdge("ref:r1", 0), frameEdge("s1", 0), frameEdge("s2", 1), outEdge],
  };
  return {
    id: "seq1",
    number: "Sequence 1",
    audio: "",
    visual: "",
    graph,
    graphVideoNodes: [{ id: "vid0", prompt: "Moody dusk light, @[Mara] in a red coat.", refIds: ["r9"], gens: [{ path: "a.mp4", prompt: "p", model: "m", at: "t" }] }],
    graphSequence: { segments: [{ shotId: "s1", durationSec: 3, prompt: "Pier" }, { shotId: "s2", durationSec: 4, prompt: "" }] },
    graphOutputSource: "videogen",
    graphOutputVideoNodeId: "vid0",
  };
}
/** Apply a patch the way the host does (shallow merge onto the graph doc). */
const apply = (g: ProductionShot, patch: Partial<ProductionShot>): ProductionShot => ({ ...g, ...patch });
const vid0 = (g: ProductionShot) => g.graphVideoNodes!.find((n) => n.id === "vid0")!;

describe("switchSequencePromptMode", () => {
  it("first entry into Magic parks the Scene prompt and starts Magic from its references (frames excluded)", () => {
    const g0 = sceneShot();
    const g1 = apply(g0, switchSequencePromptMode(g0, "magic"));
    expect(sequencePromptMode(g1.graphSequence)).toBe("magic");
    expect(vid0(g1).prompt).toBe("");
    expect(vid0(g1).refIds).toBeUndefined();
    expect(promptRefWires(g1.graph!, "videoprompt")).toEqual(["ref:r1"]);
    expect(g1.graphSequence!.parked!.scenes).toEqual({ prompt: "Moody dusk light, @[Mara] in a red coat.", wires: ["ref:r1"], refIds: ["r9"] });
    // Untouched: the timeline, the frame wires, the output wiring, the takes.
    expect(g1.graphSequence!.segments).toEqual(g0.graphSequence!.segments);
    expect(g1.graph!.edges.filter((e) => e.to.port.startsWith("in-frame-"))).toEqual([frameEdge("s1", 0), frameEdge("s2", 1)]);
    expect(g1.graph!.edges).toContainEqual(outEdge);
    expect(g1.graphOutputSource).toBe("videogen");
    expect(vid0(g1).gens).toEqual(vid0(g0).gens);
  });

  it("switching back restores the Scene prompt exactly and keeps the Magic prompt, length and references", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:07] @[Mara] at dusk.", targetSec: 7, writtenAt: "W", referenceIds: ["r1"] }));
    g = apply(g, switchSequencePromptMode(g, "scenes"));
    expect(sequencePromptMode(g.graphSequence)).toBe("scenes");
    expect(vid0(g).prompt).toBe(vid0(g0).prompt);
    expect(vid0(g).refIds).toEqual(["r9"]);
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(promptRefWires(g0.graph!, "videoprompt"));
    expect(g.graphSequence!.segments).toEqual(g0.graphSequence!.segments);
    expect(g.graphSequence!.magic).toEqual({ targetSec: 7, writtenAt: "W" });
    expect(g.graphSequence!.parked!.magic).toEqual({ prompt: "[0:00–0:07] @[Mara] at dusk.", wires: ["ref:r1"] });
    expect(g.graphSequence!.parked!.scenes).toBeUndefined();
    // And forth again: Magic comes back as written, with no new write needed.
    g = apply(g, switchSequencePromptMode(g, "magic"));
    expect(vid0(g).prompt).toBe("[0:00–0:07] @[Mara] at dusk.");
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(["ref:r1"]);
    expect(g.graphSequence!.parked!.scenes!.prompt).toBe(vid0(g0).prompt);
  });

  it("Magic's own references stay its own: a reference added in Magic does not leak into Scenes", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = { ...g, graph: { ...g.graph!, edges: [...g.graph!.edges, refEdge("ref:r2", 1)], nodes: [...g.graph!.nodes, { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 } }] } };
    g = apply(g, switchSequencePromptMode(g, "scenes"));
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(["ref:r1"]);
    expect(g.graphSequence!.parked!.magic!.wires).toEqual(["ref:r1", "ref:r2"]);
  });

  it("is a no-op when already in that mode", () => {
    const g0 = sceneShot();
    expect(switchSequencePromptMode(g0, "scenes")).toEqual({});
  });
});

describe("applySequenceMagicResult", () => {
  it("in Magic: replaces the prompt, wires its chips in text order, records the length", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:05] @[Dock] then @[Mara].", targetSec: 5, writtenAt: "W", referenceIds: ["r2", "r1"] }));
    expect(vid0(g).prompt).toBe("[0:00–0:05] @[Dock] then @[Mara].");
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(["ref:r2", "ref:r1"]);
    expect(g.graph!.nodes.some((n) => n.id === "ref:r2")).toBe(true);
    expect(g.graphSequence!.magic).toEqual({ targetSec: 5, writtenAt: "W" });
    expect(g.graphSequence!.parked!.scenes!.prompt).toBe(vid0(g0).prompt);
  });

  it("when the user went back to Scenes while it was writing: lands in Magic's parked slot, Scenes untouched", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = apply(g, switchSequencePromptMode(g, "scenes"));
    const before = JSON.stringify({ v: vid0(g), edges: g.graph!.edges });
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:09] all.", targetSec: 9, writtenAt: "W", referenceIds: ["r1"] }));
    expect(JSON.stringify({ v: vid0(g), edges: g.graph!.edges })).toBe(before);
    expect(g.graphSequence!.parked!.magic).toEqual({ prompt: "[0:00–0:09] all.", wires: ["ref:r1"] });
    expect(g.graphSequence!.magic).toEqual({ targetSec: 9, writtenAt: "W" });
    expect(sequenceMagicSlot(g)).toEqual({ prompt: "[0:00–0:09] all.", wires: ["ref:r1"] });
  });

  /** Wire reference `id` into the prompt node's next free socket (as a drag does). */
  const wireIn = (g: ProductionShot, id: string): ProductionShot => {
    const at = promptRefWires(g.graph!, "videoprompt").length;
    return { ...g, graph: { ...g.graph!, nodes: [...g.graph!.nodes, { id: `ref:${id}`, kind: "ref", pos: { x: 0, y: 0 } }], edges: [...g.graph!.edges, refEdge(`ref:${id}`, at)] } };
  };

  it("in Magic: a reference wired in while the prompt was being written stays wired, after the cited ones", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    // Asked with r1 wired; r2 is wired in before the prompt comes back.
    g = wireIn(g, "r2");
    g = { ...g, graphVideoNodes: g.graphVideoNodes!.map((n) => (n.id === "vid0" ? { ...n, refIds: ["r7"] } : n)) };
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:05] @[Dock].", targetSec: 5, writtenAt: "W", referenceIds: ["r1"] }));
    expect(vid0(g).prompt).toBe("[0:00–0:05] @[Dock].");
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(["ref:r1", "ref:r2"]);
    expect(vid0(g).refIds).toEqual(["r7"]);
    // Frame wires and the generator's output wire are untouched.
    expect(g.graph!.edges.filter((e) => e.to.port.startsWith("in-frame-"))).toEqual([frameEdge("s1", 0), frameEdge("s2", 1)]);
    expect(g.graph!.edges).toContainEqual(outEdge);
  });

  it("parked: a reference wired into Magic before switching back stays in Magic's slot, with its plain ids", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = wireIn(g, "r2");
    g = { ...g, graphVideoNodes: g.graphVideoNodes!.map((n) => (n.id === "vid0" ? { ...n, refIds: ["r7"] } : n)) };
    g = apply(g, switchSequencePromptMode(g, "scenes"));
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:09] @[Dock].", targetSec: 9, writtenAt: "W", referenceIds: ["r1"] }));
    expect(g.graphSequence!.parked!.magic).toEqual({ prompt: "[0:00–0:09] @[Dock].", wires: ["ref:r1", "ref:r2"], refIds: ["r7"] });
    g = apply(g, switchSequencePromptMode(g, "magic"));
    expect(promptRefWires(g.graph!, "videoprompt")).toEqual(["ref:r1", "ref:r2"]);
    expect(vid0(g).refIds).toEqual(["r7"]);
  });
});

describe("persistence: the mode fields survive normalization", () => {
  it("normalizeShotSequences keeps mode, Magic length and both prompts", () => {
    const g0 = sceneShot();
    let g = apply(g0, switchSequencePromptMode(g0, "magic"));
    g = apply(g, applySequenceMagicResult(g, { prompt: "[0:00–0:07] x", targetSec: 7, writtenAt: "W", referenceIds: ["r1"] }));
    const seq = { id: "seq1", name: "Sequence 1", shotIds: ["s1", "s2"], graph: g } as unknown as ShotSequence;
    const [out] = normalizeShotSequences([JSON.parse(JSON.stringify(seq))], new Set(["s1", "s2"]));
    expect(out.graph!.graphSequence).toEqual(g.graphSequence);
    expect(out.graph!.graphVideoNodes![0].prompt).toBe("[0:00–0:07] x");
  });
});

describe("history: a sequence take says how it was made", () => {
  it("names the mode, the Magic length and the references in upload order", () => {
    expect(sequenceRunCaption({ mode: "magic", targetSec: 45, references: ["Mara", "Dock"] })).toBe("Magic Sequence Prompt · 0:45 · Mara, Dock");
    expect(sequenceRunCaption({ mode: "scenes", references: ["Shot 0100", "Shot 0200", "Dock"] })).toBe("Scene References · Shot 0100, Shot 0200, Dock");
    expect(sequenceRunCaption({ mode: "magic", references: [] })).toBe("Magic Sequence Prompt · no references");
  });
});
