/** Types for anthropic-stub.mjs (see that file for the behaviour). */
export type StubBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "tool_use"; id: string; name: string; input?: Record<string, unknown> };

export interface StubMessageReply {
  blocks: StubBlock[];
  stopReason?: string;
  stopDetails?: Record<string, unknown>;
  usage?: Record<string, number>;
  model?: string;
  delayMs?: number;
  /** An error event after the blocks, or "drop" to cut the connection. */
  failWith?: { type: string; message: string } | "drop";
}

export interface StubErrorReply {
  status: number;
  error: { type: string; message: string; details?: Record<string, unknown> };
  /** Let the SDK retry this response (default: it is told not to). */
  retry?: boolean;
}

export interface StubRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  /** With the emulated cache on: what this request read from it and wrote to it. */
  cacheUsage?: CacheUsage;
}

export interface CacheUsage {
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cache_creation: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number };
}

export interface CacheUnit {
  where: "tools" | "system" | "messages";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  block: any;
  /** The block without its breakpoint, as JSON (with its turn and role for message blocks). */
  key: string;
  /** A digest of every block up to and including this one. */
  prefix: string;
  /** Tokens up to and including this block (4 characters a token). */
  tokens: number;
  ttl: "5m" | "1h" | null;
}

export const CACHE_MIN_TOKENS: number;
export const CACHE_LOOKBACK: number;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function cacheUnits(body: any): CacheUnit[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function cacheRuleError(body: any): string | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function cacheUsage(cache: Set<string>, body: any): CacheUsage;

export type StubReply = StubMessageReply | StubErrorReply;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StubResponder = (body: any, request: StubRequest) => StubReply | null;

export interface AnthropicStub {
  url: string;
  requests: StubRequest[];
  readonly messageRequests: StubRequest[];
  enqueue(...replies: Array<StubReply | StubResponder>): void;
  set respond(fn: StubResponder | null);
  set models(list: Array<Record<string, unknown>>);
  /** Turn the emulated prompt cache on (empty) or off. */
  set cache(on: boolean);
  close(): Promise<void>;
}

export const STUB_MODELS: Array<Record<string, unknown>>;
export function model(id: string, displayName: string, line: string | null, createdAt: string, extra?: Record<string, unknown>): Record<string, unknown>;
export function streamEvents(reply: StubMessageReply, requestModel?: string): string[];
export function startAnthropicStub(options?: {
  respond?: StubResponder;
  models?: Array<Record<string, unknown>>;
  pageSize?: number;
  validKey?: string;
  port?: number;
  cache?: boolean;
}): Promise<AnthropicStub>;
