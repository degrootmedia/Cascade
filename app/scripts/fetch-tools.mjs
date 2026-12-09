/**
 * The programs that ship inside Cascade's installer, so nobody installs them separately: voice input's whisper.cpp
 * (with the Visual C++ runtime it needs), the Higgsfield and OpenArt CLIs, and Node with npm (Forma, `npx` MCP
 * servers, skill scripts).
 *
 * `tools.lock.json` says which version of each, where it is downloaded from, and the SHA-256 the download must have.
 * This puts them in `app/resources/<tool>/` (not in Git). electron-builder copies those folders into the installer
 * (`extraResources`), and `src/main/bundled.ts` finds them there and here.
 *
 *   node scripts/fetch-tools.mjs               fetch what is missing or out of date
 *   node scripts/fetch-tools.mjs higgsfield    only the ones named
 *   node scripts/fetch-tools.mjs --check DIR   are they all in DIR (an unpacked installer's `resources`)? Fetches nothing.
 *
 * A new version is put in by Publisher ("Programs that come with Cascade", Update and Test): it writes the lock file
 * with the maker's own SHA-256, fetches, tries the program (`npm run check:tools`) and runs the tests before it
 * commits. By hand: change `version` and `url` in the lock file and empty its `sha256`. The next run prints the
 * download's hash; put it in the lock file after comparing it with the vendor's checksum file.
 *
 * Windows only, as the installer is. It uses Windows' own tar.exe, which reads .zip as well as .tar.gz (the tar of
 * Git Bash does not).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCK = path.join(appDir, "tools.lock.json");
const STAMP = ".tool.json"; // beside each tool: the lock entry it was fetched from

/** The Visual C++ runtime whisper's files import. Windows does not come with it, so it goes beside them. */
const RUNTIME = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"];
/** What comes with a program and has to stay with it. */
const NOTICE = /^(licen[sc]e|copying|notice|third[-_ ]?party)/i;

/**
 * Each tool: the files that must be there afterwards (`needs`), and how the unpacked download (`from`) is laid out in
 * its folder (`to`). The folder's name is the tool's name, here and in the installer.
 */
export const TOOLS = {
  whisper: {
    needs: ["whisper-cli.exe", "whisper.dll", ...RUNTIME],
    lay(from, to) {
      const exe = find(from, "whisper-cli.exe");
      for (const name of fs.readdirSync(path.dirname(exe))) {
        if (name === "whisper-cli.exe" || /\.dll$/i.test(name)) fs.copyFileSync(path.join(path.dirname(exe), name), path.join(to, name));
      }
      copyRuntime(to);
    },
  },
  higgsfield: { needs: ["hf.exe"], lay: (from, to) => copyProgram(find(from, "hf.exe"), to) },
  openart: { needs: ["openart.exe"], lay: (from, to) => copyProgram(find(from, "openart.exe"), to) },
  node: {
    needs: ["node.exe", "npm.cmd", "npx.cmd", "node_modules/npm/bin/npm-cli.js", "node_modules/npm/bin/npx-cli.js", "LICENSE"],
    lay(from, to) {
      const root = path.dirname(find(from, "node.exe"));
      // Node, npm and npx, and their licence. Not corepack, the changelog or the installer's helper scripts.
      for (const name of ["node.exe", "npm", "npm.cmd", "npx", "npx.cmd", "LICENSE"]) fs.copyFileSync(path.join(root, name), path.join(to, name));
      fs.cpSync(path.join(root, "node_modules", "npm"), path.join(to, "node_modules", "npm"), { recursive: true });
    },
  },
};

function find(dir, name) {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase() === name) return path.join(entry.parentPath, entry.name);
  }
  throw new Error(`${name} is not in the download.`);
}

/** One program file, and the notices that came beside it. */
function copyProgram(exe, to) {
  for (const name of fs.readdirSync(path.dirname(exe))) {
    if (name === path.basename(exe) || NOTICE.test(name)) fs.copyFileSync(path.join(path.dirname(exe), name), path.join(to, name));
  }
}

