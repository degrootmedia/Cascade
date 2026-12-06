/**
 * The chat client every LLM call in Cascade goes through. The provider
 * registry (app/src/shared/providers.ts) supplies the base URL, and the
 * endpoint decides the wire protocol:
 *  - OpenAI-compatible chat completions (Gab, Cheaper Inference, OpenAI, …):
 *    raw fetch, streaming, implemented in this file. Proven against the live
 *    gab.ai API in phase0/test-tool-calling.mjs.
 *  - Anthropic's Messages API (api.anthropic.com): the official SDK, in
 *    anthropic.ts.
 * Callers see one interface and one conversation format either way.
 */
import type { ChatMessage, ToolDefinition, ToolCall, Usage } from "./types.js";
import { AnthropicClient, protocolForBaseUrl, type AnthropicClientOptions, type LlmProtocol } from "./anthropic.js";
import { LlmError, usageOf } from "./llm-error.js";
import { redactSecrets } from "./redact.js";

const DEFAULT_BASE = "https://gab.ai/v1";
const READ_TIMEOUT_MS = 210_000;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2000;

/** Full conversation payloads are only logged when the operator opts in. */
const CHAT_DEBUG = process.env.CASCADE_DEBUG_CHAT === "1";

export { redactSecrets };

interface ChatLogMessage {
  role: string;
  content?: unknown;
  tool_calls?: Array<{ function?: { name?: string } }>;
}

/**
 * Log chat traffic: metadata only by default (roles, char counts, tool
 * names); full payloads only with CASCADE_DEBUG_CHAT=1, redacted.
 */
export function logChatMetadata(
  tag: string,
  messages: ChatLogMessage[],
  extra?: { model?: string; promptTokens?: number; completionTokens?: number }
): void {
  if (CHAT_DEBUG) {
    console.debug(`${tag} payload`, redactSecrets(JSON.stringify(messages)));
    return;
  }
  console.info(
    `${tag} ${JSON.stringify({
      ...extra,
      count: messages.length,
      messages: messages.map((m) => ({
        role: m.role,
        chars: typeof m.content === "string" ? m.content.length : undefined,
        tools: m.tool_calls?.map((t) => t.function?.name).filter(Boolean),
      })),
    })}`
  );
}

/** Whether an error message indicates a transient upstream failure worth
 *  retrying. gab.ai wraps every backend hiccup in a generic
 *  "[gab.ai error] The model failed to generate a response" banner; 5xx
 *  gateway errors, upstream timeouts, and empty generations are the same
 *  class of flake — a retry is the textbook remedy. */
export function isTransientFailure(msg: string): boolean {
  return (
    msg.includes("HTTP 500") ||
    msg.includes("HTTP 502") ||
    msg.includes("HTTP 503") ||
    msg.includes("HTTP 529") ||
    msg.includes("504") ||
    msg.includes("upstream_timeout") ||
    msg.includes("gab.ai error") ||
    msg.includes("failed to generate a response") ||
    msg.includes("empty response")
  );
}

/**
 * The provider's own reason, extracted from an OpenAI-style error body
 * embedded in a raw failure (`HTTP 403: {"error":{"message":…,"code":…}}`),
 * formatted as ` (HTTP 403: <message> [<code>])` for display next to the
 * friendly mapping. Regex rather than JSON.parse: throw sites truncate the
 * body, so the JSON is often incomplete. Empty when the raw failure carries
 * neither a status nor a body message.
 */
