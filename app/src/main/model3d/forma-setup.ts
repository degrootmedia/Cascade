/**
 * Forma, set up by Cascade (3D Suite's "Set up Forma" button).
 *
 * Forma is GPL and is not part of Cascade: it is never in the installer and
 * never imported. This has the user's own computer fetch it from npm into
 * Cascade's folder, and names it in the MCP list as a program Cascade starts,
 * a process of its own as before (docs/forma-evaluation.md, "Licensing").
 *
 * The version is the one the Forma skill and the suite's scripts were written
 * and tested against. It is named in `app/forma.lock.json`, with npm's
 * fingerprint of its download: a list of its own, not the installer's
 * `tools.lock.json`, because Forma is never in the installer. What npm gives is
 * held against that fingerprint. A Cascade that names another version fetches
 * it in the old one's place, where Cascade set Forma up (`followForma`).
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import lock from "../../../forma.lock.json";

export const FORMA_PACKAGE: string = lock.package;
export const FORMA_VERSION: string = lock.version;
/** npm's fingerprint of that version's download (`dist.integrity`). */
export const FORMA_INTEGRITY: string = lock.integrity;
/** Its name in the MCP list. */
export const FORMA_SERVER = "forma";

const INSTALL_TIMEOUT_MS = 3 * 60 * 1000;

/** A Node and the npm that came with it. */
export interface NodeWithNpm {
  node: string;
  npm: string;
}

export type RunProgram = (file: string, args: string[], cwd: string) => Promise<{ code: number | null; output: string }>;

/** Forma's MCP server, inside `dir` (the folder it is fetched into). */
export function formaEntry(dir: string): string {
  return path.join(dir, "node_modules", FORMA_PACKAGE, "bin", "forma-mcp.mjs");
}

/** Written into `dir` once npm has finished: a fetch that was cut short leaves none, and is done again. */
const DONE_FILE = "cascade-forma.json";

/** Whether the pinned Forma's own files are in `dir` (it may still lack the packages it needs). */
function formaFetched(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "node_modules", FORMA_PACKAGE, "package.json"), "utf8")) as { version?: string };
    return pkg.version === FORMA_VERSION && fs.statSync(formaEntry(dir)).isFile();
  } catch {
    return false;
  }
}

/** Whether the pinned Forma is in `dir`, whole. */
export function formaInstalled(dir: string): boolean {
  try {
    const done = JSON.parse(fs.readFileSync(path.join(dir, DONE_FILE), "utf8")) as { version?: string };
    return done.version === FORMA_VERSION && formaFetched(dir);
  } catch {
    return false;
  }
}

/**
 * Whether Cascade should fetch Forma again by itself: Cascade set it up here (`entry`, Forma's in the MCP list, is
 * the one that starts it from `dir`), and what is in `dir` is not the version this Cascade names, or not whole. An
 * entry that starts another Forma is the user's own and is left alone, as is a computer where Forma was never set up.
 */
export function formaBehind(dir: string, entry: { args?: string[] } | null): boolean {
  return entry?.args?.[0] === formaEntry(dir) && !formaInstalled(dir);
}

/**
 * After a start of Cascade: where Forma is behind (`formaBehind`), fetch the one this Cascade names (`fetch`), and
 * then start it in the old one's place in Chat (`restart`), once Chat's servers are up (`started`), so that the two
 * do not start it at the same moment. Nobody has to set Forma up again after an update of Cascade.
 *
 * Gives a promise that is done when the fetch is over, whichever way it went, or null when there is nothing to
 * fetch. 3D Suite starts its own Forma after it (a Forma started on files that are being replaced would not be one
 * version), and waits for nothing else: not for Chat's servers. When the fetch fails (offline), the Forma that is
 * there keeps working, and the next start tries again. Never rejects.
 */
