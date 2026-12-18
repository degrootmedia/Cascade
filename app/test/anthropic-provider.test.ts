/**
 * Anthropic as a direct model provider — the app half.
 * Covers: the registry entry and its agreement with the core's protocol
 * routing, the masked key hint, key storage (encrypted, cleared, kept per
 * provider across a restart), the recommended default model, the model list
 * mapping, and the Settings UI (masked once saved, Clear / Replace, the key
 * note, test-on-save) plus the provider label in the chat header.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createElement, useCallback, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-anthropic-${process.pid}-${Date.now()}` };
});

// A stand-in for the OS keychain: reversible, and nothing like the plaintext.
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
    decryptString: (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
  },
}));

import { protocolForBaseUrl } from "@core";
import type { ModelListResult, SettingsView } from "../src/shared/ipc.js";
import { API_PROVIDERS, cleanApiKey, getProvider, maskApiKey, normalizeModelList, rawModelsFromAnthropic, type AnthropicModelEntry } from "../src/shared/providers.js";
import { SettingsProvider } from "../src/renderer/src/components/settings/context.js";
import { ProvidersSection } from "../src/renderer/src/components/settings/sections/ProvidersSection.js";
import { ModelsSection } from "../src/renderer/src/components/settings/sections/ModelsSection.js";
import { ModelPicker } from "../src/renderer/src/components/ModelPicker.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/** Shaped like a real key; never a real one. */
const KEY = "sk-ant-api03-TESTKEYdoNotUse0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH-wXyZ";
const MASKED = "sk-ant-••••••••wXyZ";

describe("the Anthropic registry entry", () => {
  const anthropic = getProvider("anthropic")!;

  it("is a selectable provider next to the existing ones, which are unchanged", () => {
    // (OpenRouter joined the list with the Mograph Assistant; the others are as they were.)
    // Settings lists them in this order, alphabetical by label.
    expect(API_PROVIDERS.map((p) => p.id)).toEqual(["anthropic", "cheaperinference", "gab", "openai", "openrouter"]);
    const labels = API_PROVIDERS.map((p) => p.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    expect(anthropic).toMatchObject({ label: "Anthropic", baseUrl: "https://api.anthropic.com", protocol: "anthropic", validateOnSave: true });
    expect(getProvider("gab")).toMatchObject({ baseUrl: "https://gab.ai/v1", defaultModel: "arya" });
    expect(getProvider("cheaperinference")?.baseUrl).toBe("https://api.cheaperinference.com/v1");
    expect(getProvider("openai")?.baseUrl).toBe("https://api.openai.com/v1");
  });

  it("agrees with the core about which protocol each endpoint speaks", () => {
    // The app reads `protocol` from the registry; the core's ChatClient picks
    // the wire protocol from the base URL. They must never disagree.
    for (const p of API_PROVIDERS) expect([p.id, protocolForBaseUrl(p.baseUrl)]).toEqual([p.id, p.protocol ?? "openai"]);
  });

  it("defaults to a Sonnet model and declares no balance endpoint", () => {
    expect(anthropic.defaultModel).toMatch(/^claude-sonnet-/);
    expect(anthropic.balance).toBeUndefined();
  });

  it("explains where a key comes from, including the Claude Max credits", () => {
    const note = anthropic.keyNote ?? "";
    expect(note).toContain("Anthropic Console");
    expect(note).toContain("Claude Max");
    expect(note).toContain("$100/mo of API credits");
    expect(note).toContain("Dec 2, 2026");
    expect(note).toContain("linking a Console organization");
    for (const p of API_PROVIDERS.filter((x) => x.id !== "anthropic")) expect(p.keyNote).toBeUndefined();
  });
});

describe("maskApiKey", () => {
  it("shows only the public vendor prefix and the last four characters", () => {
    expect(maskApiKey(KEY)).toBe(MASKED);
    expect(maskApiKey(`  ${KEY}\n`)).toBe(MASKED);
    expect(maskApiKey("sk-proj-abcdefghijklmnopqrstuvwxyz0123456789")).toBe("sk-proj-••••••••6789");
    expect(maskApiKey("abcdefghijklmnopqrstuvwxyz0123456789")).toBe("••••••••6789");
  });

  it("never reveals more than a known public prefix and four characters, whatever the key", () => {
    const body = "Zq8Lm2Xv7Rt4Wp9Kd3Hs6Nf1Bg5Jc0YeUaIoTnPl";
    const cases: Array<[key: string, prefix: string]> = [
      [KEY, "sk-ant-"],
      [`sk-ant-admin01-${body}${body}`, "sk-ant-"],
      [`sk-proj-${body}`, "sk-proj-"],
      [`sk-${body}`, "sk-"],
      // Not a known vendor prefix: all of it is treated as secret.
      [`gab-key-${body}`, ""],
      [`gab_${body}`, ""],
      [`abcd-efghij-${body}`, ""],
      [body, ""],
    ];
    for (const [k, prefix] of cases) {
      const masked = maskApiKey(k);
      expect(masked).toBe(`${prefix}••••••••${k.slice(-4)}`);
      // Everything between the prefix and the last four stays hidden.
      expect(masked).not.toContain(k.slice(prefix.length, prefix.length + 6));
      expect(masked.replace(/•/g, "").length).toBeLessThanOrEqual(12);
    }
  });

  it("shows nothing at all of a key too short to mask safely", () => {
    expect(maskApiKey("sk-ant-short")).toBe("••••••••");
    expect(maskApiKey("")).toBe("••••••••");
  });
});

describe("cleanApiKey", () => {
  it("removes what a copy and paste adds, and nothing else", () => {
    expect(cleanApiKey(KEY)).toBe(KEY);
    // Zero-width space, byte-order mark, no-break space, tab, line breaks
    // (around the key and wrapped into it), a soft hyphen.
    expect(cleanApiKey(`​﻿ ${KEY.slice(0, 30)}\r\n${KEY.slice(30)} \t­\n`)).toBe(KEY);
    expect(cleanApiKey(" ​\n")).toBe("");
    // Every character a header can carry survives; the result is always sendable.
    const printable = Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i)).join("");
    expect(cleanApiKey(printable)).toBe(printable);
  });
});

