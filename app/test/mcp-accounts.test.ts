/**
 * Settings → Accounts' MCP sign-in and sign-out (2026-12-08), through the real McpManager against the local stand-in of
 * an MCP server with its OAuth server (the Tripo stand-in: dynamic registration, PKCE, state).
 *
 * Before this, an MCP server could not be signed out of: deleting its sign-in only made the next start send the browser
 * to the vendor's sign-in page. And two managers read the same list and the same sign-ins (Chat's and 3D Suite's), so
 * a sign-out has to reach both. The browser is a fetch that follows the redirects.
 */
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { dataDir, opened } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mcp-accounts-${process.pid}-${Date.now()}`, opened: [] as string[] };
});
vi.mock("electron", () => ({
  app: { getPath: () => dataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s, "utf8").toString("base64")}`),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").slice(4), "base64").toString("utf8"),
  },
  // The system browser: any page opened this way is a sign-in the person did not ask for. Counted, never visited.
  shell: { openExternal: async (u: string) => void opened.push(u) },
}));

import { McpManager } from "../src/main/mcp.js";
// @ts-expect-error a plain .mjs fixture
import { startTripoStandin } from "./fixtures/tripo-standin.mjs";

let standin: Awaited<ReturnType<typeof startTripoStandin>>;
let port = 0;
const managers: McpManager[] = [];
/** A browser that is already signed in to the vendor: it goes straight back to the app. */
const browser = (u: string): void => void fetch(u, { redirect: "follow" }).catch(() => {});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

function setup(name: string): { configPath: string; chat: McpManager; suite: McpManager } {
  const dir = path.join(dataDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(dir, "mcp.json");
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { oa: { url: standin.url } } }));
  const chat = new McpManager(configPath);
  // 3D Suite's manager: its own processes of the ticked servers, the same list and sign-ins.
  const suite = new McpManager(configPath, { only: () => ["oa"] });
  managers.push(chat, suite);
  return { configPath, chat, suite };
}

beforeAll(async () => {
  await import("electron");
  await new Promise((r) => setTimeout(r, 0));
  standin = await startTripoStandin({
    tools: { ping: { description: "Answers pong.", inputSchema: { type: "object", properties: {} }, run: async () => ({ content: [{ type: "text", text: "pong" }] }) } },
  });
  port = await freePort();
  fs.mkdirSync(dataDir, { recursive: true });
});
afterAll(async () => {
  for (const m of managers) await m.shutdown();
  await standin?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("signing in to, out of, and switching an MCP server's account", () => {
  it("signs out everywhere, stays signed out across a reload with no browser, and signs in again on the same registration", async () => {
    const { chat, suite } = setup("both");
    const status = await chat.signIn("oa", { openUrl: browser, callbackPort: port });
    expect(status).toEqual({ name: "oa", status: "connected", toolCount: 1 });
    expect(Object.keys(chat.getTools())).toEqual(["oa__ping"]);
    const registrations = standin.state.registrations.length;
    await suite.reload();
    expect(Object.keys(suite.getTools())).toEqual(["oa__ping"]);

    await chat.signOut("oa");
    // Both managers dropped it: none goes on with the old sign-in.
    expect(chat.getTools()).toEqual({});
    expect(suite.getTools()).toEqual({});
    expect(chat.getStatuses()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
    expect(suite.getStatuses()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
    expect(chat.signInState("oa")).toEqual({ tokens: false, signedOut: true });
    await expect(chat.callRaw("oa", "ping", {})).rejects.toThrow(/signed out of it\. Sign in from Settings/);

    // A restart (or saving the MCP list): no browser, no request to the server.
    const authorizations = standin.state.authorizations.length;
    expect(await chat.reload()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
    expect(opened).toEqual([]);
    expect(standin.state.authorizations.length).toBe(authorizations);

    // "Switch account": the server's page is asked to ask who you are; the registration is kept.
    await chat.signIn("oa", { openUrl: browser, callbackPort: port, promptLogin: true });
    expect(standin.state.authorizations.at(-1)).toMatchObject({ prompt: "login" });
    expect(standin.state.registrations.length).toBe(registrations);
    expect(chat.getStatuses()).toEqual([{ name: "oa", status: "connected", toolCount: 1 }]);
    // 3D Suite's manager connects again on the new sign-in, without a browser.
    expect(Object.keys(suite.getTools())).toEqual(["oa__ping"]);
    expect(opened).toEqual([]);
  }, 30_000);

  it("a plain sign-in does not ask the page to ask who you are", async () => {
    const { chat } = setup("plain");
    await chat.signIn("oa", { openUrl: browser, callbackPort: port });
    expect(standin.state.authorizations.at(-1)?.prompt).toBeUndefined();
  }, 30_000);

  it("a cancelled sign-in leaves the server signed out, so the next start opens no browser", async () => {
    const { chat } = setup("cancel");
    const abort = new AbortController();
    const urls: string[] = [];
    // The browser never comes back: the person closed the tab. Then Cancel.
    const run = chat.signIn("oa", { openUrl: () => {}, onUrl: (u) => urls.push(u), callbackPort: port, signal: abort.signal });
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    abort.abort();
    await expect(run).rejects.toThrow(/sign-in cancelled/);
    expect(chat.getStatuses()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
    expect(chat.signInState("oa")).toEqual({ tokens: false, signedOut: true });
    expect(await chat.reload()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
    expect(opened).toEqual([]);
  }, 30_000);

  it("a sign-in declined in the browser leaves the server signed out", async () => {
    const { chat } = setup("deny");
    standin.state.deny = true;
    try {
      await expect(chat.signIn("oa", { openUrl: browser, callbackPort: port })).rejects.toMatchObject({ code: "access_denied" });
    } finally {
      standin.state.deny = false;
    }
    expect(chat.signInState("oa").signedOut).toBe(true);
    expect(chat.getStatuses()).toEqual([{ name: "oa", status: "signed-out", toolCount: 0 }]);
  }, 30_000);

  it("adds a URL server to the list without connecting it, and refuses a name that is taken", async () => {
    const { configPath, chat } = setup("add");
    chat.addUrlServer("vendor", "https://mcp.example.com/mcp");
    expect(JSON.parse(fs.readFileSync(configPath, "utf8")).mcpServers.vendor).toEqual({ url: "https://mcp.example.com/mcp" });
    expect(chat.getStatuses()).toEqual([]);
    expect(() => chat.addUrlServer("oa", "https://mcp.example.com/mcp")).toThrow(/already has a server named "oa"/);
  });
});
