/**
 * The storyboard render check (storyboard-check.ts), as the review of 2026-12-05 left it: the final hold sees a
 * 3D model's own animation and a video that stands still too long; the hook sees what is really on screen; the
 * shots an approved change leaves alone are not checked. The fixtures are mograph-storyboard-check.test.ts's.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";
import type { StoryboardDraft } from "../src/shared/mograph/storyboard.js";
import { boardIssues } from "../src/shared/mograph/storyboard-check.js";
import { board, built, el, oneShot } from "./storyboard-check-fixture.js";

describe("boardIssues (d): the final hold", () => {
  it("a 3D model's own animation plays in the hold unless it stands still (review 2026-12-05)", () => {
    const robot = (more: Partial<MographElement> = {}): MographSpec => ({
      version: 1,
      kind: "3d",
      approach: { id: "explainer", reason: "A robot walks across a stage." },
      meta: { title: "Robot", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
      elements: [{ id: "cam", type: "camera", props: { z: 6 } }, { id: "robot", type: "model", src: "assets/robot.glb", props: { x: 0 }, ...more }],
      tracks: [{ target: "robot", property: "x", keyframes: [{ t: 0, value: -2 }, { t: 2800, value: 0 }] }],
    });
    const film: StoryboardDraft = { shots: [{ id: "film", startMs: 0, endMs: 4000, read: "A robot walks in" }], hookMs: 600, holdMs: 1000 };
    const hold = (spec: MographSpec, animations?: string[]): string | undefined => boardIssues(spec, film, undefined, { animations: () => animations }).find((m) => m.startsWith("Something still moves"));
    expect(validateSpec(robot()).ok).toBe(true);
    // What to do about it is said: a model's animation has no end of its own (review 2, 2026-12-05).
    expect(hold(robot(), ["walk"])).toBe(
      'Something still moves in the final hold: robot (3D model) plays its animation until 0:04.00. The storyboard holds the last 1 s still: end every move by 0:03.00. A 3D model plays its own animation all the time it is on screen: set "animation": "none" on robot and move it with tracks; or, if it is not in the last frame, end it by 0:03.00 ("out": 3000).'
    );
    // Either way out passes, and the 3D reference says so before the first write.
    expect(hold(robot({ out: 3000 }), ["walk"])).toBeUndefined();
    expect(fs.readFileSync(path.resolve(__dirname, "../surface-skills/mograph/references/spec-3d.md"), "utf8")).toContain("a model in an approved storyboard's final hold needs `\"animation\": \"none\"` (move it with tracks that end before the hold)");
    expect(hold(robot({ animation: "walk" }), ["walk", "wave"])).toContain("robot (3D model) plays its animation");
    // Unknown file: it may well move, so it is named.
    expect(hold(robot())).toContain("robot (3D model) plays its animation");
    expect(hold(robot({ animation: "none" }), ["walk"])).toBeUndefined();
    expect(hold(robot(), [])).toBeUndefined();
    expect(hold(robot({ speed: 0 }), ["walk"])).toBeUndefined();
    // Gone before the hold: not seen.
    expect(hold(robot({ out: 2500 }), ["walk"])).toBeUndefined();
  });


  it("names a video that stands still longer than the final hold, not only one that moves in it (review 2026-12-05)", () => {
    const still = (spec: MographSpec): string | undefined => boardIssues(spec, board()).find((m) => m.startsWith("The video stands still"));
    const spec = built();
    // Everything has stopped by 5.4 s: the last 1.6 s are still, where the board holds 1 s.
    spec.tracks[2].keyframes[1].t = 5400;
    expect(still(spec)).toBe("The video stands still for the last 1.6 s (from 0:05.40); the storyboard holds the last 1 s, at most 1.2 s. Keep something of the last shot moving gently until 0:06.00 (a slow push or a settle), then hold.");
    // Up to 1.2 s (and a frame) is a hold the board allows.
    spec.tracks[2].keyframes[1].t = 5800;
    expect(still(spec)).toBeUndefined();
    spec.tracks[2].keyframes[1].t = 5767;
    expect(still(spec)).toBeUndefined();
    // A video where nothing moves at all stands still all through.
    const none = built();
    delete none.folders;
    for (const e of none.elements) delete e.folder;
    none.tracks = [];
    for (const e of none.elements) e.props!.opacity = 1;
    expect(boardIssues(none, oneShot()).find((m) => m.startsWith("The video stands still"))?.startsWith("The video stands still for the last 7 s (from 0:00.00);")).toBe(true);
  });

});

describe("boardIssues: the shots an approved change leaves alone (review 2026-12-05)", () => {
  it("are not checked against the board: their folders, and the hook or hold of a first or last shot among them", () => {
    const spec = built();
    // The artist retimed the route in the timeline, and the intro's title comes in late.
    spec.folders!.route = { in: 2600, out: 5000 };
    spec.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    spec.tracks[2].keyframes[1].t = 6500;
    expect(boardIssues(spec, board())).toHaveLength(3);
    expect(boardIssues(spec, board(), undefined, { skip: ["route"] }).map((m) => m.split(":")[0])).toEqual(["Something still moves in the final hold", 'Nothing of the first shot ("intro") is on screen at 0']);
    expect(boardIssues(spec, board(), undefined, { skip: ["intro", "route", "end"] })).toEqual([]);
  });
});

describe("boardIssues (e): what is on screen at the hook", () => {
  const HOOK = 'Nothing of the first shot ("intro") is on screen at 0:00.60, where the storyboard puts the hook. Bring something of it in by then.';

  it("an unfiled backdrop is not the hook when the first shot has objects of its own (review 2026-12-05)", () => {
    const spec = built();
    spec.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    spec.elements.unshift({ id: "bg", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#202020" } });
    expect(boardIssues(spec, board())).toEqual([HOOK]);
    // With nothing filed in the first shot (its folder is named as missing), or on a one-shot board, what runs under every shot counts.
    delete el(spec, "title").folder;
    expect(boardIssues(spec, board())).not.toContain(HOOK);
    const one = built();
    one.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    one.elements.unshift({ id: "bg", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#202020" } });
    expect(boardIssues(one, oneShot())).not.toContain(HOOK);
  });

  it("a camera, a light, a particle layer or a group filed in the first shot draws nothing of its own: what is unfiled is the hook then (review 2, 2026-12-05)", () => {
    const two: StoryboardDraft = { shots: [{ id: "a", startMs: 0, endMs: 3000, read: "The product" }, { id: "b", startMs: 3000, endMs: 6000, read: "The logo" }], hookMs: 600, holdMs: 1000 };
    const hook = 'Nothing of the first shot ("a") is on screen at 0:00.60, where the storyboard puts the hook. Bring something of it in by then.';
    const checked = (raw: unknown): MographSpec => {
      const v = validateSpec(raw);
      if (!v.ok) throw new Error(v.errors.join("\n"));
      return v.spec;
    };
    // 3D: a camera move filed in "a"; the product (unfiled) is on screen from the first frame.
    const product = (cameraIn?: string): MographSpec =>
      checked({
        version: 1,
        kind: "3d",
        approach: { id: "explainer", reason: "A product turning in 3D, then the logo." },
        meta: { title: "P", width: 1280, height: 720, fps: 30, durationMs: 6000, background: "#000000" },
        folders: { a: { out: 3000 }, b: { in: 3000 } },
        elements: [
          { id: "cam", type: "camera", ...(cameraIn ? { folder: cameraIn } : {}), props: { x: 0, y: 0, z: 6 } },
          { id: "key", type: "light", light: "point", ...(cameraIn ? { folder: cameraIn } : {}), props: { x: 2, y: 3, z: 4, intensity: 1 } },
          { id: "prod", type: "model", src: "assets/robot.glb", animation: "none", props: { x: 0, y: 0, z: 0 } },
          { id: "logo", type: "mesh", folder: "b", geometry: "box", props: { x: 0, y: 1, z: 0, opacity: 0 } },
        ],
        tracks: [
          { target: "cam", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 3000, value: 3, ease: "inOutSine" }] },
          { target: "logo", property: "opacity", keyframes: [{ t: 3000, value: 0 }, { t: 4800, value: 1 }] },
        ],
      });
    expect(boardIssues(product(), two)).not.toContain(hook);
    expect(boardIssues(product("a"), two)).not.toContain(hook);
    // 2D: a particle burst filed in "a", the title unfiled.
    const burst = checked({
      version: 1,
      kind: "2d",
      approach: { id: "explainer", reason: "A burst then a title and a logo." },
      meta: { title: "P", width: 1280, height: 720, fps: 30, durationMs: 6000, background: "#000000" },
      folders: { a: { out: 3000 }, b: { in: 3000 } },
      elements: [
        { id: "burst", type: "particles", folder: "a", preset: "dust", props: { x: 0, y: 0, width: 1280, height: 720 } },
        { id: "title", type: "text", text: "Big news", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#ffffff" } },
        { id: "logo", type: "text", folder: "b", text: "Logo", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#ffffff", opacity: 0 } },
      ],
      tracks: [{ target: "logo", property: "opacity", keyframes: [{ t: 3000, value: 0 }, { t: 4800, value: 1 }] }],
    });
    expect(boardIssues(burst, two)).not.toContain(hook);
    // Something of its own that is seen, filed in "a" but not on screen yet: then that is the hook, and it is late.
    burst.elements.push({ id: "tag", type: "text", folder: "a", text: "New", props: { x: 100, y: 200, fontSize: 48, color: "#ffffff", opacity: 0 } });
    burst.tracks.push({ target: "tag", property: "opacity", keyframes: [{ t: 900, value: 0 }, { t: 1200, value: 1 }] });
    expect(boardIssues(burst, two)).toContain(hook);
  });


  it("an object at scale 0, outside the frame, not drawn yet or with no letters typed is not on screen (review 2026-12-05)", () => {
    const late: Array<[string, (s: MographSpec) => void]> = [
      ["a scale pop-in after the hook", (s) => ((el(s, "title").props!.scale = 0), s.tracks.push({ target: "title", property: "scale", keyframes: [{ t: 1500, value: 0 }, { t: 1800, value: 1 }] }))],
      ["scaleY 0 until after the hook", (s) => s.tracks.push({ target: "title", property: "scaleY", keyframes: [{ t: 1500, value: 0 }, { t: 1800, value: 1 }] })],
      ["a gsap pop from scale 0 after the hook", (s) => (s.gsap = { tweens: [{ target: "title", from: { scale: 0 }, duration: 0.3, position: 1.5 }] })],
      ["a slide in from off the frame after the hook", (s) => s.tracks.push({ target: "title", property: "x", keyframes: [{ t: 1500, value: -2000 }, { t: 1800, value: 100 }] })],
      ["a gsap slide from below the frame after the hook", (s) => (s.gsap = { tweens: [{ target: "title", from: { y: 900 }, duration: 0.3, position: 1.5 }] })],
      ["typed on after the hook", (s) => s.tracks.push({ target: "title", property: "chars", keyframes: [{ t: 1500, value: 0 }, { t: 1800, value: 14 }] })],
      ["inside a group at scale 0", (s) => (s.elements.unshift({ id: "box", type: "group", folder: "intro", props: { x: 0, y: 0, width: 1280, height: 720, scale: 0 } }), (el(s, "title").parent = "box"), delete el(s, "title").folder)],
    ];
    for (const [what, edit] of late) {
      const spec = built();
      spec.tracks[0].keyframes = [{ t: 0, value: 1 }, { t: 400, value: 1 }];
      edit(spec);
      expect([what, validateSpec(spec).ok]).toEqual([what, true]);
      expect([what, boardIssues(spec, board())]).toEqual([what, [HOOK]]);
    }
    // A line drawn on after the hook: nothing of it shows until then. A filled shape shows its fill whatever its outline does.
    const line = built();
    line.tracks[0].keyframes = [{ t: 700, value: 0 }, { t: 1000, value: 1 }];
    line.elements.push({ id: "under", type: "shape", folder: "intro", shape: "rect", props: { x: 100, y: 380, width: 600, height: 4, stroke: "#ffffff", strokeWidth: 2, draw: 0 } });
    line.tracks.push({ target: "under", property: "draw", keyframes: [{ t: 1500, value: 0 }, { t: 1800, value: 1 }] });
    expect(boardIssues(line, board())).toEqual([HOOK]);
    el(line, "under").props!.fill = "#e5534b";
    expect(boardIssues(line, board())).toEqual([]);
    // In the frame, at full size, by the hook: seen.
    const ok = built();
    ok.tracks.push({ target: "title", property: "x", keyframes: [{ t: 0, value: -2000 }, { t: 500, value: 100 }] });
    expect(boardIssues(ok, board())).toEqual([]);
  });


  it("reads a gsap yoyo: an even number of runs ends where it began, an odd number where it goes (review 2026-12-05)", () => {
    const spec = built();
    spec.tracks.splice(0, 1);
    el(spec, "title").props!.opacity = 1;
    // A blink: four runs of 0.1 s, back to fully shown by 0.4 s.
    spec.gsap = { tweens: [{ target: "title", to: { opacity: 0 }, duration: 0.1, repeat: 3, yoyo: true, position: 0 }] };
    expect(boardIssues(spec, board())).toEqual([]);
    // Three runs: it ends hidden.
    spec.gsap.tweens[0].repeat = 2;
    expect(boardIssues(spec, board())).toEqual([HOOK]);
    // From 0 and back: two runs end at the "from" value, hidden.
    spec.gsap = { tweens: [{ target: "title", from: { opacity: 0 }, duration: 0.2, repeat: 1, yoyo: true, position: 0 }] };
    expect(boardIssues(spec, board())).toEqual([HOOK]);
    // Without yoyo every run plays forward: it ends shown.
    delete spec.gsap.tweens[0].yoyo;
    expect(boardIssues(spec, board())).toEqual([]);
  });

});
