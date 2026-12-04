/**
 * The animation libraries of the Mograph renderer (GSAP, Lottie, tsParticles,
 * three.js post-processing), as far as they can be checked without a browser:
 * what a spec may say, when each tween runs, what ships with the app, and that
 * a spec written before any of this still means what it meant.
 *
 * What a browser is needed for (letters, drawn lines, particles on a canvas,
 * bloom) is checked in the real app by scripts/mograph-verify-libs.mjs.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { gsap } from "gsap";
import { describe, expect, it } from "vitest";
import { sampleTimes } from "../src/shared/mograph/check.js";
import { addBuiltIn, newElementId, removeElements, setLayerFields } from "../src/shared/mograph/elements.js";
import { GSAP_DEFAULTS, gsapSteps, isGsapEase, planGsap, resolveGsap, type GsapBlock } from "../src/shared/mograph/gsap-block.js";
import { LIBRARY, LOTTIE_STARTERS, PARTICLE_PRESETS } from "../src/shared/mograph/library.js";
import { inspectLottie, tintLottie } from "../src/shared/mograph/lottie-file.js";
import { PARTICLE_DIRECTIONS, PARTICLE_LIMITS, particleCount, particleOptions, particleRegion, particleSteps, type PresetFile } from "../src/shared/mograph/particles.js";
import { POST_DEFAULTS, resolvePost } from "../src/shared/mograph/post.js";
import { describeSpec, starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";
import { missingStarters } from "../src/renderer/src/mograph-stage/lottie-layer.js";
import { missingPresets } from "../src/renderer/src/mograph-stage/particle-layer.js";

const app = path.resolve(__dirname, "..");
const libraryDir = path.join(app, "src/shared/mograph/library");
const readJson = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(libraryDir, rel), "utf8"));

/** A 2D spec with a title, a line, a marker and a small html board: something for every kind of tween. */
function base(): MographSpec {
  const spec = starterSpec("Libs");
  spec.meta.durationMs = 6000;
  spec.elements = [
    { id: "title", type: "text", text: "METRO", props: { x: 0, y: 90, width: 1280, fontSize: 120 } },
    { id: "route", type: "shape", shape: "path", d: "M 0 0 C 180 -140 320 160 520 20", props: { x: 160, y: 480, stroke: "#c8502a", strokeWidth: 6 } },
    { id: "train", type: "shape", shape: "rect", props: { x: 140, y: 468, width: 40, height: 24, fill: "#f2e6c4" } },
    { id: "board", type: "html", html: '<div class="row"><div data-part="a">A</div><div data-part="b">B</div></div>', css: ".row{display:flex}.open .row{flex-direction:column}", props: { x: 60, y: 560, width: 400, height: 120 } },
  ];
  spec.tracks = [];
  return spec;
}

const errorsOf = (spec: unknown): string[] => {
  const r = validateSpec(spec);
  return r.ok ? [] : r.errors;
};
const withGsap = (gsapBlock: unknown, change?: (s: MographSpec) => void): string[] => {
  const spec = base();
  change?.(spec);
  return errorsOf({ ...spec, gsap: gsapBlock });
};