function providerErrorDetail(msg: string): string {
  const statusMatch = /HTTP (\d{3})/.exec(msg);
  const status = statusMatch?.[1];
  const message = /"message"\s*:\s*"([^"]{1,200})"/.exec(msg)?.[1];
  const code = /"code"\s*:\s*"([^"]{1,80})"/.exec(msg)?.[1];
  // No error envelope to parse (observed live: bare upstream failures whose
  // body is plain text or HTML): fall back to the body's own words after
  // the status prefix so the detail is more than a naked "(HTTP 401)".
  let raw = "";
  if (status && !message && !code && statusMatch) {
    raw = msg.slice(statusMatch.index + statusMatch[0].length).replace(/^:\s*/, "").replace(/\s+/g, " ").trim().slice(0, 160);
  }
  const inner = [
    status ? `HTTP ${status}` : "",
    message ?? raw,
    code ? `[${code}]` : "",
  ].filter(Boolean).join(" ").replace(/^HTTP (\d{3}) /, "HTTP $1: ");
  return inner ? ` (${redactSecrets(inner)})` : "";
}

/** Map raw HTTP/network failures to messages a non-developer can act on.
 *  Mapped HTTP failures keep the provider's own detail (status, message,
 *  code) appended — several callers rethrow only this friendly string, so
 *  dropping the detail would destroy the only evidence in the logs. */
export function friendlyApiError(e: unknown): string {
  // Already classified by the provider's own client: show it as written.
  if (e instanceof LlmError) return e.message;
  const msg = String(e);
  const lower = msg.toLowerCase();
  const detail = providerErrorDetail(msg);
  // Balance first: wallet providers send 402/insufficient_balance, but the
  // code can also ride a 403 — a funds problem must never read as a bad key.
  // ("insufficient permissions" is deliberately NOT matched here.)
  if (msg.includes("HTTP 402") || lower.includes("insufficient_balance") || lower.includes("insufficient credits") || lower.includes("insufficient funds")) {
    return `You're out of credits/balance — top up your account, then try again.${detail}`;
  }
  if (msg.includes("HTTP 401") || lower.includes("invalid_api_key")) {
    return `Your API key was rejected. Check it in Settings.${detail}`;
  }
  // 403 is not a bad key: the key authenticated but the provider refused
  // this request — a key restricted by model/IP or missing the inference
  // scope passes GET /models yet fails here (Cheaper Inference behaves
  // exactly this way), and "check your key" sends the user in circles.
  if (msg.includes("HTTP 403")) {
    return `Your API key isn't allowed to make this request. The key may be restricted to certain models or IPs, or lack inference permission — check the key's restrictions with your provider, or pick a different model in Settings.${detail}`;
  }
  if (lower.includes("insufficient")) {
    return `You're out of credits/balance — top up your account, then try again.${detail}`;
  }
  if (msg.includes("HTTP 429")) {
    return `Rate limited by the API — wait a minute and try again.${detail}`;
  }
  if (msg.includes("HTTP 504") || msg.includes("upstream_timeout")) {
    return `The model timed out repeatedly. Try again, or switch to a faster model.${detail}`;
  }
  // The API wraps every upstream model failure in a generic banner that hides
  // the real reason (provider refusal, content-policy block, timeout, outage).
  // Surface it as something actionable instead of a confusing dead-end.
  if (msg.includes("gab.ai error") || msg.includes("failed to generate a response") || msg.includes("empty response")) {
    return "The model failed to respond. This is often a temporary outage, a safety/content block, or a model-specific issue — try again, switch to a different model, or rephrase the request.";
  }
  if (/HTTP 5\d\d/.test(msg)) {
    return `The API service is temporarily unavailable — try again in a moment.${detail}`;
  }
  if (msg.includes("fetch failed") || msg.includes("ENOTFOUND") || msg.includes("EAI_AGAIN") || msg.includes("ECONNRE")) {
    return "Can't reach the API — check your internet connection.";
  }
  if (msg.includes("TimeoutError") || msg.includes("aborted")) {
    return "The request was interrupted.";
  }
  if (msg.includes("truncated")) {
    return "The response hit the token limit and was cut off — the answer may be incomplete. Ask me to continue, or break the task into smaller steps.";
  }
  return msg;
}

