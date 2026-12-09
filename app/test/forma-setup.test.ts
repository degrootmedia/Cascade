/**
 * 3D Suite's "Set up Forma": Cascade has the user's computer fetch Forma from
 * npm (it is GPL and never part of Cascade), with Cascade's own Node, and names
 * it in the MCP list.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FORMA_SERVER, FORMA_VERSION, formaEntry, formaInstalled, nodeWithNpm, runProgram, setUpForma, type RunProgram } from "../src/main/model3d/forma-setup.js";
import { McpManager } from "../src/main/mcp.js";

let tmp = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-forma-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const exe = process.platform === "win32" ? "node.exe" : "node";
/** A folder laid out like Node for Windows: the program, and npm beside it (or not). */
function nodeHome(name: string, withNpm = true): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "node_modules", "npm", "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, exe), "");
  if (withNpm) fs.writeFileSync(path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"), "");
  return dir;
}
/** What npm leaves behind when it has fetched Forma. */
function layForma(dir: string, version = FORMA_VERSION): void {
  fs.mkdirSync(path.dirname(formaEntry(dir)), { recursive: true });
  fs.writeFileSync(formaEntry(dir), "// forma");
  fs.writeFileSync(path.join(dir, "node_modules", "forma-3d", "package.json"), JSON.stringify({ name: "forma-3d", version }));
}

describe("the Node that fetches and runs Forma", () => {
  it("is Cascade's own when it is there, whatever else is on the search path", () => {
    const own = nodeHome("own");
    const users = nodeHome("users");
    expect(nodeWithNpm(path.join(own, exe), users)).toEqual({ node: path.join(own, exe), npm: path.join(own, "node_modules", "npm", "bin", "npm-cli.js") });
  });

  it("else the first on the search path that has npm beside it", () => {
    const bare = nodeHome("bare", false);
    const users = nodeHome("users");
    expect(nodeWithNpm(null, [path.join(tmp, "nothing"), bare, users].join(path.delimiter))?.node).toBe(path.join(users, exe));
    expect(nodeWithNpm(null, bare)).toBeNull();
    expect(nodeWithNpm(null, undefined)).toBeNull();
  });
});

