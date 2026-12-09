/**
 * MCP client manager. Reads a Claude Desktop-compatible config
 * ({ "mcpServers": { name: { command, args?, env? } | { url } } }),
 * connects each server, and exposes its tools as AgentTools namespaced
 * `servername__toolname`. All MCP tool calls go through the approval gate —
 * Cascade can't know which external tools are destructive, so the user
 * decides (with per-session "always allow" available per tool).
 */
import * as fs from "node:fs";
import * as path from "node:path";

// Soft dependency: thumbnail generation needs Electron's nativeImage, but this
// module must also load outside Electron (test harness). Files still save
// without it — only the chat thumbnail is skipped.
let nativeImage: typeof import("electron").nativeImage | undefined;
void import("electron")
  .then((m) => {
    nativeImage = m.nativeImage;
  })
  .catch(() => {});
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { McpOAuthProvider, listenForAuthorizationCode, waitForAuthorizationCode } from "./mcp-auth.js";
import type { AgentTool } from "@core";
import { IMAGE_URL_RX } from "../shared/prompt-grammar.js";
import type { McpConfigFile, McpServerConfig } from "../shared/mcp-config.js";
import { mcpToolPrefix } from "./mcp-tools.js";

export type { McpConfigFile, McpServerConfig } from "../shared/mcp-config.js";

export interface McpServerStatus {
  name: string;
  /** `signed-out`: signed out on purpose (Settings → Accounts); not connected, and no browser opens, until a sign-in. */
  status: "connected" | "error" | "disabled" | "signed-out";
  toolCount: number;
  error?: string;
}

const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 120_000;
/** How long a sign-in from Settings → Accounts waits for the browser. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** A server signed out on purpose: it is not connected (see `McpServerStatus`). */
export class McpSignedOutError extends Error {
  constructor(readonly server: string) {
    super(`signed out of ${server}`);
  }
}

/**
 * Every manager made, so a sign-out reaches each process of a server: Chat's and 3D Suite's managers read the same
 * mcp.json and keep the same sign-ins, and a manager that still held the old sign-in would go on using it.
 */
const liveManagers = new Set<McpManager>();

export interface McpSignInOptions {
  /** Ends the sign-in (Cancel): it rejects with "sign-in cancelled". */
  signal?: AbortSignal;
  /** "Switch account": ask the sign-in page to ask who you are (see `McpOAuthOptions.promptLogin`). */
  promptLogin?: boolean;
  /** Told the authorization page the browser is sent to. */
  onUrl?: (url: string) => void;
  /** The browser hand-off (default: the system browser). */
  openUrl?: (url: string) => void;
  timeoutMs?: number;
  /** The loopback port (default: Cascade's MCP callback port). */
  callbackPort?: number;
}

const BASE_ENV_ALLOW = new Set(
  [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TZ",
    "TMPDIR",
    // Windows essentials
    "SystemRoot",
    "SystemDrive",
    "windir",
    "COMSPEC",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "TEMP",
    "TMP",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
  ].map((k) => k.toLowerCase())
);

/**
 * Build a filtered child env: platform-essential allowlist + explicit
 * per-server passthrough names + operator-declared server.env (wins).
 * Never inherits the full parent env, so main-process secrets stay put.
 */
