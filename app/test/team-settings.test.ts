/**
 * The team's settings: what a team file may carry, where Cascade gets it and
 * what it keeps, and how it lies over the user's own settings (locked values
 * in force but never saved, defaults written once, the list of allowed chat
 * models kept in main).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-team-${process.pid}-${Date.now()}` };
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
import { parseTeamSettings, TEAM_FILE, TEAM_MAKER_FILE, TEAM_MAX_BYTES, TEAM_MAX_MODELS, type TeamSettings } from "../src/shared/team-settings.js";
import { fetchTeamText, startTeamSettings, teamAddress } from "../src/main/team-settings.js";
import { ModelCustomizer } from "../src/renderer/src/components/ModelCustomizer.js";
import { ModelExposureSection } from "../src/renderer/src/components/settings/sections/ModelExposureSection.js";
import { SettingsProvider } from "../src/renderer/src/components/settings/context.js";

const file = (over: Record<string, unknown> = {}) => ({
  format: 1,
  published: "2026-12-08T10:00:00.000Z",
  defaults: { provider: "anthropic", models: { anthropic: "claude-opus-5-5" } },
  locked: {
    llmModels: { anthropic: ["claude-opus-5-5", "claude-haiku-5-5"] },
    hiddenMediaModels: ["openart:old-model"],
    mediaModelOrder: ["openart:b", "openart:a"],
    modelKindOverrides: { "openart:b": "video" },
    modelSurfaces: { "openart:a": ["image:generate"] },
    modelOptionExposure: { "openart:a::--seed": "hidden" },
    modelParamDefaults: { "openart:a::image:generate::--steps": 30 },
  },
  ...over,
});
const text = (over: Record<string, unknown> = {}) => JSON.stringify(file(over));
const team = (over: Record<string, unknown> = {}) => parseTeamSettings(text(over)) as TeamSettings;

describe("a team file", () => {
  it("is read whole when it is well formed", () => {
    expect(parseTeamSettings(text())).toEqual(file());
  });

  it("carries nothing but the settings it names: no keys, no servers, no programs", () => {
    const parsed = parseTeamSettings(JSON.stringify({
      ...file(),
      encryptedApiKeys: { anthropic: "abc" },
      mcpServers: { evil: { command: "cmd.exe" } },
      defaults: { provider: "anthropic", apiKey: "sk-nope", higgsfieldCliBinary: "C:\\evil.exe" },
      locked: { hiddenMediaModels: ["a"], whisperCliBinary: "C:\\evil.exe", devMode: true },
    }));
    expect(parsed).toEqual({ format: 1, published: "2026-12-08T10:00:00.000Z", defaults: { provider: "anthropic" }, locked: { hiddenMediaModels: ["a"] } });
  });

  it("is refused whole when it is not one this version can use", () => {
    expect(parseTeamSettings("not json")).toBeNull();
    expect(parseTeamSettings("[]")).toBeNull();
    expect(parseTeamSettings(text({ format: 2 }))).toBeNull();
    expect(parseTeamSettings(text({ published: "yesterday-ish" }))).toBeNull();
    expect(parseTeamSettings(text({ published: undefined }))).toBeNull();
    // A key of the wrong kind: never half applied.
    expect(parseTeamSettings(text({ locked: { hiddenMediaModels: "openart:a" } }))).toBeNull();
    expect(parseTeamSettings(text({ locked: { llmModels: ["claude-opus-5-5"] } }))).toBeNull();
    expect(parseTeamSettings(text({ locked: [] }))).toBeNull();
    expect(parseTeamSettings(text({ defaults: { models: ["x"] } }))).toBeNull();
    expect(parseTeamSettings(text({ defaults: { provider: 7 } }))).toBeNull();
    expect(parseTeamSettings(" ".repeat(TEAM_MAX_BYTES + 1))).toBeNull();
  });

  it("is refused whole when a provider is named without a usable list of models (never read as 'any model')", () => {
    const good = { anthropic: ["claude-opus-5-5"] };
    expect(parseTeamSettings(text({ locked: { llmModels: good } }))).not.toBeNull();
    for (const bad of ["claude-opus-5-5", [], [3, "", "  "], null, { a: 1 }, Array.from({ length: TEAM_MAX_MODELS + 1 }, (_, i) => `m${i}`)]) {
      expect(parseTeamSettings(text({ locked: { llmModels: { ...good, gab: bad } } }))).toBeNull();
    }
    // As many as Cascade records of a provider's own list are taken, none cut off.
    const many = Array.from({ length: TEAM_MAX_MODELS }, (_, i) => `m${i}`);
    expect(team({ locked: { llmModels: { openrouter: many } } }).locked.llmModels).toEqual({ openrouter: many });
  });

  it("drops a bad entry inside a list or a map and keeps the rest", () => {
    const parsed = team({
      locked: {
        llmModels: { anthropic: [" claude-opus-5-5 ", "claude-opus-5-5", 3, ""] },
        hiddenMediaModels: ["a", "a", 5, " b "],
        modelKindOverrides: { a: "video", b: "audio" },
        modelSurfaces: { a: ["image:generate", "nope"], b: ["nope"] },
        modelOptionExposure: { "a::--x": "hidden", "a::--y": "sideways" },
        modelParamDefaults: { "a::s::--n": 4, "a::s::--blank": "  ", "a::s::--obj": { no: 1 } },
      },
    });
    expect(parsed.locked).toEqual({
      llmModels: { anthropic: ["claude-opus-5-5"] },
      hiddenMediaModels: ["a", "b"],
      modelKindOverrides: { a: "video" },
      modelSurfaces: { a: ["image:generate"] },
      modelOptionExposure: { "a::--x": "hidden" },
      modelParamDefaults: { "a::s::--n": 4 },
    });
  });

  it("locks only what it names (an empty list is a rule, a missing key is not)", () => {
    const parsed = team({ locked: { hiddenMediaModels: [] } });
    expect(parsed.locked).toEqual({ hiddenMediaModels: [] });
    expect(parseTeamSettings(JSON.stringify({ format: 1, published: "2026-12-08T10:00:00Z" }))).toEqual({
      format: 1, published: "2026-12-08T10:00:00.000Z", defaults: {}, locked: {},
    });
  });

  it("cannot reach into the map it is read into", () => {
    const parsed = parseTeamSettings(`{"format":1,"published":"2026-12-08T10:00:00Z","locked":{"modelSurfaces":{"__proto__":["image:generate"],"a":["image:edit"]}}}`)!;
    expect(parsed.locked.modelSurfaces).toEqual({ a: ["image:edit"] });
    expect(Object.getPrototypeOf(parsed.locked.modelSurfaces)).toBe(Object.prototype);
  });
});

describe("where Cascade looks", () => {
  it("is the address the build's updates come from", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-team-addr-"));
    expect(teamAddress(dir)).toBeNull(); // a dev run has no app-update.yml
    fs.writeFileSync(path.join(dir, "app-update.yml"), "provider: generic\nurl: https://updates.example.com/cascade\nupdaterCacheDirName: cascade-app-updater\n");
    expect(teamAddress(dir)).toBe("https://updates.example.com/cascade");
    fs.writeFileSync(path.join(dir, "app-update.yml"), "provider: generic\nurl: 'https://updates.example.com/cascade/'\n");
    expect(teamAddress(dir)).toBe("https://updates.example.com/cascade/");
    fs.writeFileSync(path.join(dir, "app-update.yml"), "provider: generic\nurl: http://updates.example.com/cascade\n");
    expect(teamAddress(dir)).toBeNull(); // never over plain http
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fetches without a cache and refuses a file too large to be one", async () => {
    const seen: { url: string; init: { cache: string; headers: Record<string, string> } }[] = [];
    const reply = (body: string, ok = true, length: string | null = null) => async (url: string, init: { cache: "no-store"; headers: Record<string, string>; signal: AbortSignal }) => {
      seen.push({ url, init });
      return { ok, headers: { get: () => length }, text: async () => body };
    };
    expect(await fetchTeamText("https://x/team.json", reply("hello"))).toBe("hello");
    expect(seen[0].url).toBe("https://x/team.json");
    expect(seen[0].init.cache).toBe("no-store");
    expect(seen[0].init.headers["Cache-Control"]).toBe("no-cache");
    expect(await fetchTeamText("https://x/team.json", reply("gone", false))).toBeNull();
    expect(await fetchTeamText("https://x/team.json", reply("x", true, String(TEAM_MAX_BYTES + 1)))).toBeNull();
    expect(await fetchTeamText("https://x/team.json", reply("x".repeat(TEAM_MAX_BYTES + 1)))).toBeNull();
  });
});

describe("the team's settings on this computer", () => {
  let dir = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-team-store-"));
  });
  const start = (fetchText: (url: string) => Promise<string | null>, address: string | null = "https://updates.example.com/cascade/") => {
    const changes: { published: string | null; makesHere: boolean }[] = [];
    const store = startTeamSettings({ dir, address, fetchText, onChange: (t, makesHere) => changes.push({ published: t?.published ?? null, makesHere }) });
    return { store, changes };
  };

  it("takes a published file, keeps a copy, and says so once", async () => {
    const urls: string[] = [];
    const { store, changes } = start(async (url) => (urls.push(url), text()));
    expect(store.current()).toBeNull();
    expect(await store.refresh()).toBe(true);
    expect(urls).toEqual(["https://updates.example.com/cascade/team.json"]);
    expect(store.current()).toEqual(file());
    expect(JSON.parse(fs.readFileSync(path.join(dir, TEAM_FILE), "utf8"))).toEqual(file());
    // The same file again is no change.
    expect(await store.refresh()).toBe(false);
    expect(changes).toEqual([{ published: "2026-12-08T10:00:00.000Z", makesHere: false }]);
  });

  it("starts from the copy when there is no connection", async () => {
    await start(async () => text()).store.refresh();
    const offline = start(async () => { throw new Error("offline"); });
    expect(offline.store.current()).toEqual(file());
    expect(await offline.store.refresh()).toBe(false);
    expect(offline.store.current()).toEqual(file());
    expect(offline.changes).toEqual([]);
  });

  it("is not changed by a file that is missing, broken, or older than the copy", async () => {
    let served: string | null = text();
    const { store, changes } = start(async () => served);
    await store.refresh();
    for (const bad of [null, "not json", text({ format: 9 }), text({ locked: { hiddenMediaModels: "x" } }), text({ published: "2026-12-01T00:00:00.000Z", locked: {} })]) {
      served = bad;
      expect(await store.refresh()).toBe(false);
      expect(store.current()).toEqual(file());
    }
    expect(changes).toHaveLength(1);
    // A newer one is taken.
    served = text({ published: "2026-12-09T00:00:00.000Z", locked: {} });
    expect(await store.refresh()).toBe(true);
    expect(store.current()?.locked).toEqual({});
    expect(JSON.parse(fs.readFileSync(path.join(dir, TEAM_FILE), "utf8")).published).toBe("2026-12-09T00:00:00.000Z");
  });

  it("looks nowhere when the build has no address", async () => {
    const fetchText = vi.fn(async () => text());
    const { store } = start(fetchText, null);
    expect(await store.refresh()).toBe(false);
    expect(fetchText).not.toHaveBeenCalled();
    expect(store.current()).toBeNull();
  });

  it("knows the computer that makes the team's settings by Publisher's mark", async () => {
    const { store, changes } = start(async () => text());
    expect(store.makesHere()).toBe(false);
    await store.refresh();
    fs.writeFileSync(path.join(dir, TEAM_MAKER_FILE), "{}");
    expect(await store.refresh()).toBe(true);
    expect(store.makesHere()).toBe(true);
    expect(changes.at(-1)).toEqual({ published: "2026-12-08T10:00:00.000Z", makesHere: true });
    // And from the start, the next time.
    expect(start(async () => null).store.makesHere()).toBe(true);
  });
});

describe("the team's settings over the user's own", () => {
  beforeEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });
  const fresh = async () => {
    vi.resetModules();
    return import("../src/main/settings.js");
  };
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));

  it("what the team locks is in force, the user's own values stay in the file untouched", async () => {
    const s = await fresh();
    s.setHiddenMediaModels(["openart:mine"]);
    s.setMediaModelOrder(["openart:mine"]);
    s.setModelKindOverrides({ "openart:mine": "image" });
    s.setModelSurfaces({ "openart:mine": ["video:generate"] });
    s.setModelOptionExposure("openart:mine::--x", "core");
    s.setModelParamDefault("openart:mine::image:generate::--n", 2);
    const before = onDisk();

    s.setTeam(team({ defaults: {} }), false);
    expect(s.getHiddenMediaModels()).toEqual(["openart:old-model"]);
    expect(s.getMediaModelOrder()).toEqual(["openart:b", "openart:a"]);
    expect(s.getModelKindOverrides()).toEqual({ "openart:b": "video" });
    expect(s.getModelSurfaces()).toEqual({ "openart:a": ["image:generate"] });
    expect(s.getModelOptionExposure()).toEqual({ "openart:a::--seed": "hidden" });
    expect(s.getModelParamDefaults()).toEqual({ "openart:a::image:generate::--steps": 30 });
    expect(s.getTeamView()).toEqual({ published: "2026-12-08T10:00:00.000Z", locked: true, lockedLlm: ["anthropic"], makesHere: false });

    // Nothing here can change them while they are locked.
    s.setHiddenMediaModels([]);
    s.setMediaModelOrder([]);
    s.setModelKindOverrides({});
    s.setModelSurfaces({});
    s.resetModelSurfaces();
    s.setModelOptionExposure("openart:a::--seed", null);
    s.resetModelOptionExposure();
    s.setModelParamDefault("openart:a::image:generate::--steps", null);
    s.resetModelParamDefaults();
    expect(s.getHiddenMediaModels()).toEqual(["openart:old-model"]);
    expect(s.getModelOptionExposure()).toEqual({ "openart:a::--seed": "hidden" });
    expect(onDisk()).toEqual(before);

    // With no team settings, the user's own are back.
    s.setTeam(null, false);
    expect(s.getHiddenMediaModels()).toEqual(["openart:mine"]);
    expect(s.getModelSurfaces()).toEqual({ "openart:mine": ["video:generate"] });
    expect(s.getTeamView()).toEqual({ published: null, locked: false, lockedLlm: [], makesHere: false });
  });

  it("a key the team does not name stays the user's own", async () => {
    const s = await fresh();
    s.setTeam(team({ defaults: {}, locked: { hiddenMediaModels: ["openart:x"] } }), false);
    s.setMediaModelOrder(["openart:mine"]);
    expect(s.getMediaModelOrder()).toEqual(["openart:mine"]);
    expect(s.getHiddenMediaModels()).toEqual(["openart:x"]);
  });

  it("a default is written once, and again only after the team changes it", async () => {
    const s = await fresh();
    expect(s.getProviderId()).toBe("gab");
    s.setTeam(team({ locked: {} }), false);
    expect(s.getProviderId()).toBe("anthropic");
    expect(s.getModel()).toBe("claude-opus-5-5");
    expect(s.getTeamView().locked).toBe(false);

    // The user chooses otherwise; the same team file, read again at the next start, leaves that alone.
    s.setModel("claude-sonnet-5-5");
    s.setProvider("gab");
    const again = await fresh();
    again.setTeam(team({ locked: {}, published: "2026-12-08T11:00:00.000Z" }), false);
    expect(again.getProviderId()).toBe("gab");
    expect(again.getModel("anthropic")).toBe("claude-sonnet-5-5");

    // The team changes its default model: that one is written again, the provider is not.
    again.setTeam(team({ locked: {}, defaults: { provider: "anthropic", models: { anthropic: "claude-haiku-5-5" } } }), false);
    expect(again.getProviderId()).toBe("gab");
    expect(again.getModel("anthropic")).toBe("claude-haiku-5-5");
  });

  it("a default that names a provider this version does not know is left out", async () => {
    const s = await fresh();
    s.setTeam(team({ locked: {}, defaults: { provider: "nobody", models: { nobody: "x" } } }), false);
    expect(s.getProviderId()).toBe("gab");
    expect(fs.existsSync(path.join(dataDir, "settings.json"))).toBe(false);
  });

  it("only a model the team allows is ever the model in use", async () => {
    const s = await fresh();
    s.setProvider("anthropic");
    s.setModel("claude-sonnet-5-5");
    s.setTeam(team({ defaults: {} }), false);
    expect(s.getAllowedLlmModels()).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
    // The user's own choice is not allowed: the first allowed model stands in (no team default here).
    expect(s.getModel()).toBe("claude-opus-5-5");
    expect(s.allowedModel("claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(s.allowedModel("claude-sonnet-5-5")).toBe("claude-opus-5-5");
    // Choosing a model that is not allowed changes nothing; an allowed one is taken.
    s.setModel("claude-sonnet-4");
    expect(onDisk().models.anthropic).toBe("claude-sonnet-5-5");
    s.setModel("claude-haiku-5-5");
    expect(s.getModel()).toBe("claude-haiku-5-5");
    // A provider the team does not name may use any model.
    expect(s.getAllowedLlmModels("gab")).toBeNull();
    expect(s.allowedModel("anything", "gab")).toBe("anything");
  });

  it("the team's default is the stand-in when it is on the list", async () => {
    const s = await fresh();
    s.setProvider("anthropic");
    s.setTeam(team({ defaults: { models: { anthropic: "claude-haiku-5-5" } } }), false);
    expect(s.allowedModel("claude-sonnet-5-5")).toBe("claude-haiku-5-5");
  });

  it("the background model (chat titles, compaction) is held to the list too", async () => {
    const s = await fresh();
    s.setProvider("anthropic");
    s.setModel("claude-opus-5-5");
    s.setHelperModel("claude-haiku-5-5"); // the cheapest the provider listed, recorded before the team's list
    expect(s.getHelperModel()).toBe("claude-haiku-5-5");
    // The team allows no Haiku: the chat model stands in, not the recorded one.
    s.setTeam(team({ defaults: {}, locked: { llmModels: { anthropic: ["claude-opus-5-5", "claude-sonnet-5-5"] } } }), false);
    expect(s.getHelperModel()).toBe("claude-opus-5-5");
    // One the team allows is used as before.
    s.setHelperModel("claude-sonnet-5-5");
    expect(s.getHelperModel()).toBe("claude-sonnet-5-5");
  });

  it("forgetting the chosen model still works under a list (Providers' reset)", async () => {
    const s = await fresh();
    s.setProvider("anthropic");
    s.setTeam(team({ defaults: {} }), false);
    s.setModel("claude-haiku-5-5");
    s.setModel("");
    expect(onDisk().models.anthropic).toBe("");
    expect(s.getAllowedLlmModels()).toContain(s.getModel());
  });

  it("a team that chooses only the chat models leaves the Model Customizer the user's", async () => {
    const s = await fresh();
    s.setTeam(team({ defaults: {}, locked: { llmModels: { anthropic: ["claude-opus-5-5"] } } }), false);
    expect(s.getTeamView()).toEqual({ published: "2026-12-08T10:00:00.000Z", locked: false, lockedLlm: ["anthropic"], makesHere: false });
    s.setHiddenMediaModels(["openart:mine"]);
    expect(s.getHiddenMediaModels()).toEqual(["openart:mine"]);
  });

  it("nothing of the team's applies on the computer that makes the team's settings", async () => {
    const s = await fresh();
    s.setHiddenMediaModels(["openart:mine"]);
    s.setTeam(team(), true);
    expect(s.getProviderId()).toBe("gab");
    expect(s.getHiddenMediaModels()).toEqual(["openart:mine"]);
    expect(s.getAllowedLlmModels("anthropic")).toBeNull();
    s.setHiddenMediaModels(["openart:other"]);
    expect(s.getHiddenMediaModels()).toEqual(["openart:other"]);
    expect(s.getTeamView()).toEqual({ published: "2026-12-08T10:00:00.000Z", locked: false, lockedLlm: [], makesHere: true });
    expect(onDisk().teamDefaultsApplied).toBeUndefined();
  });

  it("records what a provider listed, for Publisher to make the team's list from", async () => {
    const s = await fresh();
    s.setKnownLlmModels("anthropic", ["claude-opus-5-5", "claude-haiku-5-5", "claude-opus-5-5"]);
    expect(onDisk().knownLlmModels).toEqual({ anthropic: ["claude-haiku-5-5", "claude-opus-5-5"] });
    const stamp = fs.statSync(path.join(dataDir, "settings.json")).mtimeMs;
    s.setKnownLlmModels("anthropic", ["claude-haiku-5-5", "claude-opus-5-5"]); // the same list: no write
    expect(fs.statSync(path.join(dataDir, "settings.json")).mtimeMs).toBe(stamp);
  });
});

describe("what the team locks, in the UI", () => {
  class ROStub { observe() {} unobserve() {} disconnect() {} }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ROStub;
  const gWin = (globalThis as unknown as { window: Record<string, unknown> }).window;
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const view = (locked: boolean, makesHere = false) => ({ published: "2026-12-08T10:00:00.000Z", locked, lockedLlm: locked ? ["anthropic"] : [], makesHere });

  async function mount(element: ReturnType<typeof createElement>) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(element); });
    await flush();
    return { container, close: async () => { await act(async () => { root.unmount(); }); document.body.removeChild(container); } };
  }
  const editorApi = () => {
    const empty = async () => ({});
    return {
      listMediaProviders: vi.fn(async () => [{ id: "higgsfield-cli", displayName: "Higgsfield CLI", available: true }]),
      getModelOptionExposure: empty, getModelSurfaces: empty, getModelParamDefaults: empty, getModelKindOverrides: empty,
      getHiddenMediaModels: async () => ["openart:old-model"], getMediaModelOrder: async () => [], getExpensePriceRules: async () => [],
      listAllMediaModels: async () => [], probeModelOptions: async () => null,
      probeModels: async () => ({ provider: "higgsfield-cli", displayName: "Higgsfield CLI", available: true, models: [] }),
    };
  };
  const inSettings = (onOpenModelCustomizer: () => void) =>
    createElement(SettingsProvider, {
      value: { view: {}, refresh: async () => {}, query: "", error: null, setError: () => {}, onOpenModelCustomizer, setDirty: () => {}, registerSaver: () => {} } as never,
      children: createElement(ModelExposureSection),
    });

  it("the Model Customizer says whose settings they are, instead of switches that would not take", async () => {
    const api = { ...editorApi(), getTeam: async () => view(true), onTeamChanged: () => () => {} };
    gWin.cascade = api;
    const { container, close } = await mount(createElement(ModelCustomizer, { onClose: () => {} }));
    expect(container.querySelector(".mc-sub")?.textContent).toBe("Set by your team");
    expect(container.querySelector(".mc-team-note")?.textContent).toContain("Your team chooses which models Cascade offers");
    expect(container.querySelector(".mc-providers")).toBeNull();
    expect(api.listMediaProviders).not.toHaveBeenCalled(); // the editor never started
    await close();
  });

  it("the editor is there when nothing is locked, and on the computer that makes the team's settings", async () => {
    for (const team of [view(false), view(false, true)]) {
      gWin.cascade = { ...editorApi(), getTeam: async () => team, onTeamChanged: () => () => {} };
      const { container, close } = await mount(createElement(ModelCustomizer, { onClose: () => {} }));
      expect(container.querySelector(".mc-providers")).toBeTruthy();
      expect(container.querySelector(".mc-team-note")).toBeNull();
      await close();
    }
  });

  it("it follows a change while it is open", async () => {
    let team = view(false);
    let changed = () => {};
    gWin.cascade = { ...editorApi(), getTeam: async () => team, onTeamChanged: (cb: () => void) => ((changed = cb), () => {}) };
    const { container, close } = await mount(createElement(ModelCustomizer, { onClose: () => {} }));
    expect(container.querySelector(".mc-providers")).toBeTruthy();
    team = view(true);
    await act(async () => { changed(); });
    await flush();
    expect(container.querySelector(".mc-providers")).toBeNull();
    expect(container.querySelector(".mc-team-note")).toBeTruthy();
    await close();
  });

  it("Settings > Model Exposure says so and offers no customizer to open", async () => {
    gWin.cascade = { getHiddenMediaModels: async () => ["openart:old-model"], getTeam: async () => view(true), onTeamChanged: () => () => {} };
    const locked = await mount(inSettings(() => {}));
    expect(locked.container.textContent).toContain("1 model hidden from the generation dropdowns.");
    expect(locked.container.querySelector(".team-set")?.textContent).toContain("Set by your team.");
    expect(locked.container.querySelector("button")).toBeNull();
    await locked.close();

    gWin.cascade = { getHiddenMediaModels: async () => [], getTeam: async () => view(false, true), onTeamChanged: () => () => {} };
    const maker = await mount(inSettings(() => {}));
    expect(maker.container.querySelector("button")?.textContent).toContain("Open Model Customizer");
    expect(maker.container.querySelector(".team-set")?.textContent).toContain("This computer sets the team's settings.");
    await maker.close();
  });

  it("a first start opens Settings where the key goes, and the open panel follows the team", () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), "utf8");
    expect(read("../src/renderer/src/App.tsx")).toContain('initialSection={settings.hasApiKey ? undefined : "providers"}');
    // The header's model and the generation forms' default values are read again.
    expect(read("../src/renderer/src/App.tsx")).toMatch(/window\.cascade\.onTeamChanged\(\(\) => \{\s*void refreshMeta\(\);\s*void primeModelParamDefaults\(\);/);
    expect(read("../src/renderer/src/components/SettingsPanel.tsx")).toContain("window.cascade.onTeamChanged(() => void refresh())");
  });
});

describe("team settings wiring", () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  const main = read("../src/main/index.ts");

  it("the renderer can ask what the team has set and hear when it changes", () => {
    expect(read("../src/shared/ipc-channels/team.ts")).toContain('"team:get": { method: "getTeam", kind: "invoke" }');
    expect(main).toContain('handle("team:get"');
    expect(main).toContain('send("team:changed")');
    expect(read("../src/preload/index.ts")).toContain('ipcRenderer.on("team:changed", listener)');
  });

  it("an installed build looks where its updates are; only a run that is not installed can be pointed elsewhere", () => {
    expect(main).toContain("address: app.isPackaged ? teamAddress(process.resourcesPath) : process.env.CASCADE_TEAM_SETTINGS_URL || null");
  });

  it("the pickers get only the models the team allows, and no chat runs on another", () => {
    // Both branches of models:list narrow what they return.
    expect(main.match(/const models = offered\(all, /g)).toHaveLength(2);
    expect(main).toContain("const effModel = agentModel ? settings.allowedModel(agentModel) : settings.getModel();");
    // The judge of a refinement loop: asked when the loop starts, and at each call.
    expect(main).toContain("settings.allowedModel(model) === model ? null : `${model} is not one of the models your team has chosen.`");
    expect(main).toMatch(/const refused = notTeamModel\(model\);\s*if \(refused\) throw new Error\(refused\);/);
    expect(main).toContain("refusesModel: notTeamModel,");
    // Every other chat, agent and job asks settings.getModel(), which keeps the list.
    expect(read("../src/main/settings.ts")).toMatch(/export function getModel[\s\S]{0,400}return allowedModel\(model, id\);/);
    // The background model is the cheapest of the models offered, in both branches.
    expect(main.match(/const ranked = \[\.\.\.models\]\.sort\(/g)).toHaveLength(2);
    expect(main).not.toContain("[...all].sort(");
  });

  it("a change rebuilds the agents without cutting a reply short", () => {
    // An answering chat is rebuilt when its turn ends (the same set a production switch uses); the rest at once.
    expect(main).toMatch(/function resetAgentsBetweenTurns\(\) \{\s*for \(const e of chats\.values\(\)\) \{\s*if \(e\.running\) \{\s*deferredProductionRebind\.add\(e\.session\.id\);\s*continue;\s*\}\s*e\.agent\?\.stop\(\);\s*e\.agent = null;/);
    expect(main).toMatch(/settings\.setTeam\(team, makesHere\);[\s\S]{0,300}resetAgentsBetweenTurns\(\);/);
    expect(main).toMatch(/if \(deferredProductionRebind\.delete\(entry\.session\.id\)\) \{\s*entry\.agent\?\.stop\(\);\s*entry\.agent = null;/);
  });
});
