/**
 * The animatic shows the storyboard's current primary shot/video per frame.
 *
 * Opens the real workspace on Step 4 and reads the clips off the timeline
 * editor: which file each clip plays, in timeline order.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import type { Production, ProductionShot, ProductionTimeline } from "../src/shared/ipc.js";
import { seedTimelineFromProduction } from "../src/shared/ipc.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

/** A frame whose primary is a generated video (`takes`, `pick` selected). */
const videoFrame = (n: number, takes: string[], pick = 0): ProductionShot => ({
  id: `s${n}`, number: `0${n}00`, audio: "", visual: "", durationSec: 3,
  graphImageGens: [{ path: `boards/s${n}.jpg`, prompt: "", model: "m", at: "" }],
  graphOutputSource: "videogen",
  graphOutputVideoNodeId: "vid0",
  graphVideoNodes: [{ id: "vid0", prompt: "", genIndex: pick, gens: takes.map((path) => ({ path, prompt: "", model: "m", at: "" })) }],
});
/** The same frame before it had a video: its primary is the board still. */
const stillFrame = (n: number): ProductionShot => ({
  id: `s${n}`, number: `0${n}00`, audio: "", visual: "", durationSec: 3,
  graphImageGens: [{ path: `boards/s${n}.jpg`, prompt: "", model: "m", at: "" }],
  graphOutputSource: "imagegen",
});
const emptyFrame = (n: number): ProductionShot => ({ id: `s${n}`, number: `0${n}00`, audio: "", visual: "", durationSec: 3 });

function production(shots: ProductionShot[], timeline?: ProductionTimeline): Production {
  return {
    meta: { id: "p1", name: "Test", folder: "C:/test", createdAt: "2026-01-01", updatedAt: "2026-01-01", stepDone: 3, shotCount: shots.length },
    currentStep: 4,
    visualStyle: "", styles: [], characters: [], products: [], references: [], referenceCategories: [],
    scenes: [{ number: 1, title: "Scene 1", shots }],
    openArt: { model: "auto", resolution: "1k" },
    status: {}, magicEnabled: false, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    assembly: { fps: 24, width: 1920, height: 1080, exportDir: "out/assembly" },
    ...(timeline ? { timeline } : {}),
  } as unknown as Production;
}

let n = 0;
const newId = (p: string): string => `${p}-${++n}`;
let disk: Production;
let saves: Array<{ doc: Production; meta?: { suppress?: boolean } }>;
let host: HTMLElement;
let root: Root;

/** Any API the workspace touches that a test does not care about resolves to nothing. */
function cascadeMock(): unknown {
  const api: Record<string, unknown> = {
    listProductions: async () => [disk.meta],
    loadProduction: async () => structuredClone(disk),
    saveProduction: async (doc: Production, meta?: { suppress?: boolean }) => { disk = structuredClone(doc); saves.push({ doc: disk, meta }); },
    listProxies: async () => ({}),
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [], listOpenArtModels: async () => [], listModels: async () => [], getMcpStatus: async () => [],
    getSettings: async () => ({}), getBoardPrompt: async () => "",
    productionHistoryState: async () => ({ canUndo: false, canRedo: false, depth: 0 }),
  };
  return new Proxy(api, {
    get: (t, key: string) => t[key] ?? (key.startsWith("on") ? () => () => {} : async () => null),
  });
}

async function openAnimatic(): Promise<void> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  await act(async () => { root.render(createElement(ProductionWorkspace, {})); await settle(); });
  await act(async () => { (host.querySelector(".prod-card-open") as HTMLButtonElement).click(); await settle(); });
}
async function closeAnimatic(): Promise<void> {
  await act(async () => { root.unmount(); });
  host.remove();
}

