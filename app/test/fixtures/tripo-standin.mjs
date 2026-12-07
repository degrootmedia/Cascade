/**
 * A stand-in of Tripo Studio's hosted MCP server (msapi.tripo3d.ai/mcp) and its OAuth server (oauth.tripo3d.ai), on
 * one local HTTP port, for tests and the built-app check. It answers as the real ones did when probed (2026-12-06):
 *
 *   - /mcp without a valid bearer token: 401 with `WWW-Authenticate: Bearer resource_metadata=".../mcp"`;
 *   - protected-resource metadata naming the authorization server and the scopes;
 *   - authorization-server metadata with dynamic client registration, PKCE S256, public clients;
 *   - registration can be rate-limited (429, `retry-after`, "registration rate limit exceeded");
 *   - the consent page answers at once (a browser that is already signed in), or declines; a sign-in without a
 *     `state` of at least 8 characters is refused (`invalid_state`), as Tripo's refused the first probe;
 *   - a refresh token only when `offline_access` was granted.
 *
 * The MCP tools are given by the caller (`tools`: name -> { description, inputSchema, run(args, ctx) }). Every call is
 * recorded. Use: `const s = await startTripoStandin({ tools })`, then `s.url` (the MCP endpoint), `s.close()`.
 * Tripo Studio's own tools, with its upload and download links: tripo-studio-standin.mjs.
 */
import * as crypto from "node:crypto";
import * as http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const STANDIN_SCOPES = ["asset:read", "asset:download", "asset:upload", "asset:create", "asset:edit", "task:read", "task:cancel"];

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function startTripoStandin(opts = {}) {
  const state = {
    registrations: [],
    authorizations: [],
    tokenRequests: [],
    calls: [],
    /** Next registrations answered 429 (a number counts down; true: always). */
    rateLimitRegistrations: opts.rateLimitRegistrations ?? 0,
    /** The consent page declines. */
    deny: false,
    /** Seconds an access token lives. */
    tokenTtl: opts.tokenTtl ?? 3600,
    /** Issued tokens: token -> { expires, scope, client }. */
    tokens: new Map(),
    refreshTokens: new Map(),
    codes: new Map(),
    clients: new Map(),
    /** Answer 401 to every MCP request (a revoked sign-in). */
    revokeAll: false,
  };
  const tools = opts.tools ?? {};
  let base = "";

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = async (req) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };

  function issue(client, scope) {
    const access = `at-${crypto.randomUUID()}`;
    state.tokens.set(access, { expires: Date.now() + state.tokenTtl * 1000, scope, client });
    const out = { access_token: access, token_type: "bearer", expires_in: state.tokenTtl, scope };
    if (scope.split(" ").includes("offline_access")) {
      const refresh = `rt-${crypto.randomUUID()}`;
      state.refreshTokens.set(refresh, { client, scope });
      out.refresh_token = refresh;
    }
    return out;
  }

  function mcpServer() {
    const server = new Server({ name: "tripo-standin", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description ?? name, inputSchema: t.inputSchema ?? { type: "object", properties: {} }, ...(t.annotations ? { annotations: t.annotations } : {}) })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args = {} } = req.params;
      state.calls.push({ name, args });
      const t = tools[name];
      if (!t) return { content: [{ type: "text", text: `unknown tool ${name}` }], isError: true };
      try {
        return await t.run(args, { base, state });
      } catch (e) {
        return { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true };
      }
    });
    return server;
  }

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    try {
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        return json(res, 200, { authorization_servers: [base], resource: `${base}/mcp`, scopes_supported: STANDIN_SCOPES });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server" || url.pathname === "/.well-known/openid-configuration") {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/oauth2/auth`,
          token_endpoint: `${base}/oauth2/token`,
          registration_endpoint: `${base}/oauth2/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["plain", "S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
          scopes_supported: ["offline_access", "offline", "openid", ...STANDIN_SCOPES],
        });
      }
      if (url.pathname === "/oauth2/register" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        if (state.rateLimitRegistrations === true || state.rateLimitRegistrations > 0) {
          if (state.rateLimitRegistrations !== true) state.rateLimitRegistrations -= 1;
          state.registrations.push({ refused: true, body });
          return json(res, 429, { error: "temporarily_unavailable", error_description: "registration rate limit exceeded" }, { "retry-after": "1383" });
        }
        const client_id = `client-${state.registrations.length + 1}`;
        state.clients.set(client_id, body);
        state.registrations.push({ client_id, body });
        return json(res, 201, { ...body, client_id, client_id_issued_at: Math.floor(Date.now() / 1000) });
      }
      if (url.pathname === "/oauth2/auth") {
        const p = Object.fromEntries(url.searchParams);
        state.authorizations.push(p);
        const back = new URL(p.redirect_uri);
        if (!state.clients.has(p.client_id)) back.searchParams.set("error", "invalid_client");
        // As Tripo's (Ory Hydra) answered a sign-in without one, 2026-12-06.
        else if (!p.state || p.state.length < 8) {
          back.searchParams.set("error", "invalid_state");
          back.searchParams.set("error_description", "The state is missing or does not have enough characters and is therefore considered too weak.");
        }
        else if (state.deny) back.searchParams.set("error", "access_denied");
        else {
          const code = `code-${crypto.randomUUID()}`;
          state.codes.set(code, { client: p.client_id, challenge: p.code_challenge, method: p.code_challenge_method, scope: p.scope ?? "", redirect: p.redirect_uri });
          back.searchParams.set("code", code);
        }
        if (p.state) back.searchParams.set("state", p.state);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (url.pathname === "/oauth2/token" && req.method === "POST") {
        const p = Object.fromEntries(new URLSearchParams(await readBody(req)));
        state.tokenRequests.push(p);
        if (p.grant_type === "authorization_code") {
          const c = state.codes.get(p.code);
          state.codes.delete(p.code);
          if (!c || c.client !== p.client_id || c.redirect !== p.redirect_uri) return json(res, 400, { error: "invalid_grant" });
          const ok = c.method === "S256" ? b64url(crypto.createHash("sha256").update(p.code_verifier ?? "").digest()) === c.challenge : p.code_verifier === c.challenge;
          if (!ok) return json(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
          return json(res, 200, issue(c.client, c.scope));
        }
        if (p.grant_type === "refresh_token") {
          const r = state.refreshTokens.get(p.refresh_token);
          if (!r) return json(res, 400, { error: "invalid_grant" });
          state.refreshTokens.delete(p.refresh_token);
          return json(res, 200, issue(r.client, r.scope));
        }
        return json(res, 400, { error: "unsupported_grant_type" });
      }
      if (url.pathname === "/mcp") {
        const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
        const t = token ? state.tokens.get(token) : undefined;
        if (!t || t.expires < Date.now() || state.revokeAll) {
          res.writeHead(401, { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
          return res.end(JSON.stringify({ error: "authorization_required" }));
        }
        // Stateless: one server and transport per request, as a load-balanced host would behave.
        const server = mcpServer();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        const body = req.method === "POST" ? JSON.parse((await readBody(req)) || "null") : undefined;
        await transport.handleRequest(req, res, body);
        return;
      }
      if (opts.extra) {
        const handled = await opts.extra(req, res, url, state);
        if (handled) return;
      }
      res.writeHead(404).end();
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: "server_error", error_description: String(e?.message ?? e) });
    }
  });
  await new Promise((r) => httpServer.listen(opts.port ?? 0, "127.0.0.1", r));
  base = `http://127.0.0.1:${httpServer.address().port}`;
  return {
    base,
    url: `${base}/mcp`,
    state,
    close: () =>
      new Promise((r) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => r());
      }),
  };
}
