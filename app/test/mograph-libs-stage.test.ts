// @vitest-environment jsdom
/**
 * The stage page with a `gsap` block, as far as jsdom can show it (no layout,
 * so letters, drawn lines and particles are checked in the real app): GSAP's
 * timeline is paused and set to the instant asked for, in any order, and a
 * spec without the block never loads GSAP at all.
 */
import { describe, expect, it } from "vitest";
import { buildGsap, loadGsap, type GsapDom } from "../src/renderer/src/mograph-stage/gsap-timeline.js";
import { createStage } from "../src/renderer/src/mograph-stage/stage.js";
import { easeFn } from "../src/shared/mograph/easing.js";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { compileTimeline } from "../src/shared/mograph/timeline.js";

function moving(): MographSpec {
  const spec = starterSpec("Gsap");
  spec.meta.durationMs = 4000;
  spec.elements = [
    { id: "a", type: "shape", shape: "rect", props: { x: 100, y: 100, width: 50, height: 50, fill: "#ffffff" } },
    { id: "b", type: "shape", shape: "rect", props: { x: 100, y: 300, width: 50, height: 50, fill: "#ffffff" } },
  ];
  spec.tracks = [{ target: "b", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 1 }] }];
  spec.gsap = {
    tweens: [
      { target: "a", to: { x: 500 }, duration: 2, ease: "none", position: 1 },
      { target: "a", from: { opacity: 0 }, duration: 1, ease: "none", position: 0 },
      { target: "b", to: { x: 300 }, duration: 1, ease: "none", position: "<" },
      { target: "a", to: { y: 200 }, duration: 0.5, ease: "none", repeat: 1, yoyo: true, position: 3 },
    ],
  };
  return spec;
}

async function stageWith(spec: MographSpec) {
  document.body.innerHTML = '<div id="host"></div>';
  const stage = createStage(document, document.getElementById("host") as HTMLElement);
  const loaded = await stage.load(spec, "cascade-media://mograph-test/");
  expect(loaded.errors).toEqual([]);
  /** The values on the stage at an instant, by element. */
  const at = (ms: number): Record<string, Record<string, number>> => JSON.parse(stage.measure([ms])[0].stateHash) as Record<string, Record<string, number>>;
  return { stage, at, loaded };
}

