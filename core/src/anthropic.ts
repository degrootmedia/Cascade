/**
 * Anthropic Messages API client (api.anthropic.com), through the official SDK.
 *
 * Cascade keeps one provider-neutral conversation format (ChatMessage, the
 * OpenAI chat shape) so a chat survives a provider switch; this file
 * translates it on the wire and translates the reply back. `ChatClient`
 * (chat.ts) dispatches here when the endpoint speaks this protocol, so the
 * agent loop, tools, skills and streaming are unchanged.
 *
 * Request building is pure and block-form (`system`, `tools` and every message
 * are arrays of content blocks), which is the shape prompt caching needs. With
 * `cache` set, agent turns carry `cache_control` breakpoints (anthropic-cache.ts),
 * added to copies after the translation; one-off calls never do.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { lastBlock, prefixDigest, withCacheBreakpoints, type BlockAt, type PromptCacheOptions } from "./anthropic-cache.js";
import { costUsd, ratesFor, type ModelRates } from "./anthropic-rates.js";
import { LlmError } from "./llm-error.js";
import { redactSecrets } from "./redact.js";
import type { ChatMessage, ToolCall, ToolDefinition, Usage } from "./types.js";

export const ANTHROPIC_API_BASE = "https://api.anthropic.com";

/** Wire protocol an LLM endpoint speaks. */
export type LlmProtocol = "openai" | "anthropic";

/** The protocol an endpoint speaks, from its host. The provider registry
 *  declares the same fact as data; a test keeps the two in agreement. */
export function protocolForBaseUrl(baseUrl: string): LlmProtocol {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === "api.anthropic.com" ? "anthropic" : "openai";
  } catch {
    return "openai";
  }
}

/**
 * Test seam: send Anthropic traffic to a local stub instead of
 * api.anthropic.com. Loopback only, so it can never carry a real key off the
 * machine; the app sets it only in unpackaged builds. Pass null to clear.
 */
let endpointOverride: string | null = null;
export function overrideAnthropicEndpoint(url: string | null): void {
  if (url !== null) {
    const host = new URL(url).hostname;
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      throw new Error("The Anthropic endpoint override only accepts a loopback address.");
    }
  }
  endpointOverride = url;
}

/** Output budget for a streamed agent turn. Thinking counts toward it. */
const STREAM_MAX_TOKENS = 64_000;
/** Used until the Models API has told us the model's real ceiling. */
const STREAM_MAX_TOKENS_UNKNOWN_MODEL = 32_000;
/** Room for adaptive thinking on top of a caller's visible-output budget. */
const ONE_SHOT_MIN_HEADROOM = 4096;

/** `max_tokens` ceiling per model, learned from the Models API. */
const modelMaxOutput = new Map<string, number>();

type Block = Anthropic.ContentBlockParam;
type NativeLookup = (m: ChatMessage) => Block[] | undefined;

/** The three block-form parts of a Messages API request. */
export interface AnthropicRequest {
  system: Anthropic.TextBlockParam[];
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
}

export interface AnthropicClientOptions {
  /**
   * Last step before a request is sent (a test hook; caching does not use it).
   * Must return the same content; unset means the request goes out as built.
   */
  shapeRequest?: (request: AnthropicRequest) => AnthropicRequest;
  /** Prompt caching for agent turns (see anthropic-cache.ts). Unset: nothing is cached. */
  cache?: PromptCacheOptions;
  /** The host's log, for what caching could not reuse (counts and reasons, never text). */
  log?: (line: string) => void;
}

// ---------- request translation (pure) ----------

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const INTERRUPTED_TOOL_RESULT = "This tool call was interrupted before it returned a result.";

/** A tool name the API accepts: ^[A-Za-z0-9_-]{1,64}$. */
function wireToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const stringList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * A tool's parameters as the object schema the API requires: `type: "object"`,
 * `properties` present, no `$schema`. The API also rejects a union at the root
 * (`anyOf` / `oneOf` / `allOf`), which one third-party tool is enough to send
 * with every request, so the branches are folded into the one object: every
 * branch's fields stay, a field the branches define differently accepts any of
 * those definitions, and a field stays required only where every branch (any
 * branch, for `allOf`) requires it.
 */