export function buildMcpEnv(
  parent: NodeJS.ProcessEnv,
  server: { env?: Record<string, string>; envPassthrough?: string[] }
): NodeJS.ProcessEnv {
  const passthrough = new Set((server.envPassthrough ?? []).map((k) => k.toLowerCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(parent)) {
    if (v === undefined) continue;
    const lk = k.toLowerCase();
    if (BASE_ENV_ALLOW.has(lk) || passthrough.has(lk)) out[k] = v;
  }
  for (const [k, v] of Object.entries(server.env ?? {})) out[k] = v;
  return out;
}

/** Tool names must satisfy ^[a-zA-Z0-9_-]{1,64}$ for the chat API. */
function sanitizeName(serverName: string, toolName: string): string {
  return `${mcpToolPrefix(serverName)}__${mcpToolPrefix(toolName)}`.slice(0, 64);
}

export class McpManager {
  private clients = new Map<string, Client>();
  private statuses: McpServerStatus[] = [];
  private tools: Record<string, AgentTool> = {};
  /** Each connected server's tools, by their qualified names, so one server can be dropped alone. */
  private serverTools = new Map<string, string[]>();

  /** Fired after every reload completes (startup, config save, manual
   *  reconnect). The host wires media model re-discovery here so a
   *  reconnected server's models come back without an app restart. */
  onReloaded: (() => void) | null = null;

  /**
   * `only`: start just these servers of the config (asked at each reload); the rest are left out, with no status.
   * 3D Suite runs its own manager this way, so its servers are processes of their own, apart from Chat's.
   */
  constructor(
    private configPath: string,
    private opts: { only?: () => readonly string[] } = {}
  ) {
    liveManagers.add(this);
  }

  /** Where the servers' OAuth sign-ins are kept (one encrypted file per server name). */
  private authDir(): string {
    return path.join(path.dirname(this.configPath), "mcp-auth");
  }

  /** The managers that read the same MCP list, this one included. */
  private siblings(): McpManager[] {
    return [...liveManagers].filter((m) => m.configPath === this.configPath);
  }

  readConfigText(): string {
    try {
      return fs.readFileSync(this.configPath, "utf8");
    } catch {
      return JSON.stringify({ mcpServers: {} }, null, 2);
    }
  }

  writeConfigText(text: string): void {
    // Validate before persisting so a typo can't wedge startup.
    const parsed = JSON.parse(text) as McpConfigFile;
    if (typeof parsed.mcpServers !== "object" || parsed.mcpServers === null) {
      throw new Error('config must have an "mcpServers" object');
    }
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(parsed, null, 2), "utf8");
  }

  getStatuses(): McpServerStatus[] {
    return this.statuses;
  }

  getTools(): Record<string, AgentTool> {
    return this.tools;
  }

  /**
   * Call a tool on a named server directly from host code (bypasses the
   * approval gate — used by first-party helpers like the native OpenArt
   * uploader). Returns the combined text of the result content items.
   */
  async callRaw(serverName: string, toolName: string, args: Record<string, unknown>): Promise<string> {
    return (await this.callRawFull(serverName, toolName, args)).text;
  }

  /** The server's client, or the reason there is none (a server signed out says where to sign in). */
  private connectedClient(serverName: string): Client {
    const client = this.clients.get(serverName);
    if (client) return client;
    if (this.statuses.some((s) => s.name === serverName && s.status === "signed-out")) {
      throw new Error(`MCP server "${serverName}" is not connected: you are signed out of it. Sign in from Settings → Models & Providers → Accounts.`);
    }
    throw new Error(`MCP server "${serverName}" is not connected`);
  }

  /**
   * Like callRaw, but also returns any binary image content items as Buffers
   * (base64-decoded). Host-side generation helpers (storyboards) need the
   * actual pixels, which the text-only callRaw view discards.
   */
  async callRawFull(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ text: string; images: Buffer[] }> {
    const client = this.connectedClient(serverName);
    const result = await withTimeout(
      client.callTool({ name: toolName, arguments: args }),
      CALL_TIMEOUT_MS,
      `${serverName}.${toolName}`
    );
    const text = resultContentText(result.content);
    if (result.isError) {
      throw new Error(text ? `MCP error: ${text}` : `MCP server error from ${serverName}.${toolName}`);
    }
    const images: Buffer[] = [];
    if (Array.isArray(result.content)) {
      for (const c of result.content as McpContentItem[]) {
        if (c.type === "image" && c.data) images.push(Buffer.from(c.data, "base64"));
        else if (c.type === "resource" && c.resource?.blob && c.resource.mimeType?.startsWith("image/")) {
          images.push(Buffer.from(c.resource.blob, "base64"));
        }
      }
    }
    return { text, images };
  }

  /**
   * Like callRawFull, but also surfaces image/resource-link URIs so async
   * generation results (e.g. OpenArt's PENDING submission → completion) can be
   * dereferenced from the raw result content instead of just matching URLs in
   * the text blob.
   */
  async callRawContent(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ text: string; images: Buffer[]; uris: string[] }> {
    const client = this.connectedClient(serverName);
    const result = await withTimeout(
      client.callTool({ name: toolName, arguments: args }),
      CALL_TIMEOUT_MS,
      `${serverName}.${toolName}`
    );
    const text = resultContentText(result.content);
    if (result.isError) {
      throw new Error(text ? `MCP error: ${text}` : `MCP server error from ${serverName}.${toolName}`);
    }
    const images: Buffer[] = [];
    const uris: string[] = [];
    if (Array.isArray(result.content)) {
      for (const c of result.content as McpContentItem[]) {
        if (c.type === "image" && c.data) images.push(Buffer.from(c.data, "base64"));
        else if (c.type === "resource" && c.resource?.blob && c.resource.mimeType?.startsWith("image/")) {
          images.push(Buffer.from(c.resource.blob, "base64"));
        } else if (c.type === "resource_link" && c.uri) {
          uris.push(c.uri);
        } else if (c.type === "resource" && c.resource?.uri) {
          uris.push(c.resource.uri);
        }
      }
    }
    return { text, images, uris };
  }

  /** Disconnect everything and reconnect from the current config file. */
  async reload(): Promise<McpServerStatus[]> {
    await this.shutdown();
    this.statuses = [];
    this.tools = {};
    this.serverTools.clear();

    let config: McpConfigFile;
    try {
      config = JSON.parse(this.readConfigText());
    } catch (e) {
      this.statuses.push({ name: "(config)", status: "error", toolCount: 0, error: `invalid JSON: ${e}` });
      this.onReloaded?.();
      return this.statuses;
    }

    const only = this.opts.only ? new Set(this.opts.only()) : null;
    for (const [name, server] of Object.entries(config.mcpServers ?? {})) {
      if (only && !only.has(name)) continue;
      if (server.disabled) {
        this.statuses.push({ name, status: "disabled", toolCount: 0 });
        continue;
      }
      try {
        const count = await this.connectServer(name, server);
        this.statuses.push({ name, status: "connected", toolCount: count });
      } catch (e) {
        this.statuses.push(statusForError(name, e));
      }
    }
    this.onReloaded?.();
    return this.statuses;
  }

  /** The server's entry in the MCP list, or null (no such server, or the list cannot be read). */
  serverEntry(name: string): McpServerConfig | null {
    try {
      return (JSON.parse(this.readConfigText()) as McpConfigFile).mcpServers?.[name] ?? null;
    } catch {
      return null;
    }
  }

  /** Every entry of the MCP list (empty when it cannot be read). */
  serverEntries(): Record<string, McpServerConfig> {
    try {
      return (JSON.parse(this.readConfigText()) as McpConfigFile).mcpServers ?? {};
    } catch {
      return {};
    }
  }

  /** Whether a sign-in is stored for the server, and whether it was signed out on purpose. Reads the file. */
  signInState(name: string): { tokens: boolean; signedOut: boolean } {
    const provider = new McpOAuthProvider(name, this.authDir());
    return { tokens: provider.hasTokens(), signedOut: provider.isSignedOut() };
  }

  /** Put the server's status in place of its old one (or add it). */
  private setStatus(status: McpServerStatus): void {
    const i = this.statuses.findIndex((s) => s.name === status.name);
    if (i >= 0) this.statuses[i] = status;
    else this.statuses.push(status);
  }

  /** Close one server and take its tools away; the others stay as they are. */
  private async dropServer(name: string): Promise<void> {
    const client = this.clients.get(name);
    this.clients.delete(name);
    for (const tool of this.serverTools.get(name) ?? []) delete this.tools[tool];
    this.serverTools.delete(name);
    try {
      await client?.close();
    } catch {
      /* already closed */
    }
  }

  /**
   * Sign out of a URL server on this computer (Settings → Accounts): its sign-in is forgotten and it stays signed out,
   * across restarts, until `signIn`. Every manager reading this MCP list closes the server and drops its tools, so
   * none goes on with the old sign-in. The client registration is kept.
   */
  async signOut(name: string): Promise<void> {
    // The file first: nothing that connects from here on finds the old sign-in.
    new McpOAuthProvider(name, this.authDir()).signOut();
    for (const m of this.siblings()) {
      const had = m.clients.has(name) || m.statuses.some((s) => s.name === name);
      await m.dropServer(name);
      if (had) m.setStatus({ name, status: "signed-out", toolCount: 0 });
    }
  }

  /**
   * Sign in to one URL server through the browser and connect it (Settings → Accounts), leaving the other servers
   * alone. The loopback callback listens before the browser opens. A sign-in that does not finish (cancelled, declined,
   * timed out) leaves the server signed out, so no browser opens for it at the next start. Then every other manager
   * reading this MCP list that runs the server connects it again on the new sign-in (never with a browser).
   */
  async signIn(name: string, opts: McpSignInOptions = {}): Promise<McpServerStatus> {
    const server = this.serverEntry(name);
    if (!server?.url) throw new Error(`"${name}" is not a URL server of the MCP list.`);
    if (server.disabled) throw new Error(`"${name}" is turned off in the MCP list.`);
    const serverUrl = new URL(server.url);
    let interactive = true;
    const provider = new McpOAuthProvider(name, this.authDir(), {
      interactive: () => interactive,
      promptLogin: () => !!opts.promptLogin,
      ...(opts.onUrl ? { onAuthorizationUrl: opts.onUrl } : {}),
      ...(opts.openUrl ? { openUrl: opts.openUrl } : {}),
      ...(opts.callbackPort ? { callbackPort: opts.callbackPort } : {}),
    });
    // A switch never reuses the sign-in it replaces.
    if (opts.promptLogin) provider.invalidateCredentials("tokens");
    provider.allowSignIn();
    await this.dropServer(name);
    const listener = listenForAuthorizationCode(opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS, opts.callbackPort, () => provider.expectedState());
    const cancel = (): void => {
      interactive = false;
      listener.close();
    };
    if (opts.signal?.aborted) cancel();
    else opts.signal?.addEventListener("abort", cancel, { once: true });
    try {
      // A Cancel before the callback server is up closes it before it listens: `code` says so, `listening` never would.
      await Promise.race([listener.listening, listener.code]);
      const first = await auth(provider, { serverUrl });
      if (first === "REDIRECT") {
        const code = await listener.code;
        await auth(provider, { serverUrl, authorizationCode: code });
      }
    } catch (e) {
      // Not signed in: stay signed out (the registration stays), rather than open a browser at the next start.
      if (provider.hasTokens()) this.setStatus(statusForError(name, e));
      else {
        provider.signOut();
        this.setStatus({ name, status: "signed-out", toolCount: 0 });
      }
      throw e;
    } finally {
      interactive = false;
      listener.close();
      opts.signal?.removeEventListener("abort", cancel);
    }
    let status: McpServerStatus;
    try {
      status = { name, status: "connected", toolCount: await this.connectServer(name, server, false) };
    } catch (e) {
      status = statusForError(name, e);
    }
    this.setStatus(status);
    for (const m of this.siblings()) if (m !== this) await m.reconnectServer(name);
    this.onReloaded?.();
    return status;
  }

  /**
   * Connect one server again on the sign-in stored now, never opening a browser: another manager signed in. Only a
   * server this manager runs (it has a status for it) is touched.
   */
  private async reconnectServer(name: string): Promise<void> {
    if (!this.statuses.some((s) => s.name === name)) return;
    await this.startServer(name);
  }

  /**
   * Connect one server from its entry in the MCP list as it is now (just added, or changed), leaving the others
   * alone. Never opens a browser. For the manager that runs every server (Chat's); one limited to some servers
   * follows the list through its own `reload`.
   */
  async startServer(name: string): Promise<void> {
    const server = this.serverEntry(name);
    await this.dropServer(name);
    if (!server || server.disabled) {
      this.setStatus({ name, status: server ? "disabled" : "error", toolCount: 0, ...(server ? {} : { error: "not in the MCP servers list" }) });
      return;
    }
    try {
      this.setStatus({ name, status: "connected", toolCount: await this.connectServer(name, server, false) });
    } catch (e) {
      this.setStatus(statusForError(name, e));
    }
    this.onReloaded?.();
  }

  /**
   * Add a URL server to the MCP list (Settings → Accounts' "Add"), without connecting anything: `signIn` follows.
   * Refused when the name is taken.
   */
  addUrlServer(name: string, url: string): void {
    const parsed = JSON.parse(this.readConfigText()) as McpConfigFile;
    parsed.mcpServers ??= {};
    if (parsed.mcpServers[name]) throw new Error(`The MCP list already has a server named "${name}".`);
    parsed.mcpServers[name] = { url };
    this.writeConfigText(JSON.stringify(parsed));
  }

  /**
   * Put a command server in the MCP list (Cascade's own setup of Forma), in place of an entry of that name, without
   * connecting anything: `startServer` follows. Throws when the list cannot be read.
   */
  setCommandServer(name: string, command: string, args: string[]): void {
    const parsed = JSON.parse(this.readConfigText()) as McpConfigFile;
    parsed.mcpServers ??= {};
    parsed.mcpServers[name] = { command, args };
    this.writeConfigText(JSON.stringify(parsed));
  }

  /** `interactive` false: a server that needs a sign-in fails instead of opening the browser. */
  private async connectServer(name: string, server: McpServerConfig, interactive = true): Promise<number> {
    let client: Client;

    if (server.url) {
      client = await this.connectHttp(name, server.url, interactive);
    } else if (server.command) {
      client = new Client({ name: "cascade", version: "0.1.0" });
      const transport = new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        env: buildMcpEnv(process.env, server) as Record<string, string>,
        stderr: "ignore",
      });
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `connect to ${name}`);
    } else {
      throw new Error('server config needs either "command" or "url"');
    }
    this.clients.set(name, client);

    const { tools } = await withTimeout(client.listTools(), CONNECT_TIMEOUT_MS, `list tools of ${name}`);
    const names: string[] = [];
    this.serverTools.set(name, names);
    for (const tool of tools) {
      const qualified = sanitizeName(name, tool.name);
      names.push(qualified);
      this.tools[qualified] = {
        requiresApproval: true,
        definition: {
          type: "function",
          function: {
            name: qualified,
            description: `[${name} MCP] ${tool.description ?? tool.name}`.slice(0, 1024),
            parameters: (tool.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
          },
        },
        describe: (args) => ({
          tool: qualified,
          summary: `${name}: ${tool.name}`,
          detail: JSON.stringify(args, null, 2).slice(0, 2000),
        }),
        run: async (args, workspaceRoot) => {
          const result = await withTimeout(
            client.callTool({ name: tool.name, arguments: args }),
            CALL_TIMEOUT_MS,
            `${name}.${tool.name}`
          );
          const processed = processContent(result.content, workspaceRoot);
          if (result.isError) {
            return `ERROR: ${processed.text}`;
          }
          return { text: processed.text || "(empty result)", images: processed.images };
        },
      };
    }
    return tools.length;
  }

  /**
   * Connect to a remote (streamable-HTTP) server. If it demands OAuth, the
   * SDK opens the user's browser (via our provider); we catch the redirect
   * on the loopback server, complete the token exchange, and reconnect.
   */
  private async connectHttp(name: string, url: string, interactive = true): Promise<Client> {
    const authProvider = new McpOAuthProvider(name, this.authDir(), { interactive: () => interactive });
    // Signed out on purpose: no request at all, so no browser either.
    if (authProvider.isSignedOut()) throw new McpSignedOutError(name);

    const attempt = async () => {
      const client = new Client({ name: "cascade", version: "0.1.0" });
      const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider });
      await client.connect(transport);
      return { client, transport };
    };

    try {
      const { client } = await withTimeout(attempt(), CONNECT_TIMEOUT_MS, `connect to ${name}`);
      return client;
    } catch (e) {
      if (!(e instanceof UnauthorizedError)) throw e;
      if (!interactive) throw new Error(`${name} needs you to sign in again (Settings → Models & Providers → Accounts).`);
    }

    // Browser has been opened to the authorization page; wait for the code.
    // (No overall timeout here beyond the 3-minute callback wait — the user
    // is off signing in.)
    const code = await waitForAuthorizationCode(undefined, () => authProvider.expectedState());
    const finishTransport = new StreamableHTTPClientTransport(new URL(url), { authProvider });
    await finishTransport.finishAuth(code);
    await finishTransport.close();

    // Tokens are stored; reconnect cleanly.
    const { client } = await withTimeout(attempt(), CONNECT_TIMEOUT_MS, `reconnect to ${name}`);
    return client;
  }

  async shutdown(): Promise<void> {
    for (const [, client] of this.clients) {
      try {
        await client.close();
      } catch {
        /* already dead */
      }
    }
    this.clients.clear();
    this.serverTools.clear();
  }
}

