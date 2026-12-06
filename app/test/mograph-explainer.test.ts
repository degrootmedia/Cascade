/**
 * Explainer templates: a list of scenes becomes a valid spec with layout,
 * timing and motion, and bad input is refused in words a model can act on.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { sampleTimes } from "../src/shared/mograph/check.js";
import { ICON_NAMES } from "../src/shared/mograph/icons.js";
import { validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { EXPLAINER_LIMITS, EXPLAINER_TEMPLATES, buildExplainer, type ExplainerInput } from "../src/shared/mograph/templates.js";
import { compileTimeline, snapshotAt } from "../src/shared/mograph/timeline.js";
import { STORYBOARD_LIMITS } from "../src/shared/mograph/storyboard.js";
import { boardIssues } from "../src/shared/mograph/storyboard-check.js";
import { makeMographTools, newGenerationState, type MographToolHost } from "../src/main/mograph/tools.js";
import { starterSpec } from "../src/shared/mograph/spec.js";

const reference = fs.readFileSync(path.resolve(__dirname, "../surface-skills/mograph/references/explainer.md"), "utf8");
const exampleCall = (): ExplainerInput => JSON.parse(/```json\n([\s\S]*?)```/.exec(reference)![1]) as ExplainerInput;
const build = (input: unknown): MographSpec => {
  const r = buildExplainer(input);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const errorsOf = (input: unknown): string[] => {
  const r = buildExplainer(input);
  return r.ok ? [] : r.errors;
};

describe("buildExplainer", () => {
  it("turns the reference's example call into a valid explainer spec", () => {
    const spec = build(exampleCall());
    expect(validateSpec(spec).ok).toBe(true);
    expect(spec.kind).toBe("explainer");
    expect(spec.approach).toEqual({ id: "explainer", reason: "The user wants a process explained in steps, with no real software on screen." });
    expect(spec.meta).toMatchObject({ title: "How sync works", width: 1280, height: 720, fps: 30, background: "#0d1117" });
    // 3000 + 6500 + 3500 + 4500 + 3500
    expect(spec.meta.durationMs).toBe(21_000);
    expect(spec.elements.filter((e) => e.type === "group").map((e) => e.id)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
  });

  it("files each scene in its own folder of the timeline", () => {
    for (const el of build(exampleCall()).elements) expect([el.id, el.folder?.split(":")[0]]).toEqual([el.id, `Scene ${/^s(\d+)/.exec(el.id)![1]}`]);
  });

  it("names a scene's folder after its `folder` when it has one, with the scene's in and out (a storyboard's shots)", () => {
    const spec = build({
      title: "Shots",
      scenes: [
        { template: "title", heading: "Hello", folder: "intro", durationMs: 2000 },
        { template: "statement", text: "In the middle.", folder: "middle", durationMs: 3000 },
        { template: "statement", text: "At the end.", folder: "end", durationMs: 2500 },
      ],
    });
    expect(validateSpec(spec).ok).toBe(true);
    // The first scene starts the video and the last runs to its end: no "in" on the one, no "out" on the other.
    expect(spec.folders).toEqual({ intro: { out: 2000 }, middle: { in: 2000, out: 5000 }, end: { in: 5000 } });
    expect([...new Set(spec.elements.filter((e) => e.id.startsWith("s2")).map((e) => e.folder))]).toEqual(["middle"]);
    // A scene without one is named as before, and has no in/out of its own.
    const mixed = build({ title: "Mixed", scenes: [{ template: "statement", text: "One.", folder: "one" }, { template: "statement", text: "Two." }] });
    expect(mixed.folders).toEqual({ one: { out: 3500 } });
    expect(mixed.elements.find((e) => e.id === "s2")?.folder).toBe("Scene 2: statement");
    expect(build(exampleCall()).folders).toBeUndefined();
  });

  it("with a final hold (a storyboard's), the last scene keeps moving gently until the hold and then holds still (review 2026-12-05)", () => {
    /** When the last keyframe of the video is, and when the last one that changes a value is. */
    const lastChange = (spec: MographSpec): number => Math.max(...spec.tracks.flatMap((t) => t.keyframes.filter((k, i) => i > 0 && k.value !== t.keyframes[i - 1].value).map((k) => k.t)));
    const scenes = [
      { template: "title", heading: "Sync", folder: "intro", durationMs: 3000 },
      { template: "statement", text: "Everyone sees the latest.", folder: "end", durationMs: 3500 },
    ];
    const held = build({ title: "Sync", holdMs: 1000, scenes });
    expect(validateSpec(held).ok).toBe(true);
    expect(held.meta.durationMs).toBe(6500);
    // The statement is in by 3.75 s; a slow push of its scene runs on to 5.5 s, where the hold of 1 s begins.
    expect(lastChange(held)).toBe(5500);
    // (From the end of the scene's own fade-in, so the push is long and slow. Review 2, 2026-12-05.)
    expect(held.tracks.find((t) => t.target === "s2" && t.property === "scale")?.keyframes).toEqual([{ t: 3350, value: 1 }, { t: 5500, value: 1.03, ease: "inOutSine" }]);
    // Without a hold, nothing changes.
    expect(build({ title: "Sync", scenes }).tracks.some((t) => t.property === "scale" && t.target === "s2")).toBe(false);
    // A last scene whose entrance would run into the hold plays it faster, to end where the hold begins.
    const four = [{ label: "One" }, { label: "Two" }, { label: "Three" }, { label: "Four" }];
    const steps = build({ title: "Steps", holdMs: 1200, scenes: [scenes[0], { template: "steps", folder: "end", durationMs: 3000, steps: four }] });
    expect(validateSpec(steps).ok).toBe(true);
    expect(lastChange(steps)).toBeLessThanOrEqual(6000 - 1200);
    expect(steps.tracks.filter((t) => t.target.startsWith("s2-")).every((t) => t.keyframes.every((k) => k.t >= 3000))).toBe(true);
    // One too short for its entrance at even half speed is refused, with the length it needs and the ways out
    // (a scene that is a storyboard's shot takes the shot's length: review 2, 2026-12-05).
    expect(errorsOf({ title: "Steps", holdMs: 1200, scenes: [scenes[0], { template: "steps", folder: "end", durationMs: 1500, steps: four }] })).toEqual([
      'scenes[1] (shot "end") lasts 1.5 s: too short for its entrance and the final hold of 1.2 s; as it is, it needs at least 2.4 s. Propose the storyboard again with that shot longer or the hold shorter, put less in the scene, or write the video with mograph_set_spec.',
    ]);
    expect(build({ title: "Steps", holdMs: 1200, scenes: [scenes[0], { template: "steps", folder: "end", durationMs: 2400, steps: four }] }).meta.durationMs).toBe(5400);
    expect(errorsOf({ title: "Steps", holdMs: 1200, scenes: [scenes[0], { template: "steps", durationMs: 1500, steps: four }] })).toEqual(["scenes[1] lasts 1.5 s: too short for its entrance and the final hold of 1.2 s; as it is, it needs at least 2.4 s. Make it longer, shorten the hold, or put less in it."]);
  });

  it("every template, with a final hold, ends with a push that runs until the hold and passes the board's checks (review 2, 2026-12-05)", () => {
    const last: Array<Record<string, unknown>> = [
      { template: "title", heading: "Bye" },
      { template: "title", heading: "Bye", sub: "See you soon" },
      { template: "steps", heading: "How", steps: [{ label: "One" }, { label: "Two" }, { label: "Three", text: "And done." }] },
      { template: "bullets", heading: "What you get", bullets: ["One", "Two", "Three"] },
      { template: "stat", value: "3x", label: "faster" },
      { template: "statement", text: "Bye for now." },
    ];
    const failed: string[] = [];
    let built = 0;
    for (const scene of last)
      for (let ms = 1500; ms <= 6000; ms += 50)
        for (const holdMs of [800, 900, 1000, 1100, 1200]) {
          const r = buildExplainer({ title: "T", holdMs, scenes: [{ template: "statement", text: "Hello.", folder: "a", durationMs: 3000 }, { ...scene, folder: "b", durationMs: ms }] });
          if (!r.ok) continue;
          built++;
          const issues = boardIssues(r.spec, { shots: [{ id: "a", startMs: 0, endMs: 3000, read: "Hello" }, { id: "b", startMs: 3000, endMs: 3000 + ms, read: "Bye" }], hookMs: 800, holdMs });
          if (issues.length) failed.push(`${String(scene.template)} ${ms} ms, hold ${holdMs}: ${issues.join(" | ")}`);
          // A push reads as one when its 3% take no less than 0.4 s.
          const push = r.spec.tracks.find((t) => t.target === "s2" && t.property === "scale");
          if (push && push.keyframes[1].t - push.keyframes[0].t < 400) failed.push(`${String(scene.template)} ${ms} ms, hold ${holdMs}: a push of ${push.keyframes[1].t - push.keyframes[0].t} ms`);
        }
    expect(built).toBeGreaterThan(2500);
    expect(failed).toEqual([]);
  });

  it("the last scene's length the reference asks for builds every template at its fullest with the longest hold (review 2, 2026-12-05)", () => {
    const said = /the last one at least ([\d.]+) s/.exec(reference);
    expect(said).not.toBeNull();
    const ms = Number(said![1]) * 1000;
    const fullest: Array<Record<string, unknown>> = [
      { template: "title", heading: "Try it today", sub: "Free for a month" },
      { template: "steps", heading: "Four steps", steps: [1, 2, 3, 4].map((n) => ({ icon: "check", label: `Step ${n}`, text: "What happens here." })) },
      { template: "bullets", heading: "What you get", bullets: ["One", "Two", "Three", "Four", "Five"] },
      { template: "stat", value: "3x", label: "faster than by hand" },
      { template: "statement", text: "Set it up once. Then forget about it." },
    ];
    for (const scene of fullest) expect([scene.template, errorsOf({ title: "T", holdMs: STORYBOARD_LIMITS.maxHoldMs, scenes: [{ template: "title", heading: "Hello", folder: "a", durationMs: 3000 }, { ...scene, folder: "b", durationMs: ms }] })]).toEqual([scene.template, []]);
  });

  it("refuses two scenes in one folder", () => {
    expect(errorsOf({ title: "T", scenes: [{ template: "statement", text: "A.", folder: "a" }, { template: "statement", text: "B.", folder: "a" }] })).toEqual(['scenes[1].folder "a" is also the folder of scenes[0]: one folder per scene.']);
    expect(errorsOf({ title: "T", scenes: [{ template: "statement", text: "A.", folder: " " }] })).toEqual(["scenes[0].folder must be a folder name."]);
  });

  it("names every part after its scene, as the reference promises", () => {
    const ids = new Set(build(exampleCall()).elements.map((e) => e.id));
    const promised = /Its parts are named after it: ([^\n]+)\./.exec(reference)![1].match(/`([^`]+)`/g)!.map((s) => s.slice(1, -1));
    expect(promised.length).toBeGreaterThan(10);
    for (const id of promised) expect([id, ids.has(id)]).toEqual([id, true]);
  });

  it("shows one scene at a time: each fades in at its start and out at its end", () => {
    const spec = build(exampleCall());
    const tl = compileTimeline(spec);
    const visible = (ms: number): string[] => ["s1", "s2", "s3", "s4", "s5"].filter((id) => (snapshotAt(tl, ms)[id].opacity as number) > 0.05);
    expect(visible(1500)).toEqual(["s1"]);
    expect(visible(3000)).toEqual([]); // the cut between scenes: neither is showing
    expect(visible(6000)).toEqual(["s2"]);
    expect(visible(11_000)).toEqual(["s3"]);
    expect(visible(15_000)).toEqual(["s4"]);
    expect(visible(21_000)).toEqual(["s5"]); // the last scene stays up
  });

  it("brings steps in one after another and draws their icons", () => {
    const spec = build(exampleCall());
    const tl = compileTimeline(spec);
    const at = (ms: number) => snapshotAt(tl, ms);
    const firstIn = (id: string): number => spec.tracks.find((t) => t.target === id && t.property === "opacity")!.keyframes[0].t;
    expect(firstIn("s2-step1-label")).toBeLessThan(firstIn("s2-step2-label"));
    expect(firstIn("s2-step2-label")).toBeLessThan(firstIn("s2-step3-label"));
    expect(at(3100)["s2-step1-icon"].draw).toBe(0);
    expect(at(9000)["s2-step3-icon"].draw).toBe(1);
    expect(spec.elements.find((e) => e.id === "s2-step2-icon")).toMatchObject({ type: "icon", icon: "bolt", parent: "s2" });
  });

  it("lays everything out inside the frame, with steps in equal columns", () => {
    const spec = build(exampleCall());
    for (const el of spec.elements) {
      const p = el.props ?? {};
      const x = p.x as number;
      const w = (p.width as number) ?? 0;
      expect([el.id, x >= 0 && x + w <= 1280]).toEqual([el.id, true]);
      expect([el.id, (p.y as number) >= 0 && (p.y as number) < 720]).toEqual([el.id, true]);
    }
    const centers = [1, 2, 3].map((n) => {
      const p = spec.elements.find((e) => e.id === `s2-step${n}-icon`)!.props!;
      return (p.x as number) + (p.width as number) / 2;
    });
    expect(centers[1] - centers[0]).toBeCloseTo(centers[2] - centers[1], 0);
    expect(centers[1]).toBeCloseTo(640, 0);
  });

  it("puts each scene's narration at its start", () => {
    const spec = build(exampleCall());
    expect(spec.narration).toEqual([
      { t: 300, text: "Here is how sync keeps your files up to date." },
      { t: 3300, text: "Connect your devices, let changes upload as you work, and everyone sees the latest version." },
    ]);
    expect(build({ title: "Quiet", scenes: [{ template: "statement", text: "No narration here." }] }).narration).toBeUndefined();
  });

  it("scales the layout with the frame and takes a light theme and an accent", () => {
    const spec = build({ title: "Tall", theme: "light", accent: "#ff5500", width: 1080, height: 1920, scenes: [{ template: "stat", value: "42%", label: "of teams ship faster" }] });
    expect(spec.meta).toMatchObject({ width: 1080, height: 1920, background: "#ffffff" });
    const value = spec.elements.find((e) => e.id === "s1-value")!;
    expect(value.props).toMatchObject({ color: "#ff5500", fontSize: Math.round((168 * 1080) / 1280) });
    expect((value.props!.x as number) + (value.props!.width as number)).toBeLessThanOrEqual(1080);
  });

  it("offers each documented template, and the reference documents each one", () => {
    for (const t of EXPLAINER_TEMPLATES) expect(reference).toContain(`| \`${t}\` |`);
    const one: Record<string, unknown> = {
      title: { template: "title", heading: "Hello" },
      steps: { template: "steps", steps: [{ label: "One" }, { label: "Two" }] },
      bullets: { template: "bullets", heading: "List", bullets: ["a"] },
      stat: { template: "stat", value: "9", label: "things" },
      statement: { template: "statement", text: "Done." },
    };
    for (const t of EXPLAINER_TEMPLATES) expect([t, errorsOf({ title: "T", scenes: [one[t]] })]).toEqual([t, []]);
    // A step with no icon gets a check mark.
    expect(build({ title: "T", scenes: [one.steps] }).elements.find((e) => e.id === "s1-step1-icon")?.icon).toBe("check");
  });

  it("refuses bad input with the path and the limit, and never shrinks text silently", () => {
    expect(errorsOf("nope")).toEqual(["The explainer must be an object with title and scenes."]);
    expect(errorsOf({ title: "T", scenes: [] })).toEqual(["scenes must be a list of 1 or more scenes."]);
    const errs = errorsOf({
      title: "",
      theme: "neon",
      accent: "purple",
      scenes: [
        { template: "wipe" },
        { template: "title" },
        { template: "steps", steps: [{ label: "Only one" }] },
        { template: "steps", steps: [{ label: "A label that is far too long to fit", icon: "unicorn" }, { label: "B" }] },
        { template: "bullets", heading: "H", bullets: ["x".repeat(EXPLAINER_LIMITS.bullet + 1)] },
        { template: "stat", value: "1", label: "ok", durationMs: 200 },
      ],
    });
    const all = errs.join("\n");
    expect(all).toMatch(/^title is required\./m);
    expect(all).toMatch(/theme must be "dark" or "light"\./);
    expect(all).toMatch(/accent must be a color like/);
    expect(all).toMatch(/scenes\[0\]\.template must be one of: title, steps, bullets, stat, statement\./);
    expect(all).toMatch(/scenes\[1\]\.heading is required\./);
    expect(all).toMatch(/scenes\[2\]\.steps must have 2 to 4 steps\./);
    expect(all).toMatch(/scenes\[3\]\.steps\[0\]\.label is 35 characters; the limit is 22\./);
    expect(all).toMatch(/scenes\[3\]\.steps\[0\]\.icon must be a built-in icon name \(check, /);
    expect(all).toMatch(/scenes\[4\]\.bullets\[0\] is 91 characters; the limit is 90\./);
    expect(all).toMatch(/scenes\[5\]\.durationMs must be from 1500 to 20000\./);
  });

  it("the reference states the same limits the builder enforces", () => {
    const row = (t: string): string => reference.split("\n").find((l) => l.startsWith(`| \`${t}\` |`)) ?? "";
    expect(row("title")).toContain(`\`heading\` (required, ${EXPLAINER_LIMITS.heading})`);
    expect(row("title")).toContain(`\`sub\` (${EXPLAINER_LIMITS.sub})`);
    expect(row("steps")).toContain(`"label" (required, ${EXPLAINER_LIMITS.stepLabel}), "text" (${EXPLAINER_LIMITS.stepText})`);
    expect(row("bullets")).toContain(`each ${EXPLAINER_LIMITS.bullet})`);
    expect(row("stat")).toContain(`\`value\` (required, ${EXPLAINER_LIMITS.value}), \`label\` (required, ${EXPLAINER_LIMITS.label})`);
    expect(row("statement")).toContain(`\`text\` (required, ${EXPLAINER_LIMITS.statement})`);
    expect(reference).toContain(`\`say\` (narration, ${EXPLAINER_LIMITS.say})`);
    expect(reference).toContain(`\`durationMs\` (${EXPLAINER_LIMITS.minSceneMs} to ${EXPLAINER_LIMITS.maxSceneMs})`);
    for (const icon of ["link", "bolt", "rocket"]) expect(ICON_NAMES).toContain(icon);
  });
});

