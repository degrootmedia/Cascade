/**
 * The Mograph skill file is what the agent runs on, so it is tested like code:
 * every example in it must be a spec the validator accepts, every file stays
 * under the skills size cap, it names only tools that exist, and it never
 * depends on one model vendor.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROACH_IDS, ELEMENT_PROPS, NAMED_EASES, starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { GSAP_DEFAULTS, isGsapEase } from "../src/shared/mograph/gsap-block.js";
import { LOTTIE_STARTERS, PARTICLE_PRESETS } from "../src/shared/mograph/library.js";
import { PARTICLE_DIRECTIONS, PARTICLE_LIMITS } from "../src/shared/mograph/particles.js";
import { POST_DEFAULTS } from "../src/shared/mograph/post.js";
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

  it("says which animation tool to use, and sends the agent to the reference before it uses one", () => {
    const section = skill.slice(skill.indexOf("### Which animation tool"), skill.indexOf("## 3. The spec"));
    expect(section.length).toBeGreaterThan(200);
    for (const tool of ["tracks", "the `gsap` block", "a `lottie` element", "a `particles` element", "the `post` block"]) expect([tool, section.includes(tool)]).toEqual([tool, true]);
    expect(section).toContain("references/animation-tools.md");
    // And to say which it used, in the reply's own form.
    expect(skill).toMatch(/\*\*Tools:\*\* each animation tool used besides tracks, and why/);
  });

  it("the animation-tools reference names exactly what ships, with the real defaults and limits", () => {
    const ref = read("references/animation-tools.md");
    for (const id of LOTTIE_STARTERS) expect([id, ref.includes(`\`lottie:${id}\``)]).toEqual([id, true]);
    for (const id of PARTICLE_PRESETS) expect([id, ref.includes(`\`${id}\``)]).toEqual([id, true]);
    for (const d of Object.keys(PARTICLE_DIRECTIONS)) expect([d, ref.includes(`\`${d}\``)]).toEqual([d, true]);
    expect(ref).toContain(`capped at ${PARTICLE_LIMITS.maxCount} particles`);
    const row = (name: string): string => ref.split("\n").find((l) => l.startsWith(`| \`${name}\` |`)) ?? "";
    expect(row("bloom.strength")).toContain(`| ${POST_DEFAULTS.bloom.strength} |`);
    expect(row("bloom.radius")).toContain(`| ${POST_DEFAULTS.bloom.radius} |`);
    expect(row("bloom.threshold")).toContain(`| ${POST_DEFAULTS.bloom.threshold} |`);
    expect(row("grain")).toContain(`| ${POST_DEFAULTS.grain} |`);
    expect(row("vignette")).toContain(`| ${POST_DEFAULTS.vignette} |`);
    expect(ref).toContain(`else ${GSAP_DEFAULTS.duration}.`);
    expect(ref).toContain(`else \`${GSAP_DEFAULTS.ease}\``);
    // Every ease written in the reference is one the validator takes.
    for (const ease of ref.match(/\b(?:power[1-4]|sine|expo|circ|back|elastic|bounce)\.(?:in|out|inOut)(?:\([\d., ]+\))?/g) ?? []) expect([ease, isGsapEase(ease)]).toEqual([ease, true]);
  });

  it("the gsap rules cover the mistakes a video cannot afford", () => {
    const ref = read("references/animation-tools.md");
    expect(ref).toMatch(/ScrollTrigger, ScrollSmoother[^|]*\| Not available, on purpose: a video does not scroll/);
    expect(ref).toMatch(/The timeline is paused and set to each frame's time by the app/);
    expect(ref).toMatch(/\*\*Units inside the block are seconds\*\*/);
    expect(ref).toMatch(/"repeat": -1/);
    // The fragments are spec data, never code.
    expect(ref).not.toMatch(/gsap\.(to|from|fromTo|timeline|registerPlugin)\([^.)]/);
  });

  it("every gsap fragment in the reference is accepted when put into a spec that has its targets", () => {
    const ref = read("references/animation-tools.md");
    const host: MographSpec = {
      ...starterSpec("Fragments"),
      elements: [
        ...["title", "intro"].map((id): MographElement => ({ id, type: "text", text: "Some words here", props: { x: 0, y: 0, width: 600 } })),
        ...["route", "blob"].map((id): MographElement => ({ id, type: "shape", shape: "path", d: "M 0 0 L 100 0 L 100 100 Z", props: { x: 0, y: 0, stroke: "#ffffff", strokeWidth: 2 } })),
        ...["badge", "train", "card1", "card2", "card3"].map((id): MographElement => ({ id, type: "shape", shape: "rect", props: { x: 0, y: 0, width: 40, height: 40, fill: "#ffffff" } })),
        ...["panel", "board"].map((id): MographElement => ({ id, type: "html", html: '<div data-part="bar"></div><div data-part="a"></div><div data-part="b"></div><div data-part="c"></div>', css: ".stacked div{width:10px}", props: { x: 0, y: 0, width: 400, height: 200 } })),
      ],
      tracks: [],
      meta: { ...starterSpec("Fragments").meta, durationMs: 20_000 },
    };
    let count = 0;
    for (const m of ref.matchAll(/```json\n([\s\S]*?)```/g)) {
      const doc = JSON.parse(m[1]) as unknown;
      const tweens = Array.isArray(doc) ? doc : doc && typeof doc === "object" && "target" in doc ? [doc] : doc && typeof doc === "object" && "gsap" in doc && !("version" in doc) ? null : undefined;
      if (tweens === undefined) continue;
      const block = tweens === null ? (doc as { gsap: unknown }).gsap : { tweens: tweens.map((tw: Record<string, unknown>) => ({ position: 0, ...tw })) };
      const r = validateSpec({ ...host, gsap: block });
      expect([m[1].slice(0, 60), r.ok ? [] : r.errors]).toEqual([m[1].slice(0, 60), []]);
      count++;
    }
    expect(count).toBeGreaterThanOrEqual(6);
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