function objectSchema(parameters: Record<string, unknown> | undefined): Record<string, unknown> {
  const schema: Record<string, unknown> = { ...(parameters ?? {}) };
  delete schema.$schema;
  schema.type = "object";
  if (!isRecord(schema.properties)) schema.properties = {};

  const unions = (["allOf", "anyOf", "oneOf"] as const).filter((key) => key in schema);
  if (!unions.length) return schema;

  const variants = new Map<string, unknown[]>();
  const offer = (properties: unknown) => {
    if (!isRecord(properties)) return;
    for (const [field, definition] of Object.entries(properties)) {
      const seen = variants.get(field) ?? [];
      if (!seen.some((d) => JSON.stringify(d) === JSON.stringify(definition))) seen.push(definition);
      variants.set(field, seen);
    }
  };
  offer(schema.properties);
  const required = new Set(stringList(schema.required));
  for (const key of unions) {
    const branches = Array.isArray(schema[key]) ? (schema[key] as unknown[]).filter(isRecord) : [];
    delete schema[key];
    for (const branch of branches) offer(branch.properties);
    const lists = branches.map((branch) => stringList(branch.required));
    const kept = key === "allOf" ? lists.flat() : (lists[0] ?? []).filter((field) => lists.every((list) => list.includes(field)));
    for (const field of kept) required.add(field);
  }
  schema.properties = Object.fromEntries([...variants].map(([field, defs]) => [field, defs.length === 1 ? defs[0] : { anyOf: defs }]));
  if (required.size) schema.required = [...required];
  return schema;
}

/**
 * Tool definitions in Messages API form. Third-party (MCP) schemas are
 * normalized as the chat-completions path does it (a valid name, an object
 * schema, no `$schema`), plus the root-union fold above. `names` maps each wire
 * name back to the name the agent registered, for the tool calls that come back.
 */
export function toAnthropicTools(tools: ToolDefinition[]): { tools: Anthropic.Tool[]; names: Map<string, string> } {
  const names = new Map<string, string>();
  const out: Anthropic.Tool[] = [];
  for (const t of tools ?? []) {
    const original = String(t.function?.name ?? "");
    const name = wireToolName(original);
    if (!name || names.has(name)) continue;
    names.set(name, original);
    out.push({ name, description: t.function?.description || name, input_schema: objectSchema(t.function?.parameters) as Anthropic.Tool.InputSchema });
  }
  return { tools: out, names };
}

/** System messages become the top-level `system` blocks, in order. */
export function toAnthropicSystem(messages: ChatMessage[]): Anthropic.TextBlockParam[] {
  const out: Anthropic.TextBlockParam[] = [];
  for (const m of messages) {
    if (m.role !== "system") continue;
    const text = plainText(m.content);
    if (text.trim()) out.push({ type: "text", text });
  }
  return out;
}

function plainText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content.map((p) => (p.type === "text" ? p.text : "")).join("");
}

/** One attached file (stored as a data URL or a web URL) as a content block.
 *  Formats the API cannot read become a short note instead of a 400 that
 *  would fail the whole request. */
function mediaBlock(url: string): Block {
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",");
    const header = comma === -1 ? "" : url.slice(5, comma).toLowerCase();
    const mime = header.split(";")[0].trim().replace(/^image\/jpg$/, "image/jpeg");
    if (comma !== -1 && header.includes(";base64")) {
      const data = url.slice(comma + 1);
      if (IMAGE_MIMES.has(mime)) {
        return { type: "image", source: { type: "base64", media_type: mime as Anthropic.Base64ImageSource["media_type"], data } };
      }
      if (mime === "application/pdf") {
        return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
      }
    }
    return { type: "text", text: `[An attached file (${mime || "unknown type"}) was left out: this model cannot read that format.]` };
  }
  if (/^https?:\/\//i.test(url)) return { type: "image", source: { type: "url", url } };
  return { type: "text", text: "[An attachment was left out: it could not be read.]" };
}

function userBlocks(content: ChatMessage["content"]): Block[] {
  if (typeof content === "string") return content.trim() ? [{ type: "text", text: content }] : [];
  if (!content) return [];
  const out: Block[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.trim()) out.push({ type: "text", text: part.text });
    } else {
      out.push(mediaBlock(part.image_url.url));
    }
  }
  return out;
}

