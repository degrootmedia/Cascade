/**
 * 3D Suite's connection to Tripo Studio's hosted MCP server (beta): `https://msapi.tripo3d.ai/mcp`, signed in with
 * the person's own Tripo Studio account over OAuth (no API key, nothing installed). Jobs spend that account's Studio
 * credits, the same pool as Tripo's web app.
 *
 * It is the app's own connection, not an entry of the user's mcp.json, so Chat never starts it and nothing else can
 * open a browser for it:
 *   - signed out (no sign-in stored): it does not connect at all, so not even a client registration is attempted
 *     (Tripo rate-limits those);
 *   - signed in: it connects when 3D Suite needs it, without a browser; a sign-in that expired and cannot be
 *     refreshed turns into "signed out" with a note, never into a browser tab;
 *   - only `signIn()` (the "Sign in to Tripo" button) opens the browser. It listens on the loopback callback first,
 *     then sends the browser to Tripo's sign-in page, and connects when the code comes back.
 *
 * The client registration is kept when the person signs out, so signing in again does not register again.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Model3dTripo } from "../../shared/model3d.js";
import { AuthorizationDeniedError, McpOAuthProvider, listenForAuthorizationCode } from "../mcp-auth.js";

export const TRIPO_MCP_URL = "https://msapi.tripo3d.ai/mcp";
/**
 * What the app asks Tripo for: the scopes its server lists (msapi.tripo3d.ai/.well-known/oauth-protected-resource/mcp)
 * plus `offline_access`, which Tripo's authorization server offers and which is what gets a refresh token, so a
 * sign-in lasts longer than one access token.
 */
export const TRIPO_SCOPES = "asset:read asset:download asset:upload asset:create asset:edit task:read task:cancel offline_access";

const CONNECT_TIMEOUT_MS = 20_000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export interface TripoConnectionDeps {
  /** Where the sign-in is kept (encrypted with the OS key, as Chat's MCP sign-ins are). */
  authDir: string;
  /** The server (a stand-in in tests and in the built-app check). */
  url?: string;
  scope?: string;
  /** Opens Tripo's sign-in page (default: the system browser). */
  openUrl?: (url: string) => void;
  /** The loopback port the browser comes back to (default: Cascade's MCP callback port). */
  callbackPort?: number;
  signInTimeoutMs?: number;
  /** The state changed: the page's Tripo line. */
  changed(): void;
  log?(line: string): void;
}

/** Tripo's answer in a person's words. `retryAfter`: seconds, from Tripo's last "too many requests" reply. */
export function tripoErrorText(e: unknown, retryAfter: number | null = null): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/rate limit|too many requests|temporarily_unavailable/i.test(m) || (e as { errorCode?: string })?.errorCode === "temporarily_unavailable") {
    const wait = retryAfter ? ` Tripo asks to wait about ${Math.max(1, Math.round(retryAfter / 60))} minute${Math.round(retryAfter / 60) === 1 ? "" : "s"}.` : "";
    return `Tripo's sign-in service is turning requests away for a while (rate limit).${wait} Try again then.`;
  }
  if (e instanceof AuthorizationDeniedError) {
    if (e.code === "access_denied") return "Sign-in to Tripo was declined in the browser.";
    if (e.code === "state_mismatch") return "The browser came back from a sign-in Cascade did not start. Try again.";
    return `Tripo did not sign you in (${e.code}).`;
  }
  if (/sign-in cancelled/i.test(m)) return "Sign-in to Tripo was cancelled.";
  if (/sign-in timed out/i.test(m)) return "Sign-in to Tripo timed out: the browser did not come back to Cascade. Try again.";
  if (/callback server failed/i.test(m)) return "Another sign-in is still waiting for its browser. Finish or close it, then try again.";
  if (e instanceof UnauthorizedError) return "Your Tripo sign-in has expired. Sign in again.";
  return `Tripo: ${m}`;
}

/**
 * Tripo refused the stored sign-in: the SDK could not refresh it (UnauthorizedError), or the server still answered 401
 * after a refresh it accepted (a revoked sign-in).
 */
function signInRefused(e: unknown): boolean {
  return e instanceof UnauthorizedError || (e instanceof StreamableHTTPError && e.code === 401);
}

