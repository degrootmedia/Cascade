/**
 * The sequence prompt node's Magic Sequence Prompt / Scene References toggle,
 * on the real sequence canvas (SequenceGraphModal → NodeGraphModal), with the
 * workspace's graph-update rule and a stand-in `window.cascade`:
 *
 * - an existing sequence opens in Scene References, unchanged;
 * - choosing Magic asks for the length; Cancel changes nothing;
 * - confirming writes the prompt (the general references it may cite are the
 *   ones wired in) and shows it, its length, and no per-scene rows;
 * - switching back and forth loses nothing and never asks again;
 * - Regenerate asks again, prefilled; a failure keeps the previous prompt and
 *   length, says why, and Try again writes again;
 * - each mode submits only its own prompt and references (with Scene mode's
 *   framing numbers matching the upload order);
 * - a model that can't make a clip that long is named before anything is sent;
 * - the length asked for shows at once, and a write outlives the canvas: closed
 *   and reopened mid-write it still says so, starts no second write, lands its
 *   result, and keeps a failure to retry.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { SequenceGraphModal } from "../src/renderer/src/components/production/sequence-graph.js";
import type { Graph, ShotSequence, VideoModelOptions } from "../src/shared/ipc.js";
import { promptRefWires } from "../src/shared/graph/connect.js";
import { clearSequenceMagicWrites } from "../src/renderer/src/components/production/sequence-magic-writes.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).requestAnimationFrame ??= (() => 0) as never;
(globalThis as any).cancelAnimationFrame ??= (() => {}) as never;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} };

type WriteOpts = { targetSec: number; referenceIds: string[] };
let writes: WriteOpts[] = [];
let writeImpl: (o: WriteOpts) => Promise<{ prompt: string; referenceIds: string[]; targetSec: number; writtenAt: string }>;
let modelOptions: VideoModelOptions | null = null;

const gWin = (globalThis as any).window as Record<string, unknown>;
gWin.cascade = {
  boardThumbnail: async () => null,
  videoModelOptions: async () => modelOptions,
  modelOptions: async () => null,
  writeSequenceMagicPrompt: async (_p: string, _s: string, o: WriteOpts) => { writes.push(o); return writeImpl(o); },
};

const PROD = {
  meta: { id: "p1", name: "T" },
  currentStep: 3,
  openArt: { model: "auto", resolution: "1k" },
  styles: [],
  characters: [{ id: "c1", name: "Mara", key: "woman in a red coat", imagePath: "refs/mara.jpg" }],
  products: [],
  references: [
    { id: "r1", name: "Dock", imagePath: "refs/dock.jpg" },
    { id: "r2", name: "Gull", imagePath: "refs/gull.jpg" },
  ],
  referenceCategories: [],
  scenes: [{
    number: 1,
    title: "S",
    shots: [
      { id: "s1", number: "0100", audio: "", visual: "", artwork: "boards/0100/a.jpg" },
      { id: "s2", number: "0200", audio: "", visual: "", artwork: "boards/0200/b.jpg" },
    ],
  }],
} as never;

const VIDEO_MODEL = { id: "higgsfield-cli:seedance", displayName: "Seedance", description: "" } as never;

const VISUALS = "Dawn light, @[Dock] in fog.";

/** A sequence made before the toggle existed: Visuals cite Dock (wired), two
 *  member frames on the timeline, the generator piped to Frame Output. */
