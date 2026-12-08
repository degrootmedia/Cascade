/**
 * OAuth support for remote MCP servers.
 *
 * The MCP SDK drives the flow (discovery, dynamic client registration, PKCE,
 * token refresh). We supply: encrypted on-disk storage for client info +
 * tokens, a browser hand-off for the authorization page, and a loopback HTTP
 * server that catches the redirect with the authorization code.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as http from "node:http";
import { randomBytes } from "node:crypto";

// Soft dependency (see mcp.ts): OAuth flows only run inside Electron, but the
// module must load in the test harness too.
let shell: typeof import("electron").shell | undefined;
let safeStorage: typeof import("electron").safeStorage | undefined;
void import("electron")
  .then((m) => {
    shell = m.shell;
    safeStorage = m.safeStorage;
  })
  .catch(() => {});
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

export const CALLBACK_PORT = 17971;
export const CALLBACK_URL = `http://127.0.0.1:${CALLBACK_PORT}/callback`;

interface AuthState {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
  /**
   * Signed out on purpose (Settings → Accounts): the server is not connected, and no browser opens for it, until the
   * person signs in again. Without it, a server with no sign-in sends the browser to its sign-in page at every start.
   */
  signedOut?: boolean;
}

export interface McpOAuthOptions {
  /**
   * Whether this connection may open the browser for a sign-in now. Absent: always (Chat's servers, as before). An
   * app-owned connection that must never open a tab by itself (3D Suite's Tripo) answers false except while its
   * "Sign in" button runs; a sign-in the server then asks for is only recorded (`blockedRedirect`).
   */
  interactive?: () => boolean;
  /** The scope to register with when the server's metadata names none (the SDK prefers the server's list). */
  scope?: string;
  /** Opens the authorization page (default: the system browser). */
  openUrl?: (url: string) => void;
  /** The loopback port the browser comes back to (default CALLBACK_PORT); the listener must use the same one. */
  callbackPort?: number;
  /**
   * "Switch account": the authorization page is asked to make the person sign in (`prompt=login`, beside the
   * `consent` the SDK asks for with offline_access), even when the browser is still signed in to the vendor's website.
   * A server that does not know the parameter ignores it.
   */
  promptLogin?: () => boolean;
  /** Told the authorization page the browser is sent to (Accounts offers it again if the browser did not open). */
  onAuthorizationUrl?: (url: string) => void;
}

export class McpOAuthProvider implements OAuthClientProvider {
  private auth: AuthState;
  private file: string;
  /** The authorization page a non-interactive connection was sent to and did not open. */
  blockedRedirect: URL | null = null;
  /** The `state` of the sign-in in progress (see `state()`). */
  private pendingState: string | null = null;

  constructor(
    serverName: string,
    storageDir: string,
    private opts: McpOAuthOptions = {}
  ) {
    fs.mkdirSync(storageDir, { recursive: true });
    this.file = path.join(storageDir, `${serverName.replace(/[^a-zA-Z0-9_-]/g, "_")}.bin`);
    this.auth = this.load();
  }

  /** Whether a sign-in is stored (tokens; they may have expired). */
  hasTokens(): boolean {
    return !!this.auth.tokens?.access_token;
  }

  private load(): AuthState {
    try {
      const blob = fs.readFileSync(this.file);
      if (!safeStorage) return {};
      return JSON.parse(safeStorage.decryptString(blob));
    } catch {
      return {};
    }
  }

  private save(): void {
    if (!safeStorage?.isEncryptionAvailable()) {
      throw new Error("OS encryption unavailable; refusing to store OAuth tokens in plain text");
    }
    fs.writeFileSync(this.file, safeStorage.encryptString(JSON.stringify(this.auth)));
  }

  /** Signed out on purpose: connect nothing and open no browser for this server until `allowSignIn`. */
  isSignedOut(): boolean {
    return !!this.auth.signedOut;
  }

  /**
   * Sign out on this computer and stay signed out: the tokens go, the flag is kept. The client registration stays, so
   * signing in again does not register again (some vendors rate-limit registrations).
   */
  signOut(): void {
    delete this.auth.tokens;
    delete this.auth.verifier;
    this.auth.signedOut = true;
    try {
      this.save();
    } catch {
      // Nothing could have been stored encrypted either; without the file there is no sign-in left to use.
      this.clear();
      this.auth = { signedOut: true };
    }
  }

  /** A sign-in starts: the server may connect (and open the browser) again. */
  allowSignIn(): void {
    if (!this.auth.signedOut) return;
    delete this.auth.signedOut;
    try {
      this.save();
    } catch {
      /* the flag is cleared in memory; the sign-in that follows saves the file */
    }
  }

  /** Wipe stored credentials (used when the server rejects them). */
  clear(): void {
    this.auth = {};
    try {
      fs.unlinkSync(this.file);
    } catch {
      /* nothing stored */
    }
  }