function toolInput(args: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(args);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** A tool call awaiting its result, by the id stored in history and the id
 *  that went out on the wire. */
interface PendingCall {
  historyId: string;
  wireId: string;
  answered: boolean;
}

/**
 * The conversation in Messages API form. The API is stricter than the chat
 * format the history is stored in, so this also:
 *  - merges consecutive same-role messages into one turn, tool results first;
 *  - answers a tool call that never got a result (an interrupted tool round)
 *    with an error result, and turns a result with no matching call into text;
 *  - makes tool-call ids valid and unique (history may come from another
 *    provider);
 *  - guarantees the conversation starts and ends with a user turn.
 * Every one of those renders the same way on the next request except the last:
 * a closing turn added here is gone once the reply is appended, so
 * `endsOnFiller` tells the caller that reply's thinking cannot be replayed.
 *
 * `toolBlocks: false` is for a request that defines no tools (a chat switched
 * to "no folder" keeps its history): the API rejects tool blocks then, so
 * earlier tool rounds stay as context only — each result becomes text in the
 * user turn, labelled with the call that produced it, and the calls themselves
 * are not replayed.
 *
 * `native` supplies the API's own content blocks for assistant turns this
 * session produced (see AnthropicClient); `replayed` reports whether any were
 * used.
 */
export function toAnthropicMessages(
  messages: ChatMessage[],
  native?: NativeLookup,
  toolBlocks = true
): { messages: Anthropic.MessageParam[]; endsOnFiller: boolean; replayed: boolean } {
  const out: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
  let replayed = false;
  let pending: PendingCall[] = [];
  let results: Block[] = []; // tool results of the user turn being assembled
  let rest: Block[] = []; // everything else in that turn
  const usedIds = new Set<string>();
  let callRounds = 0;
  const flatCalls = new Map<string, string>(); // history id → "name(arguments)", when tool blocks are off

  const flushUser = () => {
    for (const p of pending) {
      if (p.answered) continue;
      results.push({ type: "tool_result", tool_use_id: p.wireId, content: INTERRUPTED_TOOL_RESULT, is_error: true });
    }
    pending = [];
    const blocks = [...results, ...rest];
    results = [];
    rest = [];
    if (blocks.length) out.push({ role: "user", content: blocks });
  };

  const wireId = (call: ToolCall, index: number): string => {
    let id = (call.id ?? "").replace(/[^A-Za-z0-9_-]/g, "_") || `call_${callRounds}_${index}`;
    for (let n = 2; usedIds.has(id); n++) id = `${id.replace(/_dup\d+$/, "")}_dup${n}`;
    usedIds.add(id);
    return id;
  };

  for (const m of messages) {
    if (m.role === "system") continue;

    if (m.role === "tool") {
      const text = plainText(m.content).trim() ? plainText(m.content) : "(no output)";
      const call = pending.find((p) => !p.answered && p.historyId === (m.tool_call_id ?? ""));
      if (call) {
        call.answered = true;
        results.push({ type: "tool_result", tool_use_id: call.wireId, content: text });
      } else {
        const from = toolBlocks ? undefined : flatCalls.get(m.tool_call_id ?? "");
        rest.push({ type: "text", text: `[Tool result${from ? ` from ${from}` : ""}]\n${text}` });
      }
      continue;
    }

    if (m.role === "user") {
      rest.push(...userBlocks(m.content));
      continue;
    }

    // assistant
    const calls = toolBlocks ? (m.tool_calls ?? []) : [];
    if (!toolBlocks) for (const c of m.tool_calls ?? []) flatCalls.set(c.id, `${c.function.name}(${c.function.arguments.slice(0, 200)})`);
    const own = native?.(m);
    let blocks: Block[];
    let calledAs: PendingCall[];
    // A stored turn that called a tool can only be replayed while tools are sent.
    if (own?.length && (toolBlocks || !own.some((b) => b.type === "tool_use"))) {
      replayed = true;
      blocks = own;
      calledAs = calls.map((c) => ({ historyId: c.id, wireId: c.id, answered: false }));
      for (const c of calls) usedIds.add(c.id);
    } else {
      blocks = [];
      calledAs = [];
      const text = plainText(m.content);
      if (text.trim()) blocks.push({ type: "text", text });
      calls.forEach((c, i) => {
        const id = wireId(c, i);
        blocks.push({ type: "tool_use", id, name: wireToolName(c.function.name), input: toolInput(c.function.arguments) });
        calledAs.push({ historyId: c.id, wireId: id, answered: false });
      });
    }
    if (!blocks.length) continue; // an empty assistant turn carries nothing
    flushUser();
    if (calls.length) callRounds++;
    const last = out[out.length - 1];
    if (last?.role === "assistant") last.content.push(...blocks);
    else out.push({ role: "assistant", content: [...blocks] });
    pending = calledAs;
  }
  flushUser();

  if (!out.length || out[0].role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: "(The conversation continues.)" }] });
  }
  const endsOnFiller = out[out.length - 1].role !== "user";
  if (endsOnFiller) out.push({ role: "user", content: [{ type: "text", text: "Continue." }] });
  return { messages: out, endsOnFiller, replayed };
}