describe("older specs", () => {
  it("a spec with none of the new fields is valid, has none of them added, and is described as before", () => {
    const spec = starterSpec("Old");
    const r = validateSpec(JSON.parse(JSON.stringify(spec)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec).toEqual(spec);
    expect("gsap" in r.spec || "post" in r.spec).toBe(false);
    expect(describeSpec(spec)).not.toMatch(/gsap|post-processing|particles|lottie/i);
    expect(resolvePost(spec.post)).toBeNull();
  });

  it("the spec version did not change: every new field is optional", () => {
    expect(starterSpec().version).toBe(1);
    const spec = base();
    spec.elements.push({ id: "dust", type: "particles", preset: "dust" }, { id: "tick", type: "lottie", src: "lottie:checkmark" });
    expect(errorsOf({ ...spec, gsap: { tweens: [{ target: "train", to: { x: 600 } }] } })).toEqual([]);
  });
});

describe("gsap block: what a spec may say", () => {
  it("accepts every kind of tween", () => {
    expect(
      withGsap({
        labels: { map: 1.6 },
        defaults: { duration: 0.6, ease: "power2.out" },
        tweens: [
          { target: "title", split: "chars", from: { opacity: 0, y: 60, rotate: -12 }, ease: "back.out(1.7)", stagger: 0.07, position: 0.2 },
          { target: "route", from: { drawSVG: "0%" }, duration: 2, position: "map" },
          { target: "train", from: { opacity: 0 }, duration: 0.3, position: "<" },
          { target: "train", to: { motionPath: { path: "route", autoRotate: true } }, duration: 2, position: "map" },
          { target: "board", flip: { parts: ["a", "b"], className: "open" }, duration: 0.8, position: ">" },
        ],
      })
    ).toEqual([]);
  });

  it("is in seconds, and says so when it is given milliseconds", () => {
    const errors = withGsap({ tweens: [{ target: "train", to: { x: 600 }, duration: 600, position: 1500 }] });
    expect(errors.join("\n")).toMatch(/seconds, not milliseconds/);
  });

  it("refuses what a video cannot do: endless repeats, tweens past the end, unknown eases", () => {
    expect(withGsap({ tweens: [{ target: "train", to: { x: 600 }, repeat: -1 }] }).join("\n")).toMatch(/-1 \(forever\) is not allowed/);
    expect(withGsap({ tweens: [{ target: "train", to: { x: 600 }, duration: 2, position: 5 }] }).join("\n")).toMatch(/ends at 7 s, after the end of the video \(6 s\)/);
    expect(withGsap({ tweens: [{ target: "train", to: { x: 600 }, ease: "outCubic" }] }).join("\n")).toMatch(/is not a GSAP ease/);
    expect(withGsap({ tweens: [{ target: "train", to: { x: 600 }, scrollTrigger: {} }] }).length).toBeGreaterThan(0);
  });

  it("uses the spec's own property names and points from GSAP's to them", () => {
    expect(withGsap({ tweens: [{ target: "train", to: { rotation: 90 } }] }).join("\n")).toMatch(/it is called "rotate" here/);
    expect(withGsap({ tweens: [{ target: "train", to: { autoAlpha: 0 } }] }).join("\n")).toMatch(/it is called "opacity" here/);
  });

  it("one property is animated by a track or by gsap, never both", () => {
    const errors = withGsap({ tweens: [{ target: "train", to: { x: 600 } }] }, (s) => {
      s.tracks = [{ target: "train", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 100 }] }];
    });
    expect(errors.join("\n")).toMatch(/animated by a track as well/);
  });

  it("a part that a flip moves cannot have a tween or a track of its own (it is measured once, at load)", () => {
    const flip = { target: "board", flip: { parts: ["a", "b"], className: "open" }, position: 2 };
    expect(withGsap({ tweens: [{ target: "board", part: "a", from: { opacity: 0 }, to: { opacity: 1 } }, flip] }).join("\n")).toMatch(/gsap\.tweens\[0\]: "board > a" is moved by the flip in gsap\.tweens\[1\]/);
    const tracked = withGsap({ tweens: [flip] }, (s) => {
      s.tracks = [{ target: "board", part: "b", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 500, value: 1 }] }];
    });
    expect(tracked.join("\n")).toMatch(/"board > b" has a part track/);
  });

  it("a text is split by its own field or by gsap, not both", () => {
    const errors = withGsap({ tweens: [{ target: "title", split: "chars", from: { opacity: 0 } }] }, (s) => {
      s.elements[0].split = "words";
    });
    expect(errors.join("\n")).toMatch(/already has "split"/);
  });
});

