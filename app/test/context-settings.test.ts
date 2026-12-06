/**
 * Settings → Advanced → Agent: prompt caching and the compaction threshold. Caching only ever applies to an
 * endpoint that speaks the Anthropic API; the automatic threshold follows whether it applies.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import * as fs from "node:fs";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-context-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}));

import { validateIpcArgs } from "../src/shared/ipc-schemas.js";

async function freshSettings() {
  vi.resetModules();
  return import("../src/main/settings.js");
}

// The first load transforms the settings module's whole import graph (seconds when the full suite runs alongside):
// done once here, with its own time limit, so each test's fresh load is quick.
beforeAll(async () => {
  await import("../src/main/settings.js");
}, 60_000);
beforeEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("context settings", () => {
  it("default to caching for an hour and an automatic threshold", async () => {
    const s = await freshSettings();
    expect(s.getContextSettings()).toEqual({ promptCache: true, cacheTtl: "1h", compactAtK: null });
    expect(s.contextFor(true)).toEqual({ promptCache: { ttl: "1h" }, compactAtTokens: 100_000 });
  });

  it("never cache on an endpoint that is not Anthropic's, and compact sooner there", async () => {
    const s = await freshSettings();
    expect(s.contextFor(false)).toEqual({ promptCache: false, compactAtTokens: 30_000 });
  });

  it("are kept across a restart, checked and clamped", async () => {
    const first = await freshSettings();
    expect(first.setContextSettings({ cacheTtl: "5m", compactAtK: 2_000 })).toEqual({ promptCache: true, cacheTtl: "5m", compactAtK: 500 });
    first.setContextSettings({ compactAtK: 3 });
    const again = await freshSettings();
    expect(again.getContextSettings()).toEqual({ promptCache: true, cacheTtl: "5m", compactAtK: 20 });
    expect(again.contextFor(true)).toEqual({ promptCache: { ttl: "5m" }, compactAtTokens: 20_000 });
  });

  it("turned off, give no caching and the uncached automatic threshold", async () => {
    const s = await freshSettings();
    s.setContextSettings({ promptCache: false });
    expect(s.contextFor(true)).toEqual({ promptCache: false, compactAtTokens: 30_000 });
    s.setContextSettings({ compactAtK: null });
    expect(s.getContextSettings().compactAtK).toBeNull();
  });

  it("refuse anything else over IPC", () => {
    const check = (args: unknown[]) => validateIpcArgs("settings:setContextSettings", args);
    expect(() => check([{ promptCache: false, cacheTtl: "5m", compactAtK: 80 }])).not.toThrow();
    expect(() => check([{ compactAtK: null }])).not.toThrow();
    expect(() => check([{ cacheTtl: "2h" }])).toThrow(/cacheTtl/);
    expect(() => check([{ promptCache: "yes" }])).toThrow(/promptCache/);
    expect(() => check([{ apiKey: "x" }])).toThrow(/unknown/);
    expect(() => check([null])).toThrow(/object/);
  });
});
