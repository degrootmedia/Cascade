/**
 * The render check against an approved storyboard (Feature #53): each shot
 * has its folder at the shot's times, the video is as long as the board,
 * nothing moves in the final hold and something of the first shot is on
 * screen by the hook. Pure: worked out from the spec, no stage.
 */
import { describe, expect, it } from "vitest";
import { validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { boardIssues } from "../src/shared/mograph/storyboard-check.js";
import { board, built, el, oneShot } from "./storyboard-check-fixture.js";

describe("boardIssues: a spec built to the board", () => {
  it("passes, and the fixture is a valid spec", () => {
    expect(validateSpec(built()).ok).toBe(true);
    expect(boardIssues(built(), board())).toEqual([]);
  });
});

describe("boardIssues (a): one folder per shot, named by its id", () => {
  it("names a shot whose folder is missing or empty", () => {
    const spec = built();
    delete el(spec, "line").folder;
    expect(boardIssues(spec, board())).toEqual([
      'Shot route (0:02.00–0:05.00) has no folder named route with its objects in it. Set "folder": "route" on the shot\'s objects (what runs under every shot stays unfiled).',
    ]);
  });

  it("counts an object inside a filed one as in that folder", () => {
    const spec = built();
    spec.elements.push({ id: "box", type: "group", folder: "route", props: { x: 0, y: 0, width: 1280, height: 720 } });
    el(spec, "line").parent = "box";
    delete el(spec, "line").folder;
    expect(boardIssues(spec, board())).toEqual([]);
  });

  it("skips the folder checks on a one-shot board: the whole video is the shot", () => {
    const spec = built();
    delete spec.folders;
    for (const e of spec.elements) delete e.folder;
    expect(boardIssues(spec, oneShot())).toEqual([]);
  });
});

describe("boardIssues (b): the folder's in/out against the shot, within 500 ms", () => {
  it("allows up to 500 ms either way, so a move can cross a cut", () => {
    const spec = built();
    spec.folders!.route = { in: 1500, out: 5500 };
    expect(boardIssues(spec, board())).toEqual([]);
  });

  it("names a folder that starts or ends more than 500 ms off", () => {
    const spec = built();
    spec.folders!.route = { in: 2600, out: 5000 };
    expect(boardIssues(spec, board())).toEqual(['Folder route runs 0:02.60–0:05.00; its shot is 0:02.00–0:05.00. Set folders["route"] to "in": 2000, "out": 5000.']);
  });

  it("a middle shot's folder with no out runs to the end, and is named", () => {
    const spec = built();
    spec.folders!.route = { in: 2000 };
    expect(boardIssues(spec, board())).toEqual(['Folder route runs 0:02.00–0:07.00; its shot is 0:02.00–0:05.00. Set folders["route"] to "in": 2000, "out": 5000.']);
  });

  it("the first shot may leave out its in and the last its out", () => {
    const spec = built();
    spec.folders = { intro: { out: 2000 }, route: { in: 2000, out: 5000 }, end: { in: 5000 } };
    expect(boardIssues(spec, board())).toEqual([]);
  });
});

describe("boardIssues (c): the video is as long as the board", () => {
  it("names a video of another length", () => {
    const spec = built();
    spec.meta.durationMs = 6000;
    spec.folders!.end = { in: 5000 };
    const issues = boardIssues(spec, board());
    expect(issues).toContain("The video is 0:06.00; the approved storyboard is 0:07.00. Set meta.durationMs to 7000.");
  });

  it("allows one frame of difference", () => {
    const spec = built();
    spec.meta.durationMs = 7033;
    expect(boardIssues(spec, board())).toEqual([]);
  });
});

describe("boardIssues (d): nothing moves in the final hold", () => {
  const holdIssue = (spec: MographSpec, fileMs?: (src: string) => number | undefined): string | undefined => boardIssues(spec, board(), fileMs).find((m) => m.startsWith("Something still moves"));

  it("names a keyframe move that ends inside the hold", () => {
    const spec = built();
    spec.tracks[2].keyframes[1].t = 6500;
    expect(holdIssue(spec)).toBe("Something still moves in the final hold: logo opacity until 0:06.50. The storyboard holds the last 1 s still: end every move by 0:06.00.");
  });

  it("a move that ends where the hold begins is fine, and so is a keyframe that changes nothing", () => {
    const spec = built();
    spec.tracks[2].keyframes[1].t = 6000;
    spec.tracks.push({ target: "logo", property: "x", keyframes: [{ t: 5000, value: 100 }, { t: 6900, value: 100 }] });
    expect(holdIssue(spec)).toBeUndefined();
  });

  it("counts the last unit of a staggered track", () => {
    const spec = built();
    Object.assign(el(spec, "logo"), { split: "words" });
    spec.tracks[2] = { target: "logo", property: "opacity", stagger: 300, keyframes: [{ t: 5000, value: 0 }, { t: 5600, value: 1 }] };
    // "Ride with us": 3 words, the last starts 600 ms later and ends at 6.2 s.
    expect(holdIssue(spec)).toMatch(/^Something still moves in the final hold: logo opacity until 0:06\.20\./);
  });

  it("does not count a move nobody sees: its object is gone by then", () => {
    const spec = built();
    spec.tracks.push({ target: "title", property: "x", keyframes: [{ t: 1000, value: 100 }, { t: 6900, value: 300 }] });
    expect(holdIssue(spec)).toBeUndefined();
  });

  it("names a gsap tween that ends inside the hold", () => {
    const spec = built();
    spec.gsap = { tweens: [{ target: "logo", to: { x: 300, y: 320 }, duration: 0.8, position: 5.8 }] };
    expect(holdIssue(spec)).toBe("Something still moves in the final hold: logo (gsap x, y) until 0:06.60. The storyboard holds the last 1 s still: end every move by 0:06.00.");
  });

  it("resolves relative gsap positions, as the stage does", () => {
    const spec = built();
    spec.gsap = { tweens: [{ target: "logo", to: { x: 300 }, duration: 0.5, position: 5 }, { target: "logo", to: { y: 330 }, duration: 0.5, position: ">" }] };
    expect(holdIssue(spec)).toBeUndefined();
    spec.gsap.tweens.push({ target: "logo", to: { scale: 1.1 }, duration: 0.5, position: "+=0.3" });
    expect(holdIssue(spec)).toMatch(/logo \(gsap scale\) until 0:06\.80/);
  });

  it("exempts particles: they drift all the time", () => {
    const spec = built();
    spec.elements.push({ id: "dust", type: "particles", preset: "dust", props: { x: 0, y: 0, width: 1280, height: 720, opacity: 1 } });
    spec.tracks.push({ target: "dust", property: "opacity", keyframes: [{ t: 5000, value: 1 }, { t: 7000, value: 0.4 }] });
    expect(validateSpec(spec).ok).toBe(true);
    expect(holdIssue(spec)).toBeUndefined();
  });

  it("a looping Lottie animation in the hold is fine; one still playing its single run is not", () => {
    const spec = built();
    spec.elements.push({ id: "spin", type: "lottie", src: "lottie:loader", start: 5500, loop: true, props: { x: 600, y: 500, width: 80, height: 80 } });
    expect(validateSpec(spec).ok).toBe(true);
    expect(holdIssue(spec)).toBeUndefined();
    // Without loop, its one run of 2 s plays from 5.5 s to 7.5 s.
    delete el(spec, "spin").loop;
    expect(holdIssue(spec)).toMatch(/spin \(lottie\) plays until 0:07\.00/);
    // Started at 3 s, it is done by 5 s and holds its last frame.
    el(spec, "spin").start = 3000;
    expect(holdIssue(spec)).toBeUndefined();
  });

  it("a video clip moves until its file ends, when the file's length is known", () => {
    const spec = built();
    spec.elements.unshift({ id: "rec", type: "video", src: "assets/rec.mp4", start: 0, length: 7000, props: { x: 0, y: 0, width: 1280, height: 720 } });
    expect(holdIssue(spec)).toMatch(/rec \(video\) plays until 0:07\.00/);
    expect(holdIssue(spec, (src) => (src === "assets/rec.mp4" ? 10_000 : undefined))).toMatch(/rec \(video\) plays until 0:07\.00/);
    expect(holdIssue(spec, (src) => (src === "assets/rec.mp4" ? 6500 : undefined))).toMatch(/rec \(video\) plays until 0:06\.50/);
    expect(holdIssue(spec, (src) => (src === "assets/rec.mp4" ? 5000 : undefined))).toBeUndefined();
  });

  it("names an object that appears or disappears inside the hold", () => {
    const spec = built();
    spec.elements.push({ id: "badge", type: "shape", folder: "end", shape: "rect", in: 6500, props: { x: 10, y: 10, width: 40, height: 40, fill: "#ffffff" } });
    spec.elements.push({ id: "tag", type: "shape", shape: "rect", out: 6800, props: { x: 10, y: 10, width: 40, height: 40, fill: "#ffffff" } });
    expect(holdIssue(spec)).toBe("Something still moves in the final hold: badge appears at 0:06.50; tag disappears at 0:06.80. The storyboard holds the last 1 s still: end every move by 0:06.00.");
  });

  it("ignores what is turned off", () => {
    const spec = built();
    spec.tracks[2].keyframes[1].t = 6500;
    el(spec, "logo").hidden = true;
    expect(holdIssue(spec)).toBeUndefined();
  });
});

describe("boardIssues (e): the hook is on screen by hookMs", () => {
  const HOOK = 'Nothing of the first shot ("intro") is on screen at 0:00.60, where the storyboard puts the hook. Bring something of it in by then.';

  it("passes when the first shot's object is showing at the hook", () => {
    expect(boardIssues(built(), board())).not.toContain(HOOK);
  });

  it("names a first shot that only appears after the hook", () => {
    const spec = built();
    spec.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    expect(boardIssues(spec, board())).toEqual([HOOK]);
  });

  it("an object of another shot does not count, nor one that is turned off", () => {
    const spec = built();
    spec.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    spec.folders!.route = { in: 0, out: 5000 };
    spec.elements.push({ id: "off", type: "shape", shape: "rect", hidden: true, props: { x: 0, y: 0, width: 10, height: 10, fill: "#ffffff" } });
    expect(boardIssues(spec, board())).toContain(HOOK);
  });

  it("an object trimmed in after the hook does not count", () => {
    const spec = built();
    spec.folders!.intro = { in: 800, out: 2000 };
    expect(boardIssues(spec, board())).toContain(HOOK);
  });

  it("reads gsap: an entrance from opacity 0 that starts after the hook hides it until then", () => {
    const spec = built();
    spec.tracks.splice(0, 1);
    el(spec, "title").props!.opacity = 1;
    spec.gsap = { tweens: [{ target: "title", from: { opacity: 0 }, duration: 0.4, position: 0.8 }] };
    expect(boardIssues(spec, board())).toEqual([HOOK]);
    spec.gsap.tweens[0].position = 0.1;
    expect(boardIssues(spec, board())).toEqual([]);
  });

  it("a group at opacity 0 hides what is inside it", () => {
    const spec = built();
    spec.elements.unshift({ id: "scene", type: "group", folder: "intro", props: { x: 0, y: 0, width: 1280, height: 720, opacity: 0 } });
    el(spec, "title").parent = "scene";
    delete el(spec, "title").folder;
    spec.tracks.push({ target: "scene", property: "opacity", keyframes: [{ t: 900, value: 0 }, { t: 1200, value: 1 }] });
    expect(boardIssues(spec, board())).toEqual([HOOK]);
  });
});
