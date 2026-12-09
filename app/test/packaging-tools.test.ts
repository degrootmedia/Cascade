import { describe, it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * What a team member needs comes with Cascade: the lock file names the programs, the fetch script lays them out in
 * `resources/<tool>`, and electron-builder copies those folders into the installer, where `main/bundled.ts` looks.
 * These tie the four together, so adding a program in one place and not the others fails here.
 */
describe("the programs that ship with Cascade", () => {
  const app = path.resolve(__dirname, "..");
  const lock = JSON.parse(fs.readFileSync(path.join(app, "tools.lock.json"), "utf8")) as Record<string, { version: string; url: string; sha256: string }>;
  const builder = JSON.parse(fs.readFileSync(path.join(app, "electron-builder.json"), "utf8")) as { extraResources: Array<{ from: string; to: string }> };

  it("pins every download: a version, an https address and a SHA-256", () => {
    expect(Object.keys(lock).sort()).toEqual(["higgsfield", "node", "openart", "whisper"]);
    for (const [name, entry] of Object.entries(lock)) {
      expect(entry.version, name).toBeTruthy();
      expect(entry.url, name).toMatch(/^https:\/\//);
      expect(entry.url, name).toContain(entry.version);
      expect(entry.sha256, name).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("copies each of them into the installer under its own name", () => {
    for (const name of Object.keys(lock)) expect(builder.extraResources).toContainEqual({ from: `resources/${name}`, to: name });
  });

  it("the fetch script knows the same tools, and its check finds an empty folder wanting", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-tools-"));
    try {
      const run = spawnSync(process.execPath, [path.join(app, "scripts", "fetch-tools.mjs"), "--check", empty], { encoding: "utf8" });
      expect(run.status).toBe(1);
      for (const name of Object.keys(lock)) expect(run.stderr).toContain(`${name}: version ${lock[name].version}`);
      // Voice input's files import the Visual C++ runtime, which Windows does not come with.
      for (const dll of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"]) expect(run.stderr).toContain(`whisper: ${dll}`);
      expect(run.stderr).toContain("higgsfield: hf.exe");
      expect(run.stderr).toContain("openart: openart.exe");
      expect(run.stderr).toContain("node: node_modules/npm/bin/npm-cli.js");
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  // Windows only, as the installer is: a program of Windows' own stands in for one of Cascade's that is running.
  it.runIf(process.platform === "win32")("a newer program takes the place of one that is running, and nothing is left half removed", async () => {
    // @ts-expect-error a plain .mjs script
    const { swapped, restored } = (await import("../scripts/fetch-tools.mjs")) as { swapped: (fresh: string, to: string) => Promise<void>; restored: (to: string) => void };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-swap-"));
    const tool = path.join(dir, "tool");
    const fill = (folder: string, text: string): string => {
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "tool.txt"), text);
      return folder;
    };
    fill(tool, "old");
    fs.writeFileSync(path.join(tool, "beside.txt"), "a file the program may read while it runs");
    fs.copyFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE"), path.join(tool, "ping.exe"));
    const running = spawn(path.join(tool, "ping.exe"), ["-n", "30", "127.0.0.1"], { stdio: "ignore", windowsHide: true });
    try {
      await new Promise((started) => running.once("spawn", started));
      await swapped(fill(path.join(dir, "tool.new"), "new"), tool);
      // The new one is whole and in place; the one that runs was moved aside and goes on running.
      expect(fs.readdirSync(tool)).toEqual(["tool.txt"]);
      expect(fs.readFileSync(path.join(tool, "tool.txt"), "utf8")).toBe("new");
      const aside = fs.readdirSync(dir).filter((name) => name.startsWith("tool.old-"));
      expect(aside).toHaveLength(1);
      // Every file of it is still beside it: it may yet read them (a Node that is running its npm).
      expect(fs.readdirSync(path.join(dir, aside[0])).sort()).toEqual(["beside.txt", "ping.exe", "tool.txt"]);
      expect(fs.readFileSync(path.join(dir, aside[0], "tool.txt"), "utf8")).toBe("old");
      expect(running.exitCode).toBeNull();
      // A swap that was cut off between its two moves left nothing in the tool's place: what was set aside goes back.
      fs.renameSync(tool, path.join(dir, "kept"));
      restored(tool);
      expect(fs.readdirSync(tool).sort()).toEqual(["beside.txt", "ping.exe", "tool.txt"]);
      expect(fs.readdirSync(dir).filter((name) => name.startsWith("tool.old-"))).toEqual([]);
      restored(tool); // nothing to put back: left as it is
      expect(fs.readFileSync(path.join(tool, "tool.txt"), "utf8")).toBe("old");
      fs.rmSync(path.join(dir, "kept"), { recursive: true, force: true });
    } finally {
      running.kill();
      await new Promise((ended) => (running.exitCode !== null || running.signalCode !== null ? ended(null) : running.once("exit", ended)));
    }
    // Once it has ended, the next fetch clears what was set aside.
    for (let i = 0; i < 50; i++) {
      await swapped(fill(path.join(dir, "tool.new"), "newer"), tool);
      if (fs.readdirSync(dir).length === 1) break;
      await new Promise((wait) => setTimeout(wait, 100));
    }
    expect(fs.readdirSync(dir)).toEqual(["tool"]);
    expect(fs.readFileSync(path.join(tool, "tool.txt"), "utf8")).toBe("newer");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("ships the skill 3D Suite's Forma mode reads from the installed copy", () => {
    // index.ts reads <resources>/skills/3d/forma.md in an installed copy.
    expect(fs.existsSync(path.join(app, "skills", "3d", "forma.md"))).toBe(true);
    expect(builder.extraResources).toContainEqual({ from: "skills/3d", to: "skills/3d" });
  });

  it("the installer installs nothing else: ffmpeg is in the package already", () => {
    const nsh = fs.readFileSync(path.join(app, "build", "installer.nsh"), "utf8");
    expect(nsh).not.toMatch(/winget/i);
    expect(builder).toMatchObject({ asarUnpack: ["node_modules/ffmpeg-static/**"] });
  });
});