describe("gsap block: when each tween runs", () => {
  const block: GsapBlock = {
    labels: { map: 1.6 },
    defaults: { duration: 0.6 },
    tweens: [
      { target: "train", to: { x: 100 }, position: 0.2 },
      { target: "train", to: { y: 100 }, position: "<" },
      { target: "train", to: { rotate: 10 }, position: "<0.25" },
      { target: "train", to: { scale: 2 }, duration: 1 },
      { target: "train", to: { opacity: 0.5 }, position: "+=0.5", duration: 0.25 },
      { target: "route", to: { opacity: 0.5 }, position: "-=0.2" },
      { target: "route", to: { x: 5 }, position: "map" },
      { target: "route", to: { y: 5 }, position: "map+=0.3", duration: 0.2 },
      { target: "title", to: { x: 5 }, position: ">" },
      { target: "title", to: { y: 5 }, position: ">0.1", repeat: 2, yoyo: true, duration: 0.1 },
      { target: ["train", "route", "title"], to: { blur: 0 }, stagger: 0.1, position: 4 },
      // A staggered tween that repeats: GSAP repeats the whole sequence, not each target by itself.
      { target: ["train", "route", "title"], to: { opacity: 0.2 }, stagger: { each: 0.1 }, repeat: 3, yoyo: true, duration: 0.4, position: ">" },
      { target: ["train", "route"], to: { scaleX: 2 }, stagger: { amount: 0.3, from: "end" }, repeat: 1, duration: 0.2, position: ">0.1" },
      { target: "title", to: { scaleY: 2 }, duration: 0.2 },
    ],
  };

  it("resolves GSAP's position parameter exactly as GSAP does", () => {
    const { timings, errors } = resolveGsap(block, new Map(base().elements.map((e) => [e.id, e])));
    expect(errors).toEqual([]);
    // The same tweens on GSAP's own timeline, on plain objects.
    const tl = gsap.timeline({ paused: true });
    for (const [name, t] of Object.entries(block.labels ?? {})) tl.addLabel(name, t);
    const made = block.tweens.map((tw) => {
      const targets = (Array.isArray(tw.target) ? tw.target : [tw.target]).map(() => ({ v: 0 }));
      const tween = gsap.to(targets, { v: 1, duration: tw.duration ?? block.defaults?.duration ?? GSAP_DEFAULTS.duration, ...(tw.stagger !== undefined ? { stagger: tw.stagger } : {}), ...(tw.repeat ? { repeat: tw.repeat, yoyo: tw.yoyo === true } : {}) });
      tl.add(tween, tw.position);
      return tween;
    });
    made.forEach((tween, i) => {
      expect([i, timings[i].start]).toEqual([i, Math.round(tween.startTime() * 1e6) / 1e6]);
      expect([i, timings[i].end]).toEqual([i, Math.round(tween.endTime() * 1e6) / 1e6]);
    });
    expect(Math.max(...timings.map((t) => t.end))).toBeCloseTo(tl.duration(), 6);
    tl.kill();
  });

  it("reports a position it cannot place", () => {
    const byId = new Map(base().elements.map((e) => [e.id, e]));
    expect(resolveGsap({ tweens: [{ target: "train", to: { x: 1 }, position: "nowhere" }] }, byId).errors.join()).toMatch(/there is no label "nowhere"/);
    expect(resolveGsap({ tweens: [{ target: "train", to: { x: 1 }, position: "-=3" }] }, byId).errors.join()).toMatch(/before the start of the video/);
  });

  it("every ease the validator accepts is one GSAP really has, and the track names are not", () => {
    const names = ["none", "steps(12)", "back.out(1.7)", "elastic.out(1, 0.3)", ...["power1", "power2", "power3", "power4", "sine", "expo", "circ", "back", "elastic", "bounce"].flatMap((n) => [n, `${n}.in`, `${n}.out`, `${n}.inOut`])];
    for (const name of names) {
      expect([name, isGsapEase(name)]).toEqual([name, true]);
      const fn = gsap.parseEase(name);
      // "+ 0": some eases give -0 at the start.
      expect([name, typeof fn, fn(0) + 0, fn(1)]).toEqual([name, "function", 0, 1]);
    }
    for (const name of ["outCubic", "linear", "easeInOut", "power5.out", "wiggle"]) expect([name, isGsapEase(name)]).toEqual([name, false]);
  });

  it("an entrance holds its start values from the beginning; a later tween on the same thing waits its turn", () => {
    const plan = planGsap({ tweens: [{ target: "train", from: { opacity: 0 }, position: 1 }, { target: "train", from: { opacity: 0.5 }, position: 3 }, { target: "route", from: { opacity: 0 }, position: 2 }] }, base().elements);
    expect(plan.map((p) => p.heldFromStart)).toEqual([["opacity"], [], ["opacity"]]);
  });

  it("holds each property by itself: a card that was moved earlier still stays hidden until it fades in", () => {
    const plan = planGsap(
      {
        tweens: [
          { target: "train", to: { y: 300 }, position: 0 },
          { target: "train", from: { opacity: 0, y: 400 }, position: 2 },
          // Several targets: held only where this tween is first for every one of them.
          { target: ["route", "train"], from: { opacity: 0, scale: 0.5 }, position: 3 },
        ],
      },
      base().elements
    );
    expect(plan.map((p) => p.heldFromStart)).toEqual([[], ["opacity"], ["scale"]]);
  });

  it("counts the letters of a split text as a reader sees them: spaces are none, an emoji of several parts is one", () => {
    const units = (text: string): number => resolveGsap({ tweens: [{ target: "title", split: "chars", from: { opacity: 0 }, stagger: 0.1 }] }, new Map([["title", { id: "title", type: "text", text } as MographElement]])).timings[0].units;
    expect(units("METRO 2033")).toBe(9);
    expect(units("Go 👨‍👩‍👧 é")).toBe(4);
  });

  it("a layout change spread over its parts, and repeated, is as long as GSAP makes it", () => {
    const byId = new Map(base().elements.map((e) => [e.id, e]));
    const { timings } = resolveGsap({ tweens: [{ target: "board", flip: { parts: ["a", "b"], className: "open" }, duration: 0.6, stagger: 0.1, repeat: 1, position: 1 }] }, byId);
    // Two parts 0.1 s apart: one run is 0.7 s, and it runs twice.
    expect(timings[0]).toMatchObject({ start: 1, units: 2, end: 2.4 });
  });

  it("from the moment an element rides a path, nothing else moves it", () => {
    const ride = { target: "train", to: { motionPath: { path: "route", autoRotate: true } }, duration: 2, position: 1 };
    expect(withGsap({ tweens: [{ target: "train", to: { x: 300 }, duration: 0.5, position: 0 }, ride] })).toEqual([]);
    expect(withGsap({ tweens: [ride, { target: "train", to: { opacity: 0 }, duration: 0.5, position: 3.5 }] })).toEqual([]);
    expect(withGsap({ tweens: [ride, { target: "train", to: { x: 900 }, duration: 0.5, position: 4 }] }).join()).toMatch(/gsap\.tweens\[1\]: "train" rides a path from 1 s \(gsap\.tweens\[0\]\), which sets its x from then on/);
    expect(withGsap({ tweens: [ride, { target: "train", to: { rotate: 90 }, duration: 0.5, position: 4 }] }).join()).toMatch(/which sets its rotate from then on/);
    // A second ride is how it goes on.
    expect(withGsap({ tweens: [ride, { target: "train", to: { motionPath: { path: "M 680 500 L 1200 500" } }, duration: 1, position: 3.5 }] })).toEqual([]);
  });

  it("refuses path data GSAP would take for something else", () => {
    expect(withGsap({ tweens: [{ target: "train", to: { motionPath: { path: "MM 0 0" } }, duration: 1 }] }).join()).toMatch(/motionPath\.path must be SVG path data/);
    expect(withGsap({ tweens: [{ target: "train", to: { motionPath: { path: "0 0 L 10 10" } }, duration: 1 }] }).join()).toMatch(/motionPath\.path must be SVG path data/);
    expect(withGsap({ tweens: [{ target: "route", to: { morphSVG: "ML 0 0" }, duration: 1 }] }).join()).toMatch(/morphSVG must be SVG path data starting with M/);
    expect(withGsap({ tweens: [{ target: "train", to: { motionPath: { path: "route" } }, duration: 1 }] }, (s) => (s.elements[1].d = "ML 0 0 10 10")).join()).toMatch(/the "d" of "route" is not path data that can be followed/);
    // Closed shapes written tight are fine.
    expect(withGsap({ tweens: [{ target: "route", to: { morphSVG: "M0 0h10v10zM20 20h5v5z" }, duration: 1 }] })).toEqual([]);
  });

  it("a line that changes shape may still be drawn on by its own track", () => {
    const spec = base();
    spec.tracks = [{ target: "route", property: "draw", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 1 }] }];
    expect(errorsOf({ ...spec, gsap: { tweens: [{ target: "route", to: { morphSVG: "M 0 0 L 520 20" }, duration: 1, position: 2 }] } })).toEqual([]);
    expect(errorsOf({ ...spec, gsap: { tweens: [{ target: "route", from: { drawSVG: "0%" }, duration: 1, position: 2 }] } }).join()).toMatch(/use the track or drawSVG, not both/);
  });

  it("the editor's rows and the render check use the same times", () => {
    const block: GsapBlock = { tweens: [{ target: "title", split: "chars", from: { opacity: 0 }, stagger: 0.1, duration: 0.5, position: 1 }, { target: "route", from: { drawSVG: "0%" }, duration: 2 }] };
    const spec: MographSpec = { ...base(), gsap: block };
    const rows = gsapSteps(block, spec.elements);
    // "METRO": five letters, 0.1 s apart, each 0.5 s.
    expect(rows[0]).toMatchObject({ label: "title · each letter", startMs: 1000, endMs: 1900 });
    expect(rows[1]).toMatchObject({ label: "route · draws on", startMs: 1900, endMs: 3900 });
    const times = sampleTimes(spec);
    for (const t of [1000, 1900, 2900, 3900]) expect(times).toContain(t);
  });
});