/** A whole request in block form (no native replay) — what a stateless call sends. */
export function toAnthropicRequest(messages: ChatMessage[], tools: ToolDefinition[] = []): AnthropicRequest {
  const wireTools = toAnthropicTools(tools).tools;
  return {
    system: toAnthropicSystem(messages),
    tools: wireTools,
    messages: toAnthropicMessages(messages, undefined, wireTools.length > 0).messages,
  };
}

// ---------- response translation (pure) ----------

/**
 * The reply as a ChatMessage for the history, plus the API's own content
 * blocks for replay. Whitespace-only text blocks are left out of both: the
 * API returns them now and then and rejects them when sent back.
 */
export function fromAnthropicMessage(
  msg: Anthropic.Message,
  toolNames: Map<string, string> = new Map()
): { message: ChatMessage; native: Block[] } {
  let text = "";
  const tool_calls: ToolCall[] = [];
  const native: Block[] = [];
  for (const block of msg.content) {
    if (block.type === "text") {
      if (!block.text.trim()) continue;
      text += block.text;
    } else if (block.type === "tool_use") {
      tool_calls.push({
        id: block.id,
        type: "function",
        function: { name: toolNames.get(block.name) ?? block.name, arguments: JSON.stringify(block.input ?? {}) },
      });
    }
    native.push(block as Block);
  }
  const message: ChatMessage = { role: "assistant", content: text || null, ...(tool_calls.length ? { tool_calls } : {}) };
  return { message, native };
}

/**
 * Token counts and cost for one response. `prompt_tokens` is the whole prompt
 * (uncached + cache reads + cache writes), matching what the other providers
 * report; the cache split rides alongside so cost stays exact once caching is
 * on. `cost_usd` comes from the one rates table and is absent for a model
 * with no published rate there.
 */
export function toUsage(model: string, u: Anthropic.Usage): Usage {
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const write5m = u.cache_creation ? u.cache_creation.ephemeral_5m_input_tokens : cacheWrite;
  const prompt = u.input_tokens + cacheRead + cacheWrite;
  const cost = costUsd(model, { input: u.input_tokens, output: u.output_tokens, cacheRead, cacheWrite5m: write5m, cacheWrite1h: write1h });
  return {
    prompt_tokens: prompt,
    completion_tokens: u.output_tokens,
    total_tokens: prompt + u.output_tokens,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
    ...(cost === null ? {} : { cost_usd: cost }),
  };
}

// ---------- errors ----------

const SPEND_LIMIT_CODES = new Set(["enforced_spend_limit_reached", "contract_spend_limit_reached", "linked_organization_spend_limit_reached"]);

const TRUNCATED_MESSAGE =
  "The response hit the token limit and was cut off — the answer may be incomplete. Ask me to continue, or break the task into smaller steps.";
const CONTEXT_MESSAGE = "This conversation is too long for the selected model. Start a new chat, or pick a model with a larger context window.";

/** What caused an error, outermost first — the error itself is often only
 *  "fetch failed" or "terminated". For the log; key-like text is masked. */
function causeChain(e: unknown): string {
  const parts: string[] = [];
  let cause = (e as { cause?: unknown } | null)?.cause;
  for (let depth = 0; cause && depth < 3; depth++) {
    parts.push(String(cause));
    cause = (cause as { cause?: unknown }).cause;
  }
  return redactSecrets(parts.join(" <- ")).slice(0, 200);
}

/**
 * Translate an SDK failure into what the user should read. Narrow cases come
 * first (an error code, then the status or type); a stream's error event has
 * no HTTP status, so the type is checked alongside it.
 */
