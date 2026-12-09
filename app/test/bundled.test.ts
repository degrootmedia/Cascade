import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { bundledTool, exeName, installedCopy, withBundledNode } from "../src/main/bundled.js";
import { resolveHiggsfieldCliBinary } from "../src/main/providers/higgsfield-cli.js";
import { resolveOpenArtCliBinary } from "../src/main/providers/openart-cli.js";
import { resolveWhisperBinary } from "../src/main/voice.js";

const made: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-bundled-"));
  made.push(dir);
  return dir;
}
/** A stand-in program file (the MZ header a real Windows binary starts with). */
function program(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
  return file;
}

const resourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
/** Run as the installed copy does: `process.resourcesPath` is its `resources` folder. */
function installedAt(dir: string): void {
  Object.defineProperty(process, "resourcesPath", { value: dir, configurable: true, writable: true });
}

afterEach(() => {
  if (resourcesPath) Object.defineProperty(process, "resourcesPath", resourcesPath);
  else delete (process as { resourcesPath?: string }).resourcesPath;
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("bundledTool", () => {
  it("finds a program in the installed copy's resources", () => {
    const resources = tmpDir();
    const hf = program(path.join(resources, "higgsfield"), "hf.exe");
    installedAt(resources);
    expect(bundledTool("higgsfield", "hf.exe")).toBe(hf);
  });

  it("is null when the program did not come with this copy, and never a folder of that name", () => {
    const resources = tmpDir();
    fs.mkdirSync(path.join(resources, "cascade-test-tool", "it.exe"), { recursive: true });
    installedAt(resources);
    expect(bundledTool("cascade-test-tool", "it.exe")).toBeNull();
    expect(bundledTool("cascade-test-tool", "other.exe")).toBeNull();
  });

  it("an installed copy looks only in its own resources, never in the folder it was started in", () => {
    const resources = tmpDir();
    installedAt(resources);
    // A program of that name in the working folder (here: the repo's own fetched copy, or one put there).
    const cwdCopy = program(path.join(process.cwd(), "resources", "cascade-test-cwd"), "it.exe");
    made.push(path.join(process.cwd(), "resources", "cascade-test-cwd"));
    expect(bundledTool("cascade-test-cwd", "it.exe", false)).toBe(cwdCopy); // a run from the repo finds it
    expect(bundledTool("cascade-test-cwd", "it.exe", true)).toBeNull(); // an installed copy does not
    expect(installedCopy({ electron: "33.0.0" }, false)).toBe(true);
    expect(installedCopy({ electron: "33.0.0" }, true)).toBe(false); // `electron .`
    expect(installedCopy({}, false)).toBe(false); // plain Node (the tests)
  });

  it("names a program as the platform does", () => {
    expect(exeName("hf", "win32")).toBe("hf.exe");
    expect(exeName("hf", "linux")).toBe("hf");
  });
});

describe("the finders use Cascade's own copy", () => {
  it("Higgsfield CLI: an explicit path first, then the copy that came with Cascade, before anything on PATH", async () => {
    const dir = tmpDir();
    const own = program(path.join(dir, "resources", "higgsfield"), "hf.exe");
    const picked = program(path.join(dir, "picked"), "hf.exe");
    expect(await resolveHiggsfieldCliBinary(null, own)).toBe(own);
    expect(await resolveHiggsfieldCliBinary("", own)).toBe(own);
    expect(await resolveHiggsfieldCliBinary(picked, own)).toBe(picked);
    // A path the person set that is not there is an honest "not found", not a quiet switch to another program.
    expect(await resolveHiggsfieldCliBinary(path.join(dir, "nope", "hf.exe"), own)).toBeNull();
  });

  it("OpenArt CLI: the same order", async () => {
    const dir = tmpDir();
    const own = program(path.join(dir, "resources", "openart"), "openart.exe");
    const picked = program(path.join(dir, "picked"), "openart.exe");
    expect(await resolveOpenArtCliBinary(null, own)).toBe(own);
    expect(await resolveOpenArtCliBinary(picked, own)).toBe(picked);
    expect(await resolveOpenArtCliBinary(path.join(dir, "nope", "openart.exe"), own)).toBeNull();
  });

  it("the finders look in the installed copy by themselves", async () => {
    const resources = tmpDir();
    const hf = program(path.join(resources, "higgsfield"), exeName("hf"));
    const openart = program(path.join(resources, "openart"), exeName("openart"));
    const whisper = program(path.join(resources, "whisper"), process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");
    installedAt(resources);
    expect(await resolveHiggsfieldCliBinary()).toBe(hf);
    expect(await resolveOpenArtCliBinary()).toBe(openart);
    expect(resolveWhisperBinary(null)).toBe(whisper);
  });
});

describe("withBundledNode", () => {
  const own = path.join("C:", "Cascade", "resources", "node", "node.exe");
  const ownDir = path.dirname(own);
  const join = (...dirs: string[]): string => dirs.join(path.delimiter);

  it("adds Cascade's Node after the computer's own, so a Node the person installed stays first", () => {
    const system = path.join("C:", "Program Files", "nodejs");
    expect(withBundledNode(join(system, "C:\\Windows"), own)).toBe(join(system, "C:\\Windows", ownDir));
  });

  it("adds it once, however often it is asked", () => {
    const once = withBundledNode("C:\\Windows", own);
    expect(withBundledNode(once, own)).toBe(once);
    expect(withBundledNode(join(ownDir.toUpperCase(), "C:\\Windows"), own)).toBe(join("C:\\Windows", ownDir));
  });

  it("works with no PATH at all, and leaves PATH alone when Cascade has no Node of its own", () => {
    expect(withBundledNode(undefined, own)).toBe(ownDir);
    expect(withBundledNode(join("C:\\Windows", "C:\\Tools"), null)).toBe(join("C:\\Windows", "C:\\Tools"));
  });
});