describe("what ships with the app", () => {
  it("every starter animation and particle preset is a file, named in the manifest with its source and licence", () => {
    for (const kind of ["lottie", "particles"] as const) {
      const onDisk = fs.readdirSync(path.join(libraryDir, kind)).map((f) => `${kind}/${f}`).sort();
      expect(LIBRARY[kind].map((e) => e.file).sort()).toEqual(onDisk);
      for (const e of LIBRARY[kind]) {
        expect([e.id, e.source.length > 10, e.license.length > 10, e.what.length > 10]).toEqual([e.id, true, true, true]);
      }
    }
    expect(LOTTIE_STARTERS).toEqual(["loader", "checkmark", "sparkle", "arrow", "underline"]);
    expect(PARTICLE_PRESETS).toEqual(["dust", "embers", "snow", "ash"]);
  });

  it("the stage can load every one of them", () => {
    expect(missingStarters()).toEqual([]);
    expect(missingPresets()).toEqual([]);
  });

  it("every starter is a Lottie animation the app accepts, with the size and length the manifest gives", () => {
    for (const e of LIBRARY.lottie) {
      const info = inspectLottie(readJson(e.file));
      expect([e.id, info.ok]).toEqual([e.id, true]);
      if (!info.ok) continue;
      expect([e.id, [info.width, info.height], info.durationMs]).toEqual([e.id, e.size, e.ms]);
    }
  });

  it("every preset gives tsParticles options that cannot run by themselves", () => {
    const el: MographElement = { id: "p", type: "particles", preset: "dust" };
    for (const e of LIBRARY.particles) {
      const preset = readJson(e.file) as PresetFile;
      const options = particleOptions(preset, { ...el, preset: e.id }, { width: 1280, height: 720 }) as { autoPlay: boolean; fullScreen: { enable: boolean }; particles: { number: { value: number }; move: { enable: boolean } } };
      expect([e.id, options.autoPlay, options.fullScreen.enable]).toEqual([e.id, false, false]);
      expect(options.particles.number.value).toBe(preset.particles.number.value);
      expect(options.particles.number.value).toBeLessThanOrEqual(PARTICLE_LIMITS.maxCount);
      expect(options.particles.move.enable).toBe(true);
    }
  });

  it("the libraries come from npm with pinned majors, and nothing is fetched from a CDN", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps.gsap).toMatch(/^~3\.15\./);
    expect(deps["lottie-web"]).toMatch(/^\^5\./);
    for (const name of ["@tsparticles/engine", "@tsparticles/slim", "@tsparticles/updater-wobble"]) expect([name, /^\^3\./.test(deps[name] ?? "")]).toEqual([name, true]);
    for (const banned of ["@theatre/core", "remotion", "theatre"]) expect([banned, banned in deps]).toEqual([banned, false]);
    const stage = path.join(app, "src/renderer/src/mograph-stage");
    for (const f of fs.readdirSync(stage).filter((n) => n.endsWith(".ts"))) {
      const text = fs.readFileSync(path.join(stage, f), "utf8");
      expect([f, /cdn\.|unpkg\.com|jsdelivr|cdnjs|esm\.sh|skypack/i.test(text)]).toEqual([f, false]);
      expect([f, /ScrollTrigger["'/]|ScrollSmoother["'/]/.test(text)]).toEqual([f, false]);
    }
  });

  it("the GreenSock licence notice is in the project", () => {
    const notices = fs.readFileSync(path.join(libraryDir, "NOTICES.md"), "utf8");
    expect(notices).toMatch(/Copyright 2008-\d{4}, GreenSock\. All rights reserved\./);
    expect(notices).toContain("https://gsap.com/standard-license");
    for (const name of ["lottie-web", "tsParticles", "three.js", "Anime.js"]) expect(notices).toContain(name);
  });
});

describe("lottie elements", () => {
  const withLottie = (el: Partial<MographElement>): string[] => {
    const spec = base();
    spec.elements.push({ id: "anim", type: "lottie", src: "lottie:checkmark", ...el });
    return errorsOf(spec);
  };

  it("takes a built-in animation or a file of the project, never a web address", () => {
    expect(withLottie({})).toEqual([]);
    expect(withLottie({ src: "assets/confetti.lottie.json", start: 1000, length: 2000, speed: 2, loop: true, tint: "#ff0000" })).toEqual([]);
    expect(withLottie({ src: "https://example.com/a.json" }).join("\n")).toMatch(/web URLs are not allowed/);
    expect(withLottie({ src: "lottie:nope" }).join("\n")).toMatch(/must be a built-in animation/);
    expect(withLottie({ src: "assets/plain.json" }).length).toBe(1);
  });

  it("is on screen from its start for its length, and its own time runs at its speed", () => {
    const spec = base();
    spec.elements.push({ id: "anim", type: "lottie", src: "lottie:checkmark", start: 1000, length: 2000, speed: 2 }, { id: "open", type: "lottie", src: "lottie:loader", start: 4000 });
    const tl = compileTimeline(spec);
    const at = (ms: number): { shown: unknown; time: unknown } => {
      tl.seek(ms);
      return { shown: tl.state.anim.shown, time: tl.state.anim.time };
    };
    expect(at(500).shown).toBe(0);
    expect(at(1000)).toEqual({ shown: 1, time: 0 });
    expect(at(1500)).toEqual({ shown: 1, time: 1000 });
    expect(at(3500).shown).toBe(0);
    // No length: to the end of the video.
    tl.seek(5999);
    expect(tl.state.open.shown).toBe(1);
    tl.seek(3999);
    expect(tl.state.open.shown).toBe(0);
  });

  it("refuses files that are not animations, or that would fetch something", () => {
    expect(inspectLottie({ hello: 1 }).ok).toBe(false);
    const good = { w: 100, h: 100, fr: 30, ip: 0, op: 60, layers: [{}] };
    expect(inspectLottie(good)).toMatchObject({ ok: true, width: 100, height: 100, frames: 60, durationMs: 2000 });
    expect(inspectLottie({ ...good, assets: [{ p: "https://example.com/x.png" }] }).ok).toBe(false);
    expect(inspectLottie({ ...good, fonts: { list: [{ fPath: "https://example.com/f.woff" }] } }).ok).toBe(false);
    // The player joins `u` and `p` into an address, and fetches footage (`t: 3`) whatever it is called.
    const picture = "data:image/png;base64,AAAA";
    expect(inspectLottie({ ...good, assets: [{ id: "x", u: "https://example.com/", p: picture }] })).toMatchObject({ ok: false, error: expect.stringContaining("https://example.com/") });
    expect(inspectLottie({ ...good, assets: [{ id: "x", t: 3, p: picture }] }).ok).toBe(false);
    expect(inspectLottie({ ...good, assets: [{ id: "x", t: 3 }] }).ok).toBe(false);
    expect(inspectLottie({ ...good, assets: [{ id: "x", u: "images/", p: "img_0.png", e: 0 }] }).ok).toBe(false);
    // A picture stored in the file, and a group of layers, are what an animation may carry.
    expect(inspectLottie({ ...good, assets: [{ id: "x", u: "", p: picture, e: 1 }, { id: "comp", layers: [{}] }] }).ok).toBe(true);
  });

  it("takes a trim like a video clip does, inside its range", () => {
    expect(withLottie({ start: 500, length: 800, trim: 400 })).toEqual([]);
    expect(withLottie({ trim: -5 }).join("\n")).toMatch(/trim must be how far into the animation it begins/);
    expect(withLottie({ trim: "half" as never }).length).toBe(1);
  });

  it("a tint colors a copy and leaves the animation as it was", () => {
    const data = readJson("lottie/checkmark.json");
    const before = JSON.stringify(data);
    const tinted = JSON.stringify(tintLottie(data, { r: 1, g: 0, b: 0 }));
    expect(JSON.stringify(data)).toBe(before);
    expect(tinted).not.toBe(before);
  });
});

describe("particle layers", () => {
  const withLayer = (el: Partial<MographElement>): string[] => {
    const spec = base();
    spec.elements.push({ id: "air", type: "particles", preset: "dust", ...el });
    return errorsOf(spec);
  };

  it("takes a preset and its settings, each inside its range", () => {
    expect(withLayer({ density: 2, speed: 0.5, colors: ["#ff7a18", "#ffd27a"], direction: "up-left", size: [1, 3], seed: 7, props: { x: 0, y: 0, width: 640, height: 360, opacity: 0.6 } })).toEqual([]);
    expect(withLayer({ preset: "confetti" }).join("\n")).toMatch(/preset must be one of: dust, embers, snow, ash/);
    expect(withLayer({ density: 9 }).length).toBe(1);
    expect(withLayer({ direction: "sideways" }).length).toBe(1);
    expect(withLayer({ size: [3, 1] }).length).toBe(1);
    for (const d of Object.keys(PARTICLE_DIRECTIONS)) expect([d, withLayer({ direction: d })]).toEqual([d, []]);
    expect(withLayer({ seed: 7.5 }).join("\n")).toMatch(/seed must be a whole number/);
  });

  it("its box is set once: a track or a tween on its width or height is refused, not silently ignored", () => {
    const spec = base();
    spec.elements.push({ id: "air", type: "particles", preset: "dust", props: { x: 0, y: 0, width: 640, height: 360 } });
    const grow = [{ t: 0, value: 100 }, { t: 1000, value: 640 }];
    expect(errorsOf({ ...spec, tracks: [{ target: "air", property: "width", keyframes: grow }] }).join("\n")).toMatch(/"width" of a particles element is set once, in its props, and cannot be animated/);
    expect(errorsOf({ ...spec, gsap: { tweens: [{ target: "air", to: { height: 100 }, duration: 1 }] } }).join("\n")).toMatch(/"height" of a particles element is set once/);
    // Where it is and how strongly it shows can move.
    expect(errorsOf({ ...spec, tracks: [{ target: "air", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 1 }] }], gsap: { tweens: [{ target: "air", to: { x: 100 }, duration: 1 }] } })).toEqual([]);
  });

  it("covers the whole frame unless it has a size", () => {
    expect(particleRegion({ width: 1280, height: 720 }, {})).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
    expect(particleRegion({ width: 1280, height: 720 }, { x: 100, y: 50, width: 400, height: 300 })).toEqual({ x: 100, y: 50, width: 400, height: 300 });
  });

  it("counts by density and area, is capped, and a draft has half", () => {
    const frame = { width: 1280, height: 720 };
    expect(particleCount(90, 1, frame)).toBe(90);
    expect(particleCount(90, 2, frame)).toBe(180);
    expect(particleCount(90, 1, { width: 640, height: 720 })).toBe(45);
    expect(particleCount(90, 1, frame, "draft")).toBe(45);
    expect(particleCount(500, 4, frame)).toBe(PARTICLE_LIMITS.maxCount);
    expect(particleCount(1, 0.1, { width: 10, height: 10 })).toBe(1);
  });

  it("the same instant is always the same number of steps, whatever the frame rate", () => {
    expect(particleSteps(0)).toBe(0);
    expect(particleSteps(1000)).toBe(60);
    // Frame 90 of a 30 fps video and frame 180 of a 60 fps one are the same instant.
    expect(particleSteps((90 / 30) * 1000)).toBe(particleSteps((180 / 60) * 1000));
    for (let f = 1; f < 300; f++) expect(particleSteps((f / 30) * 1000)).toBeGreaterThanOrEqual(particleSteps(((f - 1) / 30) * 1000));
  });

  it("a layer's time is the video's time, so it counts as motion", () => {
    const spec = base();
    spec.elements.push({ id: "air", type: "particles", preset: "snow" });
    const tl = compileTimeline(spec);
    tl.seek(2500);
    expect(tl.state.air.time).toBe(2500);
  });

  it("settings set the options: colors, direction, size, speed, and sharper drawing at a higher resolution", () => {
    const preset = readJson("particles/dust.json") as PresetFile;
    const el: MographElement = { id: "p", type: "particles", preset: "dust", colors: ["#ff0000"], direction: "up", size: [2, 4], speed: 2 };
    const o = particleOptions(preset, el, { width: 1280, height: 720 }, 2) as { particles: { color: { value: string[] }; size: { value: { min: number; max: number } }; move: { direction: string; speed: { min: number; max: number } } } };
    expect(o.particles.color.value).toEqual(["#ff0000"]);
    expect(o.particles.move.direction).toBe("top");
    expect(o.particles.size.value).toEqual({ min: 4, max: 8 });
    const own = (preset.particles.move as { speed: { min: number; max: number } }).speed;
    expect(o.particles.move.speed.max).toBeCloseTo(own.max * 4, 6);
  });
});

