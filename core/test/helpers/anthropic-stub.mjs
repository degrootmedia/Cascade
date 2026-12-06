/**
 * A local stand-in for the Anthropic API (POST /v1/messages as an SSE stream,
 * GET /v1/models), for exercising the real SDK and the real client code
 * without a key or the network. Plain JS so both the vitest suites and the
 * built-app verification script (app/scripts/anthropic-verify.mjs) can load it.
 *
 * Replies to /v1/messages are scripted: `enqueue()` them in order, or set
 * `respond` to compute one from the request body. A reply is either
 *   { blocks, stopReason?, usage?, model?, stopDetails?, delayMs?, failWith? }
 *     - an assistant message, streamed; `failWith` ({type, message}) emits an
 *       error event after the blocks, `failWith: "drop"` cuts the connection
 *   { status, error: {type, message, details?}, retry? }
 *     - an error response (sent with `x-should-retry: false` unless `retry`)
 * When `validKey` is set, any other key gets a 401 on every route.
 *
 * Prompt caching: a request breaking the API's `cache_control` rules (more than
 * four breakpoints, a 1-hour one after a 5-minute one, one on a thinking or an
 * empty text block) is refused with a 400, as the API does. With `cache: true`
 * the stub also keeps a cache as the API documents it, and a reply's usage
 * (unless the reply sets its own) says what was read from it and written to it.
 */
import { createHash } from "node:crypto";
import * as http from "node:http";

/** Tokens a prefix needs before it is cached (Sonnet and Opus 5.5). The stub counts 4 characters as a token. */
export const CACHE_MIN_TOKENS = 512;
/** From a breakpoint, how many blocks back the API looks for an earlier cache entry. */
export const CACHE_LOOKBACK = 20;

const ttlOf = (block) => (block && typeof block === "object" && block.cache_control ? (block.cache_control.ttl ?? "5m") : null);
const strip = (block) => {
  if (!block || typeof block !== "object" || !("cache_control" in block)) return block;
  const { cache_control: _ignored, ...rest } = block;
  return rest;
};

/** Every block of a request in the order the API reads them: tools, system, then the messages' blocks. */
export function cacheUnits(body) {
  const units = [];
  for (const tool of body?.tools ?? []) units.push({ where: "tools", block: tool, key: JSON.stringify(["tool", strip(tool)]) });
  const system = typeof body?.system === "string" ? [{ type: "text", text: body.system }] : (body?.system ?? []);
  for (const block of system) units.push({ where: "system", block, key: JSON.stringify(["system", strip(block)]) });
  (body?.messages ?? []).forEach((m, turn) => {
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    content.forEach((block) => units.push({ where: "messages", block, key: JSON.stringify([turn, m.role, strip(block)]) }));
  });
  let hash = "";
  let tokens = 0;
  for (const u of units) {
    hash = createHash("sha256").update(hash).update(u.key).digest("hex");
    tokens += Math.ceil(u.key.length / 4);
    u.prefix = hash;
    u.tokens = tokens;
    u.ttl = ttlOf(u.block);
  }
  return units;
}

/** What the API would refuse about the request's breakpoints, or null. */
export function cacheRuleError(body) {
  const units = cacheUnits(body);
  const marked = units.filter((u) => u.ttl);
  if (marked.length > 4) return `A maximum of 4 blocks with cache_control may be provided. Found ${marked.length}.`;
  let seen5m = false;
  for (const u of marked) {
    if (u.ttl === "5m") seen5m = true;
    else if (seen5m) return "a ttl='1h' cache_control block must not come after a ttl='5m' cache_control block. Note that blocks are processed in the following order: `tools`, `system`, `messages`.";
  }
  for (const u of marked) {
    if (u.block.type === "thinking" || u.block.type === "redacted_thinking") return "Thinking blocks cannot be cached directly.";
    if (u.block.type === "text" && !u.block.text) return "cache_control cannot be set for empty text blocks";
  }
  return null;
}

/**
 * The usage a request gets from `cache` (a Set of cached prefixes, which this adds to): the longest cached
 * prefix found from any breakpoint, looking back at most CACHE_LOOKBACK blocks, is read; what lies between it
 * and each breakpoint is written, at that breakpoint's TTL; the rest is plain input.
 */
