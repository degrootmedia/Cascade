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
    listAccounts: async () => [],
    onAccountsChanged: () => () => {},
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

  // Accounts lists only the vendors Cascade generates through (2026-12-09). A server signed out on this computer that
  // has no line there (Higgsfield's hosted server, any server of the user's own) signs in on its own row.
  it("a signed-out server that Accounts has no line for signs in on its own row; a vendor's points to Accounts", async () => {
    const saved = JSON.stringify({
      mcpServers: { openart: { url: "https://mcp.openart.ai/mcp" }, higgsfield: { url: "https://mcp.higgsfield.ai/mcp" }, notes: { url: "https://notes.example.test/mcp" } },
    });
    const signedOut = [
      { name: "openart", status: "signed-out", toolCount: 0 },
      { name: "higgsfield", status: "signed-out", toolCount: 0 },
      { name: "notes", status: "connected", toolCount: 2 },
    ];
    const calls: Array<[string, string]> = [];
    let statuses = signedOut;
    let end: { resolve(v: unknown): void; reject(e: Error): void } | null = null;
    const { container, root } = await mount("#settings/mcp", saved, {
      getMcpStatus: async () => statuses,
      signInMcpServer: (name: string) => {
        calls.push(["signIn", name]);
        return new Promise((resolve, reject) => (end = { resolve, reject }));
      },
      cancelMcpSignIn: (name: string) => {
        calls.push(["cancel", name]);
        end!.reject(new Error("Error invoking remote method 'mcp:signIn': Error: sign-in cancelled"));
      },
    });
    const row = (name: string) => [...container.querySelectorAll(".mcp-server")].find((r) => r.querySelector(".mcp-server-name")?.textContent === name) as HTMLElement;
    const actions = (name: string) => [...row(name).querySelectorAll(".mcp-server-actions button")].map((b) => b.textContent);
    const press = (name: string, text: string) => [...row(name).querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
    const said = (name: string) => row(name).querySelector(".mcp-server-status")?.textContent;

    expect(said("openart")).toBe("Signed out · sign in from Models & Providers → Accounts");
    expect(actions("openart")).toEqual(["Edit", "Remove"]);
    expect(said("higgsfield")).toBe("Signed out");
    expect(actions("higgsfield")).toEqual(["Sign in", "Edit", "Remove"]);
    expect(actions("notes"), "a connected server has nothing to sign in to").toEqual(["Edit", "Remove"]);

    // Cancelled: the row is signed out again, and no error is shown for the person's own Cancel.
    await act(async () => { press("higgsfield", "Sign in").click(); });
    expect(said("higgsfield")).toBe("Waiting for the browser…");
    expect(actions("higgsfield")).toEqual(["Cancel", "Edit", "Remove"]);
    expect(press("higgsfield", "Remove").disabled, "nothing else changes the list while a sign-in waits").toBe(true);
    await act(async () => { press("higgsfield", "Cancel").click(); });
    expect(calls).toEqual([["signIn", "higgsfield"], ["cancel", "higgsfield"]]);
    expect(said("higgsfield")).toBe("Signed out");
    expect(container.querySelector(".error-text")).toBeNull();

    // Any other way it did not finish is said.
    await act(async () => { press("higgsfield", "Sign in").click(); });
    await act(async () => { end!.reject(new Error("Error invoking remote method 'mcp:signIn': Error: sign-in timed out after 10 minutes")); });
    expect(container.querySelector(".error-text")?.textContent).toBe("Error: sign-in timed out after 10 minutes");
    expect(actions("higgsfield")).toEqual(["Sign in", "Edit", "Remove"]);

    // Signed in: the row is what main says it is now.
    await act(async () => { press("higgsfield", "Sign in").click(); });
    expect(container.querySelector(".error-text"), "a new try clears the last one's error").toBeNull();
    statuses = [signedOut[0], { name: "higgsfield", status: "connected", toolCount: 9 }, signedOut[2]];
    await act(async () => { end!.resolve(statuses); });
    expect(said("higgsfield")).toBe("9 tools");
    expect(actions("higgsfield")).toEqual(["Edit", "Remove"]);

    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });
});

/* ---------- Models & Providers → Accounts (2026-12-08) ---------- */