describe("post-processing block", () => {
  const scene = (post: unknown): string[] => {
    const spec = base();
    spec.kind = "3d";
    spec.elements.push({ id: "bulb", type: "mesh", geometry: "sphere", size: [0.2], props: { color: "#ffe9b0", glow: 3 } }, { id: "cam", type: "camera" });
    return errorsOf({ ...spec, post });
  };

  it("is optional in every part: {} is the default look", () => {
    expect(scene({})).toEqual([]);
    expect(scene({ bloom: { strength: 1.2, radius: 0.6, threshold: 0.7 }, grain: 0.1, vignette: 0.6, grade: { exposure: 1.1, contrast: 1.1, saturation: 0.8 } })).toEqual([]);
    expect(scene({ bloom: false })).toEqual([]);
    expect(resolvePost({})).toEqual({ ...POST_DEFAULTS });
  });

  it("refuses values out of range, unknown settings, and a spec with no 3D scene", () => {
    expect(scene({ grain: 2 }).join("\n")).toMatch(/post\.grain must be a number from 0 to 1/);
    expect(scene({ bloom: { glow: 1 } }).join("\n")).toMatch(/post\.bloom\.glow is not a setting/);
    expect(scene({ blur: 1 }).join("\n")).toMatch(/post\.blur is not a post setting/);
    expect(errorsOf({ ...base(), post: {} }).join("\n")).toMatch(/this spec has no mesh or model element/);
  });

  it("a draft renders without bloom and keeps the rest; a final render has the whole chain", () => {
    expect(resolvePost({}, "final")?.bloom).toEqual(POST_DEFAULTS.bloom);
    const draft = resolvePost({ grain: 0.1 }, "draft");
    expect(draft?.bloom).toBeNull();
    expect(draft?.grain).toBe(0.1);
    expect(draft?.vignette).toBe(POST_DEFAULTS.vignette);
    expect(resolvePost({ bloom: false })?.bloom).toBeNull();
    expect(resolvePost({ bloom: { strength: 0 } })?.bloom).toBeNull();
    expect(resolvePost(undefined, "draft")).toBeNull();
  });
});

