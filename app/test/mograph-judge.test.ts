/**
 * The judge of a live Mograph run (scripts/mograph-judge.mjs): each spec check passes on a video built to its
 * storyboard and fails on one that breaks it, the GSAP times are the app's own, the CLI (which bundles the app's
 * code with esbuild) agrees with the TypeScript modules, the live-run checks read their measurements right, and
 * the user's old pre-gate Metro project (read only, when present) fails on folders, exit length and hold.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCustomEase, planGsap, resolveGsap, tweenTargets, type GsapBlock } from "../src/shared/mograph/gsap-block";
import { liveSpans } from "../src/shared/mograph/span";
import { offElements, splitUnits, validateSpec, type MographSpec } from "../src/shared/mograph/spec";
import { BOARD_SKILLS } from "../src/shared/mograph/storyboard";

const judgeFile = path.resolve(__dirname, "../scripts/mograph-judge.mjs");
// A path in a variable: the script has no type declarations, and the test does not need them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const J: any = await import(/* @vite-ignore */ judgeFile);
const lib = { planGsap, resolveGsap, tweenTargets, parseCustomEase, liveSpans, offElements, splitUnits };
const OLD_METRO = "C:/Users/degro/AppData/Roaming/cascade-app/mographs/mx9pl6lj-g45iyv.json";

interface Check {
  id: string;
  level: "FAIL" | "WARN";
  name: string;
  pass: boolean;
  detail: string;
}

const board = () => ({
  shots: [
    { id: "open", startMs: 0, endMs: 2000, read: "Night buses are back" },
    { id: "proof", startMs: 2000, endMs: 4000, read: "Every 15 minutes" },
    { id: "end", startMs: 4000, endMs: 6000, read: "Plan your ride" },
  ],
  hookMs: 600,
  holdMs: 1000,
  style: "Ink #101418, amber #f5c518, paper #e8e6e3; titles 64 px; entrances 450 ms power3.out, exits 250 ms power2.in.",
});

/** A video built to board(): a folder per shot, out-eased entrances, shorter in-eased exits, a 1 s hold, a hook at 0.6 s. */
function good(): MographSpec {
  return {
    version: 1,
    kind: "2d",
    approach: { id: "recreate-html", reason: "Type and shapes only." },
    meta: { title: "Night buses", width: 1280, height: 720, fps: 30, durationMs: 6000, background: "#101418" },
    folders: { open: { in: 0, out: 2000 }, proof: { in: 2000, out: 4000 }, end: { in: 4000 } },
    elements: [
      { id: "bg", type: "shape", shape: "rect", props: { width: 1280, height: 720, fill: "#101418" } },
      { id: "grain", type: "shape", shape: "rect", props: { width: 1280, height: 720, fill: "#ffffff", opacity: 0.05 } },
      { id: "dust", type: "particles", preset: "dust" },
      { id: "title", type: "text", text: "Night buses are back", folder: "open", props: { x: 100, y: 200, fontSize: 64, color: "#e8e6e3" } },
      { id: "sub", type: "text", text: "Line N4", folder: "open", props: { x: 100, y: 300 } },
      { id: "stat", type: "text", text: "Every 15 minutes", folder: "proof", props: { x: 100, y: 200 } },
      { id: "bar", type: "shape", shape: "rect", folder: "proof", props: { x: 100, y: 320, width: 400, height: 12, fill: "#f5c518" } },
      { id: "cta", type: "text", text: "Plan your ride", folder: "end", props: { x: 100, y: 200 } },
      { id: "logo", type: "shape", shape: "ellipse", folder: "end", props: { x: 900, y: 200, width: 120, height: 120, fill: "#f5c518" } },
    ],
    tracks: [
      { target: "title", property: "opacity", keyframes: [{ t: 100, value: 0 }, { t: 600, value: 1, ease: "outCubic" }, { t: 1650, value: 1 }, { t: 1900, value: 0, ease: "inCubic" }] },
      { target: "title", property: "y", keyframes: [{ t: 100, value: 240 }, { t: 600, value: 200, ease: "outCubic" }] },
      { target: "sub", property: "opacity", keyframes: [{ t: 300, value: 0 }, { t: 800, value: 1, ease: "outQuart" }, { t: 1700, value: 1 }, { t: 1950, value: 0, ease: "inQuad" }] },
      { target: "cta", property: "opacity", keyframes: [{ t: 4100, value: 0 }, { t: 4550, value: 1, ease: "outCubic" }] },
      { target: "cta", property: "scale", keyframes: [{ t: 4550, value: 1 }, { t: 5000, value: 1.05, ease: { type: "bezier", x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 } }] },
      { target: "logo", property: "opacity", keyframes: [{ t: 4200, value: 0 }, { t: 4600, value: 1, ease: { type: "spring", stiffness: 180, damping: 14 } }] },
      // Ambient: grain by its name, particles by their type. Neither is a move.
      { target: "grain", property: "opacity", keyframes: [{ t: 0, value: 0.04 }, { t: 6000, value: 0.08, ease: { type: "irregular", steps: 40, seed: 3 } }] },
      { target: "dust", property: "opacity", keyframes: [{ t: 0, value: 0.5 }, { t: 6000, value: 0.6 }] },
    ],
    gsap: {
      labels: { proof: 2.1 },
      eases: { settle: { custom: "0.2,0.8,0.3,1" }, drop: { custom: "M0,0 C0.6,0 0.9,0.4 1,1" }, nudge: { wiggle: { wiggles: 2, type: "easeOut" } } },
      tweens: [
        { target: "stat", from: { opacity: 0, y: 230 }, duration: 0.45, ease: "power3.out", position: "proof" },
        { target: "bar", from: { opacity: 0, x: 60 }, duration: 0.45, ease: "settle", position: "<0.1" },
        { target: "stat", to: { opacity: 0 }, duration: 0.25, ease: "power2.in", position: 3.7 },
        { target: "bar", to: { opacity: 0 }, duration: 0.25, ease: "drop", position: "<" },
        { target: "logo", to: { rotate: 8 }, duration: 0.8, ease: "nudge", position: 4.2 },
      ],
    },
  };
}