describe("stage with a gsap block", () => {
  it("puts every tween where it is at the instant asked for", async () => {
    const { at, stage } = await stageWith(moving());
    expect(stage.info().gsap).toBe(true);
    expect(at(0).a).toMatchObject({ x: 100, opacity: 0 });
    expect(at(500).a).toMatchObject({ x: 100, opacity: 0.5 });
    expect(at(2000).a).toMatchObject({ x: 300, opacity: 1 });
    expect(at(3000).a).toMatchObject({ x: 500, y: 100 });
    // The yoyo: there at 3.5 s, back at 4 s.
    expect(at(3500).a.y).toBeCloseTo(200, 6);
    expect(at(4000).a.y).toBeCloseTo(100, 6);
    // "<": with the tween written before it, which starts at 0.
    expect(at(500).b).toMatchObject({ x: 200, opacity: 0.5 });
  });

  it("gives the same values for an instant however it is reached: forward, backward, or after a reload", async () => {
    const spec = moving();
    const { at, stage } = await stageWith(spec);
    const times = [0, 250, 1000, 1700, 2999, 3250, 4000];
    const forward = times.map((t) => JSON.stringify(at(t)));
    const backward = [...times].reverse().map((t) => JSON.stringify(at(t))).reverse();
    expect(backward).toEqual(forward);
    const shuffled = [3250, 0, 4000, 1700, 250, 2999, 1000];
    expect(shuffled.map((t) => JSON.stringify(at(t)))).toEqual(shuffled.map((t) => forward[times.indexOf(t)]));
    await stage.load(spec, "cascade-media://mograph-test/");
    expect(times.map((t) => JSON.stringify(at(t)))).toEqual(forward);
  });

  it("holds a `from` value from the start only for a property nothing has animated before", async () => {
    const spec = moving();
    spec.gsap = {
      tweens: [
        { target: "a", to: { y: 300 }, duration: 1, ease: "none", position: 0 },
        // The card was moved before; it must still be hidden until it fades in, and must not jump back to y 400 first.
        { target: "a", from: { opacity: 0, y: 400 }, duration: 1, ease: "none", position: 2 },
      ],
    };
    const { at } = await stageWith(spec);
    expect(at(0).a).toMatchObject({ y: 100, opacity: 0 });
    expect(at(500).a).toMatchObject({ y: 200, opacity: 0 });
    expect(at(1500).a).toMatchObject({ y: 300, opacity: 0 });
    expect(at(2500).a).toMatchObject({ y: 350, opacity: 0.5 });
    expect(at(3000).a).toMatchObject({ y: 300, opacity: 1 });
    // And back again: the same values.
    expect(at(500).a).toMatchObject({ y: 200, opacity: 0 });
  });

  it("an element is where its latest ride puts it, whatever order the rides are written in", async () => {
    const spec = moving();
    spec.gsap = {
      tweens: [
        // Written first, runs second.
        { target: "a", to: { motionPath: { path: "M 600 100 L 600 500" } }, duration: 1, ease: "none", position: 2.5 },
        { target: "a", to: { motionPath: { path: "M 200 100 L 600 100" } }, duration: 2, ease: "none", position: 0.5 },
        { target: "a", to: { x: 150 }, duration: 0.5, ease: "none", position: 0 },
      ],
    };
    const { at } = await stageWith(spec);
    // jsdom gives every node a size of 0, so the riding point is the element's corner.
    expect(at(250).a).toMatchObject({ x: 125, y: 100 });
    expect(at(1500).a).toMatchObject({ x: 400, y: 100 });
    expect(at(2400).a).toMatchObject({ x: 580, y: 100 });
    expect(at(3000).a).toMatchObject({ x: 600, y: 300 });
    expect(at(4000).a).toMatchObject({ x: 600, y: 500 });
    expect(at(1500).a).toMatchObject({ x: 400, y: 100 });
  });

  it("a line that changes shape keeps its own draw track", async () => {
    const spec = moving();
    spec.elements.push({ id: "line", type: "shape", shape: "path", d: "M 0 0 L 200 0", props: { x: 100, y: 500, stroke: "#ffffff", strokeWidth: 4 } });
    spec.tracks.push({ target: "line", property: "draw", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 1 }] });
    spec.gsap = { tweens: [{ target: "line", to: { morphSVG: "M 0 0 L 200 80" }, duration: 1, ease: "none", position: 2 }] };
    const { stage, loaded } = await stageWith(spec);
    expect(loaded.warnings).toEqual([]);
    const line = document.querySelector('[data-el="line"] path') as SVGPathElement;
    stage.seek(500);
    expect(line.getAttribute("pathLength")).toBe("1");
    expect(Number(line.getAttribute("stroke-dashoffset"))).toBeCloseTo(0.5, 6);
    stage.seek(3000);
    expect(line.getAttribute("pathLength")).toBe("1");
    expect(line.getAttribute("d")).not.toBe("M 0 0 L 200 0");
  });

  it("keeps the riding point on the path when the element turns about another point", async () => {
    const spec = moving();
    // A 100 x 40 car rides a line straight down by the middle of its left side, turned to face along it.
    spec.gsap = { tweens: [{ target: "a", to: { motionPath: { path: "M 100 100 L 100 300", autoRotate: true, alignOrigin: [0, 0.5] } }, duration: 2, ease: "none", position: 0 }] };
    const timeline = compileTimeline(spec);
    const dom: GsapDom = { text: () => undefined, path: () => undefined, part: () => undefined, root: () => undefined, size: () => ({ w: 100, h: 40 }) };
    const run = buildGsap(await loadGsap(), spec, timeline.state, dom);
    run.seek(1, timeline.state);
    const { x, y, rotate } = timeline.state.a as Record<string, number>;
    expect(rotate).toBeCloseTo(90, 6);
    // Where the middle of its left side ends up: the box at x, y, turned by `rotate` about its center.
    const [cx, cy] = [x + 50, y + 20];
    const turn = (rotate * Math.PI) / 180;
    const [px, py] = [cx + -50 * Math.cos(turn) - 0 * Math.sin(turn), cy + -50 * Math.sin(turn) + 0 * Math.cos(turn)];
    expect(px).toBeCloseTo(100, 6);
    expect(py).toBeCloseTo(200, 6);
    run.dispose();
  });

  it("an ease that overshoots never writes a negative blur on the letters, or a negative length of line (review 2026-12-05)", async () => {
    const spec = moving();
    spec.elements.push({ id: "words", type: "text", text: "one two three", split: "words", props: { x: 0, y: 0, width: 400, fontSize: 40 } });
    spec.elements.push({ id: "line", type: "shape", shape: "path", d: "M 0 0 L 200 0", props: { x: 100, y: 500, stroke: "#ffffff", strokeWidth: 4 } });
    // back.in dips below its start before it leaves; elastic.out swings past its end and back.
    spec.gsap = {
      tweens: [
        { target: "words", split: "words", from: { blur: 8 }, duration: 1, ease: "elastic.out", position: 0 },
        { target: "words", split: "words", to: { blur: 6 }, duration: 1, ease: "back.in(3)", position: 1 },
        { target: "line", from: { drawSVG: "0%" }, duration: 1, ease: "back.inOut(4)", position: 2 },
      ],
    };
    const holder = document.createElement("div");
    holder.textContent = "one two three";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", "M 0 0 L 200 0");
    // (jsdom lays nothing out: the line's length and box as a browser gives them.)
    Object.assign(line, { getTotalLength: () => 200, getBBox: () => ({ x: 0, y: 0, width: 200, height: 0 }) });
    svg.appendChild(line);
    document.body.append(holder, svg);
    const dom: GsapDom = { text: () => holder, path: () => line, part: () => undefined, root: () => undefined, size: () => ({ w: 0, h: 0 }) };
    const timeline = compileTimeline(spec);
    const run = buildGsap(await loadGsap(), spec, timeline.state, dom);
    const blurs: number[] = [];
    const dashes: number[] = [];
    for (let ms = 0; ms <= 3000; ms += 20) {
      run.seek(ms / 1000, {});
      for (const span of holder.querySelectorAll<HTMLElement>("div, span")) {
        const f = span.style.filter;
        if (!f) continue;
        const m = /^blur\((-?[\d.e+-]+)px\)$/.exec(f);
        expect([ms, f, !!m]).toEqual([ms, f, true]);
        blurs.push(Number(m![1]));
      }
      // ("none": the whole line, as GSAP writes it.)
      for (const v of (line.style.strokeDasharray || "").split(/[ ,]+/).filter((d) => d && d !== "none")) dashes.push(parseFloat(v));
    }
    expect(blurs.length).toBeGreaterThan(0);
    expect(Math.min(...blurs)).toBeGreaterThanOrEqual(0);
    expect(dashes.length).toBeGreaterThan(0);
    expect(Math.min(...dashes)).toBeGreaterThanOrEqual(0);
    run.dispose();
    holder.remove();
    svg.remove();
  });

  it("a build that fails halfway leaves the nodes as they were", async () => {
    const spec = moving();
    spec.elements.push({ id: "words", type: "text", text: "one two three", props: { x: 0, y: 0, width: 400, fontSize: 40 } });
    spec.elements.push({ id: "line", type: "shape", shape: "path", d: "M 0 0 L 200 0", props: { x: 100, y: 500, stroke: "#ffffff", strokeWidth: 4 } });
    spec.gsap = { tweens: [{ target: "words", split: "words", from: { opacity: 0 }, stagger: 0.1, duration: 0.5, position: 0 }, { target: "line", from: { drawSVG: "0%" }, duration: 1, position: 1 }] };
    const holder = document.createElement("div");
    holder.textContent = "one two three";
    document.body.appendChild(holder);
    const dom: GsapDom = {
      text: () => holder,
      path: () => {
        throw new Error("the line broke");
      },
      part: () => undefined,
      root: () => undefined,
      size: () => ({ w: 0, h: 0 }),
    };
    const timeline = compileTimeline(spec);
    const lib = await loadGsap();
    expect(() => buildGsap(lib, spec, timeline.state, dom)).toThrow("the line broke");
    // The words were split and hidden by then; none of that is left.
    expect(holder.innerHTML).toBe("one two three");
    holder.remove();
  });

  it("an ease of the spec's own is the curve it describes, at any instant in any order, also after a reload", async () => {
    const spec = moving();
    spec.tracks = [];
    spec.gsap = {
      // The same curve twice: as path data, and as the four numbers of a CSS Bezier.
      eases: { half: { custom: "M0,0 C0.5,0 0.5,1 1,1" }, css: { custom: "0.5,0,0.5,1" } },
      tweens: [
        { target: "a", to: { x: 500 }, duration: 2, ease: "half", position: 0 },
        { target: "b", to: { x: 500 }, duration: 2, ease: "css", position: 0 },
      ],
    };
    const { at, stage, loaded } = await stageWith(spec);
    expect(loaded.warnings).toEqual([]);
    expect(at(0).a.x).toBe(100);
    // The curve is symmetric: halfway in time is halfway there.
    expect(at(1000).a.x).toBeCloseTo(300, 6);
    expect(at(2000).a.x).toBeCloseTo(500, 6);
    // The tracks' Bezier (anime.js), an implementation of its own, gives the same point a quarter of the way in.
    const quarter = 100 + 400 * easeFn({ type: "bezier", x1: 0.5, y1: 0, x2: 0.5, y2: 1 })(0.25);
    expect(Math.abs(at(500).a.x - quarter)).toBeLessThan(0.5);
    expect(Math.abs(at(500).a.x - 200)).toBeGreaterThan(50);
    for (const t of [250, 500, 1500]) expect([t, at(t).b.x]).toEqual([t, at(t).a.x]);

    const times = [0, 250, 500, 1000, 1500, 2000, 3000];
    const forward = times.map((t) => JSON.stringify(at(t)));
    const backward = [...times].reverse().map((t) => JSON.stringify(at(t))).reverse();
    expect(backward).toEqual(forward);
    const shuffled = [1500, 0, 3000, 500, 250, 2000, 1000];
    expect(shuffled.map((t) => JSON.stringify(at(t)))).toEqual(shuffled.map((t) => forward[times.indexOf(t)]));
    for (let n = 0; n < 3; n++) expect((await stage.load(spec, "cascade-media://mograph-test/")).warnings).toEqual([]);
    expect(times.map((t) => JSON.stringify(at(t)))).toEqual(forward);
  });

  it("a wiggle swings both ways around where it started, ends there, and the next tween starts from there", async () => {
    const spec = moving();
    spec.tracks = [];
    spec.gsap = {
      eases: { shake: { wiggle: { wiggles: 4 } } },
      tweens: [
        { target: "a", to: { rotate: 10 }, duration: 1, ease: "shake", position: 0.5 },
        { target: "a", to: { rotate: 30 }, duration: 1, ease: "none", position: 2 },
      ],
    };
    const { at } = await stageWith(spec);
    const swing: number[] = [];
    for (let t = 500; t <= 1500; t += 10) swing.push(at(t).a.rotate);
    expect(Math.max(...swing)).toBeGreaterThan(5);
    expect(Math.min(...swing)).toBeLessThan(-3);
    expect(swing.every((v) => Math.abs(v) <= 10 + 1e-9)).toBe(true);
    const ends = (): number[] => [at(1500).a.rotate, at(1900).a.rotate, at(2500).a.rotate];
    const [end, before, next] = ends();
    expect(end).toBeCloseTo(0, 6);
    expect(before).toBeCloseTo(0, 6);
    expect(next).toBeCloseTo(15, 6);
    // The same values the other way round.
    const back: number[] = [];
    for (let t = 1500; t >= 500; t -= 10) back.push(at(t).a.rotate);
    expect(back.reverse()).toEqual(swing);
    expect([at(2500).a.rotate, at(1900).a.rotate, at(1500).a.rotate]).toEqual([next, before, end]);
  });

  it("the eases of one spec do not leak into the next", async () => {
    const withSnap = (curve: string): MographSpec => {
      const spec = moving();
      spec.tracks = [];
      spec.gsap = { eases: { snap: { custom: curve } }, tweens: [{ target: "a", to: { x: 500 }, duration: 2, ease: "snap", position: 0 }] };
      return spec;
    };
    const times = [250, 500, 1000, 1500];
    const { stage, at } = await stageWith(withSnap("0.9,0,0.1,1"));
    const first = times.map((t) => at(t).a.x);
    await stage.load(withSnap("0.1,0.9,0.2,1"), "cascade-media://mograph-test/");
    const second = times.map((t) => at(t).a.x);
    expect(second).not.toEqual(first);
    const fresh = await stageWith(withSnap("0.1,0.9,0.2,1"));
    expect(times.map((t) => fresh.at(t).a.x)).toEqual(second);
    // Nothing is registered with GSAP by name: its ease registry is one for the whole page.
    expect((await loadGsap()).gsap.parseEase("snap")).toBeUndefined();
  });

  it("a spec without the block is drawn by its tracks alone, and taking the block out puts the element back", async () => {
    const spec = moving();
    const { at, stage } = await stageWith(spec);
    expect(at(2000).a.x).toBe(300);
    const { gsap: _gone, ...plain } = spec;
    await stage.load(plain, "cascade-media://mograph-test/");
    expect(stage.info().gsap).toBe(false);
    expect(at(2000).a.x).toBe(100);
    expect(at(500).b).toMatchObject({ x: 100, opacity: 0.5 });
  });
});
