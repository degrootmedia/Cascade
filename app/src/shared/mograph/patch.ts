/**
 * A small JSON Patch (RFC 6902: add, replace, remove) for the agent's edits to
 * a spec, so a fix pass can change one value instead of resending the whole
 * document. Paths are JSON Pointers ("/tracks/0/keyframes/1/t"; "-" appends).
 * Pure; never mutates its input. The patched document is validated afterwards
 * like any other spec.
 */
export interface PatchOp {
  op: "add" | "replace" | "remove";
  path: string;
  value?: unknown;
}

export type PatchResult = { ok: true; doc: unknown } | { ok: false; error: string };

const unescape = (s: string): string => s.replace(/~1/g, "/").replace(/~0/g, "~");
const BLOCKED = new Set(["__proto__", "prototype", "constructor"]);
const INDEX = /^(0|[1-9]\d*)$/;

export function applyPatch(doc: unknown, ops: unknown): PatchResult {
  if (!Array.isArray(ops) || ops.length === 0) return { ok: false, error: "ops must be a non-empty array of { op, path, value }." };
  if (ops.length > 400) return { ok: false, error: `Too many ops (${ops.length}); send the whole spec with mograph_set_spec instead.` };
  let root = structuredClone(doc) as unknown;
  for (let n = 0; n < ops.length; n++) {
    const raw = ops[n] as Partial<PatchOp> | null;
    const at = `ops[${n}]`;
    if (!raw || typeof raw !== "object" || typeof raw.path !== "string") return { ok: false, error: `${at} must be { op, path, value }.` };
    const { op, path, value } = raw;
    if (op !== "add" && op !== "replace" && op !== "remove") return { ok: false, error: `${at}.op must be add, replace or remove.` };
    if ((op === "add" || op === "replace") && value === undefined) return { ok: false, error: `${at} needs a value.` };
    if (path !== "" && !path.startsWith("/")) return { ok: false, error: `${at}.path must start with "/" (for example "/tracks/0/keyframes/1/t").` };
    if (path === "") {
      if (op === "remove") return { ok: false, error: `${at}: the whole document cannot be removed.` };
      root = structuredClone(value);
      continue;
    }
    const keys = path.slice(1).split("/").map(unescape);
    if (keys.some((k) => BLOCKED.has(k))) return { ok: false, error: `${at}.path is not allowed.` };
    let parent = root as Record<string, unknown> | unknown[];
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      const next = Array.isArray(parent) ? (INDEX.test(k) ? parent[Number(k)] : undefined) : (parent as Record<string, unknown>)?.[k];
      if (next === null || typeof next !== "object") return { ok: false, error: `${at}.path "${path}": nothing at "/${keys.slice(0, i + 1).join("/")}".` };
      parent = next as Record<string, unknown> | unknown[];
    }
    const last = keys[keys.length - 1];
    if (Array.isArray(parent)) {
      // Only a plain index: Number("") is 0 and Number("1e0") is 1, which would silently hit the wrong item.
      const index = last === "-" ? parent.length : INDEX.test(last) ? Number(last) : NaN;
      if (!Number.isInteger(index) || index < 0 || index > parent.length || (op !== "add" && index >= parent.length)) return { ok: false, error: `${at}.path "${path}": index ${last} is outside the array (length ${parent.length}).` };
      if (op === "add") parent.splice(index, 0, structuredClone(value));
      else if (op === "replace") parent[index] = structuredClone(value);
      else parent.splice(index, 1);
    } else {
      if (op !== "add" && !(last in parent)) return { ok: false, error: `${at}.path "${path}": there is no "${last}" to ${op}.` };
      if (op === "remove") delete parent[last];
      else parent[last] = structuredClone(value);
    }
  }
  return { ok: true, doc: root };
}