describe("main-process handlers", () => {
  const main = fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8");

  it("record a listed provider's background and default models under that provider, never the current one", () => {
    // models:list awaits the network before it records anything; by then the
    // user may have switched provider. A call without the provider id would
    // file one provider's model under another.
    const calls = main.match(/settings\.set(?:Helper|Recommended)Model\([^;]*\);/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) expect(call).toMatch(/,\s*provider\??\.id\);$/);
  });

  it("store a pasted key cleaned, and refuse an empty one", () => {
    const handler = main.slice(main.indexOf('handle("settings:setApiKey"'), main.indexOf('handle("settings:clearApiKey"'));
    expect(handler).toContain("cleanApiKey(key)");
    expect(handler).toMatch(/if \(!cleaned\) throw/);
    expect(handler).not.toContain("key.trim()");
  });
});

describe("Anthropic model list mapping", () => {
  const entry = (id: string, rates: AnthropicModelEntry["rates"], extra: Partial<AnthropicModelEntry> = {}): AnthropicModelEntry => ({
    id,
    lifecycle: "active",
    vision: true,
    thinking: true,
    rates,
    ...extra,
  });

  it("prices and ranks Claude models through the shared per-token path", () => {
    const models = normalizeModelList(
      rawModelsFromAnthropic([
        entry("claude-fable-5-2", { input: 8, output: 40 }),
        entry("claude-sonnet-5-5", { input: 2, output: 10 }),
        entry("claude-haiku-5-5", { input: 0.1, output: 0.5 }),
        entry("claude-retired-1", { input: 1, output: 1 }, { lifecycle: "retired" }),
        entry("claude-future-9", null, { vision: false }),
      ])
    );
    expect(models.map((m) => m.id)).toEqual(["claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-future-9"]);
    expect(models.find((m) => m.id === "claude-sonnet-5-5")).toEqual({
      id: "claude-sonnet-5-5",
      thinking: true,
      vision: true,
      baseCost: 10,
      costLabel: "$10.00/1M",
      costTitle: "in $2.00 / out $10.00 per 1M tokens",
      costKind: "per-token",
      costTier: "mid",
    });
    expect(models.find((m) => m.id === "claude-haiku-5-5")?.costTier).toBe("cheapest");
    expect(models.find((m) => m.id === "claude-fable-5-2")?.costTier).toBe("priciest");
    // A model missing from the rates table is still usable — just unpriced.
    expect(models.find((m) => m.id === "claude-future-9")).toMatchObject({ costKind: "unknown", costTier: null, vision: false });
  });
});