export function cacheUsage(cache, body) {
  const units = cacheUnits(body);
  const total = units.length ? units[units.length - 1].tokens : 0;
  const marks = units.map((u, i) => (u.ttl ? i : -1)).filter((i) => i >= 0);
  let read = 0;
  for (const b of marks) {
    for (let j = b; j >= Math.max(0, b - CACHE_LOOKBACK); j--) {
      if (cache.has(units[j].prefix)) {
        read = Math.max(read, units[j].tokens);
        break;
      }
    }
  }
  const written = { "5m": 0, "1h": 0 };
  let end = read;
  for (const b of marks) {
    const u = units[b];
    if (u.tokens < CACHE_MIN_TOKENS) continue;
    if (u.tokens > end) {
      written[u.ttl] += u.tokens - end;
      end = u.tokens;
    }
    cache.add(u.prefix);
  }
  return {
    input_tokens: total - end,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: written["5m"] + written["1h"],
    cache_creation: { ephemeral_5m_input_tokens: written["5m"], ephemeral_1h_input_tokens: written["1h"] },
  };
}

export const STUB_MODELS = [
  model("claude-fable-5-2", "Claude Fable 5.2", "fable", "2026-11-09T00:00:00Z"),
  model("claude-haiku-5-5", "Claude Haiku 5.5", "haiku", "2026-10-07T00:00:00Z"),
  model("claude-sonnet-5-5", "Claude Sonnet 5.5", "sonnet", "2026-09-28T00:00:00Z"),
  model("claude-opus-5-5", "Claude Opus 5.5", "opus", "2026-09-21T00:00:00Z"),
  model("claude-sonnet-5", "Claude Sonnet 5", "sonnet", "2026-05-12T00:00:00Z"),
  model("claude-haiku-4-5", "Claude Haiku 4.5", "haiku", "2025-10-15T00:00:00Z", { max_tokens: 64000 }),
];

/** One Models API entry. `extra` overrides any field (lifecycle, max_tokens, …). */
export function model(id, displayName, line, createdAt, extra = {}) {
  const yes = { supported: true };
  return {
    type: "model",
    id,
    display_name: displayName,
    created_at: createdAt,
    deprecated_at: null,
    retires_at: null,
    lifecycle: "active",
    line,
    max_input_tokens: 1_000_000,
    max_tokens: 128_000,
    capabilities: {
      batch: yes,
      citations: yes,
      code_execution: yes,
      image_input: yes,
      pdf_input: yes,
      structured_outputs: yes,
      effort: { supported: true, low: yes, medium: yes, high: yes, max: yes, xhigh: yes },
      thinking: { supported: true, types: { adaptive: yes, between_tools: yes, disabled: { supported: false }, enabled: { supported: false } } },
    },
    ...extra,
  };
}

function sse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** The SSE events for one assistant message. */
export function streamEvents(reply, requestModel) {
  const usage = { input_tokens: 25, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...(reply.usage ?? {}) };
  const { output_tokens, ...startUsage } = usage;
  const out = [
    sse("message_start", {
      type: "message_start",
      message: {
        id: "msg_stub",
        type: "message",
        role: "assistant",
        model: reply.model ?? requestModel,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...startUsage, output_tokens: 1 },
      },
    }),
  ];
  (reply.blocks ?? []).forEach((block, index) => {
    if (block.type === "text") {
      out.push(sse("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }));
      // Two deltas, so a consumer that only handles one chunk is caught.
      const cut = Math.ceil(block.text.length / 2);
      for (const text of [block.text.slice(0, cut), block.text.slice(cut)]) {
        if (text) out.push(sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text } }));
      }
    } else if (block.type === "thinking") {
      out.push(sse("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } }));
      if (block.thinking) out.push(sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking } }));
      out.push(sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } }));
    } else if (block.type === "tool_use") {
      out.push(sse("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }));
      out.push(sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) } }));
    }
    out.push(sse("content_block_stop", { type: "content_block_stop", index }));
  });
  if (reply.failWith && reply.failWith !== "drop") {
    out.push(sse("error", { type: "error", error: reply.failWith }));
    return out;
  }
  if (reply.failWith === "drop") return out;
  const stopReason = reply.stopReason ?? ((reply.blocks ?? []).some((b) => b.type === "tool_use") ? "tool_use" : "end_turn");
  out.push(
    sse("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null, ...(reply.stopDetails ? { stop_details: reply.stopDetails } : {}) },
      usage: { output_tokens },
    })
  );
  out.push(sse("message_stop", { type: "message_stop" }));
  return out;
}