/** What each clip on the timeline shows, left to right ("slate" = no media). */
function shown(): string[] {
  return [...host.querySelectorAll<HTMLElement>(".prod-tl-clip")]
    .sort((a, b) => parseFloat(a.style.left) - parseFloat(b.style.left))
    .map((el) => {
      const src = el.querySelector("video, img")?.getAttribute("src");
      return src ? decodeURIComponent(src.replace("cascade-media://p1/", "").replace(/[#?].*$/, "")) : "slate";
    });
}

beforeEach(() => {
  saves = [];
  (window as unknown as Record<string, unknown>).cascade = cascadeMock();
});
afterEach(closeAnimatic);

describe("animatic vs storyboard", () => {
  it("shows every frame's primary video in storyboard order, and follows a changed primary", async () => {
    disk = production([videoFrame(1, ["v/1-new.mp4", "v/1-old.mp4"]), videoFrame(2, ["v/2-new.mp4", "v/2-old.mp4"], 1), videoFrame(3, ["v/3.mp4"])]);
    await openAnimatic();
    expect(shown()).toEqual(["v/1-new.mp4", "v/2-old.mp4", "v/3.mp4"]);
    await closeAnimatic();

    disk.scenes[0].shots[0] = videoFrame(1, ["v/1-new.mp4", "v/1-old.mp4"], 1);
    await openAnimatic();
    expect(shown()).toEqual(["v/1-old.mp4", "v/2-old.mp4", "v/3.mp4"]);
  });

  it("replaces the old still once a frame's primary is a video, on a timeline saved before that", async () => {
    const saved = seedTimelineFromProduction(production([stillFrame(1), emptyFrame(2), videoFrame(3, ["v/3.mp4"])]), newId);
    disk = production([videoFrame(1, ["v/1.mp4"]), videoFrame(2, ["v/2.mp4"]), videoFrame(3, ["v/3.mp4"])], saved);
    await openAnimatic();
    expect(shown()).toEqual(["v/1.mp4", "v/2.mp4", "v/3.mp4"]);
  });

  it("shows an empty slate, not the previous clip, for a frame that has nothing", async () => {
    const saved = seedTimelineFromProduction(production([videoFrame(1, ["v/1.mp4"]), videoFrame(2, ["v/2.mp4"])]), newId);
    disk = production([emptyFrame(1), stillFrame(2)], saved);
    await openAnimatic();
    expect(shown()).toEqual(["slate", "boards/s2.jpg"]);
  });

  it("keeps following the storyboard's frames and order until the timeline is edited", async () => {
    disk = production([videoFrame(1, ["v/1.mp4"]), videoFrame(2, ["v/2.mp4"])]);
    await openAnimatic();
    expect(saves).toEqual([]); // just looking at the animatic freezes nothing
    await closeAnimatic();

    disk.scenes[0].shots = [videoFrame(2, ["v/2.mp4"]), videoFrame(3, ["v/3.mp4"]), videoFrame(1, ["v/1.mp4"])];
    await openAnimatic();
    expect(shown()).toEqual(["v/2.mp4", "v/3.mp4", "v/1.mp4"]);
  });

  it("saves the refreshed media outside the undo history, so Undo cannot get stuck on it", async () => {
    const saved = seedTimelineFromProduction(production([stillFrame(1)]), newId);
    disk = production([videoFrame(1, ["v/1.mp4"])], saved);
    await openAnimatic();
    expect(saves.map((s) => [s.doc.timeline?.clips[0].srcRel, s.meta?.suppress])).toEqual([["v/1.mp4", true]]);
  });

  it("refreshes the saved timeline on the export step too", async () => {
    const saved = seedTimelineFromProduction(production([stillFrame(1)]), newId);
    disk = { ...production([videoFrame(1, ["v/1.mp4"])], saved), currentStep: 5 };
    await openAnimatic();
    expect(disk.timeline?.clips[0]).toMatchObject({ sourceKind: "video", srcRel: "v/1.mp4" });
  });

  it("plays the clip's own still in the preview monitor, for a shot sequence as well", async () => {
    disk = production([stillFrame(1), stillFrame(2)]);
    disk.shotSequences = [{
      id: "q1", name: "Sequence 01", shotIds: ["s1", "s2"], enabled: true,
      graph: { id: "q1", number: "Sequence 01", audio: "", visual: "", graphOutputSource: "imagegen", graphImageGens: [{ path: "out/seq.jpg", prompt: "", model: "m", at: "" }] },
    }];
    await openAnimatic();
    const monitor = host.querySelector(".prod-animatic-preview img.prod-timeline-thumb");
    expect(monitor?.getAttribute("src")).toBe(`cascade-media://p1/${encodeURIComponent("out/seq.jpg")}`);
  });
});