/* ---------- key storage (main process) ---------- */

async function freshSettings() {
  vi.resetModules();
  return import("../src/main/settings.js");
}
const settingsFile = () => path.join(dataDir, "settings.json");

describe("Anthropic key storage", () => {
  beforeEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("saves the key encrypted, shows it masked, and keeps it across a restart", async () => {
    const first = await freshSettings();
    first.setProvider("anthropic");
    expect(first.hasApiKey()).toBe(false);
    expect(first.getApiKeyHint()).toBeNull();
    first.setApiKey(KEY);

    const restarted = await freshSettings();
    expect(restarted.getProviderId()).toBe("anthropic");
    expect(restarted.hasApiKey()).toBe(true);
    expect(restarted.getApiKey()).toBe(KEY);
    expect(restarted.getApiKeyHint()).toBe(MASKED);
    expect(restarted.getBaseUrl()).toBe("https://api.anthropic.com");

    // Nothing on disk holds the key in a readable form.
    const disk = fs.readFileSync(settingsFile(), "utf8");
    expect(disk).not.toContain(KEY);
    expect(disk).not.toContain("TESTKEY");
    expect(disk).not.toContain(Buffer.from(KEY, "utf8").toString("base64"));
    expect(disk).not.toContain(KEY.slice(-4));
    expect(Object.keys(JSON.parse(disk).encryptedApiKeys)).toEqual(["anthropic"]);
  });

  it("refuses to store a key when OS encryption is unavailable", async () => {
    const s = await freshSettings();
    const { safeStorage } = await import("electron");
    const spy = vi.spyOn(safeStorage, "isEncryptionAvailable").mockReturnValue(false);
    try {
      s.setProvider("anthropic");
      expect(() => s.setApiKey(KEY)).toThrow(/refusing to store API key in plain text/);
      expect(s.hasApiKey()).toBe(false);
      expect(fs.readFileSync(settingsFile(), "utf8")).not.toContain("TESTKEY");
    } finally {
      spy.mockRestore();
    }
  });

  it("clears one provider's key and leaves the others, and the model choice, alone", async () => {
    const s = await freshSettings();
    s.setApiKey("gab-key-0123456789abcdefghij", "gab");
    s.setProvider("anthropic");
    s.setApiKey(KEY);
    s.setModel("claude-opus-5-5");

    s.clearApiKey();
    expect(s.hasApiKey()).toBe(false);
    expect(s.getApiKeyHint()).toBeNull();
    expect(s.getModel()).toBe("claude-opus-5-5");
    expect(s.getApiKey("gab")).toBe("gab-key-0123456789abcdefghij");

    const restarted = await freshSettings();
    expect(restarted.hasApiKey("anthropic")).toBe(false);
    expect(restarted.hasApiKey("gab")).toBe(true);
    expect(JSON.parse(fs.readFileSync(settingsFile(), "utf8")).encryptedApiKeys.anthropic).toBeUndefined();
    // Clearing twice, or with nothing saved, is a no-op.
    expect(() => restarted.clearApiKey("anthropic")).not.toThrow();
  });

  it("each provider keeps its own key and model through a switch and back", async () => {
    const s = await freshSettings();
    s.setApiKey("gab-key-0123456789abcdefghij");
    s.setModel("arya");
    s.setProvider("anthropic");
    s.setApiKey(KEY);
    expect([s.getBaseUrl(), s.getApiKey(), s.getModel()]).toEqual(["https://api.anthropic.com", KEY, "claude-sonnet-5-5"]);
    s.setProvider("gab");
    expect([s.getBaseUrl(), s.getApiKey(), s.getModel()]).toEqual(["https://gab.ai/v1", "gab-key-0123456789abcdefghij", "arya"]);
    s.setProvider("anthropic");
    expect([s.getBaseUrl(), s.getApiKey(), s.getModel()]).toEqual(["https://api.anthropic.com", KEY, "claude-sonnet-5-5"]);
  });

  it("the default model follows the newest Sonnet the API reports, until the user picks one", async () => {
    const s = await freshSettings();
    s.setProvider("anthropic");
    expect(s.getModel()).toBe(getProvider("anthropic")!.defaultModel);

    s.setRecommendedModel("claude-sonnet-6", "anthropic");
    expect(s.getModel()).toBe("claude-sonnet-6");
    expect((await freshSettings()).getModel()).toBe("claude-sonnet-6");

    const again = await freshSettings();
    again.setModel("claude-opus-5-5");
    again.setRecommendedModel("claude-sonnet-7", "anthropic");
    expect(again.getModel()).toBe("claude-opus-5-5");
    // Another provider's default is untouched.
    expect(again.getModel("gab")).toBe("arya");
  });
});

