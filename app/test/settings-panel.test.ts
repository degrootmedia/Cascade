/**
 * Settings panel reorg (Spec 05): the registry covers every SettingsView key,
 * fuzzy search ranks the expected sections, deep links select a section, and
 * "Reset section" reverts only that section.
 */
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { SettingsView } from "../src/shared/ipc.js";
import { SettingsPanel } from "../src/renderer/src/components/SettingsPanel.js";
import { buildSettingsRegistry } from "../src/renderer/src/components/settings/registry.js";
import { highlightSegments, matchSections } from "../src/renderer/src/components/settings/search.js";
import { sectionFromHash } from "../src/renderer/src/components/settings/open-settings.js";
import { applyIconSet } from "../src/renderer/src/theme.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Compile-time exhaustiveness guard: if a key is added to `SettingsView` this
 * object stops typechecking, and the runtime assertion below then fails until
 * the key is assigned to a section.
 */
const ALL_SETTINGS_KEYS: Record<keyof SettingsView, true> = {
  provider: true,
  hasApiKey: true,
  apiKeyHint: true,
  model: true,
  workspace: true,
  followProduction: true,
  accent: true,
  theme: true,
  iconSet: true,
  externalEditor: true, audioEditor: true,
};

describe("settings registry coverage", () => {
  it("every SettingsView key is owned by a section", () => {
    const sections = buildSettingsRegistry().flatMap((c) => c.sections);
    const owned = new Set(sections.flatMap((s) => s.owns));
    for (const key of Object.keys(ALL_SETTINGS_KEYS)) {
      expect(owned.has(key as keyof SettingsView)).toBe(true);
    }
    // No section may claim a key outside SettingsView.
    const valid = new Set(Object.keys(ALL_SETTINGS_KEYS));
    for (const s of sections) for (const k of s.owns) expect(valid.has(k)).toBe(true);
  });

  it("has no 3D section (the 3D model feature was removed)", () => {
    const sections = buildSettingsRegistry().flatMap((c) => c.sections);
    expect(sections.some((s) => s.id === "three-d")).toBe(false);
    expect(sections.some((s) => s.owns.includes("has3daiApiKey" as never))).toBe(false);
  });

  it("has unique section ids and every section belongs to its category", () => {
    const registry = buildSettingsRegistry();
    const ids = registry.flatMap((c) => c.sections.map((s) => s.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const category of registry) {
      for (const section of category.sections) expect(section.category).toBe(category.id);
    }
  });
});

describe("settings search", () => {
  const registry = buildSettingsRegistry();
  const ranked = (q: string) => matchSections(registry, q).flatMap((g) => g.sections.map((s) => s.section.id));

  it("maps the acceptance queries to the right section first", () => {
    expect(ranked("api key")[0]).toBe("providers");
    expect(ranked("accent")[0]).toBe("appearance");
    expect(ranked("cli")[0]).toBe("cli-tools");
  });

  it("drops categories with no match and returns [] for nonsense", () => {
    expect(ranked("zzzzq")).toEqual([]);
  });

  it("keeps registry order when the query is empty", () => {
    const ids = ranked("");
    expect(ids[0]).toBe("appearance");
    expect(ids.length).toBeGreaterThan(10);
  });

  it("highlights matching runs of a label", () => {
    const segs = highlightSegments("Accent color", "accent");
    expect(segs.some((s) => s.hit && s.text.toLowerCase() === "accent")).toBe(true);
    expect(highlightSegments("Accent color", "zzz")).toEqual([{ text: "Accent color", hit: false }]);
  });

  it("parses #settings deep links", () => {
    expect(sectionFromHash("#settings/providers")).toBe("providers");
    expect(sectionFromHash("#settings/cli-tools")).toBe("cli-tools");
    expect(sectionFromHash("#something")).toBeUndefined();
  });
});

/* ---------- deep link + reset (mounted) ---------- */

const gWin = (globalThis as any).window as Record<string, any>;
const writes: Array<[string, unknown]> = [];

const VIEW: SettingsView = {
  provider: "gab",
  hasApiKey: false,
  apiKeyHint: null,
  model: "arya",
  workspace: null,
  followProduction: false,
  accent: "#4f8ef7",
  theme: "dark",
  iconSet: "colorful",
  externalEditor: null, audioEditor: null,
};

function installCascade(mcpConfigText = "", overrides: Record<string, unknown> = {}) {
  writes.length = 0;
  gWin.cascade = {
    getSettings: async () => VIEW,
    listMediaProviders: async () => [],
    getMediaProvider: async () => "openart",
    getHiggsfieldCliBinary: async () => null,
    getHiggsfieldCliStatus: async () => null,
    getOpenArtCliBinary: async () => null,
    getOpenArtCliStatus: async () => null,
    getMcpConfig: async () => mcpConfigText,
    getMcpStatus: async () => [],
    getMcpOnDemand: async () => [],
    getMcpMograph: async () => [],
    setMcpMograph: async (names: string[]) => { writes.push(["setMcpMograph", names]); },
    getMcpModel3d: async () => [],
    setMcpModel3d: async (names: string[]) => { writes.push(["setMcpModel3d", names]); },
    getAppendNoMusicToVideoPrompts: async () => true,
    setAppendNoMusicToVideoPrompts: async (v: boolean) => { writes.push(["setAppendNoMusicToVideoPrompts", v]); },
    getDevMode: async () => false,
    getSubmissionDryRun: async () => false,
    getMaxIterations: async () => 250,
    setMaxIterations: async (v: number) => v,
    getAutonomousByDefault: async () => false,
    setAutonomousByDefault: async (v: boolean) => { writes.push(["setAutonomousByDefault", v]); },
    getScreenCaptureEnabled: async () => true,
    setScreenCaptureEnabled: async (v: boolean) => { writes.push(["setScreenCaptureEnabled", v]); },
    getSandboxMode: async () => "none",
    setSandboxMode: async (v: string) => { writes.push(["setSandboxMode", v]); },
    getContextSettings: async () => ({ promptCache: true, cacheTtl: "1h", compactAtK: null }),
    setContextSettings: async (v: Record<string, unknown>) => {
      writes.push(["setContextSettings", v]);
      return { promptCache: true, cacheTtl: "1h", compactAtK: null, ...v };
    },
    getVoiceEnabled: async () => false,
    getWhisperModel: async () => "base.en",
    getVoiceCliBinary: async () => null,
    getVoiceStatus: async () => ({ available: false, binary: null, model: "base.en", modelReady: false, downloading: false }),
    onVoiceProgress: () => () => {},
    getHiddenMediaModels: async () => [],
    listModels: async () => ({ ok: true, models: [] }),
    testConnection: async () => ({ ok: true, models: [] }),
    setProvider: async (id: string) => { writes.push(["setProvider", id]); },
    setModel: async (id: string) => { writes.push(["setModel", id]); },
    setAccent: async (c: string) => { writes.push(["setAccent", c]); },
    setTheme: async (t: string) => { writes.push(["setTheme", t]); },
    setIconSet: async (s: string) => { writes.push(["setIconSet", s]); },
    setExternalEditor: async (p: string | null) => { writes.push(["setExternalEditor", p]); },
    clearDefaultWorkspace: async () => { writes.push(["clearDefaultWorkspace", null]); },
    openSkillsFolder: async () => {},
    openSubmissionLog: async () => {},
    ...overrides,
  };
}

async function mount(hash: string, mcpConfigText = "", overrides: Record<string, unknown> = {}) {
  installCascade(mcpConfigText, overrides);
  gWin.location.hash = hash;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(SettingsPanel, { settings: VIEW, onClose: () => {} })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { container, root };
}

function activeTabId(container: HTMLElement): string | null {
  const active = container.querySelector(".settings-rail-item.active");
  return active?.id.replace("settings-tab-", "") ?? null;
}

describe("settings deep link", () => {
  it("opens the section named in the hash", async () => {
    const { container, root } = await mount("#settings/providers");
    expect(activeTabId(container)).toBe("providers");
    const panel = container.querySelector("#settings-panel-providers") as HTMLElement;
    expect(panel.hidden).toBe(false);
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("falls back to the first section for an unknown deep link", async () => {
    const { container, root } = await mount("#settings/nope");
    expect(activeTabId(container)).toBe("appearance");
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("selects a section from the rail and resets only that section", async () => {
    const { container, root } = await mount("#settings/appearance");
    // Click the Providers tab.
    const providersTab = container.querySelector("#settings-tab-providers") as HTMLButtonElement;
    await act(async () => { providersTab.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(activeTabId(container)).toBe("providers");

    // "Reset section" reverts the providers section only.
    const resetBtn = Array.from(container.querySelectorAll(".settings-pane-head button")).find((b) => b.textContent === "Reset section") as HTMLButtonElement;
    await act(async () => { resetBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(writes).toContainEqual(["setProvider", "gab"]);
    expect(writes.some(([k]) => k === "setAccent")).toBe(false);

    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("Appearance theme picker applies + persists the light theme", async () => {
    const { container, root } = await mount("#settings/appearance");
    const lightChip = container.querySelector('.theme-swatch[data-theme="light"]') as HTMLButtonElement;
    expect(lightChip).not.toBeNull();
    expect(lightChip.textContent).toContain("Light (XSI gray)");
    await act(async () => { lightChip.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(writes).toContainEqual(["setTheme", "light"]);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(lightChip.className).toContain("selected");
    delete document.documentElement.dataset.theme;
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("Appearance theme picker applies + persists the graphite theme", async () => {
    const { container, root } = await mount("#settings/appearance");
    const chip = container.querySelector('.theme-swatch[data-theme="graphite"]') as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain("Graphite");
    await act(async () => { chip.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(writes).toContainEqual(["setTheme", "graphite"]);
    expect(document.documentElement.dataset.theme).toBe("graphite");
    expect(chip.className).toContain("selected");
    delete document.documentElement.dataset.theme;
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("Appearance icon set picker applies + persists the minimal set", async () => {
    const { container, root } = await mount("#settings/appearance");
    const chip = container.querySelector('.icon-set-swatch[data-icon-set="minimal"]') as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain("Minimal");
    await act(async () => { chip.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(writes).toContainEqual(["setIconSet", "minimal"]);
    expect(document.documentElement.dataset.iconSet).toBe("minimal");
    expect(chip.className).toContain("selected");
    await act(async () => { applyIconSet("colorful"); });
    delete document.documentElement.dataset.iconSet;
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("Media & Storage no-music toggle loads ON and persists both ways", async () => {
    const { container, root } = await mount("#settings/media-storage");
    expect(activeTabId(container)).toBe("media-storage");
    const panel = container.querySelector("#settings-panel-media-storage") as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain("Append no-music instruction to video prompts");
    const label = Array.from(panel.querySelectorAll("label")).find((l) =>
      l.textContent?.includes("Append no-music instruction to video prompts")
    ) as HTMLLabelElement;
    const box = label.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box).not.toBeNull();
    // Saved value (mock: true, the product default) loads checked.
    expect(box.checked).toBe(true);
    await act(async () => { box.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(box.checked).toBe(false);
    expect(writes).toContainEqual(["setAppendNoMusicToVideoPrompts", false]);
    await act(async () => { box.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(box.checked).toBe(true);
    expect(writes).toContainEqual(["setAppendNoMusicToVideoPrompts", true]);
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("CLI Tools Check status shows a checking state and renders the result", async () => {
    const { container, root } = await mount("#settings/cli-tools");
    expect(activeTabId(container)).toBe("cli-tools");

    // Defer the next status probe so the checking state is observable.
    let resolveStatus: ((s: unknown) => void) | null = null;
    let statusCalls = 0;
    gWin.cascade.getHiggsfieldCliStatus = () => {
      statusCalls++;
      return new Promise((r) => { resolveStatus = r; });
    };

    const checkBtns = Array.from(container.querySelectorAll("button")).filter((b) => b.textContent === "Check status");
    expect(checkBtns.length).toBeGreaterThan(0);
    await act(async () => { checkBtns[0].dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(statusCalls).toBe(1);
    expect(checkBtns[0].textContent).toBe("Checking…");
    expect((checkBtns[0] as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolveStatus!({ binary: "C:/bin/hf.exe", version: "hf 1.0", authenticated: true, account: "a@b.c" });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(checkBtns[0].textContent).toBe("Check status");
    expect((checkBtns[0] as HTMLButtonElement).disabled).toBe(false);
    expect(container.textContent).toContain("Binary: C:/bin/hf.exe");
    expect(container.textContent).toContain("signed in as a@b.c");

    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });
});

describe("settings MCP section", () => {
  it("shows the saved Blender MCP entry even when the media transport is CLI", async () => {
    const realDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const store: Record<string, string> = { "cascade.providerTransportMode": "cli" };
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = v; },
        removeItem: (k: string) => { delete store[k]; },
      },
      configurable: true,
    });
    try {
      const saved = JSON.stringify({
        mcpServers: {
          Blender: { command: "C:\\Users\\degro\\.local\\bin\\uvx.exe", args: ["mcp-for-blender"] },
        },
      });
      const { container, root } = await mount("#settings/mcp", saved);
      expect(activeTabId(container)).toBe("mcp");
      const panel = container.querySelector("#settings-panel-mcp") as HTMLElement;
      expect(panel).not.toBeNull();
      expect(panel.hidden).toBe(false);
      expect(panel.textContent).toContain("Blender");
      expect(panel.textContent).toContain("uvx.exe");
      expect(panel.textContent).toContain("mcp-for-blender");
      expect(panel.textContent).not.toContain("No servers yet");
      await act(async () => { root.unmount(); });
      document.body.removeChild(container);
    } finally {
      if (realDescriptor) Object.defineProperty(globalThis, "localStorage", realDescriptor);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it("a connected server has a Mograph switch of its own beside On demand; ticking it saves the server for the Mograph Assistant (2026-12-06)", async () => {
    const saved = JSON.stringify({ mcpServers: { Blender: { command: "uvx", args: ["mcp-for-blender"] }, other: { url: "https://example.invalid/mcp" } } });
    const { container, root } = await mount("#settings/mcp", saved, {
      getMcpStatus: async () => [
        { name: "Blender", status: "connected", toolCount: 12 },
        { name: "other", status: "connected", toolCount: 3 },
      ],
      getMcpMograph: async () => ["other"],
    });
    const row = (name: string) => [...container.querySelectorAll(".mcp-server")].find((r) => r.querySelector(".mcp-server-name")?.textContent === name) as HTMLElement;
    const box = (name: string, cls: string) => row(name).querySelector(`.${cls} input`) as HTMLInputElement;
    expect(row("Blender").querySelectorAll(".mcp-mograph")).toHaveLength(1);
    expect(box("Blender", "mcp-mograph").checked).toBe(false);
    expect(box("other", "mcp-mograph").checked).toBe(true);
    await act(async () => { box("Blender", "mcp-mograph").click(); });
    expect(writes).toContainEqual(["setMcpMograph", ["other", "Blender"]]);
    expect(box("Blender", "mcp-mograph").checked).toBe(true);
    expect(box("Blender", "mcp-on-demand").checked, "On demand is a switch of its own").toBe(false);
    await act(async () => { box("other", "mcp-mograph").click(); });
    expect(writes).toContainEqual(["setMcpMograph", ["Blender"]]);
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("a connected server has a 3D switch of its own beside Mograph; ticking it saves the server for the 3D Assistant, and nothing else changes (2026-12-06)", async () => {
    const saved = JSON.stringify({ mcpServers: { forma: { command: "node", args: ["forma-mcp.mjs"] }, Blender: { command: "uvx", args: ["mcp-for-blender"] } } });
    const { container, root } = await mount("#settings/mcp", saved, {
      getMcpStatus: async () => [
        { name: "forma", status: "connected", toolCount: 4 },
        { name: "Blender", status: "connected", toolCount: 12 },
      ],
      getMcpModel3d: async () => ["Blender"],
    });
    const row = (name: string) => [...container.querySelectorAll(".mcp-server")].find((r) => r.querySelector(".mcp-server-name")?.textContent === name) as HTMLElement;
    const box = (name: string, cls: string) => row(name).querySelector(`.${cls} input`) as HTMLInputElement;
    expect(row("forma").querySelectorAll(".mcp-model3d")).toHaveLength(1);
    expect(row("forma").querySelector(".mcp-model3d")?.textContent).toBe("3D Suite");
    expect(box("forma", "mcp-model3d").checked).toBe(false);
    expect(box("Blender", "mcp-model3d").checked).toBe(true);
    await act(async () => { box("forma", "mcp-model3d").click(); });
    expect(writes).toContainEqual(["setMcpModel3d", ["Blender", "forma"]]);
    expect(box("forma", "mcp-model3d").checked).toBe(true);
    expect(box("forma", "mcp-mograph").checked, "Mograph is a switch of its own").toBe(false);
    expect(writes.filter(([w]) => w === "setMcpMograph" || w === "setMcpOnDemand")).toEqual([]);
    await act(async () => { box("Blender", "mcp-model3d").click(); });
    expect(writes).toContainEqual(["setMcpModel3d", ["forma"]]);
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });
});