export function createTripoConnection(deps: TripoConnectionDeps) {
  const url = new URL(deps.url ?? TRIPO_MCP_URL);
  const scope = deps.scope ?? TRIPO_SCOPES;
  /** True only while the Sign-in button's flow runs: then, and only then, the browser may open. */
  let interactive = false;
  /** "Switch account" (Settings → Accounts): Tripo's sign-in page is asked to ask who you are. */
  let promptLogin = false;
  /** The sign-in page the browser was sent to, while a sign-in runs (offered again if the browser did not open). */
  let signInUrl: string | null = null;
  let retryAfter: number | null = null;
  const fetchFn: FetchLike = async (input, init) => {
    const res = await fetch(input, init);
    if (res.status === 429) {
      const s = Number(res.headers.get("retry-after"));
      retryAfter = Number.isFinite(s) && s > 0 ? s : null;
    }
    return res;
  };
  const provider = new McpOAuthProvider("tripo", deps.authDir, {
    interactive: () => interactive,
    promptLogin: () => promptLogin,
    onAuthorizationUrl: (u) => {
      signInUrl = u;
      deps.changed();
    },
    scope,
    ...(deps.openUrl ? { openUrl: deps.openUrl } : {}),
    ...(deps.callbackPort ? { callbackPort: deps.callbackPort } : {}),
  });

  let client: Client | null = null;
  let tools: Tool[] = [];
  let connecting: Promise<void> | null = null;
  let signingIn: { promise: Promise<void>; cancel(): void } | null = null;
  /** Why the last attempt failed, or a note for the person (an expired sign-in). Cleared by the next success. */
  let note: string | null = null;
  let failed = false;

  const state = (): Model3dTripo => {
    if (client) return { state: "connected", tools: tools.map((t) => t.name) };
    if (signingIn) return { state: "signing-in", ...(signInUrl ? { url: signInUrl } : {}) };
    if (connecting) return { state: "connecting" };
    if (failed) return { state: "error", message: note ?? "Tripo could not be reached." };
    return provider.hasTokens() ? { state: "signed-in" } : { state: "signed-out", ...(note ? { message: note } : {}) };
  };

  async function drop(): Promise<void> {
    const c = client;
    client = null;
    tools = [];
    try {
      await c?.close();
    } catch {
      /* already closed */
    }
  }

  /** Connect with the stored sign-in, never opening a browser. */
  async function open(): Promise<void> {
    const next = new Client({ name: "cascade", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(url, { authProvider: provider, fetch: fetchFn });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer from ${url.host} within ${CONNECT_TIMEOUT_MS / 1000} s`)), CONNECT_TIMEOUT_MS);
    });
    try {
      await Promise.race([next.connect(transport), timeout]);
      const listed = await Promise.race([next.listTools(), timeout]);
      client = next;
      tools = listed.tools;
      note = null;
      failed = false;
      deps.log?.(`[tripo] connected: ${tools.length} tools`);
    } catch (e) {
      try {
        await next.close();
      } catch {
        /* not open */
      }
      if (signInRefused(e)) {
        // The stored sign-in no longer works and could not be refreshed. Forget it (the registration stays), say so.
        provider.invalidateCredentials("tokens");
        note = tripoErrorText(new UnauthorizedError());
        failed = false;
      } else {
        note = tripoErrorText(e, retryAfter);
        failed = true;
      }
      deps.log?.(`[tripo] not connected: ${note}`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Connected once this resolves, when a sign-in is stored; otherwise nothing happens. Never rejects, never opens a
   * browser, and never waits for one: during a sign-in it resolves at once (a request goes on without Tripo's tools
   * rather than wait, unstoppable, for the person's browser).
   */
  function ensure(): Promise<void> {
    if (client || !provider.hasTokens() || signingIn) return Promise.resolve();
    if (connecting) return connecting;
    let done!: () => void;
    connecting = new Promise<void>((r) => (done = r));
    // Told after `connecting` is set, so the page reads "connecting".
    deps.changed();
    void open()
      .catch(() => {
        /* the state says why */
      })
      .finally(() => {
        connecting = null;
        deps.changed();
        done();
      });
    return connecting;
  }

  /**
   * The "Sign in to Tripo" button: the browser opens on Tripo's sign-in page; resolves when connected. `promptLogin`
   * ("Switch account"): Tripo's page asks who you are even when the browser is still signed in to Tripo.
   */
  function signIn(opts: { promptLogin?: boolean } = {}): Promise<void> {
    if (signingIn) return signingIn.promise;
    const listener = listenForAuthorizationCode(deps.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS, deps.callbackPort, () => provider.expectedState());
    let cancelled = false;
    promptLogin = !!opts.promptLogin;
    signInUrl = null;
    const promise = (async () => {
      note = null;
      failed = false;
      try {
        // A Cancel before the callback server is up closes it before it listens: `code` says so, `listening` never would.
        await Promise.race([listener.listening, listener.code]);
        // A connection on the stored sign-in may be under way: once this sign-in is interactive, that one could open
        // the browser as well (an expired sign-in asks for a new one). It ends first (it never rejects).
        if (connecting) await connecting;
        interactive = !cancelled;
        retryAfter = null;
        const first = await auth(provider, { serverUrl: url, scope, fetchFn });
        if (first === "REDIRECT") {
          const code = await listener.code;
          await auth(provider, { serverUrl: url, scope, authorizationCode: code, fetchFn });
        }
        interactive = false;
        await drop();
        await open();
      } catch (e) {
        note = tripoErrorText(e, retryAfter);
        failed = !(e instanceof AuthorizationDeniedError) && !/sign-in cancelled/i.test(String((e as Error)?.message));
        deps.log?.(`[tripo] sign-in failed: ${note}`);
        throw new Error(note);
      } finally {
        interactive = false;
        promptLogin = false;
        signInUrl = null;
        listener.close();
      }
    })();
    signingIn = {
      promise: promise.finally(() => {
        signingIn = null;
        deps.changed();
      }),
      // Also while Tripo's sign-in page is still being found: the browser must not open after a Cancel.
      cancel: () => {
        cancelled = true;
        interactive = false;
        listener.close();
      },
    };
    // The button's caller reads the result from the state; nobody may be left with an unhandled rejection.
    signingIn.promise.catch(() => {});
    // Told once the sign-in counts as started, so the page reads "signing-in" (and shows its Cancel).
    deps.changed();
    return signingIn.promise;
  }

  async function call(name: string, args: Record<string, unknown>, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<CallToolResult> {
    await ensure();
    if (!client) throw new Error(state().state === "signed-out" ? "You are not signed in to Tripo. Sign in from 3D Suite (Tripo mode) or Settings → Models & Providers → Accounts, then try again." : (note ?? "Tripo is not connected."));
    // Each request gets its own signal, tied to the caller's for as long as the request runs: the SDK adds an abort
    // listener to the signal it is given and never removes it, and a job's polls share one Stop signal for up to 30
    // minutes (hundreds of listeners, and on Stop a cancellation sent for every finished poll).
    const run = async (c: Client): Promise<CallToolResult> => {
      const outer = opts.signal;
      if (!outer) return (await c.callTool({ name, arguments: args }, undefined, { timeout: opts.timeoutMs ?? 120_000, resetTimeoutOnProgress: true })) as CallToolResult;
      const own = new AbortController();
      const relay = (): void => own.abort(outer.reason);
      if (outer.aborted) relay();
      else outer.addEventListener("abort", relay, { once: true });
      try {
        return (await c.callTool({ name, arguments: args }, undefined, { timeout: opts.timeoutMs ?? 120_000, resetTimeoutOnProgress: true, signal: own.signal })) as CallToolResult;
      } finally {
        outer.removeEventListener("abort", relay);
      }
    };
    try {
      return await run(client);
    } catch (e) {
      if (signInRefused(e)) {
        await drop();
        provider.invalidateCredentials("tokens");
        note = tripoErrorText(new UnauthorizedError());
        deps.changed();
        throw new Error(note);
      }
      // Tripo forgot the MCP session (a 404 before anything ran): connect again and send the call once more.
      if (e instanceof StreamableHTTPError && e.code === 404) {
        await drop();
        await ensure();
        if (!client) throw new Error(note ?? "Tripo is not connected.");
        return await run(client);
      }
      throw e;
    }
  }

  return {
    state,
    ensure,
    signIn,
    cancelSignIn: (): void => signingIn?.cancel(),
    /** Forget the sign-in on this computer (the client registration stays, so signing in again does not register). */
    async signOut(): Promise<void> {
      signingIn?.cancel();
      await drop();
      provider.invalidateCredentials("tokens");
      note = null;
      failed = false;
      deps.changed();
    },
    /** The server's tools, as it listed them (empty until connected). */
    tools: (): Tool[] => tools,
    call,
    /** Close the connection (the window closed); the sign-in stays. */
    async close(): Promise<void> {
      signingIn?.cancel();
      await drop();
    },
  };
}

export type TripoConnection = ReturnType<typeof createTripoConnection>;
