/**
 * Default Models (Settings > Models & Providers > Default Models): the model
 * each generator starts on, per media provider.
 *
 * Covered here: what a default may be and which models a row offers; the
 * store; the team's file (`defaults.mediaModels`: written once, written again
 * when the team changes it, cleared when the team takes it away); what a
 * picker is handed (the default over the last model used, never another
 * provider's); and the rows in Settings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-default-models-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8"),
  },
}));

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ModelSurface, OpenArtModelChoice } from "../src/shared/ipc.js";
import {
  DEFAULT_MODEL_PROVIDERS,
  DEFAULT_MODEL_ROWS,
  cleanDefaultMediaModels,
  defaultModelPool,
  listedDefaults,
  type DefaultMediaModelsView,
  type DefaultModelChoices,
  type DefaultModelRow,
} from "../src/shared/default-models.js";
import { parseTeamSettings, type TeamSettings } from "../src/shared/team-settings.js";
import { ipcContract } from "../src/shared/ipc.js";
import { DefaultMediaModelsField } from "../src/renderer/src/components/settings/sections/DefaultMediaModelsField.js";
import { SettingsProvider } from "../src/renderer/src/components/settings/context.js";
import { buildSettingsRegistry } from "../src/renderer/src/components/settings/registry.js";
import { matchSections } from "../src/renderer/src/components/settings/search.js";
import { resolveSuiteModel, suiteModeRow } from "../src/renderer/src/features/suite/suite-models.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SEEDANCE = "higgsfield-cli:seedance_2_5";
const ROW_IDS = DEFAULT_MODEL_ROWS.map((r) => r.id);

function model(id: string, over: Partial<OpenArtModelChoice> = {}): OpenArtModelChoice {
  return { id, displayName: id.toUpperCase(), description: "", imageInput: true, videoInput: false, cost: null, ...over };
}
const video = (id: string, surfaces?: ModelSurface[]) => model(id, { videoInput: true, ...(surfaces ? { surfaces } : {}) });

describe("a default", () => {
  it("has eight rows, each a group of pickers", () => {
    expect(ROW_IDS).toEqual(["image", "edit", "upscale", "reference", "character", "video", "editvideo", "tween"]);
    expect(DEFAULT_MODEL_ROWS.filter((r) => r.kind === "video").map((r) => r.id)).toEqual(["video", "editvideo", "tween"]);
    expect(DEFAULT_MODEL_PROVIDERS).toEqual(["openart", "higgsfield-cli", "openart-cli"]);
  });

  it("is a model id for a known provider and row; anything else is dropped", () => {
    expect(cleanDefaultMediaModels({
      "higgsfield-cli": { video: `  ${SEEDANCE} `, image: "auto", edit: "", tween: 7, nonsense: "x" },
      openart: { image: "nano-banana-2" },
      "openart-cli": { video: "   " },
      somebody: { video: "x" },
    })).toEqual({ "higgsfield-cli": { video: SEEDANCE }, openart: { image: "nano-banana-2" } });
    for (const junk of [null, undefined, "x", 3, [], { openart: "x" }, { openart: [] }]) {
      expect(cleanDefaultMediaModels(junk)).toEqual({});
    }
  });
});

describe("the models a row offers", () => {
  const choices = [
    model("img"),
    model("img-edit", { surfaces: ["image:edit"] }),
    model("img-gen", { surfaces: ["image:generate"] }),
    model("up", { surfaces: ["image:upscale"] }),
    video("vid"),
    video("vid-tween", ["video:tween"]),
    video("vid-edit", ["video:editnode"]),
  ];
  const caps = { endFrame: ["vid", "vid-tween"], videoEdit: ["vid", "vid-edit", "img"], upscale: ["up", "vid"] };
  const ids = (row: DefaultModelRow) => defaultModelPool(row, choices, caps).map((m) => m.id);

  it("are the ones its pickers offer: by kind, by surface, and by what the provider proves", () => {
    expect(ids("image")).toEqual(["img", "img-gen"]);
    expect(ids("reference")).toEqual(["img", "img-gen"]);
    expect(ids("character")).toEqual(["img", "img-gen"]);
    expect(ids("edit")).toEqual(["img", "img-edit"]);
    expect(ids("upscale")).toEqual(["up"]); // an image model the provider upscales with
    expect(ids("video")).toEqual(["vid"]);
    expect(ids("editvideo")).toEqual(["vid", "vid-edit"]); // on the Edit Video surface and takes a video
    expect(ids("tween")).toEqual(["vid", "vid-tween"]); // has a slot for an end frame
  });

  it("a default its row does not offer is passed over", () => {
    expect(listedDefaults({ image: "img", edit: "img-gen", video: "gone", tween: "vid-tween", upscale: "img" }, choices, caps))
      .toEqual({ image: "img", tween: "vid-tween" });
  });
});

describe("the defaults in the user's settings", () => {
  beforeEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });
  const fresh = async () => {
    vi.resetModules();
    return import("../src/main/settings.js");
  };
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));

  it("are kept per provider and per row, and taken away one at a time", async () => {
    const s = await fresh();
    expect(s.getDefaultMediaModels()).toEqual({});
    s.setDefaultMediaModel("higgsfield-cli", "video", SEEDANCE);
    s.setDefaultMediaModel("higgsfield-cli", "image", "higgsfield-cli:gpt_image_2_5");
    s.setDefaultMediaModel("openart", "video", "kling-3");
    expect(onDisk().defaultMediaModels).toEqual({
      "higgsfield-cli": { image: "higgsfield-cli:gpt_image_2_5", video: SEEDANCE },
      openart: { video: "kling-3" },
    });

    const again = await fresh();
    expect(again.getDefaultMediaModels()["higgsfield-cli"]).toEqual({ image: "higgsfield-cli:gpt_image_2_5", video: SEEDANCE });
    again.setDefaultMediaModel("higgsfield-cli", "image", null);
    again.setDefaultMediaModel("openart", "video", "auto"); // "auto" names no model: the same as none
    expect(again.getDefaultMediaModels()).toEqual({ "higgsfield-cli": { video: SEEDANCE } });
  });

  it("a provider or a row that does not exist is not written", async () => {
    const s = await fresh();
    s.setDefaultMediaModel("somebody", "video", "x");
    s.setDefaultMediaModel("openart", "nonsense", "x");
    expect(s.getDefaultMediaModels()).toEqual({});
    expect(fs.existsSync(path.join(dataDir, "settings.json"))).toBe(false);
  });

  it("the last model used for Upscale is kept when Cascade closes, like the others", async () => {
    const s = await fresh();
    s.setMediaDefault("upscale", { model: "up" });
    s.setMediaDefault("nonsense", { model: "x" });
    const again = await fresh();
    expect(again.getMediaDefaults().upscale?.model).toBe("up");
    expect(again.getMediaDefaults().nonsense).toBeUndefined();
  });
});

describe("the team's defaults", () => {
  beforeEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });
  const fresh = async () => {
    vi.resetModules();
    return import("../src/main/settings.js");
  };
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
  const file = (mediaModels: unknown, published = "2026-12-09T10:00:00.000Z") =>
    JSON.stringify({ format: 1, published, defaults: mediaModels === undefined ? {} : { mediaModels }, locked: {} });
  const team = (mediaModels: unknown, published?: string) => parseTeamSettings(file(mediaModels, published)) as TeamSettings;

  it("are read from the team's file, cleaned like the user's own", () => {
    expect(team({ "higgsfield-cli": { video: SEEDANCE, nonsense: "x" }, somebody: { video: "x" } }).defaults)
      .toEqual({ mediaModels: { "higgsfield-cli": { video: SEEDANCE } } });
    // An older file names no image and video defaults: nothing to apply.
    expect(team(undefined).defaults).toEqual({});
    // Of the wrong kind, the whole file is refused: never half applied.
    expect(parseTeamSettings(file("seedance"))).toBeNull();
    expect(parseTeamSettings(file([SEEDANCE]))).toBeNull();
  });

  it("each is written once, and again only after the team changes it", async () => {
    const s = await fresh();
    s.setDefaultMediaModel("higgsfield-cli", "image", "higgsfield-cli:mine");
    s.setTeam(team({ "higgsfield-cli": { video: SEEDANCE } }), false);
    expect(s.getDefaultMediaModels()).toEqual({ "higgsfield-cli": { image: "higgsfield-cli:mine", video: SEEDANCE } });
    expect(s.getTeamDefaultMediaRows()).toEqual({ "higgsfield-cli": ["video"] });

    // The user chooses another model: the same team file, read again at the next start, leaves that alone.
    s.setDefaultMediaModel("higgsfield-cli", "video", "higgsfield-cli:kling_3");
    const again = await fresh();
    again.setTeam(team({ "higgsfield-cli": { video: SEEDANCE } }, "2026-12-09T11:00:00.000Z"), false);
    expect(again.getDefaultMediaModels()["higgsfield-cli"]?.video).toBe("higgsfield-cli:kling_3");
    expect(again.getTeamDefaultMediaRows()).toEqual({}); // no longer the team's value

    // So does "No default".
    again.setDefaultMediaModel("higgsfield-cli", "video", null);
    again.setTeam(team({ "higgsfield-cli": { video: SEEDANCE } }, "2026-12-09T12:00:00.000Z"), false);
    expect(again.getDefaultMediaModels()["higgsfield-cli"]?.video).toBeUndefined();

    // The team changes it: the new one is written, and the user's own row is untouched.
    again.setTeam(team({ "higgsfield-cli": { video: "higgsfield-cli:veo_3" } }), false);
    expect(again.getDefaultMediaModels()).toEqual({ "higgsfield-cli": { image: "higgsfield-cli:mine", video: "higgsfield-cli:veo_3" } });
  });

  it("one the team takes away is cleared while it is still the team's value, and kept once it is the user's own", async () => {
    const s = await fresh();
    s.setTeam(team({ "higgsfield-cli": { video: SEEDANCE, image: "higgsfield-cli:gpt_image_2_5" } }), false);
    s.setDefaultMediaModel("higgsfield-cli", "image", "higgsfield-cli:mine");
    s.setTeam(team({}), false);
    expect(s.getDefaultMediaModels()).toEqual({ "higgsfield-cli": { image: "higgsfield-cli:mine" } });
    expect(Object.keys(onDisk().teamDefaultsApplied ?? {}).filter((k) => k.startsWith("mediaModels."))).toEqual([]);
    // Taken away, a later return of the same default is a change again.
    s.setTeam(team({ "higgsfield-cli": { video: SEEDANCE } }), false);
    expect(s.getDefaultMediaModels()["higgsfield-cli"]?.video).toBe(SEEDANCE);
  });

  it("a file without the name leaves the user's own defaults alone and writes nothing", async () => {
    const s = await fresh();
    s.setDefaultMediaModel("openart", "video", "kling-3");
    const before = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
    s.setTeam(team(undefined), false);
    expect(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8")).toBe(before);
    expect(s.getTeamDefaultMediaRows()).toEqual({});
  });

  it("nothing applies on the computer that makes the team's settings", async () => {
    const s = await fresh();
    s.setDefaultMediaModel("higgsfield-cli", "video", "higgsfield-cli:mine");
    s.setTeam(team({ "higgsfield-cli": { video: SEEDANCE, tween: SEEDANCE } }), true);
    expect(s.getDefaultMediaModels()).toEqual({ "higgsfield-cli": { video: "higgsfield-cli:mine" } });
    expect(s.getTeamDefaultMediaRows()).toEqual({});
    expect(onDisk().teamDefaultsApplied).toBeUndefined();
  });
});

describe("what a picker starts on", () => {
  type Api = Record<string, unknown>;
  const g = globalThis as Record<string, unknown>;
  const win = g.window as { dispatchEvent(e: Event): boolean };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  /** A fresh copy of the module (its memory is per window), over `api`. */
  const load = async (api: Api) => {
    vi.resetModules();
    g.cascade = api;
    return import("../src/renderer/src/components/production/media-defaults.js");
  };
  const view = (effective: DefaultMediaModelsView["effective"], active: DefaultMediaModelsView["active"] = "higgsfield-cli"): DefaultMediaModelsView =>
    ({ active, models: {}, effective, team: {} });
  const lastUsed = { video: { model: "last-vid", resolution: "720p", durationSec: 8 }, image: { model: "last-img" } };

  it("is the default of Settings, in place of the last model used; the rest of what was last used stays", async () => {
    const m = await load({ getMediaDefaults: async () => lastUsed, setMediaDefault: async () => {}, getDefaultMediaModels: async () => view({ video: SEEDANCE, editvideo: "higgsfield-cli:edit_1" }) });
    await m.primeMediaDefaults();
    expect(m.getMediaDefault("video")).toEqual({ model: SEEDANCE, resolution: "720p", durationSec: 8 });
    expect(m.getMediaDefault("image")).toEqual({ model: "last-img" }); // a row with no default: as before
    expect(m.getMediaDefault("editvideo")).toEqual({ model: "higgsfield-cli:edit_1" });
    expect(m.getMediaDefault("tween")).toBeUndefined();
  });

  it("checked against a list: the default, else the last model used, else the caller's own", async () => {
    const m = await load({ getMediaDefaults: async () => lastUsed, setMediaDefault: async () => {}, getDefaultMediaModels: async () => view({ video: SEEDANCE }) });
    await m.primeMediaDefaults();
    expect(m.rememberedModel("video", ["a", SEEDANCE, "last-vid"], "a")).toBe(SEEDANCE);
    expect(m.rememberedModel("video", ["a", "last-vid"], "a")).toBe("last-vid");
    expect(m.rememberedModel("video", ["a", "b"], "a")).toBe("a");
    expect(m.rememberedModel("editvideo", ["a"], "a")).toBe("a"); // the Edit Video node keeps no "last used"
  });

  it("choosing another model in a picker does not move the default", async () => {
    const saved: unknown[] = [];
    const m = await load({ getMediaDefaults: async () => lastUsed, setMediaDefault: async (...a: unknown[]) => { saved.push(a); }, getDefaultMediaModels: async () => view({ video: SEEDANCE }) });
    await m.primeMediaDefaults();
    m.rememberMediaDefault("video", { model: "higgsfield-cli:kling_3" });
    expect(saved).toEqual([["video", { model: "higgsfield-cli:kling_3" }]]);
    expect(m.getMediaDefault("video")?.model).toBe(SEEDANCE);
  });

  it("another provider's default is never handed out: it goes at once on a switch, and the new provider's is read", async () => {
    let now = view({ video: SEEDANCE });
    const m = await load({ getMediaDefaults: async () => lastUsed, setMediaDefault: async () => {}, getDefaultMediaModels: async () => now });
    await m.primeMediaDefaults();
    expect(m.getMediaDefault("video")?.model).toBe(SEEDANCE);

    now = view({ video: "kling-3" }, "openart");
    win.dispatchEvent(new Event("cascade:media-provider-changed"));
    expect(m.getMediaDefault("video")?.model).toBe("last-vid"); // before the answer: the last model used
    await tick();
    expect(m.getMediaDefault("video")?.model).toBe("kling-3");
  });

  it("follows a change made in Settings or by the team (the broadcast every window gets)", async () => {
    let now = view({});
    let changed = () => {};
    const m = await load({
      getMediaDefaults: async () => lastUsed, setMediaDefault: async () => {}, getDefaultMediaModels: async () => now,
      onModelsChanged: (cb: () => void) => { changed = cb; return () => {}; },
    });
    await m.primeMediaDefaults();
    expect(m.getMediaDefault("video")?.model).toBe("last-vid");
    now = view({ video: SEEDANCE });
    changed();
    await tick();
    expect(m.getMediaDefault("video")?.model).toBe(SEEDANCE);
  });

  it("works as before where the defaults cannot be asked for", async () => {
    const m = await load({ getMediaDefaults: async () => lastUsed, setMediaDefault: async () => {} });
    await m.primeMediaDefaults();
    expect(m.getMediaDefault("video")?.model).toBe("last-vid");
    const none = await load({});
    await none.primeMediaDefaults();
    expect(none.getMediaDefault("video")).toBeUndefined();
  });

  it("Image Suite: a draft with no usable model starts on the mode's default, then the first in its list", () => {
    const pool = [model("a"), model("b"), model("c")];
    expect(resolveSuiteModel("b", pool, "c")).toBe("b"); // the draft's own pick stays
    expect(resolveSuiteModel("", pool, "c")).toBe("c");
    expect(resolveSuiteModel("higgsfield-cli:gone", pool, "c")).toBe("c");
    expect(resolveSuiteModel("", pool, "not-listed")).toBe("a");
    expect(resolveSuiteModel("", pool)).toBe("a");
    expect(resolveSuiteModel("", [], "c")).toBe("");
    expect([suiteModeRow("generate"), suiteModeRow("edit"), suiteModeRow("upscale")]).toEqual(["reference", "edit", "upscale"]);
  });
});