  get redirectUrl(): string {
    return this.opts.callbackPort ? `http://127.0.0.1:${this.opts.callbackPort}/callback` : CALLBACK_URL;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Cascade",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none", // public client with PKCE
      ...(this.opts.scope ? { scope: this.opts.scope } : {}),
    };
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.auth.client;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.auth.client = info;
    this.save();
  }

  tokens(): OAuthTokens | undefined {
    return this.auth.tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.auth.tokens = tokens;
    this.save();
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    if (this.opts.promptLogin?.()) {
      // Added to what the SDK asked for, never in its place: with offline_access it asks for `consent`, which a
      // refresh token needs (OpenID Connect); without it, the switched account would have to sign in again within
      // the hour. `none` cannot stand beside another value.
      const asked = (authorizationUrl.searchParams.get("prompt") ?? "").split(" ").filter((p) => p && p !== "none" && p !== "login");
      authorizationUrl.searchParams.set("prompt", ["login", ...asked].join(" "));
    }
    if (this.opts.interactive && !this.opts.interactive()) {
      this.blockedRedirect = authorizationUrl;
      return;
    }
    this.opts.onAuthorizationUrl?.(authorizationUrl.toString());
    if (this.opts.openUrl) {
      this.opts.openUrl(authorizationUrl.toString());
      return;
    }
    if (!shell) throw new Error("browser hand-off requires Electron");
    void shell.openExternal(authorizationUrl.toString());
  }

  /**
   * A fresh random `state` for each authorization page: the browser must bring it back with the code, so a callback
   * this app did not start is refused. Some servers require it (Tripo's, an Ory Hydra, refuses a sign-in without one
   * of at least 8 characters: `invalid_state`).
   */
  state(): string {
    this.pendingState = randomBytes(24).toString("base64url");
    return this.pendingState;
  }

  /** The `state` the browser must bring back, while a sign-in is in progress. */
  expectedState(): string | null {
    return this.pendingState;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.auth.verifier = codeVerifier;
    this.save();
  }

  codeVerifier(): string {
    if (!this.auth.verifier) throw new Error("no PKCE verifier saved");
    return this.auth.verifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") this.auth = {};
    if (scope === "client") delete this.auth.client;
    if (scope === "tokens") delete this.auth.tokens;
    if (scope === "verifier") delete this.auth.verifier;
    try {
      this.save();
    } catch {
      /* encryption unavailable; state is already cleared in memory */
    }
  }
}

/** The authorization server answered the callback with an error (`access_denied` when the person declined). */
export class AuthorizationDeniedError extends Error {
  constructor(readonly code: string) {
    super(`authorization failed: ${code}`);
  }
}

export interface AuthorizationListener {
  /** Resolves once the loopback server listens (open the browser after this), rejects if it cannot. */
  listening: Promise<void>;
  /** The authorization code the browser brings back. */
  code: Promise<string>;
  /** Stop waiting (cancel): `code` rejects with "sign-in cancelled". */
  close(): void;
}

/** The listener waiting on each loopback port: a newer sign-in on that port takes over from it. */
const waitingOn = new Map<number, { cancel(): void; gone: Promise<void> }>();

/**
 * Listen on the loopback callback for an authorization code. Start it BEFORE the browser opens: a browser that is
 * already signed in can come back at once. One flow per port: a sign-in started while another still waits there takes
 * over (the older one, most likely a browser tab left open, ends with "sign-in cancelled"). The server closes as soon
 * as a code (or an error) arrives, on timeout, or on `close()`. `expectedState`: the provider's `expectedState`; a code
 * that comes back with another state is refused (`state_mismatch`).
 */
export function listenForAuthorizationCode(timeoutMs = 180_000, port = CALLBACK_PORT, expectedState?: () => string | null): AuthorizationListener {
  let settle: { resolve(code: string): void; reject(e: Error): void } | null = null;
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  // A caller that only awaits `listening` must not see an unhandled rejection from `code`.
  code.catch(() => {});
  const finish = (e: Error | null, value?: string): void => {
    clearTimeout(timer);
    server.close();
    // A browser's keep-alive connection must not hold the port from the next sign-in.
    server.closeAllConnections();
    if (waitingOn.get(port) === self) waitingOn.delete(port);
    const s = settle;
    settle = null;
    if (!s) return;
    if (e) s.reject(e);
    else s.resolve(value!);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get("error");
    const want = expectedState?.();
    const stateOk = !expectedState || (!!want && url.searchParams.get("state") === want);
    const got = stateOk ? url.searchParams.get("code") : null;
    res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
    res.end(
      `<html><body style="font-family:sans-serif;background:#111417;color:#e6e9ec;display:flex;align-items:center;justify-content:center;height:100vh">
          <div style="text-align:center"><h2>${got ? "Signed in" : "Sign-in failed"}</h2>
          <p>You can close this tab and return to Cascade.</p></div></body></html>`
    );
    if (got) finish(null, got);
    else finish(new AuthorizationDeniedError(error ?? (stateOk ? "no code returned" : "state_mismatch")));
  });
  const timer = setTimeout(() => finish(new Error(`sign-in timed out after ${Math.round(timeoutMs / 60_000)} minutes`)), timeoutMs);
  const listening = new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.on("error", (e) => {
      const err = new Error(`callback server failed (is another sign-in in progress?): ${e.message}`);
      reject(err);
      finish(err);
    });
  });
  // A caller that only awaits `code` must not see an unhandled rejection from `listening` (`code` rejects as well).
  listening.catch(() => {});
  const self = { cancel: () => finish(new Error("sign-in cancelled")), gone: new Promise<void>((r) => server.once("close", () => r())) };
  const previous = waitingOn.get(port);
  waitingOn.set(port, self);
  previous?.cancel();
  // Listen once the older sign-in has let go of the port (at once when there was none); not at all if closed meanwhile.
  void (previous?.gone ?? Promise.resolve()).then(() => {
    if (settle) server.listen(port, "127.0.0.1");
  });
  return { listening, code, close: self.cancel };
}

/**
 * Wait for the browser to hit the loopback callback with an authorization
 * code. One flow at a time; server closes as soon as a code arrives.
 */
export function waitForAuthorizationCode(timeoutMs = 180_000, expectedState?: () => string | null): Promise<string> {
  return listenForAuthorizationCode(timeoutMs, CALLBACK_PORT, expectedState).code;
}