/* ---------- Settings UI ---------- */

const gWin = (globalThis as unknown as { window: Record<string, any> }).window;

/** A fake main process behind window.cascade: it holds the key, the page never does. */
function installCascade(
  opts: { provider?: string; key?: string | null; test?: () => Promise<ModelListResult>; list?: ModelListResult | ((provider: string, key: string) => ModelListResult) } = {}
) {
  const state = { provider: opts.provider ?? "anthropic", keys: {} as Record<string, string>, models: {} as Record<string, string> };
  if (opts.key) state.keys[state.provider] = opts.key;
  const calls: Array<[string, unknown?]> = [];
  const view = (): SettingsView => ({
    provider: state.provider,
    hasApiKey: state.provider in state.keys,
    apiKeyHint: state.provider in state.keys ? maskApiKey(state.keys[state.provider]) : null,
    model: state.models[state.provider] ?? getProvider(state.provider)?.defaultModel ?? "",
    workspace: null,
    followProduction: false,
    accent: "#4f8ef7",
    theme: "dark",
    iconSet: "colorful",
    externalEditor: null,
    audioEditor: null,
  });
  gWin.cascade = {
    getSettings: async () => view(),
    setProvider: async (id: string) => { calls.push(["setProvider", id]); state.provider = id; },
    setApiKey: async (key: string) => { calls.push(["setApiKey", key]); state.keys[state.provider] = key; },
    clearApiKey: async () => { calls.push(["clearApiKey"]); delete state.keys[state.provider]; },
    setModel: async (id: string) => { calls.push(["setModel", id]); state.models[state.provider] = id; },
    testConnection: async () => { calls.push(["testConnection"]); return (opts.test ?? (async () => ({ ok: true as const, models: [], tested: "claude-sonnet-5-5" })))(); },
    listModels: async () => {
      calls.push(["listModels"]);
      // Answered for the provider and key in force when the request was made.
      const reply = typeof opts.list === "function" ? opts.list(state.provider, state.keys[state.provider]) : (opts.list ?? { ok: true as const, models: [] });
      await new Promise((r) => setTimeout(r, 0));
      return reply;
    },
    getHiddenLlmModels: async () => [],
  };
  return { calls, view, state };
}

function Harness({ initial, children }: { initial: SettingsView; children: ReactNode }) {
  const [view, setView] = useState(initial);
  const refresh = useCallback(async () => setView(await gWin.cascade.getSettings()), []);
  return createElement(SettingsProvider, { value: { view, refresh, query: "", error: null, setError: () => {}, setDirty: () => {}, registerSaver: () => {} }, children });
}