/** A server's status after a failed connection: signed out on purpose, or the error. */
function statusForError(name: string, e: unknown): McpServerStatus {
  if (e instanceof McpSignedOutError) return { name, status: "signed-out", toolCount: 0 };
  return { name, status: "error", toolCount: 0, error: String(e).slice(0, 300) };
}

interface McpContentItem {
  type?: string;
  text?: string;
  data?: string; // base64 (image/audio)
  mimeType?: string;
  uri?: string;
  name?: string;
  resource?: { uri?: string; text?: string; blob?: string; mimeType?: string };
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** Host-side result-text safety bound. This text feeds machine parsers
 *  (model catalogs, form schemas), never the chat model — the model-facing
 *  path (`processContent`) keeps its own tighter cap. The bound must stay
 *  far above any legitimate catalog: the live OpenArt model list is a
 *  several-hundred-KB JSON document, and the old 50k slice cut it mid-JSON
 *  so discovery parsed to zero models while the server showed "connected". */
const HOST_RESULT_TEXT_CAP = 16_777_216;

/** Join the text portions of raw MCP result content (for callRaw). */
function resultContentText(content: unknown): string {
  if (!Array.isArray(content)) return JSON.stringify(content ?? "");
  return (content as McpContentItem[])
    .map((c) => c.text ?? `[${c.type ?? "unknown"}]`)
    .join("\n")
    .slice(0, HOST_RESULT_TEXT_CAP);
}

/**
 * Turn MCP result content into model-facing text plus UI thumbnails.
 * Binary images are saved into the chat's working folder (cascade-images/)
 * so they persist; the model is told the saved path.
 */
function processContent(content: unknown, workspaceRoot: string): { text: string; images?: string[] } {
  if (!Array.isArray(content)) return { text: JSON.stringify(content ?? "") };
  const texts: string[] = [];
  const images: string[] = [];

  for (const c of content as McpContentItem[]) {
    if (c.type === "text") {
      texts.push(c.text ?? "");
      collectImageUrls(c.text ?? "", images);
    } else if (c.type === "image" && c.data) {
      texts.push(saveImage(c.data, c.mimeType, workspaceRoot, images));
    } else if (c.type === "resource_link" && c.uri) {
      texts.push(`${c.name ?? "resource"}: ${c.uri}`);
      collectImageUrls(c.uri, images);
    } else if (c.type === "resource" && c.resource) {
      if (c.resource.text) texts.push(c.resource.text);
      else if (c.resource.blob && c.resource.mimeType?.startsWith("image/")) {
        texts.push(saveImage(c.resource.blob, c.resource.mimeType, workspaceRoot, images));
      } else texts.push(`resource: ${c.resource.uri ?? "(embedded)"}`);
    } else {
      texts.push(`[${c.type ?? "unknown"} content]`);
    }
  }
  return { text: texts.join("\n").slice(0, 20_000), images: images.length ? images : undefined };
}

const MAX_AUTO_IMAGES = 4;

/** Pull display-worthy image URLs out of result text so the UI can show them immediately. */
function collectImageUrls(text: string, images: string[]): void {
  for (const match of text.matchAll(IMAGE_URL_RX)) {
    if (images.length >= MAX_AUTO_IMAGES) return;
    if (!images.includes(match[0])) images.push(match[0]);
  }
}

/** Save a base64 image to the workspace; returns the model-facing description. */
function saveImage(base64: string, mimeType: string | undefined, workspaceRoot: string, images: string[]): string {
  try {
    const buffer = Buffer.from(base64, "base64");
    const ext = EXT_BY_MIME[mimeType ?? ""] ?? "png";
    const dir = path.join(workspaceRoot, "cascade-images");
    fs.mkdirSync(dir, { recursive: true });
    const file = `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
    fs.writeFileSync(path.join(dir, file), buffer);

    // Small thumbnail for the chat UI (kept modest so session files stay lean).
    if (nativeImage) {
      const img = nativeImage.createFromBuffer(buffer);
      if (!img.isEmpty()) {
        const { width } = img.getSize();
        const thumb = width > 512 ? img.resize({ width: 512 }) : img;
        images.push(thumb.toDataURL());
      }
    }
    return `Image saved to cascade-images/${file} in the working folder.`;
  } catch (e) {
    return `[image content — failed to save: ${e}]`;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${what} (${ms / 1000}s)`)), ms)),
  ]);
}
