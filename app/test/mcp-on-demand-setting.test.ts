/**
 * Settings → MCP Servers → "On demand" (2026-12-09). A server named "higgsfield" is the user's own server, like any
 * other: its tick is kept. (The start of the app used to untick it every time, a leftover of the removed Higgsfield
 * MCP media transport, so the server's tools were in every Chat request whatever the person chose.)
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-on-demand-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}));

async function freshSettings() {
  vi.resetModules();
  return import("../src/main/settings.js");
}

// The first load transforms the settings module's whole import graph: done once, with its own time limit.
beforeAll(async () => {
  await import("../src/main/settings.js");
}, 60_000);
beforeEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("the On demand tick of an MCP server", () => {
  it("is kept across a restart for a server named higgsfield, like any other", async () => {
    const first = await freshSettings();
    first.setMcpOnDemand(["higgsfield", "notes"]);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8")).mcpOnDemand).toEqual(["higgsfield", "notes"]);
    const again = await freshSettings();
    expect(again.getMcpOnDemand()).toEqual(["higgsfield", "notes"]);
  });

  it("a stored media provider of the removed Higgsfield MCP transport still reads as its CLI successor", async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ mediaProvider: "higgsfield", mcpOnDemand: ["higgsfield"] }));
    const s = await freshSettings();
    expect(s.getMediaProvider()).toBe("higgsfield-cli");
    expect(s.getMcpOnDemand()).toEqual(["higgsfield"]);
  });
});