describe("the editor's own additions", () => {
  it("adds a built-in animation at the playhead, in the middle of the frame, and a particle layer over all of it", () => {
    let spec = base();
    spec = addBuiltIn(spec, newElementId(spec, "underline"), "lottie", "underline", 1234);
    const anim = spec.elements[spec.elements.length - 1];
    expect(anim).toMatchObject({ type: "lottie", src: "lottie:underline", props: { x: 440, y: 320, width: 400, height: 80 } });
    // On a frame boundary of the 30 fps video.
    const frame = ((anim.start ?? 0) * 30) / 1000;
    expect(Math.abs(frame - Math.round(frame))).toBeLessThan(0.01);
    expect(Math.round(frame)).toBe(37);
    expect(anim.loop).toBeUndefined();
    spec = addBuiltIn(spec, newElementId(spec, "sparkle"), "lottie", "sparkle", 0);
    expect(spec.elements[spec.elements.length - 1].loop).toBe(true);
    spec = addBuiltIn(spec, newElementId(spec, "snow"), "particles", "snow", 0);
    expect(spec.elements[spec.elements.length - 1]).toMatchObject({ type: "particles", preset: "snow" });
    expect(errorsOf(spec)).toEqual([]);
    expect(addBuiltIn(spec, "x", "particles", "confetti", 0)).toBe(spec);
  });

  it("changes a layer's settings, removes one set to undefined, and leaves other elements alone", () => {
    let spec = addBuiltIn(base(), "air", "particles", "dust", 0);
    spec = setLayerFields(spec, "air", { density: 2, seed: 9, direction: "up" });
    expect(spec.elements.find((e) => e.id === "air")).toMatchObject({ density: 2, seed: 9, direction: "up" });
    spec = setLayerFields(spec, "air", { direction: undefined });
    expect("direction" in (spec.elements.find((e) => e.id === "air") ?? {})).toBe(false);
    expect(setLayerFields(spec, "train", { speed: 2 }).elements.find((e) => e.id === "train")).toEqual(spec.elements.find((e) => e.id === "train"));
    expect(errorsOf(spec)).toEqual([]);
  });

  it("deleting an object takes it out of the gsap sequence too, and the tweens that stay keep their times", () => {
    const spec: MographSpec = {
      ...base(),
      gsap: {
        tweens: [
          { target: "title", split: "chars", from: { opacity: 0 }, stagger: 0.05, duration: 0.4, position: 0.2 },
          { target: "route", from: { drawSVG: "0%" }, duration: 2 },
          { target: "train", to: { motionPath: { path: "route", autoRotate: true } }, duration: 2, position: "<" },
          { target: ["train", "board"], to: { opacity: 0.4 }, stagger: 0.2, duration: 0.5, position: ">" },
          { target: "board", flip: { parts: ["a", "b"], className: "open" }, duration: 0.6, position: ">0.1" },
        ],
      },
    };
    expect(errorsOf(spec)).toEqual([]);
    const before = resolveGsap(spec.gsap!, new Map(spec.elements.map((e) => [e.id, e]))).timings;

    // The line goes: its own tween and the ride along it go with it.
    const noLine = removeElements(spec, ["route"]);
    expect(errorsOf(noLine)).toEqual([]);
    expect(noLine.gsap!.tweens.map((tw) => tw.target)).toEqual(["title", ["train", "board"], "board"]);
    expect(noLine.gsap!.tweens.map((tw) => tw.position)).toEqual([before[0].start, before[3].start, before[4].start]);

    // One of two targets goes: the tween stays for the other, without a stagger that has nothing left to spread over.
    const noTrain = removeElements(spec, ["train"]);
    expect(errorsOf(noTrain)).toEqual([]);
    expect(noTrain.gsap!.tweens[2]).toMatchObject({ target: ["board"], position: before[3].start });
    expect("stagger" in noTrain.gsap!.tweens[2]).toBe(false);
    expect(noTrain.gsap!.tweens[0].stagger).toBe(0.05);

    // Everything the sequence names goes: so does the block.
    expect("gsap" in removeElements(spec, ["title", "route", "train", "board"])).toBe(false);
    // An object the sequence does not name: nothing in it changes.
    expect(removeElements({ ...spec, elements: [...spec.elements, { id: "extra", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 10, height: 10 } }] }, ["extra"]).gsap).toBe(spec.gsap);
  });

  it("deleting the last 3D object takes the post-processing with it", () => {
    const spec: MographSpec = {
      ...base(),
      kind: "3d",
      approach: { id: "three", reason: "A cube in space, for the depth of it." },
      elements: [
        { id: "cam", type: "camera", props: { x: 0, y: 0, z: 6 } },
        { id: "cube", type: "mesh", geometry: "box", props: { color: "#ffffff" } },
        { id: "ball", type: "mesh", geometry: "sphere", props: { x: 2, color: "#ffffff" } },
        { id: "label", type: "text", text: "Cube", props: { x: 0, y: 600, width: 1280, fontSize: 40 } },
      ],
      post: { grain: 0.1 },
    };
    expect(errorsOf(spec)).toEqual([]);
    expect(removeElements(spec, ["ball"]).post).toEqual({ grain: 0.1 });
    const flat = removeElements(spec, ["ball", "cube"]);
    expect("post" in flat).toBe(false);
  });
});