describe("the render check samples short-lived elements", () => {
  it("measures at every keyframe, so an element shown for one scene is seen", () => {
    const spec = build(exampleCall());
    const times = sampleTimes(spec);
    expect(times[0]).toBe(0);
    expect(times[times.length - 1]).toBe(21_000);
    expect(times.length).toBeLessThanOrEqual(60);
    expect([...times]).toEqual([...times].sort((a, b) => a - b));
    // Every scene, however short, has at least one instant where it is fully showing.
    const tl = compileTimeline(spec);
    for (const id of ["s1", "s2", "s3", "s4", "s5"]) expect([id, times.some((t) => (snapshotAt(tl, t)[id].opacity as number) > 0.95)]).toEqual([id, true]);
  });

  it("a flash between two even samples is still caught", () => {
    const spec = starterSpec("Flash");
    spec.meta.durationMs = 3000;
    spec.elements.push({ id: "flash", type: "shape", shape: "rect", props: { x: 10, y: 10, width: 50, height: 50, fill: "#ffffff", opacity: 0 } });
    spec.tracks.push({ target: "flash", property: "opacity", keyframes: [{ t: 1010, value: 0 }, { t: 1130, value: 1 }, { t: 1240, value: 0 }] });
    expect(sampleTimes(spec)).toContain(1130);
  });
});

