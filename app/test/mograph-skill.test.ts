/**
 * The Mograph skill file is what the agent runs on, so it is tested like code:
 * every example in it must be a spec the validator accepts, every file stays
 * under the skills size cap, it names only tools that exist, and it never
 * depends on one model vendor.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROACH_IDS, ELEMENT_PROPS, NAMED_EASES, PART_PROPS, starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { BOARD_SKILLS, STORYBOARD_LIMITS, validateStoryboard } from "../src/shared/mograph/storyboard.js";
import { GSAP_DEFAULTS, isGsapEase } from "../src/shared/mograph/gsap-block.js";
import { LOTTIE_STARTERS, PARTICLE_PRESETS } from "../src/shared/mograph/library.js";
import { PARTICLE_DIRECTIONS, PARTICLE_LIMITS } from "../src/shared/mograph/particles.js";
import { applyPatch } from "../src/shared/mograph/patch.js";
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
    // With a storyboard member, as the app's host has: the propose tool exists only then.
    const storyboard = { get: () => null, needs: () => false, skillsRead: () => new Set<string>(), propose: () => { throw new Error("not called here"); } };
    // And the 3D Assistant, as the app's host has it (2026-12-06: model3d_make, mograph_add_model).
    const model3d = { make: async () => ({ ok: true, text: "", models: [], fresh: [] }), gallery: () => [], add: async () => ({}) as never };
    const host = { getSpec: () => ({}) as never, commitSpec: () => {}, listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [] }, images: [] }), onCheck: () => {}, captureUrl: async () => ({}) as never, captureScreen: async () => ({}) as never, viewAsset: async () => null, generateImages: async () => [], storyboard, model3d };
    const real = new Set([...Object.keys(makeMographTools(host, newGenerationState, { vision: true })), "read_skill"]);
    for (const f of files) for (const name of read(f).match(/\b(?:mograph|model3d)_[a-z_]+\b/g) ?? []) expect([f, name, real.has(name)]).toEqual([f, name, true]);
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

  it("tells the agent what a parent does, when to use one, and the rules: no loops, re-parent the children first", () => {
    const line = skill.split("\n").find((l) => l.startsWith("- `parent`")) ?? "";
    for (const must of ["an id of the same kind, 2D or 3D", "`particles` has none and is none", "moves, turns, scales, hides and is trimmed", "with its own children", "a label on a moving object", "parts of a prop or character", "In 2D `x`, `y`", "top-left before it turns", "re-set them when `parent` changes", "only a `group` parent also passes on opacity, blur and clip", "No loops", "re-parent its children first"]) expect([must, line.includes(must)]).toEqual([must, true]);
    // What it says holds: a label inside a moving shape is valid; a loop and a removed parent are refused, saying how.
    const [example] = specExamples(skill) as MographSpec[];
    const withCar = applyPatch(example, [
      { op: "add", path: "/elements/-", value: { id: "car", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 200, height: 80, fill: "#ff0000" } } },
      { op: "add", path: "/elements/-", value: { id: "tag", type: "text", text: "Taxi", parent: "car", props: { x: 20, y: -50 } } },
    ]);
    const car = (withCar as { doc: MographSpec }).doc;
    expect(validateSpec(car).ok).toBe(true);
    const loop = applyPatch(car, [{ op: "add", path: "/elements/car/parent", value: "tag" }]);
    expect(validateSpec((loop as { doc: unknown }).doc)).toMatchObject({ ok: false, errors: ['Parents loop: "car" is inside "tag", which is inside "car". Change the "parent" of one of them.'] });
    const gone = applyPatch(car, [{ op: "remove", path: "/elements/car" }]);
    expect(validateSpec((gone as { doc: unknown }).doc)).toMatchObject({ ok: false, errors: ['"car" is not an element id, but "tag" has it as parent. To remove a parent, first move its children to its own parent (or remove their "parent" for the top level), with x, y in that frame; or remove them too.'] });
    // The same kind: a text on a 3D object is refused, and a particle layer neither has a parent nor is one.
    const kinds = applyPatch(car, [
      { op: "add", path: "/elements/-", value: { id: "cam", type: "camera", props: { z: 6 } } },
      { op: "add", path: "/elements/-", value: { id: "box", type: "mesh", geometry: "box" } },
      { op: "add", path: "/elements/-", value: { id: "note", type: "text", text: "Box", parent: "box" } },
      { op: "add", path: "/elements/-", value: { id: "dust", type: "particles", preset: "dust", parent: "car" } },
      { op: "add", path: "/elements/-", value: { id: "speck", type: "text", text: "Speck", parent: "dust" } },
    ]);
    const refused = validateSpec((kinds as { doc: unknown }).doc);
    expect(refused.ok ? [] : refused.errors).toEqual([
      expect.stringMatching(/\.parent: a particle layer has no parent/),
      'Element "note" has parent "box", a 3D element; a 2D element\'s parent must be another 2D element (not a particle layer).',
      'Element "speck" has parent "dust", a particle layer, which cannot be a parent.',
    ]);
  });

  it("tells the agent how to change a text's words, with an op that changes the words and nothing else", () => {
    const start = skill.indexOf("**Changing a text's words**");
    expect(start).toBeGreaterThan(skill.indexOf("## 5. Tools"));
    const paragraph = skill.slice(start, skill.indexOf("\n\n", start));
    for (const must of ["`meta.title`", "style, props and tracks stay", "`chars`", "`width`", "`stagger`"]) expect([must, paragraph.includes(must)]).toEqual([must, true]);
    const op = JSON.parse(/`(\{ "op": "replace", "path": "\/elements\/<id>\/text"[^`]*\})`/.exec(paragraph)?.[1] ?? "null") as { op: "replace"; path: string; value: string };
    const [example] = specExamples(skill) as MographSpec[];
    const patched = applyPatch(example, [{ ...op, path: op.path.replace("<id>", "headline") }]);
    expect(patched.ok).toBe(true);
    const doc = (patched as { doc: MographSpec }).doc;
    const headline = (s: MographSpec) => s.elements.find((e) => e.id === "headline")!;
    expect(headline(doc).text).toBe("New words");
    expect({ ...headline(doc), text: "" }).toEqual({ ...headline(example), text: "" });
    expect({ ...doc, elements: doc.elements.filter((e) => e.id !== "headline") }).toEqual({ ...example, elements: example.elements.filter((e) => e.id !== "headline") });
    expect(validateSpec(doc).ok).toBe(true);
    // The tool says so too: a model that reads only the tool list can still name the text by its id.
    const host = { getSpec: () => ({}) as never, commitSpec: () => {}, listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [] }, images: [] }), onCheck: () => {}, captureUrl: async () => ({}) as never, captureScreen: async () => ({}) as never, viewAsset: async () => null, generateImages: async () => [] };
    expect(JSON.stringify(makeMographTools(host, newGenerationState, { vision: true }).mograph_patch_spec.definition)).toContain("/elements/title/text");
  });

  it("points only at reference files that exist", () => {
    for (const ref of skill.match(/references\/[a-z0-9-]+\.md/g) ?? []) expect([ref, fs.existsSync(path.join(dir, ref))]).toEqual([ref, true]);
  });

  it("is written for any model: no vendor names, no vendor-only features", () => {
    for (const f of files) expect([f, /\b(claude|anthropic|gpt|openai|gemini|artifact|xml tag|<thinking>)\b/i.test(read(f))]).toEqual([f, false]);
  });

  it("says where each picture comes from: a screenshot, html, or the art generator", () => {
    const section = skill.slice(skill.indexOf("### Where each picture comes from"), skill.indexOf("### Which animation tool"));
    const source = (what: string): string => section.split("\n").find((l) => l.startsWith(`| ${what}`)) ?? "";
    expect(source("Real software")).toMatch(/screenshot.*provided, or a capture/);
    expect(source("An invented interface")).toContain("`html`");
    expect(source("A photo, place, person")).toContain("`mograph_generate_images`");
    for (const software of ["Real software", "An invented interface"]) expect(source(software)).not.toContain("mograph_generate_images");
    expect(section).toContain("Generated images are for scenes only, never for software");
    expect(section).toContain("Do not ask the user for photos");
    // The list of approaches is written out by hand.
    expect(skill).toContain(`\`id\` is one of ${APPROACH_IDS.map((id) => `\`${id}\``).join(", ")}.`);
  });

  it("forbids drawing or generating real software, and AI video for software", () => {
    expect(skill).toMatch(/Never draw real software from memory/);
    expect(skill).toMatch(/Never generate a real product's interface, a screenshot or a logo/);
    expect(skill).toMatch(/Never suggest AI video generation for showing software/);
  });

  it("puts the storyboard first: propose it, stop, only the Approve button approves, then build it in one write", () => {
    const steps = skill.slice(skill.indexOf("## 1. Every job"), skill.indexOf("## 2. Choosing the approach"));
    for (const must of ["`mograph_propose_storyboard`", "`references/storyboard.md`", "and stop", "**Approve** button in the Storyboard tab", "Only that button approves", "`mograph_generate_images` are refused", "in one write", "one folder per shot, named by its id, with the shot's `in`/`out`", "change only the shots it lists"]) expect([must, steps.includes(must)]).toEqual([must, true]);
    // The steps follow each other: the storyboard before the build, the build before the reply.
    expect(steps.indexOf("`mograph_propose_storyboard`")).toBeLessThan(steps.indexOf("in one write"));
    expect(steps.indexOf("in one write")).toBeLessThan(steps.indexOf("Reply to the user"));
    // Pictures wait for the approval too, and folders, the hook, the hold and the render check follow the board.
    expect(skill).toContain("Make it after the storyboard is approved, before you write the spec");
    expect(skill.split("\n").find((l) => l.startsWith("- `folder`"))).toContain("With a storyboard: one folder per shot, named by its id");
    const rules = skill.slice(skill.indexOf("## 4. Rules for writing a spec"), skill.indexOf("## 5. Tools")).split("\n");
    expect(rules.find((l) => l.startsWith("3. "))).toContain("`hookMs`");
    expect(rules.find((l) => l.startsWith("9. "))).toContain("`holdMs`");
    expect(skill.slice(skill.indexOf("## 6. The fix-pass loop"))).toMatch(/compares the video with the approved storyboard/);
  });

  it("the storyboard reference's example is a board the validator keeps exactly as written, and not a spec", () => {
    const ref = read("references/storyboard.md");
    const blocks = [...ref.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(blocks).toHaveLength(1);
    const [board] = blocks;
    expect("version" in board).toBe(false);
    const r = validateStoryboard(board);
    expect(r).toEqual({ draft: board, errors: [], warnings: [] });
    // It shows every field a shot and a board can have.
    const shots = board.shots as Array<Record<string, unknown>>;
    expect(shots.length).toBeGreaterThanOrEqual(3);
    for (const k of ["visual", "say"]) expect([k, shots.every((s) => typeof s[k] === "string")]).toEqual([k, true]);
    expect(typeof board.style).toBe("string");
    expect(board.style).toMatch(/#[0-9a-f]{6}.*\d+ px.*\d+ ms/i);
  });

  it("SKILL.md and the storyboard reference state the limits the app enforces", () => {
    const ref = read("references/storyboard.md");
    const L = STORYBOARD_LIMITS;
    const hook = `within ${L.maxHookMs / 1000} s`;
    const hold = `${L.minHoldMs / 1000} to ${L.maxHoldMs / 1000} s`;
    for (const [f, text] of [["SKILL.md", skill], ["references/storyboard.md", ref]]) {
      for (const must of [hook, hold, "1.5 s plus 0.3 s per word", "2.5 words per second"]) expect([f, must, text.includes(must)]).toEqual([f, must, true]);
    }
    for (const must of [`0 to ${L.maxHookMs}`, `${L.minHoldMs} to ${L.maxHoldMs}`, `1 to ${L.maxShots} shots`, `at least ${L.minShotMs} ms`, `${L.maxRead} characters`, `${L.maxVisual} characters`, `${L.maxSay} characters`, `${L.maxStyle} characters`, `${L.maxNote} characters`, `within ${L.windowToleranceMs / 1000} s`, "`mograph_propose_storyboard`", "`motion:motion-graphics`", "`motion:motion-design`"]) expect([must, ref.includes(must)]).toEqual([must, true]);
  });

  it("the storyboard reference says the propose tool refuses until both motion skills are read, as the tool does (2026-12-06)", () => {
    const line = read("references/storyboard.md").split("\n").find((l) => l.startsWith("Before you propose")) ?? "";
    for (const must of [...BOARD_SKILLS.map((s) => `\`${s}\``), "`read_skill`", "`mograph_propose_storyboard` refuses until both are read"]) expect([must, line.includes(must)]).toEqual([must, true]);
  });

  it("approach row 7 sends the agent to references/html.md, which holds the html rules and every part-track property", () => {
    const row = skill.split("\n").find((l) => l.startsWith("| 7 |")) ?? "";
    expect(row).toContain("`recreate-html`");
    expect(row).toContain("`references/html.md`");
    const ref = read("references/html.md");
    for (const must of ["`props.width` and `props.height` are required", "`data-part=\"name\"`", "`<script>`", "`@keyframes`", "`<img src=\"assets/name.png\">`"]) expect([must, ref.includes(must)]).toEqual([must, true]);
    const parts = ref.split("\n").find((l) => l.startsWith("**Part tracks**")) ?? "";
    for (const prop of Object.keys(PART_PROPS)) expect([prop, parts.includes(`\`${prop}\``) || new RegExp(`[\\s\`]${prop}[\\s\`]`).test(parts)]).toEqual([prop, true]);
  });

  it("the demo reference holds the video, cursor and highlight notes, and SKILL.md points there", () => {
    const ref = read("references/demo-video.md");
    const note = (type: string): string => ref.split("\n").find((l) => l.startsWith(`- **${type}**:`)) ?? "";
    for (const must of ["`start`", "`length`", "`trim`", "`speed`", "`volume`"]) expect(["video", must, note("video").includes(must)]).toEqual(["video", must, true]);
    expect(note("cursor")).toContain("`press` 0 → 1 → 0");
    for (const mode of ["`outline`", "`spotlight`", "`fill`", "`dim`"]) expect(["highlight", mode, note("highlight").includes(mode)]).toEqual(["highlight", mode, true]);
    expect(skill.split("\n").find((l) => l.startsWith("- **video**, **cursor**, **highlight**"))).toContain("`references/demo-video.md`");
  });

  it("names the motion skills the Mograph Assistant can read, each one a file that ships", () => {
    const labels = ["motion:motion-graphics", "motion:motion-design", "motion:gsap-core", "motion:gsap-timeline", "motion:gsap-utils", "motion:gsap-plugins"];
    for (const label of labels) {
      expect([label, skill.includes(`\`${label}\``)]).toEqual([label, true]);
      expect([label, fs.existsSync(path.resolve(dir, "..", "motion", `${label.split(":")[1]}.md`))]).toEqual([label, true]);
    }
  });

  it("the explainer reference tells the agent to build one scene per approved shot", () => {
    const ref = read("references/explainer.md");
    expect(ref).toContain("With an approved storyboard: one scene per shot, `shot` set to its id");
    // Its first json block is still the example call (mograph-explainer.test.ts parses the first one).
    expect(JSON.parse(/```json\n([\s\S]*?)```/.exec(ref)![1])).toMatchObject({ title: "How sync works" });
  });
});