export function toLlmError(e: unknown, model?: string): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.APIUserAbortError) return new LlmError("aborted", "The request was interrupted.");
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return new LlmError("network", "Anthropic did not respond in time. Check your internet connection and try again.", "client timeout");
  }
  if (e instanceof Anthropic.APIConnectionError) {
    // The cause (DNS, TLS interception, a proxy) is what tells these apart in the log.
    const why = causeChain(e);
    return new LlmError("network", "Can't reach Anthropic — check your internet connection.", `connection failed${why ? `: ${why}` : ""}`);
  }
  if (e instanceof Anthropic.APIError) {
    const { status, type } = e;
    const code = e.errorCode ?? "";
    const api = e.apiMessage ?? "";
    const detail = [`status=${status ?? "stream"}`, type && `type=${type}`, code && `code=${code}`, e.requestID && `request_id=${e.requestID}`]
      .filter(Boolean)
      .join(" ");
    if (SPEND_LIMIT_CODES.has(code)) {
      return new LlmError("quota", "Your Anthropic account has reached its spend limit for this period. Raise the limit in the Claude Console, or wait for it to reset.", detail);
    }
    if (status === 401 || type === "authentication_error") {
      return new LlmError("auth", "Your Anthropic API key was rejected. It may be mistyped, revoked or expired — replace it in Settings → Providers.", detail);
    }
    // No error code exists for an exhausted balance or for a spend limit the
    // organization set itself (both can arrive as a plain 400), so the
    // documented wording is the only signal for those two.
    if (status === 402 || type === "billing_error" || code === "linked_organization_billing_unavailable" || /credit balance/i.test(api)) {
      return new LlmError("credits", "Your Anthropic account has no API credits left. Add credits in the Claude Console under Billing (plan credits refresh each billing cycle), then try again.", detail);
    }
    if (/spend limit|usage limits?\b/i.test(api)) {
      return new LlmError("quota", "Your Anthropic account has reached its spend limit for this period. Raise the limit in the Claude Console, or wait for it to reset.", detail);
    }
    if (status === 429 || type === "rate_limit_error") {
      return new LlmError("rate-limit", "Anthropic is rate limiting this key — wait a minute and try again.", detail);
    }
    if (status === 403 || type === "permission_error") {
      return new LlmError("permission", "This Anthropic API key isn't allowed to make that request. Check the key's workspace and model access in the Claude Console.", detail);
    }
    if (status === 404 || type === "not_found_error") {
      const which = model ? `The model "${model}"` : "That model";
      return new LlmError("model", `${which} isn't available to this Anthropic API key. Pick a different model in Settings → Models (or in the agent's own settings, if that agent sets its model).`, detail);
    }
    if (status === 413) {
      return new LlmError("request", "This request is too large for Anthropic. Remove some attachments or start a new chat.", detail);
    }
    if (status === 529 || type === "overloaded_error") {
      return new LlmError("overloaded", "Anthropic is overloaded right now — try again in a moment.", detail);
    }
    if ((status !== undefined && status >= 500) || type === "api_error" || type === "timeout_error") {
      return new LlmError("server", "Anthropic had a temporary problem — try again in a moment.", detail);
    }
    if (/prompt is too long|context window|context limit|too many tokens/i.test(api)) {
      return new LlmError("context", CONTEXT_MESSAGE, detail);
    }
    if (status === undefined && !type) {
      return new LlmError("server", "Something went wrong talking to Anthropic — try again.", detail);
    }
    // A rejected request: the API's own sentence is the only useful part.
    const reason = redactSecrets(api).replace(/\s+/g, " ").trim().slice(0, 240);
    return new LlmError("request", `Anthropic rejected this request${reason ? `: ${reason}` : "."}`, detail);
  }
  // A connection that drops mid-stream is not an APIError: the SDK raises its
  // base error ("terminated", caused by the runtime's socket error), or the
  // runtime's own fetch failure comes through.
  const why = causeChain(e);
  const raw = `${redactSecrets(String(e)).slice(0, 120)}${why ? ` (${why})` : ""}`;
  if (/fetch failed|terminated|timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket|other side closed/i.test(raw)) {
    return new LlmError("network", "The connection to Anthropic dropped. Check your internet connection and try again.", raw);
  }
  return new LlmError("server", "Something went wrong talking to Anthropic — try again.", raw);
}

/**
 * A key that cannot be sent at all. A header only carries printable ASCII, so
 * a key holding anything else (typically an invisible character picked up with
 * a copy and paste) fails inside the HTTP layer with a TypeError about byte
 * strings. That is a problem with the key and is reported as one, before any
 * request is made.
 */
function unsendableKey(apiKey: string): LlmError | null {
  if (!apiKey) return new LlmError("auth", "No Anthropic API key is saved. Add one in Settings → Providers.", "empty key");
  if (/^[\x21-\x7E]+$/.test(apiKey)) return null;
  return new LlmError(
    "auth",
    "This Anthropic API key contains a character a key can't have — it may have picked up a space or an invisible character when it was copied. Paste it again in Settings → Providers.",
    "key has characters outside printable ASCII"
  );
}

// ---------- client ----------

