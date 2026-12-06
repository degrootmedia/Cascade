/**
 * Where a 3D tool may write. Forma's MCP server (and any like it) writes each `out`, `path` and `paths` argument
 * exactly where it is told, and a relative path lands in the server's own working folder, which is the folder
 * Cascade happened to start in. The 3D Assistant therefore rewrites every such path to an absolute one inside its
 * working folder before the call, and refuses a path that leads out of it, so the user approves (and the tool
 * writes) only files the gallery shows.
 */
import * as path from "node:path";

/** The arguments of a 3D tool that name files it writes. */
export const PATH_KEYS = ["out", "path", "paths"] as const;

export type Confined = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

/** Whether `abs` is `dir` itself or inside it (case-insensitive on Windows, as the file system is). */
function inside(dir: string, abs: string): boolean {
  const rel = path.relative(dir, abs);
  return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** One path: absolute inside `work`, or the sentence that tells the model why not. */
export function confinePath(work: string, raw: string): { ok: true; abs: string } | { ok: false; error: string } {
  const p = raw.trim();
  if (!p) return { ok: false, error: "a file path is empty" };
  const abs = path.resolve(work, p);
  if (!inside(path.resolve(work), abs)) return { ok: false, error: `"${raw}" is outside the 3D working folder (${work}). Save files there: a bare file name such as "valve.glb" is enough` };
  return { ok: true, abs };
}

/**
 * The arguments with every file path made absolute inside `work`, or the reason the call may not run. Values that
 * are not strings (or lists of strings) are left for the tool to reject in its own words.
 */
export function confineArgs(work: string, args: Record<string, unknown>): Confined {
  const next: Record<string, unknown> = { ...args };
  for (const key of PATH_KEYS) {
    const v = args[key];
    if (typeof v === "string") {
      const r = confinePath(work, v);
      if (!r.ok) return { ok: false, error: r.error };
      next[key] = r.abs;
    } else if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const item of v) {
        if (typeof item !== "string") {
          out.push(item);
          continue;
        }
        const r = confinePath(work, item);
        if (!r.ok) return { ok: false, error: r.error };
        out.push(r.abs);
      }
      next[key] = out;
    }
  }
  return { ok: true, args: next };
}