async function mountSection(initial: SettingsView, section: ReactNode): Promise<{ container: HTMLElement; root: Root; unmount: () => Promise<void> }> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(Harness, { initial, children: section })); });
  await settle();
  return {
    container,
    root,
    unmount: async () => {
      await act(async () => { root.unmount(); });
      document.body.removeChild(container);
    },
  };
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (container: HTMLElement, text: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text) as HTMLButtonElement | undefined;
async function click(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle();
}
async function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set ?? Object.getOwnPropertyDescriptor(gWin.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Settings → Providers with Anthropic selected", () => {
  it("offers Anthropic in the provider list and shows the key note before a key is saved", async () => {
    const { view } = installCascade({ key: null });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    const options = Array.from(ui.container.querySelectorAll("select option")).map((o) => o.textContent);
    expect(options).toEqual(["Anthropic", "Cheaper Inference", "Gab.ai", "OpenAI", "OpenRouter"]);
    expect(ui.container.textContent).toContain("Anthropic API key");
    expect(ui.container.querySelector(".api-key-note")?.textContent).toBe(getProvider("anthropic")!.keyNote);
    const input = ui.container.querySelector("input") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(button(ui.container, "Test connection")?.disabled).toBe(true);
    await ui.unmount();
  });

  it("saving a key stores it, shows it masked, and tests it straight away", async () => {
    const { calls, view } = installCascade({ key: null });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    await typeInto(ui.container.querySelector("input") as HTMLInputElement, `  ${KEY} `);
    await click(button(ui.container, "Save")!);

    expect(calls.filter(([c]) => c === "setApiKey")).toEqual([["setApiKey", KEY]]);
    expect(calls.filter(([c]) => c === "testConnection")).toHaveLength(1);
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe(MASKED);
    expect(ui.container.querySelector(".test-result.ok")?.textContent).toBe("Connected — 0 models available, and claude-sonnet-5-5 answered a test request.");
    // The key is gone from the page: no field holds it and no text shows it.
    expect(ui.container.querySelector("input")).toBeNull();
    expect(ui.container.outerHTML).not.toContain(KEY);
    expect(ui.container.outerHTML).not.toContain("TESTKEY");
    expect(button(ui.container, "Replace")).toBeDefined();
    expect(button(ui.container, "Clear")).toBeDefined();
    await ui.unmount();
  });

  it("stores a key pasted with invisible characters without them, and will not save one that is only that", async () => {
    const { calls, view } = installCascade({ key: null });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    const input = () => ui.container.querySelector("input") as HTMLInputElement;

    await typeInto(input(), " ​ ");
    expect(button(ui.container, "Save")?.disabled).toBe(true);

    // A zero-width space in front and a no-break space behind: invisible in
    // the field, and enough to make the key impossible to send.
    await typeInto(input(), `​${KEY} `);
    await click(button(ui.container, "Save")!);
    expect(calls.filter(([c]) => c === "setApiKey")).toEqual([["setApiKey", KEY]]);
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe(MASKED);
    await ui.unmount();
  });

  it("reports a key that fails validation in plain words and keeps Replace at hand", async () => {
    const rejected = "Your Anthropic API key was rejected. It may be mistyped, revoked or expired — replace it in Settings → Providers.";
    const { view } = installCascade({ key: null, test: async () => ({ ok: false, error: rejected }) });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    await typeInto(ui.container.querySelector("input") as HTMLInputElement, KEY);
    await click(button(ui.container, "Save")!);

    const result = ui.container.querySelector(".error-text.test-result");
    expect(result?.textContent).toBe(rejected);
    expect(ui.container.querySelector(".test-result.ok")).toBeNull();
    expect(ui.container.outerHTML).not.toContain(KEY);

    // Replace swaps the masked display for an empty field; Cancel restores it.
    await click(button(ui.container, "Replace")!);
    const input = ui.container.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("");
    await click(button(ui.container, "Cancel")!);
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe(MASKED);
    await ui.unmount();
  });

  it("shows a saved key masked on open, and Clear removes it only after confirming", async () => {
    const { calls, view } = installCascade({ key: KEY });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe(MASKED);
    expect(ui.container.outerHTML).not.toContain(KEY);
    // Opening Settings does not spend a test request.
    expect(calls.some(([c]) => c === "testConnection")).toBe(false);

    await click(button(ui.container, "Clear")!);
    expect(calls.some(([c]) => c === "clearApiKey")).toBe(false);
    expect(ui.container.textContent).toContain("Remove this key from Cascade?");
    await click(button(ui.container, "Cancel")!);
    expect(ui.container.querySelector(".api-key-mask")).not.toBeNull();

    await click(button(ui.container, "Clear")!);
    await click(button(ui.container, "Remove")!);
    expect(calls.filter(([c]) => c === "clearApiKey")).toHaveLength(1);
    expect(ui.container.querySelector(".api-key-mask")).toBeNull();
    expect((ui.container.querySelector("input") as HTMLInputElement).type).toBe("password");
    expect(button(ui.container, "Test connection")?.disabled).toBe(true);
    await ui.unmount();
  });

  it("the manual Test connection button reports the result", async () => {
    let reply: ModelListResult = { ok: false, error: "Can't reach Anthropic. Check your internet connection and try again." };
    const { view } = installCascade({ key: KEY, test: async () => reply });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    await click(button(ui.container, "Test connection")!);
    expect(ui.container.querySelector(".error-text.test-result")?.textContent).toBe("Can't reach Anthropic. Check your internet connection and try again.");
    reply = { ok: true, models: [{ id: "a" }, { id: "b" }] as never, tested: "claude-opus-5-5" };
    await click(button(ui.container, "Test connection")!);
    expect(ui.container.querySelector(".test-result.ok")?.textContent).toBe("Connected — 2 models available, and claude-opus-5-5 answered a test request.");
    await ui.unmount();
  });

  it("switching provider swaps the key display and drops the previous test result", async () => {
    const { calls, view, state } = installCascade({ key: KEY });
    state.keys.gab = "gab-key-0123456789abcdefghij";
    const ui = await mountSection(view(), createElement(ProvidersSection));
    await click(button(ui.container, "Test connection")!);
    expect(ui.container.querySelector(".test-result")).not.toBeNull();

    const select = ui.container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "gab";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(calls).toContainEqual(["setProvider", "gab"]);
    expect(ui.container.textContent).toContain("Gab.ai API key");
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe("••••••••ghij");
    expect(ui.container.querySelector(".test-result")).toBeNull();
    expect(ui.container.querySelector(".api-key-note")).toBeNull();
    await ui.unmount();
  });

  it("other providers keep their behaviour: saving a key does not send a test request", async () => {
    const { calls, view } = installCascade({ provider: "gab", key: null });
    const ui = await mountSection(view(), createElement(ProvidersSection));
    await typeInto(ui.container.querySelector("input") as HTMLInputElement, "gab-key-0123456789abcdefghij");
    await click(button(ui.container, "Save")!);
    expect(calls).toContainEqual(["setApiKey", "gab-key-0123456789abcdefghij"]);
    expect(calls.some(([c]) => c === "testConnection")).toBe(false);
    expect(ui.container.querySelector(".api-key-mask")?.textContent).toBe("••••••••ghij");
    await ui.unmount();
  });
});