export interface CompletionResult {
  message: ChatMessage;
  /** The answering request's own usage. */
  usage: Usage;
  /** Tries that failed before it and were billed all the same (an empty generation), one call each. */
  failed?: Usage[];
}

/** Tracks whether a stream emitted anything (text or a tool call) so the
 *  retry loop never repeats a partial response. */
interface StreamState {
  received: boolean;
}

export interface ChatClientOptions {
  /** Max attempts for transient upstream failures (default 3). */
  maxRetries?: number;
  /** Base backoff between retries, multiplied by attempt number (default 2000). */
  retryDelayMs?: number;
  /** Wire protocol. Defaults to what the endpoint speaks (protocolForBaseUrl). */
  protocol?: LlmProtocol;
  /** Options for the Anthropic Messages API path (ignored on other endpoints). */
  anthropic?: AnthropicClientOptions;
}

/** Where a provider exposes an account balance: a path appended to the base
 *  URL and the numeric field in its JSON response. Provider data — the
 *  registry supplies it; this client only fetches and extracts. */
export interface BalanceEndpoint {
  path: string;
  field: string;
}

export class ChatClient {
  private maxRetries: number;
  private retryDelayMs: number;
  /** Set when the endpoint speaks the Anthropic Messages API; every call is
   *  then served by it instead of the chat-completions code below. */
  private anthropic?: AnthropicClient;

  constructor(
    private apiKey: string,
    private baseUrl: string = DEFAULT_BASE,
    opts: ChatClientOptions = {}
  ) {
    this.maxRetries = opts.maxRetries ?? MAX_RETRY_ATTEMPTS;
    this.retryDelayMs = opts.retryDelayMs ?? RETRY_DELAY_MS;
    if ((opts.protocol ?? protocolForBaseUrl(baseUrl)) === "anthropic") {
      this.anthropic = new AnthropicClient(apiKey, baseUrl, opts.anthropic);
    }
  }

