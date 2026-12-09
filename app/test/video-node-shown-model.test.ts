/**
 * A video node's resolution list, length choices and Advanced options are
 * those of the model its dropdown SHOWS.
 *
 * The dropdown shows the node's own pick, or the first listed model when that
 * pick is not on offer (saved under another provider, or hidden since). The
 * video generation node and the in-betweener timeline used to read their
 * options for the pick instead: a node saved on OpenArt's 480p-only draft
 * model showed "MAGI-2" with a locked "480p" under the Higgsfield CLI, though
 * Magi 2 lists 1080p only.
 *
 * Also here: "this model has no options" is believed for a minute, not for
 * the session. It is also what a lookup that failed for a moment looks like.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { GraphVideoNode, Production, ProductionShot, VideoModelOptions } from "../src/shared/ipc.js";
import { NodeGraphModal } from "../src/renderer/src/components/NodeGraphModal.js";
import { TweenTimelineModal } from "../src/renderer/src/components/TweenTimelineModal.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const MAGI = "higgsfield-cli:magi_2";
const SEEDANCE = "higgsfield-cli:seedance_2_0";
const FLAKY = "higgsfield-cli:flaky_1";
/** OpenArt's draft-only model: not offered while the Higgsfield CLI is the provider. */
const OPENART_DRAFT = "byte-plus-seedance-2-5-draft";
const GENERIC = ["480p", "720p", "1080p"];

/** What the provider answers per model; `null` = "no options" (also what a
 *  lookup that failed looks like to the window). */
const answers: Record<string, VideoModelOptions | null> = {
  [MAGI]: { resolutions: ["1080p"], durations: [], durationRange: {} },
  [SEEDANCE]: { resolutions: ["480p", "720p", "1080p", "4k"], durations: [], durationRange: {} },
  [FLAKY]: null,
};
const asked: string[] = [];

const gWin = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
gWin.cascade = {
  boardThumbnail: async () => null,
  videoModelOptions: async (model: string) => {
    asked.push(model);
    return answers[model] ?? null;
  },
  modelOptions: async () => null,
  videoEditModels: async () => [],
};

const choice = (id: string, displayName: string) => ({ id, displayName, description: "", imageInput: true, videoInput: true, cost: null });

function makeProd(shot: Partial<ProductionShot>): Production {
  return {
    meta: { id: "p1", name: "T" },
    currentStep: 3,
    openArt: { model: "auto", resolution: "1k" },
    styles: [],
    characters: [],
    products: [],
    references: [],
    scenes: [{ number: 1, title: "S", shots: [{ id: "s1", number: "0100", audio: "", visual: "", ...shot }] }],
  } as unknown as Production;
}

function renderGraph(node: Partial<GraphVideoNode>, videoModels: ReturnType<typeof choice>[], onRunVideoGen: (...a: unknown[]) => Promise<void> = async () => {}) {
  const prod = makeProd({ graphVideoNodes: [{ id: "vid0", prompt: "drift", ...node }] as GraphVideoNode[] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(NodeGraphModal, {
      prod,
      shot: prod.scenes[0].shots[0],
      bust: 0,
      prompt: "",
      references: [],
      styles: [],
      styleValue: "",
      includeBrand: false,
      imageModels: [],
      videoModels,
      defaultImageModel: "auto",
      defaultImageResolution: "1k",
      onPromptChange: () => {},
      onStyleChange: () => {},
      onToggleBrand: () => {},
      onDropFile: () => {},
      onStyleDetached: () => {},
      onRunImageGen: async () => {},
      onRunVideoGen,
      onRunEditGen: async () => {},
      onRunEditVideo: async () => {},
      onSelectGraphGen: () => {},
      onCycleGraphGen: () => {},
      onGraphField: () => {},
      onPipeImageToVideo: () => {},
      onPipeImageToOutput: () => {},
      onPipeVideoToOutput: () => {},
      onPipeEditToOutput: () => {},
      onPipeRefToOutput: () => {},
      onUnpipeImageGen: () => {},
      onUnpipeImageToVideo: () => {},
      onUnpipeVideoGen: () => {},
      onUnpipeEditGen: () => {},
      onUnpipeOutput: () => {},
      onSaveLayout: () => {},
      onClose: () => {},
    } as never));
  });
  const close = async () => { await act(async () => { root.unmount(); }); document.body.removeChild(host); };
  return { host, close };
}

const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); }); };

/** The video generation node's two selects: [model, resolution]. */
function videoNodeSelects(host: HTMLElement): { model: HTMLSelectElement; resolution: HTMLSelectElement } {
  const node = host.querySelector(".prod-graph-node.prod-graph-videogen")!;
  const model = node.querySelector('select[title="Video model"]') as HTMLSelectElement;
  const resolution = Array.from(node.querySelectorAll("select")).find((s) => s !== model && /resolution|480p only/i.test(s.title)) as HTMLSelectElement;
  return { model, resolution };
}
const optionValues = (s: HTMLSelectElement) => Array.from(s.options).map((o) => o.value);

afterEach(() => {
  vi.restoreAllMocks();
  asked.length = 0;
});

