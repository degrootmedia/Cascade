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
}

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
}): Promise<AnthropicStub>;
