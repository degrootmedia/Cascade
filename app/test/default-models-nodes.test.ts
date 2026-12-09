/**
 * Default Models on the node canvas: a node with no model of its own starts on
 * the default set in Settings for the provider in use, and sends it.
 *
 * "When I add a video generation node, it always defaults to Seedance 2.5."
 * Before this, nothing ever wrote the Video node's "last used" model, so a new
 * Video node always started on the first model in the list. The Edit Video
 * node read no memory at all.
 */
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { GraphVideoNode, MediaDefaultChoice, Production, ProductionShot } from "../src/shared/ipc.js";
import type { DefaultModelPicks } from "../src/shared/default-models.js";
import { NodeGraphModal } from "../src/renderer/src/components/NodeGraphModal.js";
import { primeMediaDefaults } from "../src/renderer/src/components/production/media-defaults.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
(globalThis as Record<string, unknown>).requestAnimationFrame ??= (() => 0) as never;
(globalThis as Record<string, unknown>).cancelAnimationFrame ??= (() => {}) as never;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const KLING = "higgsfield-cli:kling_3";
const VEO = "higgsfield-cli:veo_3";
const SEEDANCE = "higgsfield-cli:seedance_2_5";

/** What Settings holds, as the pickers are told it. */
let defaults: DefaultModelPicks = {};
let lastUsed: Record<string, MediaDefaultChoice> = {};
let editModelIds: string[] = [];

const api = {
  boardThumbnail: async () => null,
  videoModelOptions: async () => null,
  modelOptions: async () => null,
  videoEditModels: async () => editModelIds,
  getMediaDefaults: async () => lastUsed,
  setMediaDefault: async () => {},
  getDefaultMediaModels: async () => ({ active: "higgsfield-cli", models: {}, effective: defaults, team: {} }),
};
// The components read `window.cascade`; the picker memory reads the global.
((globalThis as Record<string, unknown>).window as Record<string, unknown>).cascade = api;
(globalThis as Record<string, unknown>).cascade = api;

const choice = (id: string) => ({ id, displayName: id, description: "", imageInput: true, videoInput: true, cost: null });
const MODELS = [choice(KLING), choice(VEO), choice(SEEDANCE)];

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

/** Open the canvas of a shot with one video node, as Settings stands now. */
async function open(node: Partial<GraphVideoNode>, set: { defaults?: DefaultModelPicks; lastUsed?: Record<string, MediaDefaultChoice>; editModelIds?: string[] } = {}) {
  defaults = set.defaults ?? {};
  lastUsed = set.lastUsed ?? {};
  editModelIds = set.editModelIds ?? [];
  await primeMediaDefaults();
  const runs: unknown[][] = [];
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
      videoModels: MODELS,
      defaultImageModel: "auto",
      defaultImageResolution: "1k",
      onPromptChange: () => {},
      onStyleChange: () => {},
      onToggleBrand: () => {},
      onDropFile: () => {},
      onStyleDetached: () => {},
      onRunImageGen: async () => {},
      onRunVideoGen: async (...a: unknown[]) => { runs.push(a); },
      onRunEditGen: async () => {},
      onRunEditVideo: async (...a: unknown[]) => { runs.push(a); },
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
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); });
  const close = async () => { await act(async () => { root.unmount(); }); document.body.removeChild(host); };
  return { host, runs, close };
}

const videoModel = (host: HTMLElement) => host.querySelector('.prod-graph-videogen select[title="Video model"]') as HTMLSelectElement;
const editVideoModel = (host: HTMLElement) => host.querySelector('.prod-graph-editvideo select[title="Video-edit model"]') as HTMLSelectElement;

describe("a Video node with no model of its own", () => {
  it("starts on the default, and Generate sends it", async () => {
    const { host, runs, close } = await open({}, { defaults: { video: SEEDANCE }, lastUsed: { video: { model: VEO } } });
    expect(videoModel(host).value).toBe(SEEDANCE);
    const go = host.querySelector(".prod-graph-videogen button.prod-graph-gen-go") as HTMLButtonElement;
    await act(async () => { go.click(); });
    expect(runs[0]?.slice(0, 2)).toEqual(["vid0", SEEDANCE]);
    await close();
  });

  it("with no default starts as before: on the last model used, else the first in the list", async () => {
    const last = await open({}, { lastUsed: { video: { model: VEO } } });
    expect(videoModel(last.host).value).toBe(VEO);
    await last.close();
    const first = await open({});
    expect(videoModel(first.host).value).toBe(KLING);
    await first.close();
  });

  it("a default that is not in its list is passed over", async () => {
    const { host, close } = await open({}, { defaults: { video: "higgsfield-cli:gone" } });
    expect(videoModel(host).value).toBe(KLING);
    await close();
  });
});

describe("a node that has a model of its own", () => {
  it("keeps it, whatever the default", async () => {
    const { host, close } = await open({ model: VEO }, { defaults: { video: SEEDANCE } });
    expect(videoModel(host).value).toBe(VEO);
    await close();
  });
});

describe("an Edit Video node", () => {
  it("starts on its own row's default, not the Video row's", async () => {
    const { host, close } = await open({ id: "ev0", mode: "edit", prompt: "grade" }, { defaults: { video: SEEDANCE, editvideo: VEO }, editModelIds: [KLING, VEO, SEEDANCE] });
    expect(editVideoModel(host).value).toBe(VEO);
    await close();
  });

  it("with no default starts on the first model that edits video; a saved model stays", async () => {
    const none = await open({ id: "ev0", mode: "edit", prompt: "grade" }, { defaults: { video: SEEDANCE }, editModelIds: [VEO, SEEDANCE] });
    expect(editVideoModel(none.host).value).toBe(VEO);
    await none.close();
    const saved = await open({ id: "ev0", mode: "edit", prompt: "grade", model: SEEDANCE }, { defaults: { editvideo: VEO }, editModelIds: [KLING, VEO, SEEDANCE] });
    expect(editVideoModel(saved.host).value).toBe(SEEDANCE);
    await saved.close();
  });
});
