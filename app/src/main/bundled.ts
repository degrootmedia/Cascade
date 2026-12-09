/**
 * The programs that come with Cascade, so nobody installs them separately: voice input's whisper.cpp, the Higgsfield
 * and OpenArt CLIs, and Node with npm. `tools.lock.json` pins them, `scripts/fetch-tools.mjs` puts each in
 * `app/resources/<folder>`, and the installer carries those folders as `<install>/resources/<folder>`.
 *
 * Pure node (no electron import), so the finders that use it load in vitest.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Whether this is an installed copy of Cascade (not `electron .` from the repo, and not a test run). */
export function installedCopy(versions: { electron?: string } = process.versions, defaultApp: boolean = !!(process as { defaultApp?: boolean }).defaultApp): boolean {
  return !!versions.electron && !defaultApp;
}

/** The folders a bundled program may be in, most certain first: the installed copy's, then the repo's. */
function candidates(folder: string, installed: boolean): string[] {
  const dirs: string[] = [];
  if (typeof process.resourcesPath === "string" && process.resourcesPath) dirs.push(path.join(process.resourcesPath, folder));
  // An installed copy looks nowhere else: the folder it happens to be started in is not Cascade's, and a program
  // found there would be run as Cascade's own.
  if (installed) return dirs;
  // From the repo: `npm run dev` runs in `app/`, the checks at the repo's root.
  dirs.push(path.join(process.cwd(), "resources", folder), path.join(process.cwd(), "app", "resources", folder));
  // The built main is `<app>/out/main`. (`__dirname` is absent under the ESM test runner.)
  try {
    dirs.push(path.join(__dirname, "..", "..", "resources", folder));
  } catch {
    /* no __dirname */
  }
  return dirs;
}

/** The copy of `file` that came with Cascade in `folder` ("higgsfield", "hf.exe"), or null when there is none. */
export function bundledTool(folder: string, file: string, installed: boolean = installedCopy()): string | null {
  for (const dir of candidates(folder, installed)) {
    try {
      const full = path.join(dir, file);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** A program's file name on this platform. */
export const exeName = (name: string, platform: string = process.platform): string => (platform === "win32" ? `${name}.exe` : name);

/**
 * `searchPath` with the folder of Cascade's own Node added at the end, so what Cascade starts (MCP servers, skill
 * scripts, the agent's commands) finds `node`, `npm` and `npx` on a computer that has no Node. At the end: a Node the
 * person installed themselves stays the one their own projects run on.
 */
export function withBundledNode(searchPath: string | undefined, node: string | null = bundledTool("node", exeName("node"))): string {
  const dirs = (searchPath ?? "").split(path.delimiter).filter(Boolean);
  if (!node) return dirs.join(path.delimiter);
  const own = path.dirname(node);
  return [...dirs.filter((dir) => path.resolve(dir).toLowerCase() !== own.toLowerCase()), own].join(path.delimiter);
}
