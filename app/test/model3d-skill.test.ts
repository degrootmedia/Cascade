/**
 * The bundled 3d:forma skill (app/skills/3d/forma.md, 2026-12-06): a flat Cascade skill, listed in Chat and used whole
 * as the 3D Assistant's instructions. Tested like code: its header, its size, the tools it names, and that it was
 * written for Cascade (Forma's own SKILL.md is GPL-3.0 text and is not copied here).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "" } }));

import { MAX_SKILL_CHARS, loadSkills, parseFrontmatter } from "../src/main/skills.js";

const dir = path.resolve(__dirname, "../skills");
const file = path.join(dir, "3d", "forma.md");
const text = fs.readFileSync(file, "utf8");
const { meta, body } = parseFrontmatter(text);

describe("bundled 3d:forma skill", () => {
  it("is a flat skill with Cascade's header: utility, namespace 3d, routing hints", () => {
    const skill = loadSkills(dir).find((s) => `${s.namespace}:${s.name}` === "3d:forma");
    expect(skill).toBeTruthy();
    expect(skill?.kind).toBe("utility");
    expect(skill?.triggers).toEqual(["make a 3D model of a prop", "model a set piece in 3D", "build a .glb", "use Forma"]);
    expect(skill?.description).toMatch(/^Build 3D props, set pieces and product mock-ups with Forma/);
    expect(meta.kind).toBe("utility");
  });

  it("is whole under the 20,000-character cap (nothing is cut when it is read), in plain text", () => {
    expect(text.length).toBeLessThan(MAX_SKILL_CHARS);
    // Stored LF; a Windows checkout with core.autocrlf may hand it over as CRLF, which the loader reads the same.
    const lf = text.replace(/\r\n/g, "\n");
    expect(lf).not.toContain("\r");
    expect(/[^\x09\x0a\x20-\x7e]/.test(lf), "ASCII only: no encoding damage on any machine").toBe(false);
  });

  it("names only the four tools Forma's server has, and the 0.4.5 gaps", () => {
    const named = [...body.matchAll(/\*\*(\w+)\*\* `\{/g)].map((m) => m[1]);
    expect(named).toEqual(["eval", "inspect", "tx", "export"]);
    expect(body).toContain("forma__eval");
    expect(body).toContain("`features()`");
    // Where files go differs per surface; both are spelled out.
    expect(body).toContain("In the **3D Assistant** tab: bare file names");
    expect(body).toContain("In **Chat**: always absolute paths");
  });

  it("is what the 3D Assistant reads as its instructions (main reads it as index.ts does)", () => {
    const read = parseFrontmatter(fs.readFileSync(file, "utf8").slice(0, MAX_SKILL_CHARS)).body.trim();
    expect(read.startsWith("# 3D props with Forma")).toBe(true);
    expect(read.endsWith("or into Blender as it is.")).toBe(true);
  });
});

/**
 * The 3D tab's Tripo-mode instructions (app/src/main/model3d/tripo.md, packaged as model3d-tripo.md, 2026-12-06):
 * listed nowhere, neither in Chat (Chat has no Tripo tools) nor in surface-skills (the Mograph Assistant lists that
 * whole folder). Tested like code: whole, plain text, and naming exactly the tools Tripo mode has, with the parameters
 * those tools take.
 */
describe("the 3D tab's Tripo skill", () => {
  const tripoFile = path.resolve(__dirname, "../src/main/model3d/tripo.md");
  const tripoText = fs.readFileSync(tripoFile, "utf8");
  const tripoBody = parseFrontmatter(tripoText).body;

  it("is whole under the cap, in plain text, and read as main reads it", () => {
    expect(tripoText.length).toBeLessThan(MAX_SKILL_CHARS);
    const lf = tripoText.replace(/\r\n/g, "\n");
    expect(/[^\x09\x0a\x20-\x7e]/.test(lf), "ASCII only").toBe(false);
    const read = parseFrontmatter(tripoText.slice(0, MAX_SKILL_CHARS)).body.trim();
    expect(read.startsWith("# Tripo Studio")).toBe(true);
    expect(read.endsWith("or into Blender as it is.")).toBe(true);
  });

  it("names every Tripo tool the agent is offered (and no other), and only arguments those tools take", async () => {
    const { createTripoTools } = await import("../src/main/model3d/tripo-tools.js");
    // @ts-expect-error a plain .mjs fixture
    const { TRIPO_TOOL_LIST } = await import("./fixtures/tripo-studio-standin.mjs");
    const tools = createTripoTools({ work: "w", references: "r", emitModels: () => {}, jobStarted: () => {}, signal: () => new AbortController().signal, conn: { call: async () => ({ content: [] }), tools: () => TRIPO_TOOL_LIST } });
    const named = new Set([...tripoBody.matchAll(/\btripo_[a-z_]+\b/g)].map((m) => m[0]).filter((n) => n !== "tripo_list_"));
    expect([...named].filter((n) => !(n in tools)), "named but not offered").toEqual([]);
    expect(Object.keys(tools).filter((n) => !named.has(n)), "offered but not named").toEqual([]);
    const takes = new Set(Object.values(tools).flatMap((t) => Object.keys((t.definition.function.parameters as { properties: object }).properties)));
    const args = [...tripoBody.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(args.filter((a) => !takes.has(a)), "arguments no tool takes").toEqual([]);
    // It never gives a credit price: Tripo reports none.
    expect(tripoBody).toContain("Never state a credit figure");
  });
});
