import type { Usage } from "./types.js";

/**
 * A provider failure that has already been translated for the user.
 *
 * `message` is the complete, plain-language sentence to show ("Your Anthropic
 * API key was rejected…") — never an HTTP status dump. `kind` lets callers
 * branch without parsing text, and `detail` carries the sanitized diagnostics
 * (status, error type, request id) for the log only: it never holds a key, a
 * request header, or a response body.
 *
 * `friendlyApiError` returns `message` unchanged for these, so a provider
 * that classifies its own failures surfaces the same way as the ones that are
 * classified from raw HTTP text.
 */
export type LlmErrorKind =
  | "auth" // key rejected: mistyped, revoked, expired
  | "credits" // no credit balance / billing problem
  | "quota" // spend limit for the period reached
  | "rate-limit"
  | "network" // no connection, DNS failure, client timeout
  | "permission" // key authenticated but may not do this
  | "model" // model id not available to this key
  | "overloaded"
  | "server"
  | "request" // the provider rejected the request itself
  | "context" // conversation exceeds the model's context window
  | "refusal" // the model declined
  | "truncated" // output hit the token limit
  | "aborted";

export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    /** Sanitized diagnostics for the log. Never a secret, never a body dump. */
    readonly detail: string = "",
    /** What the provider billed for the response that failed (a reply cut off, refused or empty), when it said. */
    readonly usage?: Usage
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/** What a failed call was billed, when its error says (an LlmError, or a provider error the client marked). */
export function usageOf(e: unknown): Usage | undefined {
  const u = e && typeof e === "object" ? (e as { usage?: unknown }).usage : undefined;
  return u && typeof u === "object" ? (u as Usage) : undefined;
}

/** Each response a failed call was billed for: every try of a call that was retried, or the one its error carries. */
export function usagesOf(e: unknown): Usage[] {
  const list = e && typeof e === "object" ? (e as { usages?: unknown }).usages : undefined;
  if (Array.isArray(list)) return list as Usage[];
  const u = usageOf(e);
  return u ? [u] : [];
}

const counted = new WeakSet<object>();
/** What a failed call was billed, to count it: given once per error, so a catch that rethrows (compaction's, as the
 *  user presses Stop) and the one that catches it next cannot both count it. */
export function takeUsages(e: unknown): Usage[] {
  if (!e || typeof e !== "object" || counted.has(e)) return [];
  counted.add(e);
  return usagesOf(e);
}