function makeSdk(apiKey: string, baseUrl: string, opts: { maxRetries?: number; timeoutMs?: number } = {}): Anthropic {
  // Nothing in the environment may shape a request: the saved key is the only
  // credential and the registry's endpoint the only destination. A key passed
  // here already stops the SDK reading ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN;
  // the host (ANTHROPIC_BASE_URL), log verbosity (ANTHROPIC_LOG) and tracing
  // are pinned below. ANTHROPIC_CUSTOM_HEADERS has no option: the SDK reads it
  // once, in its constructor, and applies it after the credential, so an
  // `Authorization` line there would replace the saved key on every request.
  // It is taken out of the environment for the length of that constructor.
  const env = process.env;
  const customHeaders = env.ANTHROPIC_CUSTOM_HEADERS;
  delete env.ANTHROPIC_CUSTOM_HEADERS;
  try {
    return new Anthropic({
      apiKey,
      baseURL: endpointOverride ?? baseUrl,
      logLevel: "warn",
      openTelemetry: false,
      ...(opts.maxRetries === undefined ? {} : { maxRetries: opts.maxRetries }),
      ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs }),
    });
  } finally {
    if (customHeaders !== undefined) env.ANTHROPIC_CUSTOM_HEADERS = customHeaders;
  }
}

function streamMaxTokens(model: string): number {
  const ceiling = modelMaxOutput.get(model);
  return ceiling ? Math.min(STREAM_MAX_TOKENS, ceiling) : STREAM_MAX_TOKENS_UNKNOWN_MODEL;
}

/** Identity of everything a thinking block is bound to besides the messages. */
function prefixFingerprint(model: string, request: AnthropicRequest): string {
  const tools = [...request.tools].sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256").update(JSON.stringify([model, request.system, tools])).digest("hex");
}

export class AnthropicClient {
  private sdk: Anthropic;
  /**
   * The API's own content blocks (thinking included) for assistant turns this
   * client produced, keyed by the history message object. Replayed verbatim so
   * the model keeps its reasoning across a tool loop. Memory only: never
   * persisted, and gone with the agent.
   */
  private native = new WeakMap<ChatMessage, Block[]>();
  /** What the last request's thinking was produced against. */
  private prefix: { fingerprint: string; messages: ChatMessage[] } | null = null;
  /** Where the last cached request ended, and a digest of everything up to there (caching only). */
  private cacheTail: { at: BlockAt; digest: string } | null = null;
  /** A cached request has been sent on this connection (caching only). */
  private cacheStarted = false;
  /** Set when the key can't be sent; raised by the first request, not here,
   *  so building a client never throws. */
  private keyProblem: LlmError | null;

  constructor(
    apiKey: string,
    baseUrl: string = ANTHROPIC_API_BASE,
    private opts: AnthropicClientOptions = {}
  ) {
    this.keyProblem = unsendableKey(apiKey);
    this.sdk = makeSdk(apiKey, baseUrl);
  }

  /**
   * A thinking block is only valid in the conversation that produced it: same
   * model, system prompt and tool set, and a history that has only been
   * appended to. Anything else (compaction, a tool group switching on, a
   * restored chat) and every stored block is dropped — which the API accepts —
   * rather than replayed into a 400.
   */
  private prefixIntact(fingerprint: string, messages: ChatMessage[]): boolean {
    const prev = this.prefix;
    if (!prev) return true;
    return prev.fingerprint === fingerprint && prev.messages.length <= messages.length && prev.messages.every((m, i) => messages[i] === m);
  }

  /**
   * An agent turn with its cache breakpoints. The previous request's end is a breakpoint too when everything up
   * to it is unchanged; when it changed (a compaction, a reply whose stored blocks could no longer be sent), the
   * log says so: that request writes the conversation to the cache again.
   */
  private withCache(request: AnthropicRequest, earlierReplies: number): AnthropicRequest {
    const cache = this.opts.cache;
    if (!cache) return request;
    const prev = this.cacheTail;
    const unchanged = !!prev && prefixDigest(request, prev.at) === prev.digest;
    if (prev && !unchanged) this.opts.log?.("cache: the conversation before this request changed (after a compaction, a stop or a rebuilt reply), so it is written to the cache again");
    // A new connection (Chat builds one after a Stop, a settings change or a restart) has no earlier request to go
    // by, and no stored blocks of the replies (their thinking), so whatever of the conversation it sends differently
    // is written again.
    if (!prev && !this.cacheStarted && earlierReplies > 0) {
      this.opts.log?.(
        `cache: the first request of a new connection to Anthropic (after a Stop, a settings change or a restart), in a conversation with ${earlierReplies} earlier ${earlierReplies === 1 ? "reply" : "replies"}: the part the API still has cached is read, the rest is written to the cache again`
      );
    }
    this.cacheStarted = true;
    return withCacheBreakpoints(request, cache.ttl ?? "1h", unchanged ? prev!.at : null);
  }