export async function startAnthropicStub(options = {}) {
  const state = {
    /** Every request received: { method, path, headers, body }. */
    requests: [],
    queue: [],
    /** (body, request) => reply — used when the queue is empty. */
    respond: options.respond ?? null,
    models: options.models ?? STUB_MODELS,
    /** Page size for GET /v1/models (to exercise pagination). */
    pageSize: options.pageSize ?? 1000,
    validKey: options.validKey ?? null,
    /** Prompt caching as the API documents it (see cacheUsage), when on. */
    cache: options.cache ? new Set() : null,
  };

  const errorBody = (type, message, details) => JSON.stringify({ type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: "req_stub" });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    const url = new URL(req.url ?? "/", "http://stub");
    const record = { method: req.method, path: url.pathname, headers: req.headers, body };
    state.requests.push(record);

    const presented = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "") || req.headers["x-api-key"] || "";
    if (state.validKey && presented !== state.validKey) {
      res.writeHead(401, { "content-type": "application/json", "x-should-retry": "false", "request-id": "req_stub" });
      res.end(errorBody("authentication_error", "invalid x-api-key"));
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/models") {
      const after = url.searchParams.get("after_id");
      const start = after ? state.models.findIndex((m) => m.id === after) + 1 : 0;
      const page = state.models.slice(start, start + state.pageSize);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: page, has_more: start + page.length < state.models.length, first_id: page[0]?.id ?? null, last_id: page[page.length - 1]?.id ?? null }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/messages") {
      const refused = cacheRuleError(body);
      if (refused) {
        res.writeHead(400, { "content-type": "application/json", "x-should-retry": "false", "request-id": "req_stub" });
        res.end(errorBody("invalid_request_error", refused));
        return;
      }
      let reply = state.queue.shift() ?? (state.respond ? state.respond(body, record) : null);
      if (typeof reply === "function") reply = reply(body, record);
      if (reply && !reply.status && state.cache) {
        record.cacheUsage = cacheUsage(state.cache, body);
        reply = { ...reply, usage: { ...record.cacheUsage, ...(reply.usage ?? {}) } };
      }
      if (!reply) {
        res.writeHead(500, { "content-type": "application/json", "x-should-retry": "false" });
        res.end(errorBody("api_error", "stub: no scripted reply"));
        return;
      }
      if (reply.status) {
        res.writeHead(reply.status, { "content-type": "application/json", "request-id": "req_stub", ...(reply.retry ? { "retry-after-ms": "1" } : { "x-should-retry": "false" }) });
        res.end(errorBody(reply.error.type, reply.error.message, reply.error.details));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_stub" });
      for (const event of streamEvents(reply, body?.model)) {
        if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
        if (res.destroyed) return;
        res.write(event);
      }
      if (reply.failWith === "drop") {
        // Let the events reach the client first: destroying straight away can
        // discard them, which is a failure before the response, not during it.
        await new Promise((r) => res.write(": keep-alive\n\n", r));
        await new Promise((r) => setTimeout(r, 100));
        res.destroy();
      } else {
        res.end();
      }
      return;
    }

    res.writeHead(404, { "content-type": "application/json", "x-should-retry": "false" });
    res.end(errorBody("not_found_error", "stub: no such route"));
  });

  await new Promise((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests: state.requests,
    /** Requests to POST /v1/messages only. */
    get messageRequests() {
      return state.requests.filter((r) => r.path === "/v1/messages");
    },
    enqueue(...replies) {
      state.queue.push(...replies);
    },
    set respond(fn) {
      state.respond = fn;
    },
    set models(list) {
      state.models = list;
    },
    /** Turn the emulated prompt cache on (empty) or off. */
    set cache(on) {
      state.cache = on ? new Set() : null;
    },
    close() {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
