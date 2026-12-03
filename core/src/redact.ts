// An `sk-` key is matched wherever it sits, including glued to other text
// ("key_sk-ant-…", "x-api-key:sk-…"). The two generic shapes keep their word
// boundaries: without them ordinary long identifiers would be masked too.
const SECRET_RE = /sk-[A-Za-z0-9_-]{16,}|\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|[A-Za-z0-9+/]{40,}={0,2})\b/g;

/** Mask key-like material so even debug logs are not credential dumps. */
export function redactSecrets(s: string): string {
  return s.replace(SECRET_RE, "[REDACTED]");
}