function copyRuntime(to) {
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  for (const name of RUNTIME) {
    const file = path.join(system, name);
    if (!fs.existsSync(file) || !is64Bit(file)) {
      throw new Error(`${name} is not on this computer, so voice input would not start on a computer without it. Install "Microsoft Visual C++ Redistributable (x64)" here once (https://aka.ms/vs/17/release/vc_redist.x64.exe) and run this again.`);
    }
    fs.copyFileSync(file, path.join(to, name));
  }
}

/** A Windows program file made for 64-bit Intel/AMD. */
function is64Bit(file) {
  const head = Buffer.alloc(4096);
  const handle = fs.openSync(file, "r");
  try {
    fs.readSync(handle, head, 0, head.length, 0);
  } finally {
    fs.closeSync(handle);
  }
  const at = head.readUInt32LE(0x3c);
  return head.toString("latin1", 0, 2) === "MZ" && at + 6 <= head.length && head.readUInt16LE(at + 4) === 0x8664;
}

function readLock() {
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  for (const name of Object.keys(TOOLS)) if (!lock[name]) throw new Error(`tools.lock.json has no "${name}".`);
  for (const name of Object.keys(lock)) if (!TOOLS[name]) throw new Error(`tools.lock.json names "${name}", which this script does not know how to lay out.`);
  return lock;
}

const stampOf = ({ version, sha256 }) => JSON.stringify({ version, sha256 });

/** What of a tool is not as the lock file says, in `dir`. Empty when it is all there. */
function missingIn(dir, name, entry) {
  const missing = TOOLS[name].needs.filter((file) => !fs.existsSync(path.join(dir, file)));
  let stamp = null;
  try {
    stamp = fs.readFileSync(path.join(dir, STAMP), "utf8");
  } catch {
    /* never fetched */
  }
  if (stamp !== stampOf(entry)) missing.push(`version ${entry.version}`);
  return missing;
}

async function download(url, file) {
  const answer = await fetch(url, { headers: { "User-Agent": "cascade-fetch-tools" } });
  if (!answer.ok || !answer.body) throw new Error(`${url} answered ${answer.status}.`);
  const sum = createHash("sha256");
  const out = fs.createWriteStream(file);
  for await (const part of answer.body) {
    sum.update(part);
    if (!out.write(part)) await new Promise((resolve) => out.once("drain", resolve));
  }
  await new Promise((resolve, reject) => out.end((fault) => (fault ? reject(fault) : resolve())));
  return sum.digest("hex");
}

