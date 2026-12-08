/**
 * The 3D tab's Tripo Studio connection (beta), 2026-12-06: the real MCP SDK client and OAuth flow against a local
 * stand-in of Tripo's MCP and OAuth servers (test/fixtures/tripo-standin.mjs), shaped as the real ones answered when
 * probed. The "browser" is a fetch that follows the consent page's redirect back to the loopback callback, as a
 * browser that is already signed in to Tripo does.
 *
 * What it must do: never open a browser unless the Sign-in button asked; not even register a client while signed out
 * (Tripo rate-limits registration); sign in once and stay signed in across restarts (refresh token); turn every
 * failure into words a person can act on; keep the registration when signing out.
 */
import { getEventListeners } from "node:events";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-tripo-conn-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({
  // A reversible stand-in for the OS key: what matters here is that nothing is written in plain text.
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s, "utf8").toString("base64")}`),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").slice(4), "base64").toString("utf8"),
  },
  shell: {
    openExternal: () => {
      throw new Error("the system browser must never be opened in a test");
    },
  },
}));

import { createTripoConnection, tripoErrorText, TRIPO_SCOPES } from "../src/main/model3d/tripo-connection.js";
// @ts-expect-error a plain .mjs fixture
import { startTripoStandin } from "./fixtures/tripo-standin.mjs";

type Standin = Awaited<ReturnType<typeof startTripoStandin>>;
let standin: Standin;

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  // mcp-auth.ts loads Electron lazily; let that finish before the first provider reads its file.
  await import("electron");
  await new Promise((r) => setTimeout(r, 0));
  standin = await startTripoStandin({
    tools: {
      text_to_model: { description: "Make a model from words.", inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] }, run: async (args: { prompt: string }) => ({ content: [{ type: "text", text: `task for ${args.prompt}` }] }) },
      slow: { description: "Answers after 3 s.", inputSchema: { type: "object", properties: {} }, run: () => new Promise((r) => setTimeout(() => r({ content: [{ type: "text", text: "late" }] }), 3000)) },
    },
  });
});
afterAll(async () => {
  await standin?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let n = 0;
const opened: string[] = [];
/** A browser already signed in to Tripo: it follows the consent page back to Cascade's callback. */
const signedInBrowser = (url: string): void => {
  opened.push(url);
  void fetch(url, { redirect: "follow" }).catch(() => {});
};
const connections: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const c of connections.splice(0)) await c.close();
  opened.length = 0;
  standin.state.deny = false;
  standin.state.rateLimitRegistrations = 0;
  standin.state.revokeAll = false;
  standin.state.tokenTtl = 3600;
});

async function connection(opts: { authDir?: string; openUrl?: (url: string) => void; signInTimeoutMs?: number } = {}) {
  const authDir = opts.authDir ?? path.join(dataDir, `auth-${++n}`);
  const changes: string[] = [];
  const conn = createTripoConnection({ authDir, url: standin.url, openUrl: opts.openUrl ?? signedInBrowser, callbackPort: await freePort(), ...(opts.signInTimeoutMs ? { signInTimeoutMs: opts.signInTimeoutMs } : {}), changed: () => changes.push(conn.state().state) });
  connections.push(conn);
  return { conn, authDir, changes };
}

describe("signed out", () => {
  it("connecting does nothing at all: no browser, no client registration, no MCP request", async () => {
    const before = { reg: standin.state.registrations.length, auth: standin.state.authorizations.length, calls: standin.state.calls.length };
    const { conn } = await connection();
    await conn.ensure();
    expect(conn.state()).toEqual({ state: "signed-out" });
    expect(opened).toEqual([]);
    expect(standin.state.registrations.length).toBe(before.reg);
    expect(standin.state.authorizations.length).toBe(before.auth);
    await expect(conn.call("text_to_model", { prompt: "a crate" })).rejects.toThrow(/not signed in to Tripo/);
    expect(standin.state.calls.length).toBe(before.calls);
  });
});

describe("calls under one Stop signal (2026-12-06)", () => {
  // A job is polled every few seconds for up to 30 minutes, every poll under the request's one Stop signal. The MCP
  // SDK adds an abort listener to the signal it is given for each request and never removes it: the live run warned
  // "11 abort listeners added to [AbortSignal]" after half a minute, and a Stop would have sent Tripo a cancellation
  // for every finished poll.
  it("leave no listener on it however many calls ran, and Stop still stops the call in flight", async () => {
    const { conn } = await connection();
    await conn.signIn();
    const stop = new AbortController();
    for (let i = 0; i < 15; i++) await conn.call("text_to_model", { prompt: `poll ${i}` }, { signal: stop.signal });
    expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
    const started = Date.now();
    const slow = conn.call("slow", {}, { signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await expect(slow).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
  });
});

describe("Sign in to Tripo", () => {
  it("registers once, asks for Tripo's scopes and offline_access with PKCE, connects, and keeps the sign-in encrypted", async () => {
    const regs = standin.state.registrations.length;
    const { conn, authDir } = await connection();
    await conn.signIn();
    expect(conn.state()).toEqual({ state: "connected", tools: ["text_to_model", "slow"] });
    expect(opened).toHaveLength(1);
    expect(standin.state.registrations.length).toBe(regs + 1);
    const reg = standin.state.registrations.at(-1)!;
    expect(reg.body.scope).toBe(TRIPO_SCOPES);
    expect(reg.body.token_endpoint_auth_method).toBe("none");
    const asked = standin.state.authorizations.at(-1)!;
    expect(asked.scope).toBe(TRIPO_SCOPES);
    expect(asked.code_challenge_method).toBe("S256");
    expect(asked.resource).toBe(standin.url);
    const call = await conn.call("text_to_model", { prompt: "a crate" });
    expect(call.content).toEqual([{ type: "text", text: "task for a crate" }]);
    // On disk: encrypted, the token nowhere in plain text.
    const stored = fs.readFileSync(path.join(authDir, "tripo.bin"), "utf8");
    const token = [...standin.state.tokens.keys()].at(-1)!;
    expect(stored).not.toContain(token);
  });

  it("after a restart it connects without a browser and without registering again", async () => {
    const first = await connection();
    await first.conn.signIn();
    await first.conn.close();
    const regs = standin.state.registrations.length;
    opened.length = 0;
    const again = await connection({ authDir: first.authDir, openUrl: () => opened.push("unexpected") });
    expect(again.conn.state()).toEqual({ state: "signed-in" });
    await again.conn.ensure();
    expect(again.conn.state().state).toBe("connected");
    expect(opened).toEqual([]);
    expect(standin.state.registrations.length).toBe(regs);
    expect(again.changes).toEqual(["connecting", "connected"]);
  });

  it("an expired access token is refreshed silently (offline_access gave a refresh token)", async () => {
    standin.state.tokenTtl = 1;
    const first = await connection();
    await first.conn.signIn();
    await first.conn.close();
    opened.length = 0;
    await new Promise((r) => setTimeout(r, 1100));
    const before = standin.state.tokenRequests.filter((t: { grant_type: string }) => t.grant_type === "refresh_token").length;
    const again = await connection({ authDir: first.authDir, openUrl: () => opened.push("unexpected") });
    await again.conn.ensure();
    expect(again.conn.state().state).toBe("connected");
    expect(standin.state.tokenRequests.filter((t: { grant_type: string }) => t.grant_type === "refresh_token").length).toBe(before + 1);
    expect(opened).toEqual([]);
  });

  it("an expired sign-in whose refresh Tripo refuses becomes 'signed out' with a note, never a browser tab", async () => {
    standin.state.tokenTtl = 1;
    const first = await connection();
    await first.conn.signIn();
    await first.conn.close();
    opened.length = 0;
    await new Promise((r) => setTimeout(r, 1100));
    standin.state.refreshTokens.clear();
    const again = await connection({ authDir: first.authDir, openUrl: () => opened.push("unexpected") });
    await again.conn.ensure();
    expect(again.conn.state()).toEqual({ state: "signed-out", message: "Your Tripo sign-in has expired. Sign in again." });
    expect(opened).toEqual([]);
  });

  it("a sign-in Tripo refuses even after a refresh (revoked) becomes 'signed out' with a note, never a browser tab", async () => {
    const first = await connection();
    await first.conn.signIn();
    await first.conn.close();
    opened.length = 0;
    standin.state.revokeAll = true;
    const again = await connection({ authDir: first.authDir, openUrl: () => opened.push("unexpected") });
    await again.conn.ensure();
    expect(again.conn.state()).toEqual({ state: "signed-out", message: "Your Tripo sign-in has expired. Sign in again." });
    expect(opened).toEqual([]);
    // Signing in again reuses the registration.
    standin.state.revokeAll = false;
    const regs = standin.state.registrations.length;
    const third = await connection({ authDir: first.authDir });
    await third.conn.signIn();
    expect(third.conn.state().state).toBe("connected");
    expect(standin.state.registrations.length).toBe(regs);
  });

  it("Switch account asks Tripo's page to sign in again beside the consent offline_access needs, and only that once (2026-12-08)", async () => {
    // Found by the built-app check: `prompt=login` replaced the SDK's `prompt=consent`, which OpenID Connect requires
    // for a refresh token, so the switched account would have been signed out again within the hour.
    const { conn } = await connection();
    await conn.signIn();
    expect(standin.state.authorizations.at(-1)!.prompt).toBe("consent");
    await conn.signOut();
    await conn.signIn({ promptLogin: true });
    expect(standin.state.authorizations.at(-1)!.prompt).toBe("login consent");
    expect(conn.state().state).toBe("connected");
    await conn.signOut();
    await conn.signIn();
    expect(standin.state.authorizations.at(-1)!.prompt).toBe("consent");
  });

  it("signing out forgets the sign-in but keeps the registration", async () => {
    const { conn, authDir } = await connection();
    await conn.signIn();
    await conn.signOut();
    expect(conn.state()).toEqual({ state: "signed-out" });
    const regs = standin.state.registrations.length;
    const again = await connection({ authDir });
    await again.conn.ensure();
    expect(again.conn.state().state, "nothing stored: no connection").toBe("signed-out");
    await again.conn.signIn();
    expect(again.conn.state().state).toBe("connected");
    expect(standin.state.registrations.length).toBe(regs);
  });

  it("Tripo's registration rate limit is said in words, with its wait, and nothing opens", async () => {
    standin.state.rateLimitRegistrations = 1;
    const { conn } = await connection();
    await expect(conn.signIn()).rejects.toThrow("Tripo's sign-in service is turning requests away for a while (rate limit). Tripo asks to wait about 23 minutes. Try again then.");
    expect(conn.state()).toEqual({ state: "error", message: "Tripo's sign-in service is turning requests away for a while (rate limit). Tripo asks to wait about 23 minutes. Try again then." });
    expect(opened).toEqual([]);
    // Next time it goes through.
    await conn.signIn();
    expect(conn.state().state).toBe("connected");
  });

  it("declined in the browser, cancelled, or timed out: each says so", async () => {
    standin.state.deny = true;
    const declined = await connection();
    await expect(declined.conn.signIn()).rejects.toThrow("Sign-in to Tripo was declined in the browser.");
    expect(declined.conn.state()).toEqual({ state: "signed-out", message: "Sign-in to Tripo was declined in the browser." });
    standin.state.deny = false;

    const waiting = await connection({ openUrl: () => {} });
    const p = waiting.conn.signIn();
    await vi.waitFor(() => expect(waiting.conn.state().state).toBe("signing-in"));
    await new Promise((r) => setTimeout(r, 200));
    waiting.conn.cancelSignIn();
    await expect(p).rejects.toThrow("Sign-in to Tripo was cancelled.");
    expect(waiting.conn.state()).toEqual({ state: "signed-out", message: "Sign-in to Tripo was cancelled." });

    const slow = await connection({ openUrl: () => {}, signInTimeoutMs: 300 });
    await expect(slow.conn.signIn()).rejects.toThrow("Sign-in to Tripo timed out");
  });

  it("while the browser is out, the page hears 'signing-in' (its Cancel shows), and nothing waits for the browser (2026-12-06, found by review)", async () => {
    // The sign-in told the page before it counted as started: the page heard "signed-out" and never showed "Waiting
    // for the browser... Cancel". And ensure() returned the sign-in itself, so a Forma request waited for the browser.
    const browser: string[] = [];
    const { conn, changes } = await connection({ openUrl: (u) => browser.push(u) });
    const p = conn.signIn();
    p.catch(() => {});
    expect(changes[0]).toBe("signing-in");
    const ensured = await Promise.race([conn.ensure().then(() => "went on"), new Promise((r) => setTimeout(() => r("waited for the browser"), 500))]);
    expect(ensured).toBe("went on");
    // Cancelled at once (before the callback server even listens): it ends, and no browser opens afterwards.
    conn.cancelSignIn();
    await expect(p).rejects.toThrow("Sign-in to Tripo was cancelled.");
    expect(conn.state().state).toBe("signed-out");
    await new Promise((r) => setTimeout(r, 300));
    expect(browser).toEqual([]);
  });

  it("sends a random state of Tripo's length to the sign-in page, and refuses a code that comes back with another (2026-12-06)", async () => {
    const first = await connection();
    await first.conn.signIn();
    const sent = standin.state.authorizations.at(-1)!.state as string;
    expect(sent.length).toBeGreaterThanOrEqual(32);
    // A callback this sign-in did not start: right shape, wrong state. No token is asked for.
    const tokenRequests = standin.state.tokenRequests.length;
    const forged = await connection({
      openUrl: (u) => {
        const back = new URL(new URL(u).searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "code-from-elsewhere");
        back.searchParams.set("state", "not-this-sign-in");
        void fetch(back).catch(() => {});
      },
    });
    await expect(forged.conn.signIn()).rejects.toThrow("The browser came back from a sign-in Cascade did not start. Try again.");
    expect(standin.state.tokenRequests.length).toBe(tokenRequests);
    expect(forged.conn.state().state).toBe("signed-out");
    // Each sign-in page gets a state of its own.
    await forged.conn.signIn().catch(() => {});
    const again = await connection();
    await again.conn.signIn();
    expect(standin.state.authorizations.at(-1)!.state).not.toBe(sent);
  });

  it("errors in words", () => {
    expect(tripoErrorText(new Error("registration rate limit exceeded"), 60)).toContain("about 1 minute.");
    expect(tripoErrorText(new Error("boom"))).toBe("Tripo: boom");
  });
});