function seq(): ShotSequence {
  const graph: Graph = {
    version: 1,
    migrated: true,
    nodes: [
      { id: "videoprompt", kind: "videoprompt", pos: { x: 0, y: 0 } },
      { id: "videogen", kind: "videogen", pos: { x: 0, y: 0 } },
      { id: "output", kind: "output", pos: { x: 0, y: 0 } },
      { id: "style", kind: "style", pos: { x: 0, y: 0 } },
      { id: "ref:r1", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:seqframe:s1", kind: "ref", pos: { x: 0, y: 0 } },
      { id: "ref:seqframe:s2", kind: "ref", pos: { x: 0, y: 0 } },
    ],
    edges: [
      { id: "e-ref:r1-videoprompt-0", from: { node: "ref:r1", port: "out" }, to: { node: "videoprompt", port: "in-ref-0" } },
      { id: "e-seqframe-0", from: { node: "ref:seqframe:s1", port: "out" }, to: { node: "videoprompt", port: "in-frame-0" } },
      { id: "e-seqframe-1", from: { node: "ref:seqframe:s2", port: "out" }, to: { node: "videoprompt", port: "in-frame-1" } },
      { id: "e-videoprompt-videogen", from: { node: "videoprompt", port: "out" }, to: { node: "videogen", port: "in-prompt" } },
      { id: "e-videogen-out", from: { node: "videogen", port: "out" }, to: { node: "output", port: "in" } },
    ],
  };
  return {
    id: "sq1",
    name: "Sequence 01",
    shotIds: ["s1", "s2"],
    graph: {
      id: "sq1",
      number: "Sequence 01",
      audio: "",
      visual: "",
      prompt: "",
      styleNone: true,
      graph,
      graphVideoNodes: [{ id: "vid0", prompt: VISUALS }],
      graphOutputSource: "videogen",
      graphOutputVideoNodeId: "vid0",
      graphSequence: { segments: [
        { shotId: "s1", durationSec: 3, prompt: "Pier walk" },
        { shotId: "s2", durationSec: 4, prompt: "Boat leaves" },
      ] },
    },
    enabled: true,
    accent: "blue",
  };
}

const generated: Array<Record<string, unknown>> = [];
let latest: ShotSequence;
/** Close or reopen the canvas; the sequence's state stays (as in the workspace). */
let setCanvasOpen: (open: boolean) => void = () => {};
/** Change the stored sequence directly (as another edit landing would). */
let patchSequence: (fn: (s: ShotSequence) => ShotSequence) => void = () => {};

function Harness({ initial, videoModels = [VIDEO_MODEL], prod = PROD }: { initial: ShotSequence; videoModels?: unknown[]; prod?: unknown }) {
  const [seqState, setSeqState] = useState(initial);
  const [open, setOpen] = useState(true);
  latest = seqState;
  setCanvasOpen = setOpen;
  patchSequence = setSeqState;
  if (!open) return null;
  return createElement(SequenceGraphModal, {
    prod,
    seq: seqState,
    imageModels: [],
    videoModels,
    busyNodeIds: [],
    onClose: () => {},
    // The workspace's rule: an updater sees the freshest state, and its patch
    // is merged onto the sequence's graph document.
    onGraphField: (patch: Record<string, unknown> | ((g: Record<string, unknown>) => Record<string, unknown>)) =>
      setSeqState((prev) => {
        const g = prev.graph ?? { id: prev.id, number: prev.name, audio: "", visual: "" };
        const p = typeof patch === "function" ? patch(g as never) : patch;
        return { ...prev, graph: { ...g, ...p, id: prev.id, number: prev.name } } as ShotSequence;
      }),
    onGenerate: (opts: Record<string, unknown>) => { generated.push(opts); },
    onDropFile: async () => null,
    onRenameRef: () => {},
  } as never);
}

async function renderCanvas(s: ShotSequence = seq(), videoModels?: unknown[], prod?: unknown): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Harness, { initial: s, videoModels, ...(prod ? { prod } : {}) })); });
  return host;
}

const promptNode = (host: HTMLElement) => host.querySelector('[data-id="videoprompt"]') as HTMLElement;
const modeButton = (host: HTMLElement, label: string) =>
  [...promptNode(host).querySelectorAll<HTMLButtonElement>(".prod-graph-seq-mode-btn")].find((b) => b.textContent === label)!;
const dialog = () => document.body.querySelector(".prod-seq-length-dialog") as HTMLFormElement | null;
const vid0 = () => latest.graph!.graphVideoNodes!.find((n) => n.id === "vid0")!;
const mode = () => latest.graph!.graphSequence!.mode ?? "scenes";

