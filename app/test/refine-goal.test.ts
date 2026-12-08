/**
 * A refinement loop's goal (2026-12-08): what was asked for a 3D model, kept with the gallery's record; the pictures the
 * page names, found and copied by main; what the reviser is told of them; the judge's rule; the estimate's count; and
 * the setup's brief made from what was asked.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { copyGoal, goalFile, goalFiles, goalForJudge, goalForReviser, goalOnDisk, GOAL_SHOWN_BYTES } from "../src/main/refine/goal.js";
import type { TaggableRef } from "../src/main/reference-tags.js";
import { askedChain, MODEL3D_ASKED, type Model3dAsk } from "../src/shared/model3d.js";
import { GOAL_RULE, judgePrompt, splitBrief } from "../src/shared/refine/brief.js";
import { DEFAULT_LIMITS, estimateLoop, GOAL_PICTURE_TOKENS } from "../src/shared/refine/limits.js";
import { REFINE_GOAL_MAX } from "../src/shared/refine/types.js";
import { askedBrief, askedPictures, goalKey, goalReference } from "../src/renderer/src/components/refine/refine-format.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

function production(): { dir: string; refs: TaggableRef[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goal-"));
  fs.mkdirSync(path.join(dir, "references"), { recursive: true });
  fs.mkdirSync(path.join(dir, "3d", "pictures"), { recursive: true });
  for (const f of ["references/dummy.png", "references/still.jpg", "references/style.webp", "3d/pictures/attached-aaa.png"]) fs.writeFileSync(path.join(dir, f), PNG);
  fs.writeFileSync(path.join(dir, "references", "notes.txt"), "not a picture");
  const ref = (over: Partial<TaggableRef>): TaggableRef => ({ id: over.name!, name: "", kind: "image", styleTagged: false, picture: null, media: null, ...over });
  return {
    dir,
    refs: [
      ref({ name: "Crash Test Dummy", aliases: ["Dummy"], picture: path.join(dir, "references", "dummy.png") }),
      ref({ name: "Clip", kind: "video", picture: path.join(dir, "references", "still.jpg") }),
      ref({ name: "Look", styleTagged: true, picture: path.join(dir, "references", "style.webp") }),
      ref({ name: "Theme", kind: "audio", picture: null }),
      ref({ name: "Gone", picture: path.join(dir, "references", "gone.png") }),
    ],
  };
}

describe("goal pictures, found by main", () => {
  it("a path must stay inside the production and be a picture that is there; a name is a reference's picture", () => {
    const { dir, refs } = production();
    expect(goalFile({ name: "x", path: "3d/pictures/attached-aaa.png" }, dir, refs)).toBe(path.join(dir, "3d", "pictures", "attached-aaa.png"));
    expect(goalFile({ name: "x", path: "3d\\pictures\\attached-aaa.png" }, dir, refs)).toBe(path.join(dir, "3d", "pictures", "attached-aaa.png"));
    for (const bad of ["../outside.png", "3d/../../outside.png", path.join(dir, "references", "dummy.png"), "references/notes.txt", "references/missing.png", ""]) {
      expect(goalFile({ name: "x", path: bad }, dir, refs), bad).toBeNull();
    }
    // By name or alias; a video's still; a style reference too (the user put it in the goal).
    expect(goalFile({ name: "Crash Test Dummy" }, dir, refs)).toBe(path.join(dir, "references", "dummy.png"));
    expect(goalFile({ name: "dummy" }, dir, refs)).toBe(path.join(dir, "references", "dummy.png"));
    expect(goalFile({ name: "Clip" }, dir, refs)).toBe(path.join(dir, "references", "still.jpg"));
    expect(goalFile({ name: "Look" }, dir, refs)).toBe(path.join(dir, "references", "style.webp"));
    // No picture: audio, a file since deleted, a name no reference answers to.
    for (const name of ["Theme", "Gone", "Nobody"]) expect(goalFile({ name }, dir, refs), name).toBeNull();
  });

  it("each file once, at most the cap; what was not found is named", () => {
    const { dir, refs } = production();
    const r = goalFiles([{ name: "Crash Test Dummy" }, { name: "Dummy" }, { name: "Mine", path: "references/dummy.png" }, { name: "Gone" }, { name: "Clip" }], dir, refs);
    expect(r.found).toEqual([
      { name: "Crash Test Dummy", file: path.join(dir, "references", "dummy.png") },
      { name: "Clip", file: path.join(dir, "references", "still.jpg") },
    ]);
    expect(r.missing).toEqual(["Gone"]);
    const many = Array.from({ length: REFINE_GOAL_MAX + 3 }, (_, i) => ({ name: `p${i}` }));
    expect(goalFiles(many, dir, refs).missing).toHaveLength(REFINE_GOAL_MAX);
  });

  it("Start copies them into the loop's folder by name; a Continue copies them from the old loop's folder", () => {
    const { dir } = production();
    const loopA = path.join(dir, "refine", "a");
    const first = copyGoal(loopA, [
      { name: "Crash Test Dummy", file: path.join(dir, "references", "dummy.png") },
      { name: "Clip (still)", file: path.join(dir, "references", "still.jpg") },
      { name: "Gone", file: path.join(dir, "references", "gone.png") },
    ]);
    expect(first.goal).toEqual({ pictures: [{ name: "Crash Test Dummy", file: "goal/1-crash-test-dummy.png" }, { name: "Clip (still)", file: "goal/2-clip-still.jpg" }] });
    expect(first.missing).toEqual(["Gone"]);
    fs.rmSync(path.join(dir, "references"), { recursive: true });
    const loopB = path.join(dir, "refine", "b");
    const kept = copyGoal(loopB, first.goal!.pictures, loopA);
    expect(kept.goal).toEqual(first.goal);
    expect(goalOnDisk(loopB, kept.goal).map((p) => p.file)).toEqual([path.join(loopB, "goal", "1-crash-test-dummy.png"), path.join(loopB, "goal", "2-clip-still.jpg")]);
    expect(copyGoal(path.join(dir, "refine", "c"), []).goal).toBeUndefined();
  });

  it("the reviser sees them when it can (each small enough), and is told what they are for; otherwise it gets their names", () => {
    const { dir } = production();
    const big = path.join(dir, "big.png");
    fs.writeFileSync(big, Buffer.alloc(GOAL_SHOWN_BYTES + 1));
    const pics = [
      { name: "Crash Test Dummy", file: path.join(dir, "references", "dummy.png") },
      { name: "Poster", file: big },
    ];
    const seen = goalForReviser(pics, true);
    expect(seen.attachments).toEqual([{ dataUrl: `data:image/png;base64,${PNG.toString("base64")}`, name: "Crash Test Dummy", mime: "image/png" }]);
    expect(seen.line).toBe(
      "Goal pictures, attached to this message: “Crash Test Dummy”. They show what the brief describes: match their shape, proportions, pose and parts. Their lighting, photo texture and background are not part of the goal. The brief also comes with a goal picture you cannot see (“Poster”): go by the brief's words for it."
    );
    const blind = goalForReviser(pics, false);
    expect(blind.attachments).toEqual([]);
    expect(blind.line).toBe("The brief also comes with goal pictures you cannot see (“Crash Test Dummy”, “Poster”): go by the brief's words for them.");
    expect(goalForReviser([], true)).toEqual({ attachments: [], line: "" });
  });

  it("Start shrinks a picture too large to send to a JPEG; one that cannot be shrunk is kept, and the judge is not sent it", () => {
    const { dir } = production();
    const big = path.join(dir, "references", "poster.png");
    fs.writeFileSync(big, Buffer.alloc(GOAL_SHOWN_BYTES + 1, 7));
    const JPEG = Buffer.from("ffd8ffe000104a46494600", "hex");
    const asked: number[] = [];
    const shrink = (bytes: Buffer, limit: number): Buffer => {
      asked.push(bytes.length, limit);
      return JPEG;
    };
    const pics = [
      { name: "Crash Test Dummy", file: path.join(dir, "references", "dummy.png") },
      { name: "Poster.png", file: big },
    ];
    const loop = path.join(dir, "refine", "a");
    const done = copyGoal(loop, pics, undefined, shrink);
    // Only the large one is shrunk; the small one is copied as it is.
    expect(asked).toEqual([GOAL_SHOWN_BYTES + 1, GOAL_SHOWN_BYTES]);
    expect(done.goal).toEqual({ pictures: [{ name: "Crash Test Dummy", file: "goal/1-crash-test-dummy.png" }, { name: "Poster.png", file: "goal/2-poster.jpg" }] });
    expect(fs.readFileSync(path.join(loop, "goal", "2-poster.jpg"))).toEqual(JPEG);
    expect(goalForJudge(goalOnDisk(loop, done.goal)).map((p) => [p.label, p.url.slice(0, 23)])).toEqual([
      ["Crash Test Dummy", "data:image/png;base64,i"],
      ["Poster.png", "data:image/jpeg;base64,"],
    ]);
    // A picture that cannot be shrunk (a WebP nativeImage cannot read, say): copied as it is, named to the reviser,
    // and left out of the judge's pictures, so no judge call fails on it.
    const stuck = path.join(dir, "refine", "b");
    const kept = copyGoal(stuck, pics, undefined, () => {
      throw new Error("cannot decode");
    });
    expect(kept.goal?.pictures.map((p) => p.file)).toEqual(["goal/1-crash-test-dummy.png", "goal/2-poster.png"]);
    expect(goalForJudge(goalOnDisk(stuck, kept.goal)).map((p) => p.label)).toEqual(["Crash Test Dummy"]);
    expect(goalForReviser(goalOnDisk(stuck, kept.goal), true).attachments.map((a) => a.name)).toEqual(["Crash Test Dummy"]);
  });
});

describe("the judge and the estimate", () => {
  const input = { rubric: { categories: [{ id: "brief", label: "Brief", weight: 1, about: "meets the brief" }], rules: [] }, brief: splitBrief("A dummy in an A-pose."), constraints: [], units: [], checks: [], subject: "a Forma model", hasIncumbent: false, swap: false };

  it("with goal pictures the judge gets the rule, and is told they come first and are not scored", () => {
    const { system, text } = judgePrompt({ ...input, goal: 2 });
    expect(system).toContain(`- ${GOAL_RULE} A difference from them is a defect of the brief's line it concerns: cite that line.`);
    expect(text).toContain("First the goal: 2 pictures of what the brief describes (not scored).");
    const none = judgePrompt(input);
    expect(none.system).not.toContain("goal pictures");
    expect(none.text).not.toContain("First the goal");
  });

  it("each goal picture is read by every reviser call and every judge call: the estimate counts it", () => {
    const rates = { input: 3, output: 15 };
    const base = estimateLoop("forma", { ...DEFAULT_LIMITS }, rates);
    expect(estimateLoop("forma", { ...DEFAULT_LIMITS }, rates, 0)).toEqual(base);
    const two = estimateLoop("forma", { ...DEFAULT_LIMITS }, rates, 2);
    // 3 passes of about 8 reviser calls, and 4 judge calls.
    expect(two.tokens - base.tokens).toBe(2 * GOAL_PICTURE_TOKENS * (8 * 3 + 4));
    expect(two.usd!).toBeGreaterThan(base.usd!);
  });
});

describe("what was asked, kept with a 3D model", () => {
  const ask = (text: string, pictures: Model3dAsk["pictures"] = []): Model3dAsk => ({ text, pictures });

  it("keeps the newest 6 messages, drops older ones past 4,000 characters, and cuts a newest one that alone is longer", () => {
    const eight = Array.from({ length: 8 }, (_, i) => ask(`m${i}`));
    expect(askedChain(eight).map((a) => a.text)).toEqual(["m2", "m3", "m4", "m5", "m6", "m7"]);
    const long = [ask("a".repeat(2500)), ask("b".repeat(1000)), ask("c".repeat(2000))];
    expect(askedChain(long).map((a) => a.text.length)).toEqual([1000, 2000]);
    expect(askedChain([ask("x"), ask("y".repeat(MODEL3D_ASKED.chars + 10))]).map((a) => a.text.length)).toEqual([MODEL3D_ASKED.chars]);
    // An empty message is kept only for its pictures.
    expect(askedChain([ask("  "), ask("", [{ name: "p.png", path: "3d/pictures/p.png" }]), ask("Make it.")]).map((a) => a.text)).toEqual(["", "Make it."]);
  });

  it("the setup's brief: each message on its own line, tags as written, then the size line; the attached pictures each once", () => {
    const asked = [ask("@[Crash Test Dummy] Create this crash test dummy\nin an A-Pose", [{ name: "side.png", path: "3d/pictures/attached-1.png" }]), ask("Try again, but use Forma instead", [{ name: "side.png", path: "3d/pictures/attached-1.png" }, { name: "Crash Test Dummy" }])];
    expect(askedBrief(asked, "crash-test-dummy-forma")).toBe(
      "Match what was asked in the 3D chat:\n- @[Crash Test Dummy] Create this crash test dummy in an A-Pose\n- Try again, but use Forma instead\nKeep the model “crash-test-dummy-forma” at its size, fix what looks wrong or unfinished, and keep every part a closed, valid solid."
    );
    expect(askedBrief([], "x")).toBeNull();
    expect(askedBrief([ask("   ")], "x")).toBeNull();
    expect(askedPictures(asked)).toEqual([{ name: "side.png", path: "3d/pictures/attached-1.png" }]);
    // The judge reads one line per message (the header and the size line are lines too).
    expect(splitBrief(askedBrief(asked, "d")!).map((l) => l.id)).toEqual(["R1", "R2", "R3", "R4"]);
    expect(goalKey({ name: "Crash Test Dummy" })).toBe(goalKey({ name: " crash test dummy " }));
    expect(goalKey({ name: "a", path: "3d/x.png" })).not.toBe(goalKey({ name: "a" }));
  });

  it("the setup offers as goal pictures only references main can send: a PNG, JPEG or WebP picture (a video's still too), no GIF, no audio", () => {
    expect(goalReference({ artwork: "cascade-media://p/references/dummy.png" })).toBe(true);
    expect(goalReference({ artwork: "cascade-media://p/references/Still.JPEG?v=3" })).toBe(true);
    expect(goalReference({ artwork: "cascade-media://p/references/clip-still.webp", media: "video" })).toBe(true);
    expect(goalReference({ artwork: "data:image/jpeg;base64,AAAA" })).toBe(true);
    expect(goalReference({ artwork: "cascade-media://p/references/spin.gif" })).toBe(false);
    expect(goalReference({ artwork: "data:image/gif;base64,AAAA" })).toBe(false);
    expect(goalReference({ artwork: "", media: "audio" })).toBe(false);
  });
});