const judge = (spec: MographSpec, b: unknown = board()): Check[] => J.judgeSpec(spec, b, lib);
const byId = (checks: Check[], id: string): Check => {
  const c = checks.find((x) => x.id === id);
  if (!c) throw new Error(`no check ${id} in ${checks.map((x) => x.id).join(", ")}`);
  return c;
};
const track = (spec: MographSpec, target: string, property: string) => {
  const t = spec.tracks.find((x) => x.target === target && x.property === property);
  if (!t) throw new Error(`no ${target} ${property} track`);
  return t;
};
const tween = (spec: MographSpec, i: number) => spec.gsap!.tweens[i];

describe("the spec checks on a video built to its storyboard", () => {
  it("the fixture is a valid spec", () => {
    const r = validateSpec(good());
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("passes every check", () => {
    const checks = judge(good());
    expect(checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
    expect(checks.map((c) => c.id)).toEqual(["folders", "timings", "hook", "hold", "eases", "style", "palette", "avoid-linear", "avoid-bounce", "avoid-glow", "avoid-particles"]);
    expect(checks.every((c) => ["FAIL", "WARN"].includes(c.level))).toBe(true);
    expect(byId(checks, "hook").detail).toContain("lands at 600 ms");
    expect(byId(checks, "hold").detail).toMatch(/^1 s still/);
    expect(byId(checks, "eases").detail).toContain("Entrances 6 (6 out), median 450 ms; exits 4 (4 in), median 250 ms");
  });
});

describe("folders", () => {
  it("fails when a shot has no folder, and when too few of its objects are filed", () => {
    const s = good();
    delete s.folders!.proof;
    for (const el of s.elements) if (el.folder === "proof") delete el.folder;
    const c = byId(judge(s), "folders");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("No folder with an object: proof");
    expect(c.detail).toContain("Filed: 4 of 6");
    expect(c.detail).toContain("unfiled: stat, bar");
  });
  it('matches a folder named "Shot N" when none has the shot\'s id', () => {
    const s = good();
    s.folders!["Shot 2 Proof"] = s.folders!.proof;
    delete s.folders!.proof;
    for (const el of s.elements) if (el.folder === "proof") el.folder = "Shot 2 Proof";
    const c = byId(judge(s), "folders");
    expect(c.pass).toBe(true);
    expect(c.detail).toContain('proof → "Shot 2 Proof" (by name)');
  });
  it("counts an object inside another as filed in the outermost one's folder", () => {
    const s = good();
    s.elements.push({ id: "badge", type: "shape", shape: "rect", parent: "bar", props: { width: 40, height: 40, fill: "#f5c518" } });
    expect(byId(judge(s), "folders").detail).toContain("Filed: 7 of 7");
  });
  it("fails with no storyboard", () => {
    expect(byId(judge(good(), null), "folders").pass).toBe(false);
  });
});

describe("timings", () => {
  it("allows 250 ms at the start, not more", () => {
    const s = good();
    s.folders!.proof = { in: 2250, out: 4000 };
    expect(byId(judge(s), "timings").pass).toBe(true);
    s.folders!.proof = { in: 2260, out: 4000 };
    const c = byId(judge(s), "timings");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("proof starts 260 ms late");
  });
  it("allows an end 250 ms early to 400 ms late", () => {
    const s = good();
    s.folders!.open = { in: 0, out: 2400 };
    expect(byId(judge(s), "timings").pass).toBe(true);
    s.folders!.open = { in: 0, out: 2410 };
    expect(byId(judge(s), "timings").detail).toContain("open ends 410 ms late");
    s.folders!.open = { in: 0, out: 1740 };
    expect(byId(judge(s), "timings").detail).toContain("open ends 260 ms early");
  });
  it("needs the last shot to run to the end, and the video as long as the board", () => {
    const s = good();
    s.folders!.end = { in: 4000, out: 5800 };
    expect(byId(judge(s), "timings").detail).toContain("the last shot, ends at 5800");
    const longer = good();
    longer.meta.durationMs = 6500;
    expect(byId(judge(longer), "timings").detail).toContain("the video is 6.5 s, the board 6 s");
  });
  it("times a folder with no in/out by its objects", () => {
    const s = good();
    delete s.folders!.proof;
    const c = byId(judge(s), "timings");
    expect(c.detail).toMatch(/proof 2100-3950 \(board 2000-4000, by its objects\)/);
    expect(c.pass).toBe(true);
  });
});

describe("hook", () => {
  it("fails when nothing lands by 1 s, whatever ambient motion or exit there is", () => {
    const s = good();
    track(s, "title", "opacity").keyframes.splice(0, 2, { t: 700, value: 0 }, { t: 1200, value: 1, ease: "outCubic" });
    track(s, "title", "y").keyframes = [{ t: 700, value: 240 }, { t: 1200, value: 200, ease: "outCubic" }];
    track(s, "sub", "opacity").keyframes.splice(0, 2, { t: 900, value: 0 }, { t: 1400, value: 1, ease: "outQuart" });
    // An ambient pulse and a cover fading away by 0.5 s are not the hook.
    s.elements.push({ id: "dip", type: "shape", shape: "rect", props: { width: 1280, height: 720, fill: "#000000" } });
    s.tracks.push({ target: "dip", property: "opacity", keyframes: [{ t: 0, value: 1 }, { t: 500, value: 0, ease: "outCubic" }] });
    s.tracks.push({ target: "grain", property: "scale", keyframes: [{ t: 0, value: 1 }, { t: 400, value: 1.02, ease: "outSine" }] });
    const c = byId(judge(s), "hook");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("Nothing that is not ambient lands by 1000 ms");
  });
  it("counts a gsap entrance by where the app resolves it", () => {
    const s = good();
    s.tracks = s.tracks.filter((t) => t.target !== "title" && t.target !== "sub");
    s.gsap!.labels = { proof: 2.1, intro: 0.3 };
    s.gsap!.tweens.push({ target: "title", from: { opacity: 0, y: 240 }, duration: 0.5, ease: "power3.out", position: "intro+=0.1" });
    const c = byId(judge(s), "hook");
    expect(c.pass).toBe(true);
    expect(c.detail).toContain("title opacity+y (entrance, gsap.tweens[5]) lands at 900 ms");
  });
});

describe("hold", () => {
  it("fails a hold shorter than 0.8 s and one longer than 1.2 s", () => {
    const short = good();
    track(short, "cta", "scale").keyframes[1].t = 5600;
    const c = byId(judge(short), "hold");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("0.4 s still at the end; the last motion is cta scale (tracks[4]), to 5600 ms");

    const long = good();
    long.tracks = long.tracks.filter((t) => !(t.target === "cta" && t.property === "scale"));
    long.gsap!.tweens.pop();
    const l = byId(judge(long), "hold");
    expect(l.pass).toBe(false);
    expect(l.detail).toMatch(/^1\.4 s still/);
  });
  it("reads the end of a gsap tween placed by a label, and of a stagger", () => {
    const s = good();
    s.gsap!.labels = { proof: 2.1, outro: 4.8 };
    s.gsap!.tweens.push({ target: "cta", to: { x: 120 }, duration: 0.3, ease: "power2.inOut", position: "outro+=0.2" });
    expect(byId(judge(s), "hold").detail).toContain("to 5300 ms");
    const staggered = good();
    staggered.elements.push({ id: "dots", type: "text", text: "a b c d", split: "words", folder: "end", props: { x: 100, y: 400 } });
    staggered.tracks.push({ target: "dots", property: "opacity", stagger: 100, keyframes: [{ t: 4500, value: 0 }, { t: 4900, value: 1, ease: "outCubic" }] });
    // The last of four words lands 300 ms after the first.
    expect(byId(judge(staggered), "hold").detail).toContain("dots opacity (tracks[8]), to 5200 ms");
  });
  it("leaves out loops, flicker and particles, but counts a cut", () => {
    const s = good();
    s.gsap!.tweens.push({ target: "logo", to: { y: 205 }, duration: 0.1, ease: "steps(1)", repeat: 59, yoyo: true, position: 0 });
    s.elements.push({ id: "lamp", type: "shape", shape: "ellipse", folder: "end", props: { width: 30, height: 30, fill: "#f5c518" } });
    s.tracks.push({ target: "lamp", property: "opacity", keyframes: [5000, 5150, 5300, 5450, 5600, 5750, 5900].map((t, i) => ({ t, value: i % 2 ? 0.4 : 1 })) });
    expect(byId(judge(s), "hold").pass).toBe(true);
    s.tracks.push({ target: "cta", property: "x", keyframes: [{ t: 5000, value: 100 }, { t: 5500, value: 140, ease: { type: "hold" } }] });
    expect(byId(judge(s), "hold").detail).toContain("cta x (tracks[9]), to 5500 ms");
  });
});

describe("eases", () => {
  it("fails in-eased entrances", () => {
    const s = good();
    track(s, "title", "opacity").keyframes[1].ease = "inCubic";
    track(s, "sub", "opacity").keyframes[1].ease = "inQuart";
    tween(s, 0).ease = "power2.in";
    const c = byId(judge(s), "eases");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("entrances out-eased 3/6");
  });
  it("fails out-eased exits", () => {
    const s = good();
    track(s, "title", "opacity").keyframes[3].ease = "outCubic";
    tween(s, 2).ease = "power2.out";
    expect(byId(judge(s), "eases").detail).toContain("exits in-eased 2/4");
  });
  it("fails exits as long as the entrances", () => {
    const s = good();
    track(s, "title", "opacity").keyframes[2].t = 1400;
    track(s, "sub", "opacity").keyframes[2].t = 1450;
    tween(s, 2).duration = 0.5;
    tween(s, 2).position = 3.45;
    tween(s, 3).duration = 0.5;
    const c = byId(judge(s), "eases");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("median exit 500 ms is not shorter than the median entrance 450 ms");
  });
  it("leaves a wiggle, a cover and flicker out of the count", () => {
    const s = good();
    s.elements.push({ id: "flash", type: "shape", shape: "rect", props: { width: 1280, height: 720, fill: "#ffffff" } });
    s.tracks.push({ target: "flash", property: "opacity", keyframes: [{ t: 1900, value: 0 }, { t: 2000, value: 1, ease: "inQuad" }, { t: 2200, value: 0, ease: "outQuad" }] });
    expect(byId(judge(s), "eases").detail).toContain("Entrances 6 (6 out)");
  });
});

describe("easeClass", () => {
  const cls = (e: unknown, own: Record<string, unknown> = {}) => J.easeClass(e, own, lib);
  it("reads track names, GSAP names and GSAP's bare names as .out", () => {
    expect([cls("outCubic"), cls("inQuad"), cls("inOutSine"), cls("outBack"), cls("linear"), cls(undefined)]).toEqual(["out", "in", "inOut", "out", "linear", "linear"]);
    expect([cls("power2.out"), cls("power3.in"), cls("expo.inOut"), cls("power2"), cls("back.out(1.7)"), cls("elastic.out(1, 0.3)"), cls("none"), cls("steps(4)")]).toEqual(["out", "in", "inOut", "out", "out", "out", "linear", "skip"]);
  });
  it("reads a Bezier by its control points, a spring as out, cuts as skip", () => {
    const bz = (x1: number, y1: number, x2: number, y2: number) => cls({ type: "bezier", x1, y1, x2, y2 });
    expect([bz(0, 0, 0.58, 1), bz(0.42, 0, 1, 1), bz(0.42, 0, 0.58, 1), bz(1 / 3, 1 / 3, 2 / 3, 2 / 3), bz(0.25, 0.1, 0.25, 1)]).toEqual(["out", "in", "inOut", "linear", "out"]);
    expect([cls({ type: "spring" }), cls({ type: "hold" }), cls({ type: "steps", steps: 4 }), cls({ type: "irregular", steps: 8 })]).toEqual(["out", "skip", "skip", "skip"]);
  });
  it("reads the spec's own curves by their data, and a wiggle as emphasis", () => {
    const own = { land: { custom: "M0,0 C0.1,0.9 0.2,1 0.5,1 C0.7,1 0.9,1 1,1" }, rise: { custom: "cubic-bezier(0.7, 0, 0.84, 0)" }, shake: { wiggle: { wiggles: 4 } }, bad: { custom: "M1,1" } };
    expect([cls("land", own), cls("rise", own), cls("shake", own), cls("bad", own)]).toEqual(["out", "in", "wiggle", "other"]);
  });
});

describe("style and the avoid-list (warnings)", () => {
  it("wants three hex colours and a duration in the style, and the spec to use them", () => {
    const b = board();
    expect(byId(judge(good(), { ...b, style: "Dark #101418 and amber #f5c518, 450 ms entrances." }), "style").pass).toBe(false);
    expect(byId(judge(good(), { ...b, style: "#101418 #f5c518 #e8e6e3, snappy." }), "style").pass).toBe(false);
    const palette = byId(judge(good(), { ...b, style: "#123456 #abcdef #fedcba, 300 ms." }), "palette");
    expect(palette.level).toBe("WARN");
    expect(palette.pass).toBe(false);
  });
  it("warns of linear motion that stops before the cut, not of a push that runs to it", () => {
    const s = good();
    s.tracks.push({ target: "bar", property: "width", keyframes: [{ t: 2700, value: 400 }, { t: 3200, value: 520 }] });
    const c = byId(judge(s), "avoid-linear");
    expect(c.level).toBe("WARN");
    expect(c.pass).toBe(false);
    expect(c.detail).toContain("bar width 2700-3200 ms");
    const push = good();
    push.tracks.push({ target: "stat", property: "scale", keyframes: [{ t: 2000, value: 1 }, { t: 4000, value: 1.1, ease: "linear" }] });
    expect(byId(judge(push), "avoid-linear").pass).toBe(true);
  });
  it("warns of two bounces, glow words and a third particle layer", () => {
    const s = good();
    track(s, "cta", "opacity").keyframes[1].ease = "outBounce";
    expect(byId(judge(s), "avoid-bounce").pass).toBe(true);
    tween(s, 0).ease = "elastic.out(1, 0.3)";
    expect(byId(judge(s), "avoid-bounce").pass).toBe(false);
    const twice = good();
    twice.tracks.push({ target: "logo", property: "y", keyframes: [{ t: 4200, value: 150 }, { t: 4500, value: 200, ease: "outBounce" }, { t: 4600, value: 190 }, { t: 4900, value: 200, ease: "outBounce" }] });
    expect(byId(judge(twice), "avoid-bounce").detail).toMatch(/^2: logo outBounce, logo outBounce/);
    s.elements.push({ id: "panel", type: "html", html: '<div class="p">Hi</div>', css: ".p { filter: drop-shadow(0 0 20px gold); } .glitch { }", props: { width: 200, height: 100 } });
    expect(byId(judge(s), "avoid-glow").detail).toContain("panel");
    s.elements.push({ id: "snow", type: "particles", preset: "snow" }, { id: "ash", type: "particles", preset: "ash" });
    expect(byId(judge(s), "avoid-particles").pass).toBe(false);
    expect(byId(judge(s), "avoid-particles").level).toBe("WARN");
  });
});

describe("GSAP times are the app's own", () => {
  const block: GsapBlock = {
    labels: { a: 0.4, b: 2 },
    defaults: { duration: 0.6 },
    tweens: [
      { target: "title", from: { opacity: 0 }, position: "a" },
      { target: "sub", from: { opacity: 0 }, duration: 0.3, position: "<0.2" },
      { target: "stat", to: { x: 40 }, position: ">" },
      { target: "bar", to: { x: 40 }, position: "+=0.5", stagger: 0.1 },
      { target: "cta", to: { x: 40 }, position: "-=0.2", repeat: 1, yoyo: true },
      { target: "logo", to: { x: 40 }, position: "b+=0.25" },
      { target: ["title", "sub"], to: { y: 10 }, stagger: { each: 0.15 }, position: "<" },
    ],
  };
  const spec = (): MographSpec => ({ ...good(), gsap: block });
  it("each motion starts and ends where resolveGsap puts its tween", () => {
    const s = spec();
    const { timings } = resolveGsap(block, new Map(s.elements.map((e) => [e.id, e])));
    const motions: Array<{ source: string; ref: string; startMs: number; endMs: number; landMs: number }> = J.analyse(s, lib).motions.filter((m: { source: string }) => m.source === "gsap");
    expect(motions.length).toBe(8);
    for (const m of motions) {
      const t = timings[Number(/\[(\d+)\]/.exec(m.ref)![1])];
      expect([m.startMs, m.endMs, m.landMs]).toEqual([t.start * 1000, t.end * 1000, (t.start + t.duration) * 1000]);
    }
  });
  it("the bundle the CLI loads gives the same timings as the TypeScript module", async () => {
    const bundled = await J.loadMographLib();
    const s = spec();
    const ids = new Map(s.elements.map((e) => [e.id, e]));
    expect(bundled.resolveGsap(block, ids)).toEqual(resolveGsap(block, ids));
    expect(J.judgeSpec(s, board(), bundled)).toEqual(J.judgeSpec(s, board(), lib));
  });
  it("the CLI judges a stored project as the module does, and exits 1 on a failed FAIL", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-judge-test-"));
    try {
      const rev = { ...board(), rev: 1, at: "2026-12-05T00:00:00.000Z", by: "agent" };
      const fine = path.join(dir, "fine.json");
      fs.writeFileSync(fine, JSON.stringify({ title: "Night buses", spec: good(), storyboard: { status: "approved", revisions: [rev], approved: rev, built: rev } }));
      const ok = spawnSync(process.execPath, [judgeFile, fine, "--json"], { encoding: "utf8", timeout: 60_000 });
      expect(ok.status, ok.stderr).toBe(0);
      const out = JSON.parse(ok.stdout);
      expect(out.boardFrom).toBe("the approved storyboard");
      expect(out.checks).toEqual(J.judgeProject({ spec: good(), storyboard: { approved: rev } }, lib).checks);

      const late = good();
      late.folders!.proof = { in: 2600, out: 4000 };
      const bad = path.join(dir, "bad.json");
      fs.writeFileSync(bad, JSON.stringify({ title: "Late", spec: late, display: [{ kind: "user", text: "Shot 1: 0:00-0:02 a\nShot 2: 0:02-0:04 b\nShot 3: 0:04-0:06 c" }] }));
      const no = spawnSync(process.execPath, [judgeFile, bad], { encoding: "utf8", timeout: 60_000 });
      expect(no.status).toBe(1);
      expect(no.stdout).toContain("judged against the Shot N lines of the first message (3 shots, 6000 ms)");
      expect(no.stdout).toMatch(/FAIL\s+folders/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("boardFromBrief", () => {
  it('reads "Shot N: m:ss-m:ss" lines, and nothing else', () => {
    const b = J.boardFromBrief("Intro\nShot 1: 0:00-0:02\nA page.\nShot 2: 0:02–0:04.5\nShot 3 - 0:04.5 to 1:00");
    expect(b.shots.map((s: { id: string; startMs: number; endMs: number }) => [s.id, s.startMs, s.endMs])).toEqual([
      ["shot-1", 0, 2000],
      ["shot-2", 2000, 4500],
      ["shot-3", 4500, 60000],
    ]);
    expect(J.boardFromBrief("Make a 5 second video")).toBeNull();
  });
});

describe("the live run's checks", () => {
  const BRIEF = "Shot 1: 0:00-0:02 x\nShot 2: 0:02-0:04 y\nShot 3: 0:04-0:06 z";
  const passing = () => ({
    source: { before: { "a.json": "1", "a/x.png": "2" }, after: { "a.json": "1", "a/x.png": "2" } },
    references: { assets: [{ name: "Ref 1.webp", width: 1920, height: 1280 }], want: [{ name: "Ref 1.webp", width: 1920, height: 1280 }] },
    brief: { text: BRIEF, sent: BRIEF },
    preApproval: [{ phase: "brief", specSame: true, agentVersions: 0, gated: [{ name: "mograph_set_spec", refused: true }] }],
    boards: [{ label: "v1", draft: board() }],
    changes: { mode: "changes", oldRev: 1, newRev: 2, specSame: true, agentVersions: 0 },
    approval: { at: "2026-12-05T10:00:00.000Z", agentVersionsAfter: 2, durationMs: 6000, boardMs: 6000 },
    readSkills: [
      { name: "motion:motion-graphics", phase: "brief", ok: true, beforeBoard: true },
      { name: "motion-design", phase: "brief", ok: true, beforeBoard: true },
      { name: "motion:gsap-core", phase: "approval", ok: true, beforeBoard: false },
    ],
    render: { lastWrite: "Saved (fix pass 1 of 3).\n...\n\nRender check passed at 9 instants (0, 500 ms)", issuesLeft: 0 },
    errors: { console: [] as string[], mainLog: [] as string[], stage: [] as string[] },
    requestLines: ["[mograph x] request to m: 3 messages, ...; 1 message from the user (1,547 characters, all whole); ..."],
    pixels: { hook: { share: 0.4, colors: 5000 }, hold: { from: 5250, to: 5950, share: 0.001 } },
    retakes: [{ t: 500, same: true }],
  });
  it("passes a clean run, one check per measurement", () => {
    const checks: Check[] = J.liveChecks(passing());
    expect(checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
    expect(checks.map((c) => c.id)).toEqual(["source-untouched", "references", "brief-sent", "no-spec-before-approval", "board-matches-brief", "changes", "spec-after-approval", "read-motion-skill", "render-check", "no-errors", "brief-whole", "hook-pixels", "hold-pixels", "stills-repeat"]);
    expect(checks.every((c) => c.level === "FAIL")).toBe(true);
    expect(J.liveChecks({})).toEqual([]);
  });
  it("fails each check on what it measures", () => {
    const x = passing();
    x.source.after["a/x.png"] = "3";
    x.references.assets = [{ name: "Ref 1.webp", width: 960, height: 640 }];
    x.brief.sent = BRIEF.slice(0, 20);
    x.preApproval[0].gated[0].refused = false;
    x.boards = [{ label: "v1", draft: { ...board(), shots: board().shots.map((s, i) => (i === 1 ? { ...s, endMs: 4200 } : i === 2 ? { ...s, startMs: 4200 } : s)) } }];
    x.changes.newRev = 1;
    x.approval.agentVersionsAfter = 0;
    x.readSkills = [{ name: "mograph", phase: "brief", ok: true, beforeBoard: true }];
    x.render.issuesLeft = 1;
    x.errors.stage = ["[mograph-stage] boom"];
    x.requestLines = ["[mograph x] request to m: 1 message from the user (900 characters, 1 shortened)"];
    x.pixels.hook.share = 0.01;
    x.pixels.hold.share = 0.2;
    x.retakes = [{ t: 500, same: false }];
    const checks: Check[] = J.liveChecks(x);
    expect(checks.filter((c) => c.pass).map((c) => c.id)).toEqual([]);
    expect(byId(checks, "board-matches-brief").detail).toContain("proof 2000-4200, the brief's shot 2 2000-4000");
    expect(byId(checks, "source-untouched").detail).toContain("a/x.png");
  });
  it("read-motion-skill: both motion skills read, without an error, before the first storyboard was saved (2026-12-06)", () => {
    expect(J.BOARD_SKILLS).toEqual([...BOARD_SKILLS]);
    const judge = (readSkills: Array<Record<string, unknown>>): Check => byId(J.liveChecks({ readSkills }), "read-motion-skill");
    const ok = { phase: "brief", ok: true, beforeBoard: true };
    expect(judge([{ name: "motion:motion-graphics", ...ok }, { name: "motion:motion-design", ...ok }])).toMatchObject({ level: "FAIL", pass: true });
    // One of them only, or read after the board was saved, or a read that failed, or a reference file: not enough.
    for (const second of [
      null,
      { name: "motion:motion-design", ...ok, beforeBoard: false },
      { name: "motion:motion-design", ...ok, ok: false },
      { name: "motion:motion-design", file: "references/x.md", ...ok },
      { name: "motion:gsap-core", ...ok },
    ]) {
      const c = judge([{ name: "motion:motion-graphics", ...ok }, ...(second ? [second] : [])]);
      expect([second, c.pass, c.detail]).toEqual([second, false, expect.stringContaining("Not read before the first saved storyboard: motion:motion-design.")]);
    }
    expect(judge([]).detail).toContain("No read_skill call.");
  });

  it("reorder: no model request, and the order comes back", () => {
    const ok: Check[] = J.liveChecks({ changes: { mode: "reorder", changedOrder: true, restored: true, newRequests: 0, costsGrew: false } });
    expect(ok.map((c) => [c.id, c.pass])).toEqual([["reorder", true]]);
    expect(J.liveChecks({ changes: { mode: "reorder", changedOrder: true, restored: true, newRequests: 1, costsGrew: true } })[0].pass).toBe(false);
  });
});

describe("the user's old pre-gate Metro project (read only)", () => {
  it.skipIf(!fs.existsSync(OLD_METRO))("fails on folders, exit length and the hold", () => {
    const project = JSON.parse(fs.readFileSync(OLD_METRO, "utf8"));
    const { board: b, boardFrom, checks } = J.judgeProject(project, lib);
    expect(boardFrom).toBe("the Shot N lines of the first message");
    expect(b.shots.map((s: { startMs: number }) => s.startMs)).toEqual([0, 2000, 4000, 6000, 8000]);
    expect(byId(checks, "folders").pass).toBe(false);
    expect(byId(checks, "hold").pass).toBe(false);
    expect(byId(checks, "hold").detail).toMatch(/^0\.6 s still/);
    const eases = byId(checks, "eases");
    expect(eases.pass).toBe(false);
    expect(eases.detail).toMatch(/median exit \d+ ms is not shorter than the median entrance/);
    expect(J.failed(checks).length).toBeGreaterThanOrEqual(3);
  });
});