function typeLength(value: string): void {
  const input = dialog()!.querySelector("input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function confirmDialog(): Promise<void> {
  await act(async () => { (dialog()!.querySelector("button.primary") as HTMLButtonElement).click(); });
  await act(async () => { await Promise.resolve(); });
}
function cancelDialog(): void {
  act(() => { ([...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel") as HTMLButtonElement).click(); });
}
async function click(el: HTMLElement): Promise<void> {
  await act(async () => { el.click(); });
  await act(async () => { await Promise.resolve(); });
}

const MAGIC_7 = "[0:00–0:03] @[Dock] in fog; @[Mara] walks the pier.\n[0:03–0:07] The boat pulls away.";

beforeEach(() => {
  clearSequenceMagicWrites();
  writes = [];
  generated.length = 0;
  modelOptions = null;
  document.body.innerHTML = "";
  writeImpl = async (o) => ({ prompt: MAGIC_7, referenceIds: ["r1", "c1"], targetSec: o.targetSec, writtenAt: "2026-12-15T12:00:00.000Z" });
});

describe("the Sequence node says what its clip is made from", () => {
  const sourceLine = (host: HTMLElement) => host.querySelector('[data-id="videogen"] .prod-graph-gen-hint') as HTMLElement;

  it("Scene References: the scene frames and the Visuals' references, not the shot line", async () => {
    const host = await renderCanvas();
    expect(sourceLine(host).textContent).toBe("Made from 2 scene frames and 1 reference");
    expect(sourceLine(host).classList.contains("warn")).toBe(false);
  });

  it("a member frame cited in the Visuals is a frame, not another reference", async () => {
    const s = seq();
    s.graph!.graphVideoNodes = [{ id: "vid0", prompt: "Dawn light, @[Dock], then @[Shot 0200]." }];
    const host = await renderCanvas(s);
    expect(sourceLine(host).textContent).toBe("Made from 2 scene frames and 1 reference");
  });

  it("no frames and no references: nothing to animate, as a warning", async () => {
    const s = seq();
    s.graph!.graphVideoNodes = [{ id: "vid0", prompt: "Dawn light." }];
    s.graph!.graph!.edges = s.graph!.graph!.edges.filter((e) => e.from.node !== "ref:r1");
    const noFrames = { ...(PROD as Record<string, unknown>), scenes: [{ number: 1, title: "S", shots: [
      { id: "s1", number: "0100", audio: "", visual: "" },
      { id: "s2", number: "0200", audio: "", visual: "" },
    ] }] };
    const host = await renderCanvas(s, undefined, noFrames);
    expect(sourceLine(host).textContent).toBe("Nothing to animate yet: generate the member frames, or plug a reference into the Visuals");
    expect(sourceLine(host).classList.contains("warn")).toBe(true);
  });

  it("Magic: the Magic line, unchanged", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(sourceLine(host).textContent).toContain("Made from the Magic Sequence Prompt");
  });
});

describe("an existing sequence opens in Scene References, unchanged", () => {
  it("shows the toggle with Scene References chosen, the Visuals body and one row per scene", async () => {
    const host = await renderCanvas();
    const node = promptNode(host);
    expect(node.querySelector(".prod-graph-seq-mode")).toBeTruthy();
    expect(modeButton(host, "Scene References").getAttribute("aria-checked")).toBe("true");
    expect(modeButton(host, "Magic Sequence Prompt").getAttribute("aria-checked")).toBe("false");
    expect(node.querySelectorAll(".prod-graph-seq-seg")).toHaveLength(2);
    expect(node.querySelector(".prod-graph-seq-magic")).toBeNull();
    expect(node.textContent).toContain("Visuals");
    // The frame sockets are there.
    expect(node.querySelector('[data-handleid="in-frame-0"]')).toBeTruthy();
    expect(mode()).toBe("scenes");
  });

  it("submits the Scene prompt as before, with each frame numbered by its upload position (frames first; the Visuals chip is not uploaded twice)", async () => {
    const host = await renderCanvas();
    await click(host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement);
    expect(generated).toHaveLength(1);
    const opts = generated[0];
    expect(opts.mode).toBeUndefined();
    // Frames are the inputs; Dock uploads once, from its chip, after them.
    expect(opts.refIds).toEqual(["s1", "s2"]);
    expect(String(opts.prompt)).toContain(VISUALS);
    expect(String(opts.prompt)).toContain("Hard Cut to Shot 1. 3 Seconds. Framing Reference <<<image_1>>>\nPier walk");
    expect(String(opts.prompt)).toContain("Hard Cut to Shot 2. 4 Seconds. Framing Reference <<<image_2>>>\nBoat leaves");
    expect(opts.durationSec).toBe(7);
  });

  it("a scene with no frame yet gets no framing reference, and the next frame keeps its real number", async () => {
    const prod = JSON.parse(JSON.stringify(PROD));
    delete prod.scenes[0].shots[0].artwork;
    const s = seq();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const H = () => {
      const [st, set] = useState(s);
      latest = st;
      return createElement(SequenceGraphModal, {
        prod, seq: st, imageModels: [], videoModels: [VIDEO_MODEL], busyNodeIds: [], onClose: () => {},
        onGraphField: (patch: never) => set((prev) => ({ ...prev, graph: { ...prev.graph!, ...(typeof patch === "function" ? (patch as (g: unknown) => object)(prev.graph) : patch) } })),
        onGenerate: (o: Record<string, unknown>) => { generated.push(o); }, onDropFile: async () => null, onRenameRef: () => {},
      } as never);
    };
    await act(async () => { root.render(createElement(H)); });
    await click(host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement);
    const prompt = String(generated[0].prompt);
    expect(prompt).toContain("Hard Cut to Shot 1. 3 Seconds.\nPier walk");
    expect(prompt).toContain("Hard Cut to Shot 2. 4 Seconds. Framing Reference <<<image_1>>>");
  });
});

describe("choosing Magic Sequence Prompt", () => {
  it("asks for the length first; Cancel changes nothing and writes nothing", async () => {
    const host = await renderCanvas();
    const before = JSON.stringify(latest);
    await click(modeButton(host, "Magic Sequence Prompt"));
    expect(dialog()).toBeTruthy();
    // Prefilled with the Scene timeline's total.
    expect((dialog()!.querySelector("input") as HTMLInputElement).value).toBe("0:07");
    cancelDialog();
    expect(dialog()).toBeNull();
    expect(writes).toEqual([]);
    expect(JSON.stringify(latest)).toBe(before);
    expect(modeButton(host, "Scene References").getAttribute("aria-checked")).toBe("true");
  });

  it("refuses a length it can't read, saying why, with nothing sent", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("1:75");
    expect(dialog()!.textContent).toContain("up to 59");
    expect((dialog()!.querySelector("button.primary") as HTMLButtonElement).disabled).toBe(true);
    typeLength("1.5");
    expect(dialog()!.textContent).toContain("whole seconds");
    typeLength("90");
    expect(dialog()!.textContent).toContain("1:30 (90 seconds)");
    expect(writes).toEqual([]);
  });

  it("confirming writes one prompt with timecodes and shows it with its length, general references and no per-scene rows", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(dialog()).toBeNull();
    // Magic starts from the Scene prompt's own references (frames excluded).
    expect(writes).toEqual([{ targetSec: 7, referenceIds: ["r1"] }]);
    expect(mode()).toBe("magic");
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(latest.graph!.graphSequence!.magic).toEqual({ targetSec: 7, writtenAt: "2026-12-15T12:00:00.000Z" });
    expect(promptRefWires(latest.graph!.graph!, "videoprompt")).toEqual(["ref:r1", "ref:c1"]);
    const node = promptNode(host);
    expect(modeButton(host, "Magic Sequence Prompt").getAttribute("aria-checked")).toBe("true");
    expect(node.querySelectorAll(".prod-graph-seq-seg")).toHaveLength(0);
    expect(node.querySelector('[data-handleid="in-frame-0"]')).toBeNull();
    expect(node.querySelector(".prod-graph-seq-magic-length")!.textContent).toBe("Length 0:07");
    expect(node.querySelector(".prod-graph-seq-magic-check.ok")).toBeTruthy();
    // The general references, in upload order, with the words they go out under.
    const refs = [...node.querySelectorAll(".prod-graph-seq-magic-refs li")].map((li) => li.textContent);
    expect(refs).toEqual(["Dock reference image 1", "Mara reference image 2"]);
    // The timeline, the frame wires and the output wiring are untouched.
    expect(latest.graph!.graphSequence!.segments).toEqual(seq().graph!.graphSequence!.segments);
    expect(latest.graph!.graph!.edges.filter((e) => e.to.port.startsWith("in-frame-")).map((e) => e.id)).toEqual(["e-seqframe-0", "e-seqframe-1"]);
    expect(latest.graph!.graphOutputSource).toBe("videogen");
    // The member frames are not drawn while Magic shows (they stay stored).
    expect(host.querySelector('[data-id="ref:seqframe:s1"]')).toBeNull();
  });

  it("switching back restores Scene References exactly; switching to Magic again shows the written prompt without asking", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    await click(modeButton(host, "Scene References"));
    expect(dialog()).toBeNull();
    expect(mode()).toBe("scenes");
    expect(vid0().prompt).toBe(VISUALS);
    expect(promptRefWires(latest.graph!.graph!, "videoprompt")).toEqual(["ref:r1"]);
    expect(promptNode(host).querySelectorAll(".prod-graph-seq-seg")).toHaveLength(2);
    expect(latest.graph!.graphSequence!.parked!.magic!.prompt).toBe(MAGIC_7);
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(7);
    await click(modeButton(host, "Magic Sequence Prompt"));
    expect(dialog()).toBeNull();
    expect(writes).toHaveLength(1);
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(promptRefWires(latest.graph!.graph!, "videoprompt")).toEqual(["ref:r1", "ref:c1"]);
  });

  it("Regenerate asks again prefilled with the current length, and the new length is used", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    await click(promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement);
    expect((dialog()!.querySelector("input") as HTMLInputElement).value).toBe("0:07");
    writeImpl = async (o) => ({ prompt: "[0:00–0:05] a.\n[0:05–0:10] b.", referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W2" });
    typeLength("0:10");
    await confirmDialog();
    expect(writes.at(-1)).toEqual({ targetSec: 10, referenceIds: ["r1", "c1"] });
    expect(vid0().prompt).toBe("[0:00–0:05] a.\n[0:05–0:10] b.");
    expect(latest.graph!.graphSequence!.magic).toEqual({ targetSec: 10, writtenAt: "W2" });
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-length")!.textContent).toBe("Length 0:10");
  });

  it("cancelling Regenerate changes nothing", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    const before = JSON.stringify(latest);
    await click(promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement);
    cancelDialog();
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(latest)).toBe(before);
  });

  it("a failed Regenerate keeps the previous prompt and length, says why, and Try again writes again", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    writeImpl = async () => { throw new Error("Error invoking remote method 'production:writeSequenceMagicPrompt': Error: The model's prompt didn't keep to 0:12 after two tries (Gap between 0:05 and 0:06.). Nothing was replaced; try again."); };
    await click(promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement);
    typeLength("12");
    await confirmDialog();
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(7);
    const err = promptNode(host).querySelector(".prod-graph-seq-magic-error") as HTMLElement;
    expect(err.textContent).toContain("didn't keep to 0:12 after two tries");
    expect(err.textContent).not.toContain("Error invoking");
    writeImpl = async (o) => ({ prompt: "[0:00–0:12] all.", referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W3" });
    await click([...err.querySelectorAll("button")].find((b) => b.textContent === "Try again")!);
    expect(writes.at(-1)!.targetSec).toBe(12);
    expect(vid0().prompt).toBe("[0:00–0:12] all.");
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(12);
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-error")).toBeNull();
  });

  it("a failed first write leaves Magic empty with the error; the Scene prompt is parked intact", async () => {
    writeImpl = async () => { throw new Error("Anthropic is overloaded right now."); };
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(mode()).toBe("magic");
    expect(vid0().prompt).toBe("");
    expect(latest.graph!.graphSequence!.magic).toBeUndefined();
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-error")!.textContent).toContain("overloaded");
    await click(modeButton(host, "Scene References"));
    expect(vid0().prompt).toBe(VISUALS);
    // With no Magic prompt written, choosing Magic asks again.
    await click(modeButton(host, "Magic Sequence Prompt"));
    expect(dialog()).toBeTruthy();
  });
});

describe("the length asked for shows on the node before the prompt is written", () => {
  const lengthText = (host: HTMLElement) => promptNode(host).querySelector(".prod-graph-seq-magic-length")!.textContent;
  const statusText = (host: HTMLElement) => promptNode(host).querySelector(".prod-graph-seq-magic-status")?.textContent ?? null;

  it("while the first prompt is written, after it lands, and while and after a Regenerate at a new length fails", async () => {
    let finish!: () => void;
    writeImpl = (o) => new Promise((resolve) => { finish = () => resolve({ prompt: MAGIC_7, referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W1" }); });
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(lengthText(host)).toBe("Length 0:07 (being written)");
    expect(statusText(host)).toBe("Writing a 0:07 sequence prompt…");
    await act(async () => { finish(); await Promise.resolve(); });
    expect(lengthText(host)).toBe("Length 0:07");
    expect(statusText(host)).toBeNull();

    let fail!: () => void;
    writeImpl = () => new Promise((_, reject) => { fail = () => reject(new Error("Anthropic is overloaded right now.")); });
    await click(promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement);
    typeLength("12");
    await confirmDialog();
    expect(lengthText(host)).toBe("Length 0:07 · 0:12 being written");
    expect(statusText(host)).toBe("Writing a 0:12 sequence prompt…");
    await act(async () => { fail(); await Promise.resolve(); });
    expect(lengthText(host)).toBe("Length 0:07 · 0:12 not written");
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-error")!.textContent).toContain("overloaded");
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(7);
  });

  const genWarn = (host: HTMLElement) => host.querySelector('[data-id="videogen"] .prod-graph-seq-length-warn')?.textContent ?? null;
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  it("the Sequence node's clip length follows the length being written, not the timeline total", async () => {
    // Steps of 5 s: the 7 s timeline would snap the clip to 10 s.
    modelOptions = { resolutions: ["720p"], durations: [5, 10, 15] };
    let finish!: () => void;
    writeImpl = (o) => new Promise((resolve) => { finish = () => resolve({ prompt: "[0:00–0:05] a.\n[0:05–0:15] b.", referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W1" }); });
    const host = await renderCanvas(seq(), [{ id: "higgsfield-cli:steps-a", displayName: "Steps", description: "" }]);
    await flush();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("15");
    await confirmDialog();
    await flush();
    expect(genWarn(host)).toBeNull();
    await act(async () => { finish(); await Promise.resolve(); });
    await flush();
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(15);
    expect(genWarn(host)).toBeNull();
  });

  it("Magic with no length at all (nothing written, nothing being written) shows no Magic length warning", async () => {
    modelOptions = { resolutions: ["720p"], durations: [5, 10, 15] };
    const s = seq();
    s.graph!.graphSequence = { ...s.graph!.graphSequence!, mode: "magic", parked: { scenes: { prompt: VISUALS, wires: ["ref:r1"] } } };
    s.graph!.graphVideoNodes = [{ id: "vid0", prompt: "" }];
    const host = await renderCanvas(s, [{ id: "higgsfield-cli:steps-b", displayName: "Steps", description: "" }]);
    await flush();
    expect(modeButton(host, "Magic Sequence Prompt").getAttribute("aria-checked")).toBe("true");
    expect(lengthText(host)).toBe("No length chosen yet");
    expect(genWarn(host)).toBeNull();
  });

  it("a first write that fails still shows the length it asked for", async () => {
    writeImpl = async () => { throw new Error("Anthropic is overloaded right now."); };
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("0:45");
    await confirmDialog();
    expect(lengthText(host)).toBe("Length 0:45 (not written)");
  });
});

describe("a write outlives the canvas that asked for it", () => {
  async function closeCanvas(host: HTMLElement): Promise<void> {
    await act(async () => { setCanvasOpen(false); });
    expect(promptNode(host)).toBeNull();
  }
  async function openCanvas(): Promise<void> {
    await act(async () => { setCanvasOpen(true); });
    await act(async () => { await Promise.resolve(); });
  }

  it("reopened mid-write it still says Writing, starts no second write, and the result lands even while closed", async () => {
    let finish!: () => void;
    writeImpl = (o) => new Promise((resolve) => { finish = () => resolve({ prompt: MAGIC_7, referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W1" }); });
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    await closeCanvas(host);
    await openCanvas();
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-status")!.textContent).toBe("Writing a 0:07 sequence prompt…");
    expect((promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement).disabled).toBe(true);
    // Away to Scenes and back while it writes: no length asked, no second write.
    await click(modeButton(host, "Scene References"));
    await click(modeButton(host, "Magic Sequence Prompt"));
    expect(dialog()).toBeNull();
    expect(writes).toHaveLength(1);
    // It finishes while the canvas is closed; reopened, the prompt is there.
    await closeCanvas(host);
    await act(async () => { finish(); await Promise.resolve(); });
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(latest.graph!.graphSequence!.magic).toEqual({ targetSec: 7, writtenAt: "W1" });
    await openCanvas();
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-status")).toBeNull();
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-length")!.textContent).toBe("Length 0:07");
    expect((promptNode(host).querySelector(".prod-graph-seq-magic-regen") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failure is still shown after the canvas is closed and reopened, and Try again writes at the length that failed", async () => {
    writeImpl = async () => { throw new Error("Anthropic is overloaded right now."); };
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("0:45");
    await confirmDialog();
    await closeCanvas(host);
    await openCanvas();
    const err = promptNode(host).querySelector(".prod-graph-seq-magic-error") as HTMLElement;
    expect(err.textContent).toContain("overloaded");
    writeImpl = async (o) => ({ prompt: "[0:00–0:45] all.", referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W2" });
    await click([...err.querySelectorAll("button")].find((b) => b.textContent === "Try again")!);
    expect(dialog()).toBeNull();
    expect(writes.at(-1)!.targetSec).toBe(45);
    expect(vid0().prompt).toBe("[0:00–0:45] all.");
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-error")).toBeNull();
  });
});

describe("a written prompt landing keeps wiring made while it was written", () => {
  it("a reference wired in meanwhile stays wired, is listed after the cited ones, and its chip shows at the end", async () => {
    let finish!: () => void;
    writeImpl = (o) => new Promise((resolve) => { finish = () => resolve({ prompt: "[0:00–0:07] @[Dock] in fog.", referenceIds: ["r1"], targetSec: o.targetSec, writtenAt: "W1" }); });
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(writes).toEqual([{ targetSec: 7, referenceIds: ["r1"] }]);
    // Gull is wired into the Magic prompt's next socket while it is written.
    await act(async () => {
      patchSequence((s) => {
        const g = s.graph!.graph!;
        return { ...s, graph: { ...s.graph!, graph: {
          ...g,
          nodes: [...g.nodes, { id: "ref:r2", kind: "ref", pos: { x: 0, y: 0 } }],
          edges: [...g.edges, { id: "e-ref:r2-videoprompt-1", from: { node: "ref:r2", port: "out" }, to: { node: "videoprompt", port: "in-ref-1" } }],
        } } };
      });
    });
    await act(async () => { finish(); await Promise.resolve(); });
    expect(vid0().prompt).toBe("[0:00–0:07] @[Dock] in fog.");
    expect(promptRefWires(latest.graph!.graph!, "videoprompt")).toEqual(["ref:r1", "ref:r2"]);
    const refs = [...promptNode(host).querySelectorAll(".prod-graph-seq-magic-refs li")].map((li) => li.textContent);
    expect(refs).toEqual(["Dock reference image 1", "Gull reference image 2"]);
    const shown = (promptNode(host).querySelector(".prompt-content-editor") as HTMLElement).textContent!.trim();
    expect(shown.startsWith("[0:00–0:07] @[Dock] in fog.")).toBe(true);
    expect(shown.endsWith("@[Gull]")).toBe(true);
  });
});

describe("submitting in each mode sends only that mode's prompt and references", () => {
  it("Magic: the written prompt alone, no frames, no scene lines, with its length", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    await click(host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement);
    const opts = generated.at(-1)!;
    expect(opts.mode).toBe("magic");
    expect(opts.targetSec).toBe(7);
    expect(opts.refIds).toEqual([]);
    expect(opts.durationSec).toBe(7);
    expect(String(opts.prompt)).toContain("[0:00–0:03] @[Dock] in fog; @[Mara] walks the pier.");
    expect(String(opts.prompt)).not.toContain("Hard Cut");
    expect(String(opts.prompt)).not.toContain("Pier walk");
    expect(String(opts.prompt)).not.toContain("Dawn light");
  });

  it("Scene References: a member frame cited in the Visuals names its upload, never the literal chip", async () => {
    const s = seq();
    s.graph!.graphVideoNodes = [{ id: "vid0", prompt: "Dawn light, @[Dock] in fog; open on @[Shot 0200]." }];
    const host = await renderCanvas(s);
    await click(host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement);
    const prompt = String(generated.at(-1)!.prompt);
    expect(prompt).toContain("open on Shot 0200 (reference image 2).");
    expect(prompt).toContain("Framing Reference <<<image_2>>>");
    expect(prompt).not.toContain("@[Shot");
    expect(prompt).toContain("@[Dock]");
    expect(generated.at(-1)!.refIds).toEqual(["s1", "s2"]);
  });

  it("Scene References after Magic: the Scene prompt and frames only, nothing of Magic", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    await click(modeButton(host, "Scene References"));
    await click(host.querySelector('[data-id="videogen"] .prod-graph-gen-go') as HTMLButtonElement);
    const opts = generated.at(-1)!;
    expect(opts.mode).toBeUndefined();
    expect(opts.targetSec).toBeUndefined();
    expect(opts.refIds).toEqual(["s1", "s2"]);
    expect(String(opts.prompt)).toContain(VISUALS);
    expect(String(opts.prompt)).not.toContain("[0:00–0:03]");
    expect(String(opts.prompt)).not.toContain("Mara");
  });
});

describe("a model that can't make a clip that long", () => {
  it("is named in the popup and on the Sequence node, and the length is kept", async () => {
    modelOptions = { resolutions: ["720p"], durations: [5, 10] };
    // Its own model id: the canvas caches a model's options per id.
    const host = await renderCanvas(seq(), [{ id: "higgsfield-cli:short", displayName: "Short clips", description: "" }]);
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("0:15");
    expect(dialog()!.querySelector(".prod-seq-length-warn")!.textContent).toContain("Short clips makes clips up to 10 s");
    await confirmDialog();
    expect(writes.at(-1)!.targetSec).toBe(15);
    expect(latest.graph!.graphSequence!.magic!.targetSec).toBe(15);
    expect(promptNode(host).querySelector(".prod-graph-seq-magic-warn")!.textContent).toContain("Short clips makes clips up to 10 s");
    expect(host.querySelector('[data-id="videogen"] .prod-graph-seq-length-warn')!.textContent).toContain("Short clips makes clips up to 10 s");
  });
});

// A real click focuses the button it lands on, and the toggle and Regenerate
// sit inside the prompt node, whose box keeps its own draft while the node
// holds focus. These run with focus inside the node, as in the app.
describe("the prompt box shows the mode's text even while the node holds focus", () => {
  const box = (host: HTMLElement) => promptNode(host).querySelector(".prompt-content-editor") as HTMLElement;

  it("a prompt written while focus is on the toggle shows in the box, and a blur doesn't write the old text back", async () => {
    const host = await renderCanvas();
    writeImpl = async (o) => {
      // The written prompt lands while focus is inside the node.
      modeButton(host, "Magic Sequence Prompt").focus();
      return { prompt: MAGIC_7, referenceIds: ["r1", "c1"], targetSec: o.targetSec, writtenAt: "2026-12-15T12:00:00.000Z" };
    };
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    expect(promptNode(host).contains(document.activeElement)).toBe(true);
    expect(box(host).textContent).toContain("The boat pulls away.");
    // Focus leaves the node: the saved prompt is still the written one.
    await act(async () => { (document.activeElement as HTMLElement).blur(); await new Promise((r) => setTimeout(r, 5)); });
    expect(vid0().prompt).toBe(MAGIC_7);
  });

  it("switching with focus on the toggle shows the other mode's text", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    const scenes = modeButton(host, "Scene References");
    scenes.focus();
    await click(scenes);
    expect(box(host).textContent).toContain("Dawn light");
    expect(box(host).textContent).not.toContain("The boat pulls away.");
    const magic = modeButton(host, "Magic Sequence Prompt");
    magic.focus();
    await click(magic);
    expect(box(host).textContent).toContain("The boat pulls away.");
    await act(async () => { (document.activeElement as HTMLElement).blur(); await new Promise((r) => setTimeout(r, 5)); });
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(latest.graph!.graphSequence!.parked!.scenes!.prompt).toBe(VISUALS);
  });

  it("text typed and not yet saved stays with the mode it was typed in", async () => {
    const host = await renderCanvas();
    const ed = box(host);
    ed.focus();
    await act(async () => {
      // Prose typed after the chip (the chip stays, so nothing publishes live).
      const chip = ed.querySelector(".prompt-tag-chip") as HTMLElement;
      const after = chip.nextSibling as Text;
      after.textContent = " in fog, rain on the boards.";
      ed.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 5));
    });
    // Plain prose waits for a blur; a click on the toggle is no blur.
    const magic = modeButton(host, "Magic Sequence Prompt");
    magic.focus();
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(vid0().prompt).toBe(VISUALS);
    await click(magic);
    typeLength("7");
    await confirmDialog();
    expect(latest.graph!.graphSequence!.parked!.scenes!.prompt).toContain("rain on the boards");
    expect(vid0().prompt).toBe(MAGIC_7);
    expect(box(host).textContent).not.toContain("rain on the boards");
    const scenes = modeButton(host, "Scene References");
    scenes.focus();
    await click(scenes);
    expect(vid0().prompt).toContain("rain on the boards");
    expect(box(host).textContent).toContain("rain on the boards");
  });

  it("the timecode check follows the text as it is typed, before it is saved", async () => {
    const host = await renderCanvas();
    await click(modeButton(host, "Magic Sequence Prompt"));
    typeLength("7");
    await confirmDialog();
    const ed = box(host);
    ed.focus();
    await act(async () => {
      const last = [...ed.childNodes].filter((n) => n.nodeType === 3).at(-1) as Text;
      last.textContent = `${last.textContent}
[0:07–0:09] Fade out.`;
      ed.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 5));
    });
    // Plain typing is saved on blur; the check already reads it.
    expect(vid0().prompt).toBe(MAGIC_7);
    const check = promptNode(host).querySelector(".prod-graph-seq-magic-check")!;
    expect(check.classList.contains("warn")).toBe(true);
    expect(check.textContent).toContain("The timecodes end at 0:09; the sequence is 0:07.");
  });
});
