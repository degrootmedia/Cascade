/**
 * Forma, set up by Cascade (3D Suite's "Set up Forma" button).
 *
 * Forma is GPL and is not part of Cascade: it is never in the installer and
 * never imported. This has the user's own computer fetch it from npm into
 * Cascade's folder, and names it in the MCP list as a program Cascade starts,
 * a process of its own as before (docs/forma-evaluation.md, "Licensing").
 *
 * The version is the one the Forma skill and the suite's scripts were written
 * and tested against; npm never serves other bytes under a published version.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const FORMA_PACKAGE = "forma-3d";
export const FORMA_VERSION = "0.4.5";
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
    fs.writeFileSync(path.join(dir, DONE_FILE), JSON.stringify({ version: FORMA_VERSION }), "utf8");
  }
  return { command: node.node, args: [formaEntry(dir)] };
}