  /**
   * Streaming chat completion. Emits text deltas via onTextDelta; assembles
   * tool-call deltas internally. Retries transient upstream failures (5xx,
   * the generic gab.ai failure banner, empty/streamed-error generations) with
   * backoff — but only when nothing was streamed yet, so a partial response is
   * never repeated.
   */
  async complete(
    model: string,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    onTextDelta: (text: string) => void,
    signal?: AbortSignal
  ): Promise<CompletionResult> {
    if (this.anthropic) {
      console.log(`[chat] streaming payload (${model}, ${messages.length} msgs, ${tools?.length ?? 0} tools):`);
      logChatMetadata("chat.request", messages, { model });
      // The SDK retries a request that failed before any output; a failure
      // after that surfaces as it does on every other provider.
      return this.anthropic.complete(model, messages, tools, onTextDelta, signal);
    }
    const state: StreamState = { received: false };
    // What each failed try was billed (an empty generation still is), one call each: returned beside the result,
    // or carried by the error.
    const failed: Usage[] = [];
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await this.streamOnce(model, messages, tools, onTextDelta, signal, state);
        return failed.length ? { ...result, failed } : result;
      } catch (e: unknown) {
        const billed = usageOf(e);
        if (billed) failed.push(billed);
        const msg = String(e);
        const retryable = !state.received && isTransientFailure(msg);
        if (!retryable || attempt >= this.maxRetries || signal?.aborted) {
          if (failed.length && e && typeof e === "object") (e as { usages?: Usage[] }).usages = failed;
          throw e;
        }
        await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
      }
    }
  }

  private async streamOnce(
    model: string,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    onTextDelta: (text: string) => void,
    signal?: AbortSignal,
    state?: StreamState
  ): Promise<CompletionResult> {
    // Idle/keepalive timeout, not a total wall-clock timeout: resets on every
    // received chunk so long but actively-streaming responses are never
    // interrupted. Only a genuinely silent connection gets aborted.
    const IDLE_TIMEOUT_MS = 60_000;
    const idle = new AbortController();
    let idleTimer: NodeJS.Timeout | undefined;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(new Error("request aborted: stream idle timeout")), IDLE_TIMEOUT_MS);
      idleTimer.unref?.();
    };

    const combined = signal ? AbortSignal.any([idle.signal, signal]) : idle.signal;

    // Anthropic rejects empty text/tool-result content and empty tool arguments;
    // other providers tolerate them, so sanitize on the wire only.
    messages = messages.map((m: any) => {
      if (m.role === "tool" && (m.content === "" || m.content == null)) return { ...m, content: "(no output)" };
      if (m.role === "assistant" && m.tool_calls?.length) {
        return {
          ...m,
          content: m.content === "" ? null : m.content,
          tool_calls: m.tool_calls.map((t: any) =>
            t.function?.arguments?.trim() ? t : { ...t, function: { ...t.function, arguments: "{}" } }
          ),
        };
      }
      if (m.role === "assistant" && m.content === "") return { ...m, content: "(empty)" };
      return m;
    });
    // Anthropic validates tool schemas strictly: names must match
    // ^[A-Za-z0-9_-]{1,64}$ and parameters must be an object schema. Third-party
    // (MCP) tools sometimes violate this, which fails the whole request.
    const seen = new Set<string>();
    tools = (tools ?? [])
      .map((t: any) => {
        const name = String(t.function?.name ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
        const p: any = { ...(t.function?.parameters ?? {}) };
        delete p.$schema;
        if (p.type !== "object") p.type = "object";
        if (!p.properties || typeof p.properties !== "object") p.properties = {};
        return { ...t, function: { ...t.function, name, description: t.function?.description || name, parameters: p } };
      })
      .filter((t: any) => t.function.name && !seen.has(t.function.name) && !!seen.add(t.function.name));
    const payload = {
      model,
      messages,
      ...(tools.length ? { tools } : {}),
      stream: true,
      stream_options: { include_usage: true },
      // Generous output budget: long tool-call arguments (e.g. a corrected file
      // written in one call) can exceed 8k tokens, and a truncated generation
      // used to surface as a silent mid-task stop.
      max_tokens: 16000,
    };
    console.log(`[chat] streaming payload (${model}, ${messages.length} msgs, ${tools?.length ?? 0} tools):`);
    logChatMetadata("chat.request", messages, { model });
    const send = (p: Record<string, unknown>) =>
      fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(p),
        signal: combined,
      });
    let res = await send(payload);
    // Some upstream models (notably Anthropic via Gab) reject optional fields
    // the others accept. On a 400, retry with progressively plainer requests.
    if (res.status === 400) {
      const { stream_options: _so, ...noUsage } = payload as Record<string, unknown>;
      const attempts: Record<string, unknown>[] = [
        noUsage,
        { ...noUsage, max_tokens: 8192 },
        { ...noUsage, max_tokens: 4096 },
      ];
      for (const p of attempts) {
        const r = await send(p);
        if (r.status !== 400) {
          res = r;
          break;
        }
      }
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    }

    let content = "";
    const toolCallParts: Record<number, { id: string; name: string; args: string }> = {};
    let usage: Usage = {};
    let finishReason: string | undefined;

    const decoder = new TextDecoder();
    let buf = "";
    resetIdle(); // start counting before the first chunk arrives

    // Process one SSE `data:` line. Throws on a provider error event so a
    // streamed failure surfaces instead of being swallowed.
    const handleLine = (line: string) => {
      if (!line.startsWith("data: ")) return;
      const data = line.slice(6).trim();
      if (data === "[DONE]") return;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        return; // tolerate malformed keepalive chunks
      }
      if (json.usage) usage = json.usage;
      // The provider can stream an error event on an HTTP 200 connection
      // (e.g. the model failed to start generating). Surface it instead of
      // silently treating the stream as an empty answer.
      if (json.error) {
        const m = typeof json.error?.message === "string" ? json.error.message : "model error";
        throw new Error(m);
      }
      const choice = json.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const delta = choice?.delta;
      if (!delta) return;
      if (delta.content) {
        if (state) state.received = true;
        content += delta.content;
        onTextDelta(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0;
        toolCallParts[i] ??= { id: "", name: "", args: "" };
        if (tc.id) toolCallParts[i].id = tc.id;
        if (tc.function?.name) toolCallParts[i].name += tc.function.name;
        if (tc.function?.arguments) toolCallParts[i].args += tc.function.arguments;
        if (state) state.received = true;
      }
    };

    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      resetIdle(); // got data → refresh the idle timer
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const line of lines) handleLine(line);
    }
    if (idleTimer) clearTimeout(idleTimer);
    // Flush the final partial line. A provider may close the stream right
    // after the last delta without a trailing newline; skipping this would
    // silently drop the final content or tool-call fragment (a mid-task stop
    // where the agent "finishes" with just the text it said before the call).
    if (buf.trim()) handleLine(buf);

    const tool_calls: ToolCall[] = Object.keys(toolCallParts)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => {
        const p = toolCallParts[Number(k)];
        // Anthropic-backed models reject tool calls whose arguments are not valid JSON
        // (a no-arg call streams ""), so normalize to an object.
        let args = p.args.trim();
        if (!args) args = "{}";
        return { id: p.id, type: "function" as const, function: { name: p.name, arguments: args } };
      });

    // A 200 stream that ends with no content and no tool call is a failed
    // generation, not a real answer — let the retry loop have another go.
    // Either failure below was billed: the error carries the usage so it is still counted.
    const billed = (text: string) => Object.assign(new Error(text), Object.keys(usage).length ? { usage } : {});
    if (!state?.received) {
      throw billed("model returned an empty response: the stream ended without content or a tool call");
    }

    // The model hit max_tokens mid-generation. A truncated response is not a
    // completed turn: surface it instead of silently stopping with a partial
    // answer. (Truncated tool-call arguments fail JSON parsing downstream and
    // the model recovers on its own, so only the content-only case throws.)
    if (finishReason === "length" && tool_calls.length === 0) {
      throw billed("response truncated: the model hit the token limit mid-generation");
    }

    const message: ChatMessage = {
      role: "assistant",
      content: content || null,
      ...(tool_calls.length ? { tool_calls } : {}),
    };
    return { message, usage };
  }

  /** Non-streaming completion without tools — used for summarization. Usage data IS present on non-streaming responses. */
  async completeOnce(model: string, messages: ChatMessage[], maxTokens = 1000, signal?: AbortSignal): Promise<{ text: string; usage: Usage }> {
    if (this.anthropic) {
      logChatMetadata("chat.summarize", messages, { model });
      return this.anthropic.completeOnce(model, messages, maxTokens, signal);
    }
    const payload = { model, messages, max_tokens: maxTokens };
    logChatMetadata("chat.summarize", messages, { model });
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: Usage };
    return { text: json.choices?.[0]?.message?.content ?? "", usage: json.usage ?? {} };
  }

  /**
   * Account balance, when the provider exposes one. The caller supplies the
   * endpoint — a path under the base URL and the numeric field in its JSON
   * response — because that shape is provider data (see the registry's
   * `ApiProvider.balance`). Throws on an HTTP failure (the caller decides
   * whether that is fatal); returns null when the response carries no numeric
   * field — callers hide the balance display then.
   */
  async balance(endpoint: BalanceEndpoint): Promise<number | null> {
    const res = await fetch(`${this.baseUrl}${endpoint.path}`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} from ${endpoint.path}${text ? `: ${text.slice(0, 300)}` : ""}`);
    }
    const c = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const v = c?.[endpoint.field];
    return typeof v === "number" ? v : null;
  }
}
