/**
 * What the motion skills (`surface-skills/motion/`) teach, held to agree with itself and with the app, as the
 * review of 2026-12-05 left it. mograph-motion-skills.test.ts checks that they load and that their examples are
 * valid spec data.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { easeFn } from "../src/shared/mograph/easing.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import type { StoryboardDraft } from "../src/shared/mograph/storyboard.js";
import { boardIssues } from "../src/shared/mograph/storyboard-check.js";

const root = path.resolve(__dirname, "../surface-skills");
const motionDir = path.join(root, "motion");
const NAMES = ["motion-graphics", "motion-design", "gsap-core", "gsap-timeline", "gsap-utils", "gsap-plugins"];
const read = (name: string): string => fs.readFileSync(path.join(motionDir, `${name}.md`), "utf8").replace(/\r\n/g, "\n");
/** The json blocks of a file. */
const codeBlocks = (text: string): Array<{ lang: string; body: string }> => [...text.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => ({ lang: "json", body: m[1] }));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTween = (v: unknown): boolean => isObj(v) && "target" in v && ("to" in v || "from" in v || "flip" in v);
/** A spec with the one element the wiggle example shakes. */
const host: MographSpec = {
  ...starterSpec("Motion skills"),
  elements: [{ id: "badge", type: "shape", shape: "rect", props: { x: 100, y: 400, width: 40, height: 40, fill: "#ffffff" } }],
  tracks: [],
  meta: { ...starterSpec("Motion skills").meta, durationMs: 20_000, fps: 30 },
};