describe("mograph_build_explainer", () => {
  function host() {
    let spec: MographSpec = starterSpec("Start");
    const commits: string[] = [];
    const h: MographToolHost = {
      getSpec: () => spec,
      commitSpec: (s, label) => {
        spec = s;
        commits.push(label);
      },
      listAssets: () => [],
      renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
      onCheck: () => {},
    };
    return { h, commits, current: () => spec };
  }
  const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);

  it("builds, saves and checks the explainer through the same path as any spec", async () => {
    const { h, commits, current } = host();
    const gen = newGenerationState();
    const tools = makeMographTools(h, () => gen, { vision: false });
    const out = text(await tools.mograph_build_explainer.run(exampleCall() as never, ""));
    expect(out).toMatch(/^Saved \(first version of this request\)/);
    expect(out).toMatch(/Render check passed/);
    expect(commits).toEqual(["Agent version"]);
    expect(current().kind).toBe("explainer");
    expect(gen.writes).toBe(1);
    // A refinement afterwards is a fix pass like any other write.
    const patched = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/meta/title", value: "Sync, explained" }] }, ""));
    expect(patched).toMatch(/^Saved \(fix pass 1 of 3\)/);
  });

  it("refuses a bad scene list without saving or spending a fix pass", async () => {
    const { h, commits } = host();
    const gen = newGenerationState();
    const tools = makeMographTools(h, () => gen, { vision: false });
    const out = text(await tools.mograph_build_explainer.run({ title: "T", reason: "A process in steps.", scenes: [{ template: "steps", steps: [{ label: "One" }] }] }, ""));
    expect(out).toMatch(/^Not built: fix these and call the tool again/);
    expect(out).toMatch(/1\. scenes\[0\]\.steps must have 2 to 4 steps\./);
    expect(commits).toEqual([]);
    expect(gen.writes).toBe(0);
    expect(gen.rejected).toBe(1);
  });

  it("accepts the scene list as JSON text (some models send it that way)", async () => {
    const { h, current } = host();
    const tools = makeMographTools(h, newGenerationState.bind(null), { vision: false });
    await tools.mograph_build_explainer.run({ title: "As text", reason: "One idea, told in a sentence.", scenes: JSON.stringify([{ template: "statement", text: "Hello." }]) }, "");
    expect(current().meta.title).toBe("As text");
    // And a reason that says nothing is refused under the name the tool uses for it.
    expect(text(await tools.mograph_build_explainer.run({ title: "T", reason: "r", scenes: [{ template: "statement", text: "Hello." }] }, ""))).toMatch(/1\. reason must say in a sentence why an explainer fits the request\./);
  });
});
