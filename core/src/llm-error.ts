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
    readonly detail: string = ""
  ) {
    super(message);
    this.name = "LlmError";
  }
}