describe("default model selection", () => {
  const info = (id: string, baseCost: number) => ({ id, thinking: true, vision: true, baseCost, costLabel: `$${baseCost}.00/1M`, costTitle: "", costKind: "per-token" as const, costTier: null });
  const list = [info("claude-fable-5-2", 40), info("claude-sonnet-6", 10), info("claude-haiku-5-5", 1)];

  it("falls back to the provider's recommended model, not the cheapest, when the saved one is gone", async () => {
    const { calls, view, state } = installCascade({ key: KEY, list: { ok: true, models: list, recommended: "claude-sonnet-6" } });
    state.models.anthropic = "claude-sonnet-retired";
    const ui = await mountSection(view(), createElement(ModelsSection));
    expect(calls.filter(([c]) => c === "setModel")).toEqual([["setModel", "claude-sonnet-6"]]);
    expect((ui.container.querySelector("select") as HTMLSelectElement).value).toBe("claude-sonnet-6");
    await ui.unmount();
  });

  it("keeps the cheapest-model fallback for providers that recommend nothing", async () => {
    const { calls, view, state } = installCascade({ provider: "cheaperinference", key: KEY, list: { ok: true, models: list } });
    state.models.cheaperinference = "gone";
    const ui = await mountSection(view(), createElement(ModelsSection));
    expect(calls.filter(([c]) => c === "setModel")).toEqual([["setModel", "claude-haiku-5-5"]]);
    await ui.unmount();
  });

  it("a provider switch never writes one provider's model into the other", async () => {
    const other = [info("m-cheap", 1), info("m-picked", 2)];
    const { calls, view, state } = installCascade({
      provider: "cheaperinference",
      key: "ci-key-0123456789abcdefghij",
      list: (provider) => (provider === "anthropic" ? { ok: true, models: list, recommended: "claude-sonnet-6" } : { ok: true, models: other }),
    });
    state.keys.anthropic = KEY;
    state.models.cheaperinference = "m-picked";
    state.models.anthropic = "claude-fable-5-2";
    const ui = await mountSection(view(), createElement("div", null, createElement(ProvidersSection), createElement(ModelsSection)));
    await settle();
    const modelSelect = () => ui.container.querySelectorAll("select")[1] as HTMLSelectElement;
    expect(modelSelect().value).toBe("m-picked");

    for (const [to, expected] of [["anthropic", "claude-fable-5-2"], ["cheaperinference", "m-picked"]] as const) {
      const providerSelect = ui.container.querySelector("select") as HTMLSelectElement;
      await act(async () => {
        providerSelect.value = to;
        providerSelect.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await settle();
      await settle();
      expect(modelSelect().value).toBe(expected);
      expect(Array.from(modelSelect().options).map((o) => o.value)).toContain(expected);
    }
    // Each provider still has exactly the model the user picked for it.
    expect(calls.filter(([c]) => c === "setModel")).toEqual([]);
    expect(state.models).toEqual({ cheaperinference: "m-picked", anthropic: "claude-fable-5-2" });
    await ui.unmount();
  });

  it("replacing a rejected key reloads the model list and clears the old error", async () => {
    const rejected = "Your Anthropic API key was rejected. It may be mistyped, revoked or expired — replace it in Settings → Providers.";
    const { view } = installCascade({
      key: "sk-ant-api03-WRONGKEY0123456789abcdefghijklmnop-bad1",
      list: (_provider, key) => (key === KEY ? { ok: true, models: list, recommended: "claude-sonnet-6" } : { ok: false, error: rejected }),
    });
    const ui = await mountSection(view(), createElement("div", null, createElement(ProvidersSection), createElement(ModelsSection)));
    await settle();
    expect(ui.container.textContent).toContain(rejected);

    await click(button(ui.container, "Replace")!);
    await typeInto(ui.container.querySelector('input[type="password"]') as HTMLInputElement, KEY);
    await click(button(ui.container, "Save")!);
    await settle();
    const modelSelect = ui.container.querySelectorAll("select")[1] as HTMLSelectElement;
    expect(Array.from(modelSelect.options).map((o) => o.value)).toEqual(["claude-haiku-5-5", "claude-sonnet-6", "claude-fable-5-2"]);
    expect(ui.container.querySelectorAll(".error-text")).toHaveLength(0);
    await ui.unmount();
  });

  it("shows the model listing put in effect, without recording it as the user's pick", async () => {
    // The list reports a newer Sonnet. The main process makes it the default
    // as it answers; the page was still showing the previous default.
    const older = info("claude-sonnet-5-5", 9);
    const { calls, view } = installCascade({ key: KEY, list: { ok: true, models: [...list, older], recommended: "claude-sonnet-6", selected: "claude-sonnet-6" } });
    expect(view().model).toBe("claude-sonnet-5-5");
    const ui = await mountSection(view(), createElement(ModelsSection));
    expect((ui.container.querySelector("select") as HTMLSelectElement).value).toBe("claude-sonnet-6");
    expect(calls.some(([c]) => c === "setModel")).toBe(false);

    // Refresh keeps a model the user picks while the list is still loading.
    const select = ui.container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      button(ui.container, "Refresh models")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      select.value = "claude-fable-5-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    await settle();
    expect((ui.container.querySelector("select") as HTMLSelectElement).value).toBe("claude-fable-5-2");
    expect(calls.filter(([c]) => c === "setModel")).toEqual([["setModel", "claude-fable-5-2"]]);
    await ui.unmount();
  });

  it("never overrides a model the user picked that is still offered", async () => {
    const { calls, view, state } = installCascade({ key: KEY, list: { ok: true, models: list, recommended: "claude-sonnet-6" } });
    state.models.anthropic = "claude-fable-5-2";
    const ui = await mountSection(view(), createElement(ModelsSection));
    expect(calls.some(([c]) => c === "setModel")).toBe(false);
    expect((ui.container.querySelector("select") as HTMLSelectElement).value).toBe("claude-fable-5-2");
    await ui.unmount();
  });
});

describe("the active provider in the chat header", () => {
  it("names the provider in front of the model", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (provider?: string, current = "claude-sonnet-5-5") =>
      act(async () => { root.render(createElement(ModelPicker, { provider, models: [], current, disabled: false, onChange: () => {} })); });

    await render("Anthropic");
    expect(container.querySelector('[data-testid="active-provider"]')?.textContent).toBe("Anthropic");
    expect(container.querySelector(".model-current")?.textContent).toBe("claude-sonnet-5-5");
    expect(container.querySelector(".model-button")?.getAttribute("title")).toContain("Provider: Anthropic");

    await render("Gab.ai", "arya");
    expect(container.querySelector('[data-testid="active-provider"]')?.textContent).toBe("Gab.ai");
    expect(container.querySelector(".model-current")?.textContent).toBe("arya");

    await act(async () => { root.unmount(); });
    document.body.removeChild(container);
  });
});