describe("Settings > Default Models", () => {
  const gWin = (globalThis as unknown as { window: Record<string, unknown> }).window;
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const NO_TEAM = { published: null, locked: false, lockedLlm: [], makesHere: false };

  const rows = (over: Partial<DefaultModelChoices["rows"]> = {}): DefaultModelChoices["rows"] => ({
    ...(Object.fromEntries(ROW_IDS.map((id) => [id, []])) as unknown as DefaultModelChoices["rows"]),
    ...over,
  });
  const CHOICES: DefaultModelChoices[] = [
    { provider: "openart", displayName: "OpenArt", connected: false, rows: rows() },
    {
      provider: "higgsfield-cli", displayName: "Higgsfield CLI", connected: true,
      rows: rows({
        image: [{ id: "higgsfield-cli:gpt_image_2_5", displayName: "GPT Image 2.5" }],
        video: [{ id: "higgsfield-cli:kling_3", displayName: "Kling 3" }, { id: SEEDANCE, displayName: "Seedance 2.5" }],
      }),
    },
    { provider: "openart-cli", displayName: "OpenArt CLI", connected: true, rows: rows({ video: [{ id: "openart-cli:kling-3", displayName: "Kling 3" }] }) },
  ];
  const VIEW: DefaultMediaModelsView = {
    active: "higgsfield-cli",
    models: { "higgsfield-cli": { video: SEEDANCE, image: "higgsfield-cli:gone" }, openart: { video: "kling-3" } },
    effective: { video: SEEDANCE },
    team: { "higgsfield-cli": ["video"] },
  };

  async function mount(api: Record<string, unknown>) {
    gWin.cascade = { getTeam: async () => NO_TEAM, onTeamChanged: () => () => {}, ...api };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const errors: (string | null)[] = [];
    await act(async () => {
      root.render(createElement(SettingsProvider, {
        value: { view: {}, refresh: async () => {}, query: "", error: null, setError: (e: string | null) => { errors.push(e); }, setDirty: () => {}, registerSaver: () => {} } as never,
        children: createElement(DefaultMediaModelsField),
      }));
    });
    await flush();
    const select = (key: string) => container.querySelector(`select[data-default-model="${key}"]`) as HTMLSelectElement;
    return { container, select, errors, close: async () => { await act(async () => { root.unmount(); }); document.body.removeChild(container); } };
  }
  const choose = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("lists each provider, the one in use first, with a dropdown per row", async () => {
    const { container, select, close } = await mount({ getDefaultMediaModels: async () => VIEW, defaultModelChoices: async () => CHOICES });
    const blocks = Array.from(container.querySelectorAll("[data-default-models-provider]")).map((b) => b.getAttribute("data-default-models-provider"));
    expect(blocks).toEqual(["higgsfield-cli", "openart", "openart-cli"]);
    expect(container.querySelector('[data-default-models-provider="higgsfield-cli"]')?.tagName).toBe("DIV"); // open
    expect(container.querySelector('[data-default-models-provider="openart"]')?.tagName).toBe("DETAILS");
    expect(container.querySelector('[data-default-models-provider="higgsfield-cli"] .default-models-name')?.textContent).toContain("in use");
    for (const provider of DEFAULT_MODEL_PROVIDERS) {
      expect(container.querySelectorAll(`select[data-default-model^="${provider}:"]`).length).toBe(8);
    }
    const video = select("higgsfield-cli:video");
    expect(video.value).toBe(SEEDANCE);
    expect(Array.from(video.options).map((o) => [o.value, o.textContent])).toEqual([
      ["", "No default"], ["higgsfield-cli:kling_3", "Kling 3"], [SEEDANCE, "Seedance 2.5"],
    ]);
    // A row the provider has no model for.
    expect(select("higgsfield-cli:tween").disabled).toBe(true);
    expect(select("higgsfield-cli:tween").options[0].textContent).toBe("No model for this");
    await close();
  });

  it("a choice reaches the store, and No default takes it away", async () => {
    const set = vi.fn(async () => {});
    const { select, close } = await mount({ getDefaultMediaModels: async () => VIEW, defaultModelChoices: async () => CHOICES, setDefaultMediaModel: set });
    await choose(select("higgsfield-cli:video"), "higgsfield-cli:kling_3");
    expect(set).toHaveBeenLastCalledWith("higgsfield-cli", "video", "higgsfield-cli:kling_3");
    expect(select("higgsfield-cli:video").value).toBe("higgsfield-cli:kling_3");
    await choose(select("higgsfield-cli:video"), "");
    expect(set).toHaveBeenLastCalledWith("higgsfield-cli", "video", null);
    expect(select("higgsfield-cli:video").value).toBe("");
    await choose(select("openart-cli:video"), "openart-cli:kling-3");
    expect(set).toHaveBeenLastCalledWith("openart-cli", "video", "openart-cli:kling-3");
    await close();
  });

  it("a default the provider does not list now is shown as such; a provider that is not connected keeps its defaults but cannot change them", async () => {
    const { container, select, close } = await mount({ getDefaultMediaModels: async () => VIEW, defaultModelChoices: async () => CHOICES });
    const image = select("higgsfield-cli:image");
    expect(image.value).toBe("higgsfield-cli:gone");
    expect(image.selectedOptions[0].textContent).toBe("higgsfield-cli:gone (not listed)");
    expect(image.disabled).toBe(false);
    expect(image.parentElement?.textContent).toContain("does not list this model here now");

    const openart = container.querySelector('[data-default-models-provider="openart"]')!;
    expect(openart.textContent).toContain("OpenArt is not connected");
    expect(openart.querySelector("summary")?.textContent).toContain("not connected · 1 default");
    expect(select("openart:video").value).toBe("kling-3");
    expect(Array.from(openart.querySelectorAll("select")).every((s) => (s as HTMLSelectElement).disabled)).toBe(true);
    await close();
  });

  it("says which defaults are the team's, and on the computer that makes the team's settings, where they go", async () => {
    const member = await mount({ getDefaultMediaModels: async () => VIEW, defaultModelChoices: async () => CHOICES });
    const marks = Array.from(member.container.querySelectorAll(".default-models-team"));
    expect(marks.length).toBe(1);
    expect(marks[0].parentElement?.textContent).toContain("Video");
    expect(member.container.querySelector(".team-set")?.textContent).toContain("your team's default. You can choose another.");
    await member.close();

    const maker = await mount({
      getDefaultMediaModels: async () => ({ ...VIEW, team: {} }), defaultModelChoices: async () => CHOICES,
      getTeam: async () => ({ ...NO_TEAM, published: "2026-12-09T10:00:00.000Z", makesHere: true }),
    });
    expect(maker.container.querySelector(".default-models-team")).toBeNull();
    expect(maker.container.querySelector(".team-set")?.textContent).toContain("This computer makes your team's settings.");
    await maker.close();
  });

  it("is read again when a default, the provider in use or the model lists change", async () => {
    let now = VIEW;
    let changed = () => {};
    const { container, select, close } = await mount({
      getDefaultMediaModels: async () => now, defaultModelChoices: async () => CHOICES,
      onModelsChanged: (cb: () => void) => { changed = cb; return () => {}; },
    });
    now = { ...VIEW, active: "openart-cli", models: { "openart-cli": { video: "openart-cli:kling-3" } }, team: {} };
    await act(async () => { changed(); });
    await flush();
    expect(container.querySelector("[data-default-models-provider]")?.getAttribute("data-default-models-provider")).toBe("openart-cli");
    expect(select("openart-cli:video").value).toBe("openart-cli:kling-3");
    expect(select("higgsfield-cli:video").value).toBe("");
    await close();
  });

  it("is not there where the defaults cannot be asked for (an older preload)", async () => {
    const { container, close } = await mount({});
    expect(container.textContent).toBe("");
    await close();
  });

  it("is the section that was Default LLM: same place, and the old name still finds it", () => {
    const registry = buildSettingsRegistry();
    const section = registry.flatMap((c) => c.sections).find((s) => s.id === "models")!;
    expect(section.title).toBe("Default Models");
    expect(section.category).toBe("models");
    expect(section.owns).toEqual(["model"]);
    const found = (q: string) => matchSections(registry, q).flatMap((group) => group.sections.map((s) => s.section.id));
    for (const q of ["default models", "default llm", "seedance", "starting model"]) expect(found(q)).toContain("models");
    expect(found("default models")[0]).toBe("models");
  });
});

