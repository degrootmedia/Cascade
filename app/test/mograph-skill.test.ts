/**
 * The Mograph skill file is what the agent runs on, so it is tested like code:
 * every example in it must be a spec the validator accepts, every file stays
 * under the skills size cap, it names only tools that exist, and it never
 * depends on one model vendor.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROACH_IDS, ELEMENT_PROPS, NAMED_EASES, validateSpec } from "../src/shared/mograph/spec.js";
import { ICON_NAMES } from "../src/shared/mograph/icons.js";
import { MAX_FIX_PASSES } from "../src/shared/mograph/types.js";
import { makeMographTools, newGenerationState } from "../src/main/mograph/tools.js";

const dir = path.resolve(__dirname, "../surface-skills/mograph");
const read = (rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const files = ["SKILL.md", ...fs.readdirSync(path.join(dir, "references")).map((f) => `references/${f}`)];
const skill = read("SKILL.md");

/** Every ```json block of a file that is a whole spec (has "version"). */
function specExamples(text: string): unknown[] {
  return [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>).filter((doc) => "version" in doc);
}

describe("mograph skill", () => {
  it("every file is within the 20,000-character skill cap", () => {
    for (const f of files) expect([f, read(f).length <= 20_000]).toEqual([f, true]);
  });

  it("is tracked by git and packaged with the app (an ignored folder would ship without its skill)", () => {
    const ignore = fs.readFileSync(path.resolve(__dirname, "../../.gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    // The repo ignores every path segment starting with "_"; none of this skill's may.
    expect(ignore).toContain("_*");
    expect(path.relative(path.resolve(__dirname, "../.."), dir).split(path.sep).filter((seg) => seg.startsWith("_"))).toEqual([]);
    const builder = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../electron-builder.json"), "utf8")) as { extraResources: Array<{ from: string; to: string }> };
    expect(builder.extraResources).toContainEqual({ from: "surface-skills", to: "surface-skills" });
  });

  it("has frontmatter the skills loader reads", () => {
    expect(skill).toMatch(/^---\nname: mograph\ndescription: .+\n/);
  });

  it("every complete example spec is accepted by the validator", () => {
    let count = 0;
    for (const f of files) {
      for (const doc of specExamples(read(f))) {
        const r = validateSpec(doc);
        expect([f, r.ok ? [] : r.errors]).toEqual([f, []]);
        count++;
      }
    }
    expect(count).toBeGreaterThanOrEqual(2);
  });

  it("the small example in SKILL.md is complete: elements, tracks, a stagger and narration", () => {
    const [doc] = specExamples(skill) as Array<{ elements: unknown[]; tracks: Array<{ stagger?: number }>; narration: unknown[] }>;
    expect(doc.elements.length).toBeGreaterThanOrEqual(3);
    expect(doc.tracks.some((t) => t.stagger !== undefined)).toBe(true);
    expect(doc.narration.length).toBeGreaterThan(0);
  });

  it("documents every approach, and tells the agent to state which one it picked and why", () => {
    for (const id of APPROACH_IDS) expect(skill).toContain(`\`${id}\``);
    expect(skill).toMatch(/Pick the approach/);
    expect(skill).toMatch(/\*\*Approach:\*\* the approach id and one sentence on why/);
  });

  it("documents every 2D element type and every one of its properties", () => {
    for (const type of ["text", "shape", "image", "video", "html", "group", "cursor", "highlight", "icon"] as const) {
      const row = skill.split("\n").find((l) => l.startsWith(`| \`${type}\` |`));
      expect(row, `table row for ${type}`).toBeTruthy();
      const listed = new Set((row ?? "").split("|").pop()?.match(/[A-Za-z]+/g) ?? []);
      const cell = (row ?? "").split("|")[3] ?? "";
      for (const prop of Object.keys(ELEMENT_PROPS[type])) expect([type, prop, cell.split(/[\s`]+/).includes(prop) || listed.has(prop)]).toEqual([type, prop, true]);
    }
  });

  it("lists exactly the built-in icons and only real ease names", () => {
    const line = skill.split("\n").find((l) => l.startsWith("- **icon** names:")) ?? "";
    const named = line.replace(/^- \*\*icon\*\* names: /, "").split(".")[0].split(",").map((s) => s.trim());
    expect(named.sort()).toEqual([...ICON_NAMES].sort());
    for (const ease of skill.match(/\b(?:in|out|inOut)(?:Quad|Cubic|Quart|Quint|Sine|Expo|Circ|Back|Elastic|Bounce)\b/g) ?? []) expect(NAMED_EASES).toContain(ease);
  });

  it("states the fix-pass limit the app enforces", () => {
    expect(skill).toContain(`at most ${MAX_FIX_PASSES} fix passes`);
  });

  it("names only tools the agent really has", () => {
    const host = { getSpec: () => ({}) as never, commitSpec: () => {}, listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [] }, images: [] }), onCheck: () => {}, captureUrl: async () => ({}) as never, captureScreen: async () => ({}) as never, viewAsset: async () => null, generateImages: async () => [] };
    const real = new Set([...Object.keys(makeMographTools(host, newGenerationState, { vision: true })), "read_skill"]);
    for (const f of files) for (const name of read(f).match(/\bmograph_[a-z_]+\b/g) ?? []) expect([f, name, real.has(name)]).toEqual([f, name, true]);
  });

  it("points only at reference files that exist", () => {
    for (const ref of skill.match(/references\/[a-z0-9-]+\.md/g) ?? []) expect([ref, fs.existsSync(path.join(dir, ref))]).toEqual([ref, true]);
  });

  it("is written for any model: no vendor names, no vendor-only features", () => {
    for (const f of files) expect([f, /\b(claude|anthropic|gpt|openai|gemini|artifact|xml tag|<thinking>)\b/i.test(read(f))]).toEqual([f, false]);
  });

  it("forbids drawing or generating real software, and AI video for software", () => {
    expect(skill).toMatch(/Never draw real software from memory/);
    expect(skill).toMatch(/Never generate a real product's interface, a screenshot or a logo/);
    expect(skill).toMatch(/Never suggest AI video generation for showing software/);
  });
});
