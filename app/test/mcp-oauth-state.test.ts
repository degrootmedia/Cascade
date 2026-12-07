/**
 * Chat's remote MCP sign-in sends a random OAuth `state` and checks it on the way back (2026-12-06). Servers built on
 * Ory Hydra, Tripo's among them, refuse a sign-in without one (`invalid_state`); before this, Chat sent none. Run
 * through Chat's own McpManager against the local stand-in of Tripo's MCP and OAuth servers, which refuses a missing
 * or short state as Tripo's did. The browser is a fetch that follows the redirects; Chat's callback port is the fixed
 * one (17971).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { dataDir, opened } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mcp-oauth-${process.pid}-${Date.now()}`, opened: [] as string[] };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s, "utf8").toString("base64")}`),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").slice(4), "base64").toString("utf8"),
  },
  shell: {
    // Chat opens the browser first and listens after: the "browser" comes back a moment later.
    openExternal: async (u: string) => {
      opened.push(u);
      setTimeout(() => void fetch(u, { redirect: "follow" }).catch(() => {}), 300);
    },
  },
}));

import { McpManager } from "../src/main/mcp.js";
// @ts-expect-error a plain .mjs fixture
import { startTripoStandin } from "./fixtures/tripo-standin.mjs";

let standin: Awaited<ReturnType<typeof startTripoStandin>>;
let mcp: McpManager;

beforeAll(async () => {
  await import("electron");
  await new Promise((r) => setTimeout(r, 0));
  standin = await startTripoStandin({
    tools: { tripo_ping: { description: "Answers pong.", inputSchema: { type: "object", properties: {} }, run: async () => ({ content: [{ type: "text", text: "pong" }] }) } },
  });
  fs.mkdirSync(dataDir, { recursive: true });
});
afterAll(async () => {
  await mcp?.shutdown();
  await standin?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("Chat's MCP sign-in and the OAuth state", () => {
  it("signs in to a server that requires a state (Tripo's kind): a fresh random one is sent, and the tools arrive", async () => {
    const configPath = path.join(dataDir, "mcp.json");
    fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { tripo: { url: standin.url } } }));
    mcp = new McpManager(configPath);
    const statuses = await mcp.reload();
    expect(statuses).toEqual([{ name: "tripo", status: "connected", toolCount: 1 }]);
    expect(opened).toHaveLength(1);
    const state = standin.state.authorizations.at(-1)!.state as string;
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(await mcp.getTools()["tripo__tripo_ping"].run({}, "")).toMatchObject({ text: "pong" });
  }, 30_000);
});