  /** After a cached request: where it ended, for the next one (not a closing turn added only for it). */
  private rememberCacheTail(request: AnthropicRequest, endsOnFiller: boolean): void {
    if (!this.opts.cache) return;
    const at = endsOnFiller ? null : lastBlock(request.messages);
    const digest = at ? prefixDigest(request, at) : null;
    this.cacheTail = at && digest ? { at, digest } : null;
  }

  private async send(
    model: string,
    request: AnthropicRequest,
    maxTokens: number,
    onTextDelta?: (text: string) => void,
    signal?: AbortSignal
  ): Promise<Anthropic.Message> {
    if (this.keyProblem) throw this.keyProblem;
    const shaped = this.opts.shapeRequest ? this.opts.shapeRequest(request) : request;
    const stream = this.sdk.messages.stream(
      {
        model,
        max_tokens: maxTokens,
        messages: shaped.messages,
        ...(shaped.system.length ? { system: shaped.system } : {}),
        ...(shaped.tools.length ? { tools: shaped.tools } : {}),
      },
      { signal }
    );
    if (onTextDelta) stream.on("text", (delta) => onTextDelta(delta));
    return stream.finalMessage();
  }

  /** Streaming agent turn: text deltas as they arrive, tool calls on completion. */
  async complete(
    model: string,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    onTextDelta: (text: string) => void,
    signal?: AbortSignal
  ): Promise<{ message: ChatMessage; usage: Usage }> {
    const { tools: wireTools, names } = toAnthropicTools(tools);
    const system = toAnthropicSystem(messages);
    const fingerprint = prefixFingerprint(model, { system, tools: wireTools, messages: [] });
    if (!this.prefixIntact(fingerprint, messages)) this.native = new WeakMap();

    const toolBlocks = wireTools.length > 0;
    let convo = toAnthropicMessages(messages, (m) => this.native.get(m), toolBlocks);
    let streamed = false;
    const onDelta = (text: string) => {
      streamed = true;
      onTextDelta(text);
    };
    const maxTokens = streamMaxTokens(model);
    // The model's earlier replies: a new chat's first request has none, whatever the app added to the turn.
    const earlier = messages.filter((m) => m.role === "assistant").length;
    let final: Anthropic.Message;
    let request: AnthropicRequest = { system, tools: wireTools, messages: convo.messages };
    try {
      try {
        final = await this.send(model, this.withCache(request, earlier), maxTokens, onDelta, signal);
      } catch (e) {
        // The documented recovery for a thinking block the API no longer
        // accepts ("Invalid signature in thinking block … bound to a different
        // conversation"): strip every one and retry once. Only that rejection
        // qualifies — any other 400 (no credits, too long, a bad schema) would
        // fail the same way twice and throw the stored reasoning away for
        // nothing. A 400 is decided before any output, so nothing has been
        // shown that a retry could repeat. The retry is logged: unrecorded, it
        // hides whatever broke the conversation's prefix.
        const rejected = e instanceof Anthropic.BadRequestError && /thinking/i.test(e.apiMessage ?? e.message);
        if (!rejected || !convo.replayed || streamed || signal?.aborted) throw e;
        console.warn(`[anthropic] replayed thinking was rejected (${toLlmError(e, model).detail}); retrying once without it`);
        this.native = new WeakMap();
        convo = toAnthropicMessages(messages, undefined, toolBlocks);
        request = { system, tools: wireTools, messages: convo.messages };
        final = await this.send(model, this.withCache(request, earlier), maxTokens, onDelta, signal);
      }
    } catch (e) {
      throw toLlmError(e, model);
    }
    this.rememberCacheTail(request, convo.endsOnFiller);
    // Billed from here on, whatever the reply turns out to be: an error below carries it, so it is still counted.
    const usage = toUsage(final.model || model, final.usage);

    if (final.stop_reason === "refusal") {
      throw new LlmError("refusal", "Claude declined to respond to this request. Try rephrasing it, or switch to a different model.", `stop_reason=refusal category=${final.stop_details?.category ?? "none"}`, usage);
    }
    if (final.stop_reason === "model_context_window_exceeded") {
      throw new LlmError("context", CONTEXT_MESSAGE, "stop_reason=model_context_window_exceeded", usage);
    }
    // Cut off mid-generation: not a finished turn, and a tool call truncated
    // part-way must never run.
    if (final.stop_reason === "max_tokens") throw new LlmError("truncated", TRUNCATED_MESSAGE, "stop_reason=max_tokens", usage);

    const { message, native } = fromAnthropicMessage(final, names);
    if (message.content === null && !message.tool_calls) {
      throw new LlmError("server", "The model returned an empty response — try again, or rephrase the request.", `stop_reason=${final.stop_reason ?? "none"}`, usage);
    }
    // A closing turn added for this request is gone from the next one, so this
    // reply's thinking would no longer follow what it was produced after: it
    // is not kept. (Repairs earlier in the history render identically every
    // time and do not affect replay.)
    if (convo.endsOnFiller) this.native = new WeakMap();
    else this.native.set(message, native);
    this.prefix = { fingerprint, messages: [...messages] };
    return { message, usage };
  }

