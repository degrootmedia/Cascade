/**
 * cli-run — the shared subprocess seam for CLI-transport media providers.
 *
 * Both CLI vendors (`higgsfield`, `openart`) spawn a local binary and parse
 * its `--json` stdout. The runner, result shape, and PATH probing live here
 * exactly once; each vendor module only defines its own command vocabulary
 * and reply shapes. Always `shell: false` (security source guard) — binaries
 * must be real executables (vendor-specific shim resolution lives with each
 * vendor's resolver).
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { dataUrlToBytes } from "../../shared/prompt-grammar.js";
import { linkInText } from "../../shared/accounts.js";

/** One finished CLI invocation. */
export interface CliRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run the CLI with args. `timeoutMs` bounds the invocation (each vendor's
 *  own `--timeout` bounds server waits; this bounds the process itself). */
export type CliRun = (args: string[], opts?: { timeoutMs?: number }) => Promise<CliRunResult>;

/** Capture a child process's output, killing it past `timeoutMs` (null code). */
function spawnCapture(bin: string, args: string[], timeoutMs: number): Promise<CliRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (code: number | null, extra = ""): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: `${stderr}${extra}`.slice(0, 2000) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, stdout: "", stderr: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch { /* already gone */ }
      finish(null, ` (timed out after ${timeoutMs}ms)`);
    }, timeoutMs);
    child.stdout?.on("data", (d) => {
      stdout += String(d);
      if (stdout.length > 64 * 1024 * 1024) stdout = stdout.slice(-64 * 1024 * 1024);
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
      if (stderr.length > 64 * 1024) stderr = stderr.slice(-64 * 1024);
    });
    child.on("error", (e) => finish(null, `: ${e.message}`));
    child.on("close", (code) => finish(code));
  });
}

/** A CLI's browser sign-in while it runs (see `startCliSignIn`). */
export interface CliSignIn {
  /** Resolves when the command ends. `cancelled`: `cancel()` ended it; `timedOut`: the time limit did. */
  done: Promise<{ code: number | null; output: string; cancelled: boolean; timedOut: boolean }>;
  cancel(): void;
}

/**
 * Run a CLI's sign-in command (`higgsfield auth login`, `openart login`). It opens the browser itself and waits for it
 * to come back, so it runs until the person finishes, `cancel()`, or `timeoutMs`. What it prints (stdout and stderr)
 * is searched for the first link, its sign-in page, which `onUrl` is told so it can be offered again when the browser
 * did not open. Cancel ends the process: it holds the loopback port the browser comes back to. Shell-free, as every run
 * here. The output kept for an error message is the last 8 KB.
 */
export function startCliSignIn(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; onUrl?: (url: string) => void } = {}
): CliSignIn {
  let output = "";
  let urlSeen = false;
  let cancelled = false;
  let timedOut = false;
  let child: ReturnType<typeof spawn> | null = null;
  const kill = (): void => {
    try {
      child?.kill("SIGKILL");
    } catch { /* already gone */ }
  };
  const done = new Promise<{ code: number | null; output: string; cancelled: boolean; timedOut: boolean }>((resolve) => {
    let finished = false;
    const finish = (code: number | null, extra = ""): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code, output: `${output}${extra}`.slice(-8192), cancelled, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
      finish(null);
    }, opts.timeoutMs ?? 10 * 60_000);
    try {
      child = spawn(bin, args, { windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      finish(null, e instanceof Error ? e.message : String(e));
      return;
    }
    const take = (d: unknown): void => {
      const text = String(d);
      output = `${output}${text}`.slice(-64 * 1024);
      if (urlSeen) return;
      // Whole lines only: a link split across two chunks must not be reported cut short.
      const url = linkInText(output.slice(0, output.lastIndexOf("\n") + 1));
      if (url) {
        urlSeen = true;
        opts.onUrl?.(url);
      }
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (e) => finish(null, `: ${e.message}`));
    child.on("close", (code) => finish(code));
  });
  return {
    done,
    cancel: () => {
      cancelled = true;
      kill();
    },
  };
}

/** The production runner: spawn the resolved binary directly. */
export function defaultCliRun(binary: string): CliRun {
  return (args, opts) => spawnCapture(binary, args, opts?.timeoutMs ?? 120_000);
}

/** One PATH lookup via the system locator (`where`/`which` are real
 *  binaries, spawned shell-free). */
async function probePath(name: string): Promise<string | null> {
  const locator = process.platform === "win32" ? "where" : "which";
  const res = await spawnCapture(locator, [name], 15_000);
  if (res.code !== 0) return null;
  return res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] ?? null;
}

/** Resolve the first `names` entry found on PATH to an existing file.
 *  Returns the raw path (vendor-specific shim → real-binary mapping is the
 *  caller's job); null when nothing resolves. */
export async function resolveCliOnPath(names: string[]): Promise<string | null> {
  for (const name of names) {
    try {
      const found = await probePath(name);
      if (!found) continue;
      try {
        if (fs.existsSync(found) && fs.statSync(found).isFile()) return found;
      } catch { /* keep looking */ }
    } catch { /* try the next name */ }
  }
  return null;
}

/** True when the path is directly spawnable shell-free (used by vendors
 *  whose binaries need no shim mapping). */
export function isExecutableFile(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function mimeToExt(mime: string): string {
  if (/png/i.test(mime)) return "png";
  if (/webp/i.test(mime)) return "webp";
  if (/gif/i.test(mime)) return "gif";
  // Audio first: `audio/mp4` is an .m4a file, not a video .mp4.
  if (/^audio\//i.test(mime)) {
    if (/wav/i.test(mime)) return "wav";
    if (/ogg/i.test(mime)) return "ogg";
    if (/flac/i.test(mime)) return "flac";
    if (/aac/i.test(mime)) return "aac";
    if (/mp4|m4a/i.test(mime)) return "m4a";
    return "mp3";
  }
  if (/mp4/i.test(mime)) return "mp4";
  if (/quicktime/i.test(mime)) return "mov";
  if (/webm/i.test(mime)) return "webm";
  return "jpg";
}

/** Write data-URL refs to a temp dir for a CLI's path-accepting media flags.
 *  Returns the file paths (null per undecodable ref) plus a cleanup. The
 *  CLI auto-uploads local paths on submit; callers decide per-ref whether a
 *  null entry is fatal. */
export function writeCliTempRefs(refs: { name: string; dataUrl: string }[]): {
  paths: (string | null)[];
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-cli-"));
  const paths: (string | null)[] = [];
  for (const [i, r] of refs.entries()) {
    try {
      const bytes = dataUrlToBytes(r.dataUrl);
      if (!bytes) {
        paths.push(null);
        continue;
      }
      const comma = r.dataUrl.indexOf(",");
      const mime = /^data:([^;,]+)/.exec(r.dataUrl.slice(0, Math.max(0, comma)))?.[1] ?? "image/jpeg";
      const safe = (r.name.split("/").pop() ?? "ref").replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim() || "ref";
      const file = path.join(dir, `${i}-${safe}.${mimeToExt(mime)}`);
      fs.writeFileSync(file, Buffer.from(bytes));
      paths.push(file);
    } catch {
      paths.push(null);
    }
  }
  return { paths, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