function unpack(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  const run = spawnSync(tar, ["-xf", archive, "-C", dir], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  if (run.error) throw new Error(`Windows' tar.exe could not be started (${run.error.message}).`);
  if (run.status !== 0) throw new Error(`${path.basename(archive)} could not be unpacked: ${String(run.stderr).trim()}`);
}

/** Rename a folder that was just filled. Windows' virus scanner may still hold its new files for a moment. */
async function renamed(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (fault) {
      if (attempt === 20 || !["EPERM", "EBUSY", "EACCES"].includes(fault.code)) throw fault;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

/** The folders a tool's folder (`to`) was moved aside as, oldest first. */
const setAside = (to) =>
  fs
    .readdirSync(path.dirname(to))
    .filter((name) => name.startsWith(`${path.basename(to)}.old-`))
    .sort()
    .map((name) => path.join(path.dirname(to), name));

/** Whether a program in `dir` is running: Windows does not let the file of a running program be opened to write to. */
function inUse(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(exe|dll)$/i.test(entry.name)) continue;
    try {
      fs.closeSync(fs.openSync(path.join(dir, entry.name), "r+"));
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Put the folder that was just filled (`fresh`) in the place of a tool's folder (`to`). The old one is moved aside
 * first and removed after. Windows lets a folder be moved while a program in it runs (Cascade is open, and so is its
 * Node), but not removed: removing it where it was stopped halfway, and left a tool with half its files. What is set
 * aside (`<tool>.old-...`, in no installer and not in Git) is removed whole or not at all: while a program in it
 * runs, which may still read the files beside it, it stays as it is until a later run.
 */
export async function swapped(fresh, to) {
  const clear = () => {
    for (const aside of setAside(to)) {
      try {
        if (!inUse(aside)) fs.rmSync(aside, { recursive: true, force: true });
      } catch {
        /* something else holds a file of it: a later run */
      }
    }
  };
  clear();
  const old = `${to}.old-${Date.now()}`;
  const had = fs.existsSync(to);
  if (had) await renamed(to, old);
  try {
    await renamed(fresh, to);
  } catch (fault) {
    if (had) fs.renameSync(old, to); // as it was
    throw fault;
  }
  clear();
}

/**
 * A swap that was cut off between its two moves (the computer went off) left the tool's folder aside and nothing in
 * its place. Put it back, so that what was there is there again, whatever comes of the fetch.
 */
export function restored(to) {
  if (fs.existsSync(to) || !fs.existsSync(path.dirname(to))) return;
  const last = setAside(to).at(-1);
  if (last) fs.renameSync(last, to);
}

async function fetchTool(name, entry) {
  const to = path.join(appDir, "resources", name);
  restored(to);
  if (!missingIn(to, name, entry).length) return console.log(`${name} ${entry.version}: already here`);
  console.log(`${name} ${entry.version}: downloading`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `cascade-${name}-`));
  try {
    const archive = path.join(work, path.basename(new URL(entry.url).pathname));
    const sum = await download(entry.url, archive);
    if (!entry.sha256) throw new Error(`tools.lock.json has no sha256 for ${name}. This download's is ${sum}: compare it with the vendor's checksum file, then put it in the lock file.`);
    if (sum !== entry.sha256) throw new Error(`The download of ${name} is not the file the lock file names (its SHA-256 is ${sum}, not ${entry.sha256}). Nothing was changed.`);
    unpack(archive, path.join(work, "x"));
    // Laid out beside the folder first, so a failure halfway leaves what was there.
    const fresh = `${to}.new`;
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.mkdirSync(fresh, { recursive: true });
    TOOLS[name].lay(path.join(work, "x"), fresh);
    fs.writeFileSync(path.join(fresh, STAMP), stampOf(entry));
    const still = missingIn(fresh, name, entry);
    if (still.length) throw new Error(`${name} ${entry.version} does not have ${still.join(", ")}. Has the download's layout changed?`);
    if (fs.existsSync(path.join(to, ".gitkeep"))) fs.copyFileSync(path.join(to, ".gitkeep"), path.join(fresh, ".gitkeep"));
    await swapped(fresh, to);
    console.log(`${name} ${entry.version}: in ${path.relative(appDir, to)}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(`${to}.new`, { recursive: true, force: true });
  }
}

async function main(args) {
  const lock = readLock();
  if (args[0] === "--check") {
    if (!args[1]) throw new Error("--check needs the folder to look in.");
    const wrong = Object.entries(lock).flatMap(([name, entry]) => missingIn(path.join(args[1], name), name, entry).map((what) => `${name}: ${what}`));
    if (wrong.length) throw new Error(`Not in ${args[1]}:\n  ${wrong.join("\n  ")}`);
    return console.log(`All ${Object.keys(lock).length} tools are in ${args[1]}.`);
  }
  if (process.platform !== "win32") throw new Error("The programs that ship with Cascade are fetched on Windows only.");
  for (const name of args) if (!lock[name]) throw new Error(`There is no tool called "${name}" (there are: ${Object.keys(lock).join(", ")}).`);
  for (const name of args.length ? args : Object.keys(lock)) await fetchTool(name, lock[name]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((fault) => {
    console.error(fault instanceof Error ? fault.message : fault);
    process.exit(1);
  });
}