describe("default models wiring", () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  const main = read("../src/main/index.ts");

  it("the renderer can read the defaults, set one, and ask what each row offers", () => {
    expect(ipcContract["settings:getDefaultMediaModels"]).toEqual({ method: "getDefaultMediaModels", kind: "invoke" });
    expect(ipcContract["settings:setDefaultMediaModel"]).toEqual({ method: "setDefaultMediaModel", kind: "invoke" });
    expect(ipcContract["media:defaultModelChoices"]).toEqual({ method: "defaultModelChoices", kind: "invoke" });
    for (const channel of ["settings:getDefaultMediaModels", "settings:setDefaultMediaModel", "media:defaultModelChoices"]) {
      expect(main).toContain(`handle("${channel}"`);
    }
  });

  it("a change is told to every window, and what a picker gets is checked against the provider in use", () => {
    expect(main).toMatch(/handle\("settings:setDefaultMediaModel"[\s\S]{0,300}broadcastModelsChanged\(\);/);
    expect(main).toMatch(/const active = resolveProviderId\(settings\.getMediaProvider\(\)\);[\s\S]{0,200}effective: await modelLists\.effectiveDefaults\(active\)/);
  });

  it("the pickers and Settings ask one list: the provider's, as every picker gets it", () => {
    expect(main).toMatch(/handle\("production:openArtModels", async \(\) => \{\s*try \{\s*return await modelLists\.pickerModels\(media\(\), true\);/);
    expect(main).toContain('handle("production:videoEndFrameModels", (): Promise<string[]> => modelLists.endFrameModelIds(media()));');
    expect(main).toContain('handle("production:videoEditModels", (): Promise<string[]> => modelLists.videoEditModelIds(media()));');
    expect(main).toContain('handle("production:imageUpscaleModels", (): Promise<string[]> => modelLists.upscaleModelIds(media()));');
    expect(main).toContain('handle("media:defaultModelChoices", (): Promise<DefaultModelChoices[]> => modelLists.rowChoices());');
    // The Model Customizer's settings are read at each call, so the team's are the ones in force.
    expect(main).toMatch(/createModelLists\(\{\s*providers,\s*activeId: \(\) => resolveProviderId\(settings\.getMediaProvider\(\)\),\s*hidden: settings\.getHiddenMediaModels,\s*kinds: settings\.getModelKindOverrides,\s*surfaces: settings\.getModelSurfaces,\s*order: settings\.getMediaModelOrder,\s*defaults: settings\.getDefaultMediaModels,/);
  });

  it("every request that can come without a model asks for its row's default", () => {
    const count = (re: RegExp) => (main.match(re) ?? []).length;
    // Video: the storyboard's dialog, the Video node, a sequence's Video node.
    expect(count(/await modelOrDefault\("video", opts\?\.model\)/g)).toBe(3);
    expect(count(/await modelOrDefault\("editvideo", opts\?\.model\)/g)).toBe(1); // a sequence's Edit Video node
    expect(count(/await modelOrDefault\("tween", opts\?\.model\)/g)).toBe(1);
    // The Edit Video node: after Genjutsu has taken its own model.
    expect(main).toMatch(/if \(clean\.model === "auto"\) clean\.model = defaultGenjutsuModelId\(genjutsuMode\);[\s\S]{0,700}\} else if \(clean\.model === "auto"\) \{[\s\S]{0,160}clean\.model = \(await defaultModelFor\("editvideo"\)\) \?\? "auto";/);
    // Images: the Edit node and the storyboard's Edit, Upscale, References (an edit when a reference is edited), character sheets, Image Suite.
    expect(count(/namesModel\(opts\?\.model\) \? opts\.model\.trim\(\) : await defaultModelFor\("edit"\)/g)).toBe(1);
    expect(main).toContain('namesModel(model) ? model.trim() : await defaultModelFor("edit")');
    expect(main).toContain('namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor("upscale")');
    expect(main).toContain('await defaultModelFor(typeof opts?.sourceRefId === "string" && opts.sourceRefId ? "edit" : "reference")');
    expect(main).toContain('namesModel(opts?.model) ? opts.model.trim() : await defaultModelFor("character")');
    expect(main).toContain('namesModel(req?.model) ? req.model.trim() : await defaultModelFor(kind === "edit" ? "edit" : kind === "upscale" ? "upscale" : "reference")');
    // The production's own image model comes first; the Image row's default is for a production still on Auto:
    // the storyboard, a style frame, the Image node, the Camera Grid node.
    expect(count(/await imageDefaultFor\(p\)/g)).toBe(4);
    expect(main).toContain("routed.imageGenFn(p, await imageDefaultFor(p), undefined,");
    // No handler is left that fills in "auto" on its own. The one place that still starts on "auto" is the
    // Edit Video node, so Genjutsu can take its own model first (checked above).
    expect(count(/opts\.model\.trim\(\) : "auto"/g)).toBe(1);
    expect(main).not.toMatch(/!== "auto" \? (opts\.)?model\.trim\(\) : undefined/);
  });

  it("Chat's and Mograph's pictures take the Image default first, then the models last used", () => {
    expect(main).toMatch(/lastUsed: \(\) => \{[\s\S]{0,300}const set = settings\.getDefaultMediaModels\(\)\[resolveProviderId\(settings\.getMediaProvider\(\)\)\] \?\? \{\};[\s\S]{0,200}\.\.\.\(\["image", "reference"\] as const\)\.flatMap\(\(row\) => set\[row\] \?\? \[\]\),/);
  });
});

describe("a request that names no model", () => {
  const IMG = "higgsfield-cli:img";
  const UP = "higgsfield-cli:up";
  const KLING = "higgsfield-cli:kling_3";
  const calls: string[] = [];
  const provider = (over: Record<string, unknown> = {}) => ({
    id: "higgsfield-cli",
    displayName: "Higgsfield CLI",
    isAvailable: () => true,
    listModelChoices: async () => { calls.push("list"); return [model(IMG), model(UP), video(SEEDANCE), video(KLING)]; },
    videoEndFrameModels: async () => { calls.push("endFrame"); return [KLING]; },
    videoEditModels: async () => { calls.push("videoEdit"); return [KLING]; },
    imageUpscaleModels: async () => { calls.push("upscale"); return [UP]; },
    prewarm: () => { calls.push("prewarm"); },
    ...over,
  });
  const off = provider({ isAvailable: () => false, listModelChoices: async () => { throw new Error("not connected"); } });
  const lists = async (defaults: Record<string, unknown>, over: Record<string, unknown> = {}) => {
    const { createModelLists } = await import("../src/main/default-models.js");
    calls.length = 0;
    return createModelLists({
      providers: { openart: off, "higgsfield-cli": provider(), "openart-cli": off },
      activeId: () => "higgsfield-cli",
      hidden: () => [], kinds: () => ({}), surfaces: () => ({}), order: () => [],
      defaults: () => defaults,
      ...over,
    } as never);
  };

  it("is sent with its row's default; a request that names a model is sent with that one", async () => {
    const m = await lists({ "higgsfield-cli": { video: SEEDANCE, image: IMG } });
    for (const none of ["auto", "", "  ", undefined, null]) expect(await m.modelOrDefault("video", none)).toBe(SEEDANCE);
    expect(await m.modelOrDefault("video", ` ${KLING} `)).toBe(KLING);
    expect(await m.defaultModelFor("image")).toBe(IMG);
    // A row with no default: as before, the provider's own choice.
    expect(await m.modelOrDefault("tween", "auto")).toBe("auto");
    expect(await m.defaultModelFor("edit")).toBeUndefined();
  });

  it("a default the provider does not list for that row now is not sent", async () => {
    // Seedance has no slot for an end frame here, and does not edit video.
    const m = await lists({ "higgsfield-cli": { tween: SEEDANCE, editvideo: SEEDANCE, upscale: IMG, video: "higgsfield-cli:gone" } });
    expect(await m.modelOrDefault("tween", "auto")).toBe("auto");
    expect(await m.modelOrDefault("editvideo", undefined)).toBe("auto");
    expect(await m.defaultModelFor("upscale")).toBeUndefined();
    expect(await m.modelOrDefault("video", "auto")).toBe("auto");
    // Hidden in the Model Customizer, or moved off the surface: not sent either.
    const hidden = await lists({ "higgsfield-cli": { video: SEEDANCE } }, { hidden: () => [SEEDANCE] });
    expect(await hidden.modelOrDefault("video", "auto")).toBe("auto");
    const moved = await lists({ "higgsfield-cli": { video: SEEDANCE } }, { surfaces: () => ({ [SEEDANCE]: ["video:tween"] }) });
    expect(await moved.modelOrDefault("video", "auto")).toBe("auto");
  });

  it("only the provider in use is asked, and only for what the row needs", async () => {
    const m = await lists({ "higgsfield-cli": { video: SEEDANCE, tween: KLING }, openart: { video: "kling-3" } });
    expect(await m.modelOrDefault("video", "auto")).toBe(SEEDANCE);
    expect(calls).toEqual(["list"]); // no probe for end frames, edits or upscaling
    calls.length = 0;
    expect(await m.modelOrDefault("tween", "auto")).toBe(KLING);
    expect(calls).toEqual(["list", "endFrame"]);
    // With another provider in use, this one's default is not looked at.
    const other = await lists({ "higgsfield-cli": { video: SEEDANCE } }, { activeId: () => "openart-cli" });
    expect(await other.modelOrDefault("video", "auto")).toBe("auto");
    expect(calls).toEqual([]);
  });

  it("stays as it was when the provider's list cannot be read", async () => {
    const down = await lists(
      { "higgsfield-cli": { video: SEEDANCE } },
      { providers: { openart: off, "higgsfield-cli": provider({ listModelChoices: async () => { throw new Error("offline"); } }), "openart-cli": off } }
    );
    expect(await down.modelOrDefault("video", "auto")).toBe("auto");
    const empty = await lists(
      { "higgsfield-cli": { video: SEEDANCE } },
      { providers: { openart: off, "higgsfield-cli": provider({ listModelChoices: async () => [] }), "openart-cli": off } }
    );
    expect(await empty.modelOrDefault("video", "auto")).toBe("auto");
    // A picker is still told the default then: it checks its own list.
    expect(await down.effectiveDefaults("higgsfield-cli")).toEqual({ video: SEEDANCE });
  });

  it("an image request uses the production's own image model first; the Image default is for a production on Auto", async () => {
    const m = await lists({ "higgsfield-cli": { image: IMG } });
    expect(await m.imageDefaultFor({ openArt: { model: "higgsfield-cli:mine" } })).toBeUndefined();
    expect(await m.imageDefaultFor({ openArt: { model: "auto" } })).toBe(IMG);
    expect(await m.imageDefaultFor({})).toBe(IMG);
  });

  it("the pickers are told the defaults their provider lists, and Settings what each row offers", async () => {
    const m = await lists({ "higgsfield-cli": { video: SEEDANCE, tween: SEEDANCE, upscale: UP }, openart: { video: "kling-3" } });
    expect(await m.effectiveDefaults("higgsfield-cli")).toEqual({ video: SEEDANCE, upscale: UP });
    expect(await m.effectiveDefaults("openart")).toEqual({ video: "kling-3" }); // not connected: as saved
    expect(await m.effectiveDefaults("openart-cli")).toEqual({});

    const rows = await m.rowChoices();
    expect(rows.map((r) => [r.provider, r.displayName, r.connected])).toEqual([
      ["openart", "OpenArt", false], ["higgsfield-cli", "Higgsfield CLI", true], ["openart-cli", "OpenArt CLI", false],
    ]);
    const higgs = rows[1].rows;
    expect(higgs.video.map((o) => o.id)).toEqual([SEEDANCE, KLING]);
    expect(higgs.image.map((o) => o.id)).toEqual([IMG, UP]);
    expect(higgs.tween.map((o) => o.id)).toEqual([KLING]);
    expect(higgs.editvideo.map((o) => o.id)).toEqual([KLING]);
    expect(higgs.upscale).toEqual([{ id: UP, displayName: UP.toUpperCase() }]);
    expect(Object.values(rows[0].rows).every((list) => list.length === 0)).toBe(true);
  });

  it("the list a picker gets leaves out hidden models and follows the user's order; only the pickers' own read warms the options", async () => {
    const m = await lists({}, { hidden: () => [UP], order: () => [KLING, IMG] });
    const p = provider();
    calls.length = 0;
    expect((await m.pickerModels(p as never, false)).map((c) => c.id)).toEqual([KLING, IMG, SEEDANCE]);
    expect(calls).toEqual(["list"]);
    await m.pickerModels(p as never, true);
    expect(calls).toEqual(["list", "list", "prewarm"]);
  });
});