export function followForma(deps: {
  dir: string;
  /** Forma's entry in the MCP list, as it is now. */
  entry: { args?: string[] } | null;
  fetch(dir: string): Promise<unknown>;
  started: Promise<unknown>;
  restart(): Promise<void>;
  log(line: string): void;
}): Promise<void> | null {
  if (!formaBehind(deps.dir, deps.entry)) return null;
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const fetched = (async () => {
    try {
      await deps.fetch(deps.dir);
      return true;
    } catch (e) {
      deps.log(`forma: ${FORMA_VERSION}, the version this Cascade names, could not be fetched: ${why(e)}`);
      return false;
    }
  })();
  void Promise.all([fetched, deps.started.catch(() => undefined)]).then(async ([there]) => {
    if (!there) return;
    try {
      await deps.restart();
      deps.log(`forma: now ${FORMA_VERSION}, the version this Cascade names`);
    } catch (e) {
      deps.log(`forma: ${FORMA_VERSION} was fetched, but could not be started in its place: ${why(e)}`);
    }
  });
  return fetched.then(() => undefined);
}

/** The fingerprint of Forma's download in `dir`, from npm's own record of what it put there (npm checks each download against it). */
function fetchedIntegrity(dir: string): string | null {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dir, "node_modules", ".package-lock.json"), "utf8")) as { packages?: Record<string, { integrity?: string }> };
    return record.packages?.[`node_modules/${FORMA_PACKAGE}`]?.integrity ?? null;
  } catch {
    return null;
  }
}

/** The Node in `dir` when npm is beside it (how Node for Windows is laid out, Cascade's own included). */
function nodeIn(dir: string): NodeWithNpm | null {
  const node = path.join(dir, process.platform === "win32" ? "node.exe" : "node");
  const npm = path.join(dir, "node_modules", "npm", "bin", "npm-cli.js");
  try {
    return fs.statSync(node).isFile() && fs.statSync(npm).isFile() ? { node, npm } : null;
  } catch {
    return null;
  }
}

/**
 * The Node that fetches Forma and then runs it: Cascade's own (`own`, a known
 * version), else the first on the search path that has npm (a dev run without
 * the fetched tools).
 */
export function nodeWithNpm(own: string | null, searchPath: string | undefined): NodeWithNpm | null {
  const dirs = [...(own ? [path.dirname(own)] : []), ...(searchPath ?? "").split(path.delimiter).filter(Boolean)];
  for (const dir of dirs) {
    const found = nodeIn(dir);
    if (found) return found;
  }
  return null;
}

/** Run a program to its end, without a shell and without a window. */
export const runProgram: RunProgram = (file, args, cwd) =>
  new Promise((resolve) => {
    let output = "";
    // The end of what it said is where npm gives its reason.
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-64_000);
    };
    const child = spawn(file, args, { cwd, shell: false, windowsHide: true, timeout: INSTALL_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    // Could not be started at all (a code of null: it never ran to an end).
    child.on("error", (error) => resolve({ code: null, output: `${output}\n${error.message}`.trim() }));
    // A null code here is the timeout's kill.
    child.on("close", (code) => resolve({ code, output: (code === null ? `${output}\nIt took too long and was stopped.` : output).trim() }));
  });

/**
 * Make sure Forma is in `dir`, and give the MCP entry that starts it. Fetches
 * only when the pinned version is not there yet. Throws in words the page can show.
 */
export async function setUpForma(deps: { dir: string; node: NodeWithNpm | null; run?: RunProgram }): Promise<{ command: string; args: string[] }> {
  const { dir, node } = deps;
  if (!node) throw new Error("Cascade's own Node is missing from this install, so Forma cannot be set up. Install Cascade again.");
  if (!formaInstalled(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    // No install scripts are run: Forma has none to need, and nothing fetched gets to run code by being fetched.
    const args = [node.npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--prefix", dir, `${FORMA_PACKAGE}@${FORMA_VERSION}`];
    const { code, output } = await (deps.run ?? runProgram)(node.node, args, dir);
    if (code !== 0 || !formaFetched(dir)) {
      const why = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(" ") || "npm gave no reason";
      throw new Error(`Forma could not be fetched from npm (is this computer online?). ${why}`.slice(0, 600));
    }
    if (fetchedIntegrity(dir) !== FORMA_INTEGRITY) {
      // Not the download this Cascade was tested with: it is not left where it could be started.
      fs.rmSync(path.join(dir, "node_modules", FORMA_PACKAGE), { recursive: true, force: true });
      throw new Error(`What npm gave as Forma ${FORMA_VERSION} is not the download this Cascade was tested with, so it was not set up.`);
    }
    fs.writeFileSync(path.join(dir, DONE_FILE), JSON.stringify({ version: FORMA_VERSION }), "utf8");
  }
  return { command: node.node, args: [formaEntry(dir)] };
}