describe("setting Forma up", () => {
  const node = { node: "C:\\cascade\\node.exe", npm: "C:\\cascade\\node_modules\\npm\\bin\\npm-cli.js" };

  it("fetches the pinned version with npm, running no install scripts, and gives the entry that starts it", async () => {
    const dir = path.join(tmp, "forma-3d");
    const runs: { file: string; args: string[]; cwd: string }[] = [];
    const run: RunProgram = async (file, args, cwd) => {
      runs.push({ file, args, cwd });
      layForma(dir);
      return { code: 0, output: "added 1 package" };
    };
    expect(await setUpForma({ dir, node, run })).toEqual({ command: node.node, args: [formaEntry(dir)] });
    expect(runs).toEqual([{ file: node.node, args: [node.npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--prefix", dir, "forma-3d@0.4.5"], cwd: dir }]);
    expect(formaInstalled(dir)).toBe(true);
  });

  it("fetches nothing when that version is already there whole, and fetches again over another version", async () => {
    const dir = path.join(tmp, "forma-3d");
    let ran = 0;
    const run: RunProgram = async () => {
      ran++;
      layForma(dir);
      return { code: 0, output: "" };
    };
    await setUpForma({ dir, node, run });
    await setUpForma({ dir, node, run });
    expect(ran).toBe(1);
    layForma(dir, "0.3.0");
    expect(formaInstalled(dir)).toBe(false);
    await setUpForma({ dir, node, run });
    expect(ran).toBe(2);
  });

  it("a fetch that was cut short is done again: Forma's own files are not Forma whole", async () => {
    const dir = path.join(tmp, "forma-3d");
    layForma(dir); // what a stopped npm can leave: Forma's files, without the packages it needs
    expect(formaInstalled(dir)).toBe(false);
    // npm failing again leaves it as it was, to be tried again.
    await expect(setUpForma({ dir, node, run: async () => ({ code: 1, output: "npm error" }) })).rejects.toThrow("Forma could not be fetched");
    expect(formaInstalled(dir)).toBe(false);
    let ran = 0;
    await setUpForma({ dir, node, run: async () => (ran++, { code: 0, output: "" }) });
    expect(ran).toBe(1);
    expect(formaInstalled(dir)).toBe(true);
  });

  it("runs the program itself, without a shell, and tells how it ended", async () => {
    // An argument a shell would act on reaches the program as it is.
    const said = await runProgram(process.execPath, ["-e", "console.log(process.argv[1]); console.error('and why'); process.exit(3)", "a & b > c"], tmp);
    expect(said).toEqual({ code: 3, output: "a & b > c\nand why" });
    const missing = await runProgram(path.join(tmp, "no-such-program.exe"), [], tmp);
    expect(missing.code).toBeNull();
    expect(missing.output).toMatch(/ENOENT/);
  });

  it("says why in words when npm could not fetch it, or left nothing behind", async () => {
    const dir = path.join(tmp, "forma-3d");
    const offline: RunProgram = async () => ({ code: 1, output: "npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/forma-3d failed\n" });
    await expect(setUpForma({ dir, node, run: offline })).rejects.toThrow("Forma could not be fetched from npm (is this computer online?). npm error code ENOTFOUND npm error network request to https://registry.npmjs.org/forma-3d failed");
    await expect(setUpForma({ dir, node, run: async () => ({ code: 0, output: "" }) })).rejects.toThrow("Forma could not be fetched from npm");
    await expect(setUpForma({ dir, node: null })).rejects.toThrow("Cascade's own Node is missing from this install");
  });
});

describe("Forma in the MCP list", () => {
  it("is put there as a program Cascade starts, in place of an entry of that name, the other servers untouched", () => {
    const config = path.join(tmp, "mcp.json");
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { openart: { url: "https://mcp.openart.ai/mcp" }, forma: { command: "old", args: ["x"] } } }));
    const mcp = new McpManager(config);
    mcp.setCommandServer(FORMA_SERVER, "C:\\cascade\\node.exe", ["C:\\data\\forma-mcp.mjs"]);
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({
      mcpServers: { openart: { url: "https://mcp.openart.ai/mcp" }, forma: { command: "C:\\cascade\\node.exe", args: ["C:\\data\\forma-mcp.mjs"] } },
    });
    // With no list yet, it is the first entry.
    const fresh = new McpManager(path.join(tmp, "new", "mcp.json"));
    fresh.setCommandServer(FORMA_SERVER, "node", ["f.mjs"]);
    expect(fresh.serverEntry(FORMA_SERVER)).toEqual({ command: "node", args: ["f.mjs"] });
    // A list that cannot be read is not written over.
    fs.writeFileSync(config, "{ not json");
    expect(() => mcp.setCommandServer(FORMA_SERVER, "node", [])).toThrow();
    expect(fs.readFileSync(config, "utf8")).toBe("{ not json");
  });
});

describe("Forma is fetched by the user's computer, never shipped", () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), "utf8");

  it("is in no package list and no installer folder", () => {
    const pkg = JSON.parse(read("../package.json")) as Record<string, Record<string, string> | undefined>;
    for (const list of ["dependencies", "devDependencies", "optionalDependencies"]) expect(Object.keys(pkg[list] ?? {})).not.toContain("forma-3d");
    expect(read("../electron-builder.json")).not.toMatch(/forma-3d/i);
    expect(read("../tools.lock.json")).not.toMatch(/forma/i);
    // Nothing of Cascade's imports it: it only ever runs as a process of its own.
    expect(read("../src/main/model3d/forma-setup.ts")).not.toMatch(/from "forma-3d|require\("forma-3d/);
  });

  it("the button's request sets it up, keeps a Forma entry of the user's own, and ticks it for 3D Suite", () => {
    const main = read("../src/main/index.ts");
    expect(read("../src/shared/ipc-channels/model3d.ts")).toContain('"model3d:setupForma": { method: "setupForma", kind: "invoke" }');
    expect(main).toContain('handle("model3d:setupForma"');
    expect(main).toContain("if (!there || there.args?.[0] === formaEntry(dir)) {");
    expect(main).toContain("nodeWithNpm(bundledTool(\"node\", exeName(\"node\")), process.env.PATH)");
    expect(main).toContain("settings.setMcpModel3d([...new Set([...settings.getMcpModel3d(), FORMA_SERVER])]);");
  });
});