  /**
   * One-shot completion without tools (summaries, titles, the connection
   * test). `maxTokens` is the caller's budget for visible text; thinking is
   * counted against the same limit by the API, so headroom is added on top.
   */
  async completeOnce(model: string, messages: ChatMessage[], maxTokens = 1000, signal?: AbortSignal): Promise<{ text: string; usage: Usage }> {
    const ceiling = modelMaxOutput.get(model) ?? Number.MAX_SAFE_INTEGER;
    const budget = Math.min(ceiling, maxTokens + Math.max(ONE_SHOT_MIN_HEADROOM, maxTokens));
    let final: Anthropic.Message;
    try {
      final = await this.send(model, toAnthropicRequest(messages), budget, undefined, signal);
    } catch (e) {
      throw toLlmError(e, model);
    }
    const usage = toUsage(final.model || model, final.usage);
    if (final.stop_reason === "refusal") {
      throw new LlmError("refusal", "Claude declined to respond to this request. Try rephrasing it, or switch to a different model.", "stop_reason=refusal", usage);
    }
    if (final.stop_reason === "model_context_window_exceeded") {
      throw new LlmError("context", CONTEXT_MESSAGE, "stop_reason=model_context_window_exceeded", usage);
    }
    return { text: plainText(fromAnthropicMessage(final).message.content), usage };
  }
}

// ---------- model catalogue ----------

export interface AnthropicModel {
  id: string;
  displayName: string;
  /** RFC 3339 release time (an epoch value when unknown). */
  createdAt: string;
  /** Model line ("sonnet", "opus", …), or null when it belongs to none. */
  line: string | null;
  lifecycle: "active" | "deprecated" | "retired";
  vision: boolean;
  thinking: boolean;
  /** Published list price, or null for a model not in the rates table. */
  rates: ModelRates | null;
}

/** The models this key can use, newest first (the API's order). */
export async function listAnthropicModels(apiKey: string, baseUrl: string = ANTHROPIC_API_BASE): Promise<AnthropicModel[]> {
  const keyProblem = unsendableKey(apiKey);
  if (keyProblem) throw keyProblem;
  const sdk = makeSdk(apiKey, baseUrl, { maxRetries: 1, timeoutMs: 30_000 });
  const out: AnthropicModel[] = [];
  try {
    for await (const m of sdk.models.list({ limit: 1000 })) {
      if (typeof m.max_tokens === "number" && m.max_tokens > 0) modelMaxOutput.set(m.id, m.max_tokens);
      out.push({
        id: m.id,
        displayName: m.display_name,
        createdAt: m.created_at,
        // An API version that predates `line` leaves it undefined; only then is
        // the line read off the id.
        line: m.line === undefined ? (/^claude-([a-z]+)-/.exec(m.id)?.[1] ?? null) : m.line,
        lifecycle: m.lifecycle ?? "active",
        vision: m.capabilities?.image_input?.supported ?? true,
        thinking: m.capabilities?.thinking?.supported ?? false,
        rates: ratesFor(m.id),
      });
    }
  } catch (e) {
    const err = toLlmError(e);
    // A 404 here is about the list, not about a model the user picked.
    throw err.kind === "model" ? new LlmError("server", "Anthropic's model list isn't available right now — try again in a moment.", err.detail) : err;
  }
  return out;
}

/**
 * The model a new Anthropic setup should start on: the newest active Sonnet
 * the key can use. Null when the list has none (the registry's verified
 * default applies then).
 */
export function recommendedAnthropicModel(models: AnthropicModel[]): string | null {
  const released = (m: AnthropicModel) => Date.parse(m.createdAt) || 0;
  const sonnets = models.filter((m) => m.line === "sonnet" && m.lifecycle === "active");
  // Stable sort: models released together keep the API's newest-first order.
  return [...sonnets].sort((a, b) => released(b) - released(a))[0]?.id ?? null;
}