describe("settings Accounts section", () => {
  const base = { kind: "cli" as const, vendorId: "higgsfield", vendorLabel: "Higgsfield", website: "https://higgsfield.ai", via: "CLI", openJobs: 0, promptLogin: false };
  const ROWS = [
    { ...base, id: "higgsfield-cli", purpose: "Media generation", status: { state: "signed-in", account: "hf@example.com", plan: "ultimate", credits: 1271.14 } },
    { ...base, id: "openart-mcp", kind: "mcp" as const, via: "MCP", vendorId: "openart", vendorLabel: "OpenArt", website: "https://openart.ai", purpose: "Media generation and Chat", promptLogin: true, openJobs: 2, serverName: "openart", status: { state: "signed-in", credits: 300 } },
    { ...base, id: "openart-cli", vendorId: "openart", vendorLabel: "OpenArt", website: "https://openart.ai", purpose: "Media generation", install: "https://github.com/OpenArt-AI/cli", status: { state: "unavailable", reason: "The openart CLI is not installed.", fix: "install-cli" } },
    { ...base, id: "tripo-app", kind: "app" as const, via: "Tripo Studio", vendorId: "tripo", vendorLabel: "Tripo", website: "https://studio.tripo3d.ai", purpose: "3D Suite", promptLogin: true, status: { state: "signed-out" } },
  ];

  it("finds the section by what people call signing in and out", () => {
    const registry = buildSettingsRegistry();
    const ranked = (q: string) => matchSections(registry, q).flatMap((g) => g.sections.map((s) => s.section.id));
    expect(ranked("sign out")[0]).toBe("accounts");
    expect(ranked("switch account")[0]).toBe("accounts");
    expect(ranked("tripo")[0]).toBe("accounts");
  });

  it("shows each vendor's sign-ins with who is signed in, and its buttons sign in, switch and wait for a confirm", async () => {
    const calls: Array<[string, unknown]> = [];
    let push: ((rows: unknown[]) => void) | null = null;
    const { container, root } = await mount("#settings/accounts", "", {
      listAccounts: async () => ROWS,
      onAccountsChanged: (cb: (rows: unknown[]) => void) => {
        push = cb;
        return () => {};
      },
      signInAccount: async (id: string, opts: unknown) => {
        calls.push([id, opts]);
        return ROWS;
      },
      cancelAccountSignIn: (id: string) => calls.push(["cancel", id]),
    });
    expect(activeTabId(container)).toBe("accounts");
    const lineOf = (id: string) => container.querySelector(`[data-testid="account-line-${id}"]`) as HTMLElement;
    const button = (id: string, text: string) => [...lineOf(id).querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
    expect(container.querySelectorAll(".account-card")).toHaveLength(3);
    expect(container.querySelectorAll(".account-line")).toHaveLength(4);
    expect(lineOf("higgsfield-cli").textContent).toContain("Signed in as hf@example.com · ultimate · 1,271 credits");
    expect(lineOf("openart-cli").textContent).toContain("The openart CLI is not installed.");
    expect(lineOf("openart-mcp").textContent).toContain("2 jobs on this account are not finished yet.");

    // A sign-in that ends tells the top bar and the open pickers to read again (they listen for this event).
    let pickersTold = 0;
    const onProviderChanged = () => void pickersTold++;
    window.addEventListener("cascade:media-provider-changed", onProviderChanged);
    await act(async () => { button("tripo-app", "Sign in").click(); });
    expect(calls).toEqual([["tripo-app", { switchAccount: false }]]);
    expect(pickersTold).toBe(1);
    window.removeEventListener("cascade:media-provider-changed", onProviderChanged);
    await act(async () => { button("higgsfield-cli", "Switch account").click(); });
    expect(calls.at(-1)).toEqual(["higgsfield-cli", { switchAccount: true }]);
    // Open jobs: nothing happens without the person's yes (no dialog host here, so no yes).
    calls.length = 0;
    await act(async () => { button("openart-mcp", "Switch account").click(); });
    expect(calls).toEqual([]);

    // A sign-in under way, told by main: its page can be opened again, and Cancel cancels it.
    await act(async () => {
      push!([{ ...ROWS[0], status: { state: "signing-in", url: "https://higgsfield.ai/oauth?x=1", switching: true } }, ...ROWS.slice(1)]);
    });
    const link = lineOf("higgsfield-cli").querySelector("a") as HTMLAnchorElement;
    expect(link.href).toBe("https://higgsfield.ai/oauth?x=1");
    expect(lineOf("higgsfield-cli").textContent).toContain("sign out on higgsfield.ai first");
    await act(async () => { button("higgsfield-cli", "Cancel").click(); });
    expect(calls.at(-1)).toEqual(["cancel", "higgsfield-cli"]);

    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });

  it("a sign-in that still has to choose a workspace says so and offers the account's workspaces (2026-12-08)", async () => {
    const needs = {
      ...ROWS[0],
      status: { state: "signed-in", workspaces: [{ id: "ws-aaaaaaaa-1", name: null, plan: "ultra", credits: 3050 }, { id: "ws-2", name: "Studio", plan: "pro", credits: null }] },
    };
    const chosen: Array<[string, string]> = [];
    const { container, root } = await mount("#settings/accounts", "", {
      listAccounts: async () => [needs, ...ROWS.slice(1)],
      setAccountWorkspace: async (id: string, ws: string) => {
        chosen.push([id, ws]);
        return ROWS;
      },
    });
    const line = container.querySelector('[data-testid="account-line-higgsfield-cli"]') as HTMLElement;
    expect(line.textContent).toContain("Signed in · choose a workspace");
    expect(line.textContent).toContain("runs this account through a workspace, and none is chosen yet");
    expect(line.className).toContain("warn");
    const select = line.querySelector('select[aria-label="Workspace"]') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["Workspace ws-aaaaa · ultra · 3,050 credits", "Studio · pro"]);
    await act(async () => {
      select.value = "ws-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const use = [...line.querySelectorAll("button")].find((b) => b.textContent === "Use workspace") as HTMLButtonElement;
    await act(async () => { use.click(); });
    expect(chosen).toEqual([["higgsfield-cli", "ws-2"]]);
    // The account read again: signed in as itself, no chooser left.
    expect(container.querySelector('[data-testid="account-line-higgsfield-cli"] select')).toBeNull();
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });
});

describe("the version beside Done (2026-12-09)", () => {
  const bar = (container: HTMLElement) => container.querySelector(".settings-pane .modal-actions") as HTMLElement;
  const version = (container: HTMLElement) => bar(container).querySelector(".settings-version");
  const close = async (container: HTMLElement, root: { unmount(): void }) => {
    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  };

  it("names the running Cascade at the left of the bar that holds Done", async () => {
    const { container, root } = await mount("#settings/appearance", "", { getAppVersion: async () => "1.2.3" });
    expect(version(container)?.textContent).toBe("Cascade 1.2.3");
    // First in the bar, the button after it: the stylesheet pushes the button to the right.
    expect([...bar(container).children].map((c) => c.tagName)).toEqual(["SPAN", "BUTTON"]);
    await close(container, root);
  });

  it("shows nothing where the version cannot be read", async () => {
    const failing = { getAppVersion: async () => { throw new Error("No handler registered"); } };
    for (const overrides of [{}, failing]) {
      const { container, root } = await mount("#settings/appearance", "", overrides);
      expect(version(container)).toBeNull();
      expect([...bar(container).children].map((c) => c.tagName)).toEqual(["BUTTON"]);
      await close(container, root);
    }
  });

  it("gives its place to the unsaved-changes prompt, and is back when the prompt goes", async () => {
    const { container, root } = await mount("#settings/cli-tools", "", { getAppVersion: async () => "1.2.3" });
    const field = container.querySelector('#settings-panel-cli-tools input[type="text"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(gWin.HTMLInputElement.prototype, "value")!.set!.call(field, "C:/bin/hf.exe");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Closing with a change unsaved asks first.
    await act(async () => { (container.querySelector(".modal-backdrop") as HTMLElement).click(); });
    expect(bar(container).textContent).toContain("Unsaved changes in this section.");
    expect(version(container)).toBeNull();
    const cancel = [...bar(container).querySelectorAll("button")].find((b) => b.textContent === "Cancel") as HTMLButtonElement;
    await act(async () => { cancel.click(); });
    expect(version(container)?.textContent).toBe("Cascade 1.2.3");
    await close(container, root);
  });
});