describe("what the motion skills teach agrees with itself and with the app (review 2026-12-05)", () => {
  const all = (): Array<[string, string]> => [...NAMES.map((n): [string, string] => [`${n}.md`, read(n)]), ...["SKILL.md", "references/storyboard.md"].map((f): [string, string] => [f, fs.readFileSync(path.join(root, "mograph", f), "utf8")])];
  const design = (): string => read("motion-design");

  it("a shared `from` only for what every target shares: places are absolute", () => {
    expect(read("gsap-core")).toContain("Share one `from` only for what is the same for every target");
    expect(read("gsap-core")).toContain("Items stacked at different heights each need their own tween");
    expect(design()).toContain("a stacked list, each item at its own `y`, gets one tween per item, each from its own rest plus the offset");
    expect(design()).toContain("20-30 px from the left of its own place");
    expect(read("gsap-core")).not.toContain("put each one's resting place in its `props` and share one `from`");
    expect(read("gsap-plugins")).toContain("An array of targets shares one `to`: wiggle several at once only if they rest at the same value.");
  });

  it("the avoid-list is motion-graphics' own words, said once; the notices say so for the whole folder", () => {
    for (const item of ["lens flare", "neon glow", "RGB split"]) expect([item, design().includes(item)]).toEqual([item, false]);
    for (const name of NAMES.filter((n) => n !== "motion-graphics")) expect([name, read(name).includes("lens flare")]).toEqual([name, false]);
    expect(design()).toContain("is in `motion:motion-graphics`, section 4");
    expect(read("motion-graphics")).toMatch(/^## 4\. Avoid$/m);
    const notices = fs.readFileSync(path.join(motionDir, "_NOTICES.md"), "utf8");
    expect(notices).toContain("no file in this folder copies that skill's text");
    expect(notices).toContain("A word-for-word check of every file in this folder");
  });

  it("an overlap between shots is planned with the folders that would cut it", () => {
    expect(design()).toContain("end the outgoing folder after the cut by the overlap (the render check allows 0.5 s), or leave the overlapping pieces unfiled");
    expect(read("gsap-timeline")).toContain("an exit meant to overlap the next shot needs the folder's `out` that much later (at most 0.5 s)");
  });

  it("reading time is counted one way everywhere: from when the text has landed", () => {
    for (const [file, text] of all())
      for (const line of text.split("\n").filter((l) => /0\.3 s per word|300 ms for each word/.test(l))) expect([file, line, /land/.test(line)]).toEqual([file, line, true]);
    // The storyboard's example sizes each shot for its read: a reveal by words, then the reading time.
    const ref = fs.readFileSync(path.join(root, "mograph", "references", "storyboard.md"), "utf8");
    const board = JSON.parse(/```json\n([\s\S]*?)```/.exec(ref)![1]) as { shots: Array<{ id: string; startMs: number; endMs: number; read: string }> };
    for (const s of board.shots) {
      const reading = 1500 + 300 * s.read.split(/\s+/).length;
      expect([s.id, s.endMs - s.startMs >= reading + 600]).toEqual([s.id, true]);
    }
    expect(ref).toContain(`"night": { "out": ${board.shots[0].endMs} }, "route": { "in": ${board.shots[1].startMs}, "out": ${board.shots[1].endMs} }`);
    expect(read("gsap-timeline")).toContain("The title has landed at 0.74 s and starts to leave at 3.15 s: 2.41 s, and its 3 words need 2.4 s.");
  });

  it("a slow push that stops on screen eases; `none` only for motion still going at the cut", () => {
    let pushes = 0;
    for (const name of NAMES) {
      for (const line of read(name).split("\n").filter((l) => /push/.test(l) && /`none`/.test(l))) expect([name, line, /cut/.test(line)]).toEqual([name, line, true]);
      for (const b of codeBlocks(read(name))) {
        const doc = JSON.parse(b.body) as unknown;
        const tweens = (isObj(doc) && isObj(doc.gsap) ? (doc.gsap.tweens as unknown[]) : Array.isArray(doc) ? doc : []).filter(isTween) as Array<Record<string, unknown>>;
        for (const tw of tweens.filter((t) => isObj(t.to) && "scale" in t.to && !t.repeat)) {
          pushes++;
          expect([name, tw.target, tw.ease]).not.toEqual([name, tw.target, "none"]);
        }
      }
    }
    // (The photo's push in motion-design, at least.)
    expect(pushes).toBeGreaterThan(0);
  });

  it("the 1/3 rule counts a staggered group as one move, and the acts are not shots", () => {
    expect(design()).toContain("A staggered group (list items, cards, the words of a line) counts as one move.");
    expect(design()).not.toContain("at most a third move at once");
    expect(design()).not.toContain("Give each act one or more shots");
    expect(design()).toContain("Under about 10 s, merge acts into one or two shots");
  });

  it("overshoot: the Corporate example stays in Corporate's range, and every spring is as bouncy as the table says", () => {
    const style = design().split("\n").find((l) => l.startsWith("> Corporate.")) ?? "";
    expect(style).not.toMatch(/outBack per shot/);
    expect(style).toContain("a 3% settle curve, one per shot; one outBack, for the result only");
    const rows = design().split("\n").map((l) => /^\| ([^|]+) \| (\d+), (\d+) \| (?:about (\d+)%|none) \|$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
    expect(rows.length).toBe(4);
    for (const [, feel, k, c, said] of rows) {
      const f = easeFn({ type: "spring", stiffness: Number(k), damping: Number(c) });
      const peak = Math.max(...Array.from({ length: 2001 }, (_, i) => f(i / 2000)));
      const over = Math.max(0, (peak - 1) * 100);
      expect([feel, Math.abs(over - Number(said ?? 0)) <= 1]).toEqual([feel, true]);
      // Energetic's 15-20% is the most any personality takes.
      expect([feel, over <= 20]).toEqual([feel, true]);
    }
  });

  it("the 3-shot example ends as a storyboard asks: it keeps moving until the hold, then stands still for the hold only (review 2, 2026-12-05)", () => {
    const text = read("gsap-timeline");
    const example = text.slice(text.indexOf("## A 3-shot example"));
    const gsap = (JSON.parse(codeBlocks(example)[0].body) as { gsap: NonNullable<MographSpec["gsap"]> }).gsap;
    // The storyboard and the elements the example names (the two images drawn as shapes).
    const draft: StoryboardDraft = {
      shots: [
        { id: "hook", startMs: 0, endMs: 3500, read: "Metro at night" },
        { id: "route", startMs: 3500, endMs: 7000, read: "Your route, drawn" },
        { id: "close", startMs: 7000, endMs: 10500, read: "Ride with us" },
      ],
      hookMs: 600,
      holdMs: 1000,
    };
    const v = validateSpec({
      version: 1,
      kind: "2d",
      approach: { id: "explainer", reason: "Three short shots told with words and a line." },
      meta: { title: "Metro", width: 1280, height: 720, fps: 30, durationMs: 10_500, background: "#0d1117" },
      folders: { hook: { out: 3500 }, route: { in: 3500, out: 7000 }, close: { in: 7000 } },
      elements: [
        { id: "title", type: "text", folder: "hook", text: "Metro at night", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc" } },
        { id: "rule", type: "shape", shape: "rect", folder: "hook", props: { x: 100, y: 390, width: 400, height: 6, fill: "#2f81f7" } },
        { id: "map", type: "shape", shape: "rect", folder: "route", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#1b2330" } },
        { id: "line", type: "shape", shape: "path", d: "M 100 400 L 600 300 L 1100 420", folder: "route", props: { x: 0, y: 0, stroke: "#2f81f7", strokeWidth: 6 } },
        { id: "pin", type: "shape", shape: "ellipse", folder: "route", props: { x: 1090, y: 410, width: 20, height: 20, fill: "#e5534b" } },
        { id: "cta", type: "text", folder: "close", text: "Ride with us", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc" } },
        { id: "logo", type: "shape", shape: "rect", folder: "close", props: { x: 100, y: 420, width: 200, height: 60, fill: "#2f81f7" } },
      ],
      tracks: [],
      gsap,
    });
    if (!v.ok) throw new Error(v.errors.join("\n"));
    expect(boardIssues(v.spec, draft)).toEqual([]);
    // The rule is said where the ending is taught.
    expect(text).toContain("Until the hold, something of the last shot keeps moving: a slow push that ends as the hold begins. The video may stand still for 1.2 s at most");
    expect(fs.readFileSync(path.join(root, "mograph", "references", "storyboard.md"), "utf8")).toContain("Until the hold, something of the last shot keeps moving gently (a slow push or a settle): a still end longer than 1.2 s is refused.");
    expect(fs.readFileSync(path.join(root, "mograph", "SKILL.md"), "utf8")).toContain("but the last shot moves until then");
    expect(fs.readFileSync(path.join(root, "mograph", "references", "animation-tools.md"), "utf8")).toContain("or as a storyboard's hold begins (the last runs until it)");
  });

  it("the wiggle allowances the skills state for anticipate are the validator's", () => {
    // (÷ 11 let through counts the validator refuses, such as 8 in 3.7 s at 24 fps: review 2, 2026-12-05.)
    expect(read("gsap-plugins")).toContain("`wiggles` ≤ duration × fps ÷ 12.5 (at 30 fps, 1 s allows 2, 2 s 4, 3 s 7)");
    expect(read("gsap-utils")).toContain("`anticipate` bunches its swings after the wind-up: wiggles × 12.5 ≤ duration × fps.");
    expect(fs.readFileSync(path.resolve(__dirname, "../surface-skills/mograph/references/animation-tools.md"), "utf8")).toContain("wiggles ≤ duration × fps ÷ 12.5");
    const shake = (wiggles: number, duration: number, fps = 30): boolean =>
      validateSpec({ ...host, meta: { ...host.meta, fps }, gsap: { eases: { windup: { wiggle: { wiggles, type: "anticipate" } } }, tweens: [{ target: "badge", to: { rotate: 8 }, duration, ease: "windup" }] } }).ok;
    for (const [duration, most] of [[1, 2], [2, 4], [3, 7]]) expect([duration, shake(most, duration)]).toEqual([duration, true]);
    // Every count the rule allows passes, at every frame rate and length.
    const refused: string[] = [];
    for (const fps of [24, 25, 30, 50, 60])
      for (let duration = 0.5; duration <= 10; duration += 0.1) {
        const d = Math.round(duration * 10) / 10;
        for (let wiggles = 1; wiggles <= Math.min(30, Math.floor((d * fps) / 12.5)); wiggles++) if (!shake(wiggles, d, fps)) refused.push(`${wiggles} in ${d} s at ${fps} fps`);
      }
    expect(refused).toEqual([]);
  });
});