describe("video generation node: options follow the model the dropdown shows", () => {
  it("a saved model that is not listed: the first listed model's own resolutions, not the saved model's", async () => {
    const runs: unknown[][] = [];
    const { host, close } = renderGraph(
      { model: OPENART_DRAFT },
      [choice(MAGI, "MAGI-2"), choice(SEEDANCE, "Seedance 2.0")],
      async (...a) => { runs.push(a); }
    );
    await settle();
    const { model, resolution } = videoNodeSelects(host);
    expect(model.value, "the dropdown shows the first listed model").toBe(MAGI);
    // Magi 2 lists 1080p only. Read for the saved draft model, this was a
    // locked "480p".
    expect(optionValues(resolution)).toEqual(["1080p"]);
    expect(resolution.value).toBe("1080p");
    expect(resolution.disabled, "not locked as a draft model").toBe(false);
    expect(asked, "the shown model was asked for its options").toContain(MAGI);
    expect(asked, "the model that is not shown was not").not.toContain(OPENART_DRAFT);

    // What is sent is what is shown.
    const go = host.querySelector(".prod-graph-node.prod-graph-videogen button.prod-graph-gen-go") as HTMLButtonElement;
    await act(async () => { go.click(); });
    expect(runs.length).toBe(1);
    expect(runs[0].slice(0, 3)).toEqual(["vid0", MAGI, "1080p"]);
    await close();
  });

  it("a listed draft-only model still locks 480p", async () => {
    const { host, close } = renderGraph(
      { model: OPENART_DRAFT },
      [choice(SEEDANCE, "Seedance 2.0"), choice(OPENART_DRAFT, "Seedance 2.5 Draft")]
    );
    await settle();
    const { model, resolution } = videoNodeSelects(host);
    expect(model.value).toBe(OPENART_DRAFT);
    expect(optionValues(resolution)).toEqual(["480p"]);
    expect(resolution.disabled).toBe(true);
    await close();
  });
});

describe("node graph: a model with no options is asked again after a minute", () => {
  it("keeps the generic list for the minute, then shows the model's own list", async () => {
    const real = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
    const models = [choice(FLAKY, "Flaky")];
    const timesAsked = () => asked.filter((m) => m === FLAKY).length;

    // The lookup fails: the generic list.
    let g = renderGraph({ model: FLAKY }, models);
    await settle();
    expect(optionValues(videoNodeSelects(g.host).resolution)).toEqual(GENERIC);
    expect(timesAsked()).toBe(1);
    await g.close();

    // The model answers now, but inside the minute it is not asked again.
    answers[FLAKY] = { resolutions: ["720p"], durations: [], durationRange: {} };
    skew = 30_000;
    g = renderGraph({ model: FLAKY }, models);
    await settle();
    expect(timesAsked()).toBe(1);
    expect(optionValues(videoNodeSelects(g.host).resolution)).toEqual(GENERIC);
    await g.close();

    // After it: asked again, and its own list shows. Kept for the session,
    // this stayed generic until Cascade was restarted.
    skew = 61_000;
    g = renderGraph({ model: FLAKY }, models);
    await settle();
    expect(timesAsked()).toBe(2);
    expect(optionValues(videoNodeSelects(g.host).resolution)).toEqual(["720p"]);
    await g.close();

    // An answer with options is kept: not asked a third time.
    skew = 30 * 60_000;
    g = renderGraph({ model: FLAKY }, models);
    await settle();
    expect(timesAsked()).toBe(2);
    await g.close();
  });
});

describe("in-betweener timeline: options follow the model the dropdown shows", () => {
  it("a saved model that is not listed: the first listed model's resolutions", async () => {
    const resolutionPicks: string[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(createElement(TweenTimelineModal, {
        prodId: "p1",
        shotNumber: "0100",
        refIds: [],
        blocks: [],
        keyframes: [],
        model: OPENART_DRAFT,
        resolution: "480p",
        videoModels: [choice(MAGI, "MAGI-2"), choice(SEEDANCE, "Seedance 2.0")],
        onModelOptions: async (model: string) => answers[model] ?? null,
        onModelSchema: async () => null,
        onModelChange: () => {},
        onResolutionChange: (r: string) => { resolutionPicks.push(r); },
        params: {},
        onParamsChange: () => {},
        onBlocksChange: () => {},
        onRunBlock: async () => {},
        busyBlock: null,
        onStitch: async () => {},
        onUnstitch: async () => {},
        stitching: false,
        stitched: false,
        reencoded: false,
        stitchUrl: null,
        onPipeToOutput: () => {},
        piped: false,
        onClose: () => {},
      } as never));
    });
    await settle();
    const model = host.querySelector('select[title="Video model"]') as HTMLSelectElement;
    const resolution = host.querySelector('select[title="Resolution"]') as HTMLSelectElement;
    expect(model.value).toBe(MAGI);
    // The saved "480p" is not one of Magi 2's: the timeline re-picks the
    // nearest it has. Read for the saved model, the generic list stood and
    // "480p" stayed picked.
    expect(resolutionPicks).toEqual(["1080p"]);
    expect(optionValues(resolution)).not.toContain("720p");
    expect(optionValues(resolution)).toContain("1080p");
    await act(async () => { root.unmount(); });
    document.body.removeChild(host);
  });
});
