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
