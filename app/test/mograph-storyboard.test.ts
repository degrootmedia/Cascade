/**
 * Storyboard (Feature #53): the shot list the user approves before the agent
 * writes a spec. Pure rules shared by main and the renderer: what a valid
 * board is, how a reorder re-times it, what changed between revisions, the
 * messages the app writes for the model, and when a project needs a board.
 */
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { DisplayItem } from "../src/shared/ipc.js";
import { formatTime } from "../src/shared/mograph/playback.js";
import { starterSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { loadSkills } from "../src/main/skills.js";
import {
  BOARD_SKILLS,
  SHOT_ID_RE,
  STORYBOARD_LIMITS,
  approvalMessage,
  approvalScope,
  approvedDraft,
  boardSkillsGate,
  boardToBuild,
  builtToApproved,
  currentRevision,
  describeStoryboard,
  diffStoryboards,
  loadStoryboard,
  needsStoryboard,
  reorderShots,
  sameDraft,
  shotPrints,
  skillsReadIn,
  storyboardChangeLines,
  storyboardChangeRequest,
  storyboardGate,
  storyboardLength,
  storyboardScope,
  storyboardState,
  storyboardStatusLabel,
  storyboardSummary,
  storyboardWarnings,
  unaffectedShots,
  validateStoryboard,
  type MographStoryboard,
  type StoryboardDraft,
  type StoryboardRevision,
} from "../src/shared/mograph/storyboard.js";

const AT = "2026-12-05T10:00:00.000Z";

const example = (): StoryboardDraft => ({
  shots: [
    { id: "hook", startMs: 0, endMs: 1200, read: "The tunnels are dark", visual: "Black frame, one red lamp flickers on" },
    { id: "route", startMs: 1200, endMs: 5000, read: "Your route, drawn line by line", say: "Every line you ride, drawn as you go." },
    { id: "map", startMs: 5000, endMs: 8000, read: "Every station on one map" },
    { id: "logo", startMs: 8000, endMs: 10200, read: "Metro 2033" },
  ],
  hookMs: 600,
  holdMs: 1000,
  style: "Background #0d1117, lines #e5534b and #4c8dff, titles 64 px weight 700, moves 400 ms power2.out.",
});

const revision = (d: StoryboardDraft, rev: number, by: "agent" | "artist" = "agent"): StoryboardRevision => ({ ...structuredClone(d), rev, at: AT, by });
const errorsOf = (raw: unknown): string[] => validateStoryboard(raw).errors;
const withShots = (shots: StoryboardDraft["shots"], extra: Partial<StoryboardDraft> = {}): StoryboardDraft => ({ ...example(), shots, ...extra });
/** n contiguous shots of `ms` each. */
const evenShots = (n: number, ms: number): StoryboardDraft["shots"] => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, startMs: i * ms, endMs: (i + 1) * ms, read: `Shot ${i + 1}` }));

describe("validateStoryboard", () => {
  it("accepts a good board and gives it back unchanged, with no warnings", () => {
    const r = validateStoryboard(example());
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.draft).toEqual(example());
    expect(storyboardLength(r.draft!)).toBe(10_200);
  });

  it("states the limits the design asks for", () => {
    expect(STORYBOARD_LIMITS).toMatchObject({ maxShots: 24, minShotMs: 300, maxHookMs: 1000, minHoldMs: 800, maxHoldMs: 1200, maxRead: 140, maxVisual: 300, maxSay: 400, maxStyle: 400, maxNote: 300, maxRevisions: 20, windowToleranceMs: 500, maxProposalsPerRequest: 3 });
    for (const ok of ["intro", "a", "shot-2", "x".repeat(24)]) expect(SHOT_ID_RE.test(ok)).toBe(true);
    for (const bad of ["Intro", "2nd", "a_b", "a b", "", "x".repeat(25), "-a"]) expect(SHOT_ID_RE.test(bad)).toBe(false);
  });

  it("refuses what is not a board, in words that say what a board is", () => {
    for (const raw of [null, "shots", [], 5]) expect(errorsOf(raw)[0]).toMatch(/shots.*hookMs.*holdMs/);
    expect(errorsOf({ ...example(), shots: "none" })[0]).toMatch(/shots must be a list of 1 to 24 shots/);
    expect(errorsOf({ ...example(), shots: [] })[0]).toMatch(/shots must be a list of 1 to 24 shots/);
    expect(validateStoryboard({ ...example(), shots: [] }).draft).toBeNull();
  });

  it("refuses a gap, an overlap, a late start, a short shot and too many shots", () => {
    const gap = example();
    gap.shots[2].startMs = 5200;
    expect(errorsOf(gap)).toEqual([expect.stringMatching(/^shots\[2\]\.startMs must be 5000, where shots\[1\] \("route"\) ends/)]);
    const overlap = example();
    overlap.shots[1].startMs = 1000;
    expect(errorsOf(overlap)[0]).toMatch(/^shots\[1\]\.startMs must be 1200/);
    const late = example();
    late.shots[0].startMs = 100;
    expect(errorsOf(late)[0]).toMatch(/^shots\[0\]\.startMs must be 0/);
    const short = withShots([{ id: "a", startMs: 0, endMs: 1200, read: "A" }, { id: "b", startMs: 1200, endMs: 1450, read: "B" }, { id: "c", startMs: 1450, endMs: 3000, read: "C" }]);
    expect(errorsOf(short)).toEqual([expect.stringMatching(/^shots\[1\] \("b"\) lasts 250 ms; a shot lasts at least 300 ms/)]);
    const backwards = example();
    backwards.shots[3].endMs = 7000;
    expect(errorsOf(backwards).join("\n")).toMatch(/shots\[3\] \("logo"\) lasts -1000 ms/);
    expect(errorsOf(withShots(evenShots(25, 1000)))[0]).toMatch(/shots must be a list of 1 to 24 shots/);
    expect(errorsOf(withShots(evenShots(24, 1000)))).toEqual([]);
    const fraction = example();
    fraction.shots[1].endMs = 5000.5;
    expect(errorsOf(fraction).join("\n")).toMatch(/shots\[1\]\.endMs must be a whole number of ms/);
  });

  it("refuses ids that are taken twice or cannot be folder names", () => {
    const twice = example();
    twice.shots[2].id = "route";
    expect(errorsOf(twice)).toEqual([expect.stringMatching(/^shots\[2\]\.id "route" is used twice/)]);
    for (const bad of ["Map", "2map", "map_2", "x".repeat(25), 7]) {
      const b = example();
      (b.shots[2] as { id: unknown }).id = bad;
      expect(errorsOf(b)[0]).toMatch(/^shots\[2\]\.id must be a lower-case id of 1 to 24 characters/);
    }
  });

  it("refuses a read that is empty, too long or on two lines, and over-long visual, say, style and note", () => {
    const read = (v: unknown): string[] => {
      const b = example();
      (b.shots[1] as { read: unknown }).read = v;
      return errorsOf(b);
    };
    expect(read("")[0]).toMatch(/^shots\[1\]\.read must be/);
    expect(read("   ")[0]).toMatch(/^shots\[1\]\.read must be/);
    expect(read(undefined)[0]).toMatch(/^shots\[1\]\.read must be/);
    expect(read("x".repeat(141))[0]).toMatch(/^shots\[1\]\.read has 141 characters; keep it to 140/);
    expect(read("x".repeat(140))).toEqual([]);
    expect(read("One line\nand another")[0]).toMatch(/^shots\[1\]\.read must be one line/);
    const field = (k: "visual" | "say", v: unknown): string[] => {
      const b = example();
      (b.shots[0] as unknown as Record<string, unknown>)[k] = v;
      return errorsOf(b);
    };
    expect(field("visual", "x".repeat(301))[0]).toMatch(/^shots\[0\]\.visual must be text of at most 300 characters/);
    expect(field("visual", 5)[0]).toMatch(/^shots\[0\]\.visual must be text/);
    expect(field("say", "x".repeat(401))[0]).toMatch(/^shots\[0\]\.say must be text of at most 400 characters/);
    expect(errorsOf({ ...example(), style: "x".repeat(401) })[0]).toMatch(/^style must be one paragraph of at most 400 characters/);
    expect(errorsOf({ ...example(), style: "x".repeat(400) })).toEqual([]);
    expect(errorsOf({ ...example(), style: 12 })[0]).toMatch(/^style must be one paragraph/);
    expect(errorsOf({ ...example(), note: "x".repeat(301) })[0]).toMatch(/^note must be text of at most 300 characters/);
  });

  it("keeps the style one paragraph and drops empty optional text", () => {
    const r = validateStoryboard({ ...example(), style: "  Background #0d1117.\n\n Titles 64 px,\r\n moves 400 ms.  ", note: "  ", shots: example().shots.map((s, i) => (i === 0 ? { ...s, visual: "", say: "  " } : s)) });
    expect(r.errors).toEqual([]);
    expect(r.draft!.style).toBe("Background #0d1117. Titles 64 px, moves 400 ms.");
    expect(r.draft).not.toHaveProperty("note");
    expect(r.draft!.shots[0]).toEqual({ id: "hook", startMs: 0, endMs: 1200, read: "The tunnels are dark" });
    // Fields the board does not have are not kept.
    const extra = validateStoryboard({ ...example(), title: "x", shots: example().shots.map((s) => ({ ...s, durationMs: 5 })) });
    expect(extra.draft).toEqual(example());
  });

  it("refuses a hook after the first second or past the first shot, and a hold outside 0.8 to 1.2 s or longer than the last shot", () => {
    expect(errorsOf({ ...example(), hookMs: 1001 })[0]).toMatch(/^hookMs must be a whole number of ms from 0 to 1000/);
    expect(errorsOf({ ...example(), hookMs: -1 })[0]).toMatch(/^hookMs must be/);
    expect(errorsOf({ ...example(), hookMs: 2.5 })[0]).toMatch(/^hookMs must be/);
    expect(errorsOf({ ...example(), hookMs: "600" })[0]).toMatch(/^hookMs must be/);
    expect(errorsOf({ ...example(), hookMs: 0 })).toEqual([]);
    expect(errorsOf({ ...example(), hookMs: 1000 })).toEqual([]);
    const shortFirst = withShots([{ id: "a", startMs: 0, endMs: 500, read: "A" }, { id: "b", startMs: 500, endMs: 3000, read: "B" }], { hookMs: 500 });
    expect(errorsOf(shortFirst)).toEqual([expect.stringMatching(/^hookMs \(500\) must be before the first shot \("a"\) ends at 500 ms/)]);
    expect(errorsOf({ ...example(), holdMs: 799 })[0]).toMatch(/^holdMs must be a whole number of ms from 800 to 1200/);
    expect(errorsOf({ ...example(), holdMs: 1201 })[0]).toMatch(/^holdMs must be/);
    expect(errorsOf({ ...example(), holdMs: 800 })).toEqual([]);
    expect(errorsOf({ ...example(), holdMs: 1200 })).toEqual([]);
    const shortLast = withShots([{ id: "a", startMs: 0, endMs: 2000, read: "A" }, { id: "b", startMs: 2000, endMs: 2900, read: "B" }], { holdMs: 1000 });
    expect(errorsOf(shortLast)).toEqual([expect.stringMatching(/^holdMs \(1000\) is longer than the last shot \("b", 900 ms\)/)]);
  });

  it("refuses a board longer than a video can be", () => {
    expect(errorsOf(withShots(evenShots(24, 30_000)))).toEqual([expect.stringMatching(/^The storyboard lasts 12:00\.00; a video lasts at most 10:00\.00/)]);
  });

  it("warns, without refusing, about two reads in one shot and a voice line too long for its shot", () => {
    const two = example();
    two.shots[2].read = "Every station. On one map.";
    const r = validateStoryboard(two);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^shots\[2\]\.read \("map"\) looks like more than one sentence/)]);
    const talky = example();
    talky.shots[0].say = "This is a much longer voice line than a shot of one second and a bit can hold.";
    expect(validateStoryboard(talky).warnings).toEqual([expect.stringMatching(/^shots\[0\]\.say \("hook"\) has 18 words: about 7\.2 s at 2\.5 words a second, but the shot lasts 1\.2 s/)]);
    expect(storyboardWarnings(example())).toEqual([]);
  });

  it("sums a board up in a few words", () => {
    expect(storyboardSummary(example())).toBe("4 shots, 10.2 s, the hook by 0.6 s, a final hold of 1 s");
    expect(storyboardSummary(withShots([{ id: "only", startMs: 0, endMs: 2500, read: "One" }], { hookMs: 0, holdMs: 1200 }))).toBe("1 shot, 2.5 s, the hook by 0 s, a final hold of 1.2 s");
  });
});

describe("reorderShots", () => {
  it("keeps every shot's length and re-times them one after another from 0", () => {
    const { draft, warnings } = reorderShots(example(), ["hook", "map", "route", "logo"]);
    expect(draft.shots.map((s) => [s.id, s.startMs, s.endMs])).toEqual([["hook", 0, 1200], ["map", 1200, 4200], ["route", 4200, 8000], ["logo", 8000, 10200]]);
    expect(draft.shots[2].say).toBe("Every line you ride, drawn as you go.");
    expect(warnings).toEqual([]);
    expect(validateStoryboard(draft).errors).toEqual([]);
    // The board it was given is left as it was.
    expect(example().shots[1].id).toBe("route");
  });

  it("warns when another shot opens the video, and keeps the hook inside it", () => {
    const d = withShots([{ id: "a", startMs: 0, endMs: 1200, read: "A" }, { id: "b", startMs: 1200, endMs: 1600, read: "B" }, { id: "c", startMs: 1600, endMs: 4000, read: "C" }], { hookMs: 600 });
    const { draft, warnings } = reorderShots(d, ["b", "a", "c"]);
    expect(draft.hookMs).toBe(399);
    expect(warnings).toEqual([expect.stringMatching(/^"b" now opens the video: the hook moves to 0:00\.40, inside it/)]);
    expect(validateStoryboard(draft).errors).toEqual([]);
    const fits = reorderShots(example(), ["route", "hook", "map", "logo"]);
    expect(fits.draft.hookMs).toBe(600);
    expect(fits.warnings).toEqual([expect.stringMatching(/^"route" now opens the video: the hook \(by 0:00\.60\) must be in it/)]);
  });

  it("warns when the last shot is shorter than the final hold, and shortens the hold when it can", () => {
    const d = withShots([{ id: "a", startMs: 0, endMs: 900, read: "A" }, { id: "b", startMs: 900, endMs: 1400, read: "B" }, { id: "c", startMs: 1400, endMs: 3000, read: "C" }], { hookMs: 300, holdMs: 1200 });
    const shorter = reorderShots(d, ["b", "c", "a"]);
    expect(shorter.draft.holdMs).toBe(900);
    expect(shorter.warnings).toContainEqual(expect.stringMatching(/^"a" now ends the video: the final hold becomes 0\.9 s, its whole length/));
    expect(validateStoryboard(shorter.draft).errors).toEqual([]);
    const tooShort = reorderShots(d, ["a", "c", "b"]);
    expect(tooShort.draft.holdMs).toBe(1200);
    expect(tooShort.warnings).toContainEqual(expect.stringMatching(/^"b" now ends the video, but it lasts 0\.5 s and the final hold needs at least 0\.8 s/));
    expect(validateStoryboard(tooShort.draft).errors).not.toEqual([]);
  });

  it("refuses an order that does not name every shot once", () => {
    for (const bad of [["hook", "route", "map"], ["hook", "route", "map", "logo", "extra"], ["hook", "route", "map", "map"], ["hook", "route", "map", "nope"]]) {
      expect(() => reorderShots(example(), bad)).toThrow(/every shot once/);
    }
  });
});

describe("diffStoryboards", () => {
  it("finds nothing between equal boards, and only new shots against none", () => {
    expect(diffStoryboards(example(), example())).toEqual([]);
    expect(diffStoryboards(undefined, example()).map((c) => [c.id, c.kind])).toEqual([["hook", "new"], ["route", "new"], ["map", "new"], ["logo", "new"]]);
  });

  it("tells new, removed, moved, retimed and reworded shots apart", () => {
    const to: StoryboardDraft = withShots([
      { id: "hook", startMs: 0, endMs: 1200, read: "The tunnels are dark", visual: "Black frame, one red lamp flickers on" },
      { id: "map", startMs: 1200, endMs: 4200, read: "Every station on one map" },
      { id: "route", startMs: 4200, endMs: 9000, read: "Your route, drawn line by line", say: "Every line you ride, drawn as you go." },
      { id: "end", startMs: 9000, endMs: 10_000, read: "Ride tonight" },
    ]);
    expect(diffStoryboards(example(), to)).toEqual([
      { id: "map", kind: "changed", moved: true, retimed: false, reworded: false, was: [5000, 8000], now: [1200, 4200] },
      { id: "route", kind: "changed", moved: true, retimed: true, reworded: false, was: [1200, 5000], now: [4200, 9000] },
      { id: "end", kind: "new", now: [9000, 10_000] },
      { id: "logo", kind: "removed", was: [8000, 10_200] },
    ]);
    const words = example();
    words.shots[0].visual = "A red lamp";
    expect(diffStoryboards(example(), words)).toEqual([{ id: "hook", kind: "changed", moved: false, retimed: false, reworded: true, was: [0, 1200], now: [0, 1200] }]);
  });
});

describe("the app's messages to the model", () => {
  const proposed = (d = example()): MographStoryboard => ({ status: "proposed", revisions: [revision(d, 1)] });
  const changed = (): { board: MographStoryboard; to: StoryboardDraft } => {
    const to = reorderShots(example(), ["hook", "map", "route", "logo"]).draft;
    to.shots[3].read = "Metro 2033: out now";
    return { board: { status: "changed", revisions: [revision(example(), 1), revision(example(), 2), revision(to, 3, "artist")], approved: revision(example(), 2), built: revision(example(), 2) }, to };
  };

  it("a first approval says the board is approved and how big it is", () => {
    const m = approvalMessage(proposed());
    expect(m.startsWith("Storyboard approved. ")).toBe(true);
    expect(m).toBe("Storyboard approved. Revision 1: 4 shots, 10.2 s, the hook by 0.6 s, a final hold of 1 s. Build the video from it in one write: one folder per shot named by its id, with the shot's in/out.");
    expect(approvalMessage(proposed(withShots([{ id: "only", startMs: 0, endMs: 3000, read: "One" }])))).toMatch(/^Storyboard approved\. Revision 1: 1 shot, 3 s, the hook by 0\.6 s, a final hold of 1 s\. Build the video from it in one write\.$/);
  });

  it("an approved change lists only the shots that changed, the same way every time", () => {
    const { board } = changed();
    const m = approvalMessage(board);
    expect(m).toBe(approvalMessage(structuredClone(board)));
    const lines = m.split("\n");
    expect(lines[0]).toBe("Storyboard change approved. Revision 3 changes approved revision 2. Change only these shots and leave the others as they are:");
    expect(lines.slice(1)).toEqual([
      `- map: moved, was ${formatTime(5000)}–${formatTime(8000)}, now ${formatTime(1200)}–${formatTime(4200)}`,
      `- route: moved, was ${formatTime(1200)}–${formatTime(5000)}, now ${formatTime(4200)}–${formatTime(8000)}`,
      '- logo: reworded: "Metro 2033: out now"',
    ]);
    expect(m).not.toMatch(/- hook/);
  });

  it("an approved change names new and removed shots, and a new hook, hold or style", () => {
    const to = example();
    to.shots = [...to.shots.slice(0, 3), { id: "end", startMs: 8000, endMs: 10_200, read: "Ride tonight" }];
    to.hookMs = 400;
    to.holdMs = 800;
    to.style = "Light: background #ffffff.";
    const board: MographStoryboard = { status: "changed", revisions: [revision(example(), 1), revision(to, 2)], approved: revision(example(), 1), built: revision(example(), 1) };
    expect(approvalMessage(board).split("\n").slice(1)).toEqual([
      `- end: new, ${formatTime(8000)}–${formatTime(10_200)}: "Ride tonight"`,
      `- logo: removed (was ${formatTime(8000)}–${formatTime(10_200)}): delete its folder and objects`,
      `- the hook: now by ${formatTime(400)} (was ${formatTime(600)}), in "hook"`,
      '- the final hold: now 0.8 s (was 1 s), at the end of "end"',
      '- the style: now "Light: background #ffffff." (it applies to every shot)',
    ]);
  });

  it("a change request starts with the words the stand-ins key on", () => {
    expect(storyboardChangeRequest("  make the map shot shorter ")).toBe("Change the storyboard: make the map shot shorter");
  });

  it("every state of the project gives a first line that starts with 'Storyboard: ', and details on lines of their own", () => {
    const states: Array<[MographStoryboard | null, boolean, RegExp]> = [
      [null, true, /^Storyboard: none yet\. Before any spec or picture, propose one with mograph_propose_storyboard/],
      [null, false, /^Storyboard: none \(this video was made before storyboards\)\./],
      [proposed(), false, /^Storyboard: revision 1 waits for the user's approval in the Storyboard tab\./],
      [changed().board, false, /^Storyboard: revision 3 waits for the user's approval in the Storyboard tab\. It changes approved revision 2\./],
      [{ status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1) }, false, /^Storyboard: revision 1 approved\. Build to it: one folder per shot named by its id, with the shot's in\/out; the video lasts 10\.2 s; the hook is on screen by 0\.6 s; hold the last 1 s still\./],
    ];
    for (const [board, needs, first] of states) {
      const lines = describeStoryboard(board, needs);
      expect(lines[0]).toMatch(first);
      for (const l of lines.slice(1)) expect(l.startsWith("- ")).toBe(true);
      for (const l of lines) expect(l).not.toMatch(/\n/);
    }
  });

  it("lists the board's style and one line per shot with its times", () => {
    const lines = describeStoryboard({ status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1) }, false);
    expect(lines.slice(1)).toEqual([
      "- style: Background #0d1117, lines #e5534b and #4c8dff, titles 64 px weight 700, moves 400 ms power2.out.",
      `- hook ${formatTime(0)}–${formatTime(1200)}: read "The tunnels are dark"; visual: Black frame, one red lamp flickers on`,
      `- route ${formatTime(1200)}–${formatTime(5000)}: read "Your route, drawn line by line"; say: "Every line you ride, drawn as you go."`,
      `- map ${formatTime(5000)}–${formatTime(8000)}: read "Every station on one map"`,
      `- logo ${formatTime(8000)}–${formatTime(10_200)}: read "Metro 2033"`,
    ]);
    const c = describeStoryboard(changed().board, false);
    expect(c).toContain(`- change: map: moved, was ${formatTime(5000)}–${formatTime(8000)}, now ${formatTime(1200)}–${formatTime(4200)}`);
    // A one-shot board is the whole video: no folder is asked for.
    const one = withShots([{ id: "only", startMs: 0, endMs: 3000, read: "One" }]);
    expect(describeStoryboard({ status: "approved", revisions: [revision(one, 1)], approved: revision(one, 1) }, false)[0]).toMatch(/^Storyboard: revision 1 approved\. Build to it: the video lasts 3 s;/);
  });

  it("the gate says why a spec tool is refused, and nothing once approved", () => {
    expect(storyboardGate(null, true)).toBe("No storyboard yet. Propose one with mograph_propose_storyboard and wait for the user's approval before any spec or picture.");
    expect(storyboardGate(null, false)).toBeNull();
    expect(storyboardGate(proposed(), false)).toBe("Storyboard revision 1 waits for the user's approval in the Storyboard tab. Nothing can be written until they approve it.");
    expect(storyboardGate(changed().board, false)).toBe("Storyboard revision 3 waits for the user's approval in the Storyboard tab. Nothing can be written until they approve it or discard the change.");
    expect(storyboardGate({ status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1) }, false)).toBeNull();
  });

  it("a proposal waits for the two motion skills: the refusal names what is missing, and nothing once both are read (2026-12-06)", () => {
    expect(BOARD_SKILLS).toEqual(["motion:motion-graphics", "motion:motion-design"]);
    expect(boardSkillsGate(new Set())).toBe("read `motion:motion-graphics` and `motion:motion-design` with read_skill first; the board's style, timing and avoid-list come from them.");
    expect(boardSkillsGate(new Set(["motion:motion-graphics", "motion:gsap-core"]))).toBe("read `motion:motion-design` with read_skill first (`motion:motion-graphics` is read); the board's style, timing and avoid-list come from them.");
    expect(boardSkillsGate(new Set(["motion:motion-design"]))).toBe("read `motion:motion-graphics` with read_skill first (`motion:motion-design` is read); the board's style, timing and avoid-list come from them.");
    expect(boardSkillsGate(new Set(BOARD_SKILLS))).toBeNull();
    // read_skill reads a bare name as the motion skill: the Mograph agent's folder has no other skill of that name.
    expect(boardSkillsGate(new Set(["motion-graphics", "motion-design"]))).toBeNull();
    const surface = loadSkills(path.resolve(__dirname, "../surface-skills"));
    expect(surface.filter((s) => !s.namespace).map((s) => s.name)).toEqual(["mograph"]);
  });

  it("the skills a transcript has read: read_skill calls that came back without an error, by the name given, never a reference file", () => {
    const card = (args: unknown, result?: string, isError = false): DisplayItem => ({ kind: "tool", name: "read_skill", args: JSON.stringify(args, null, 2), ...(result === undefined ? {} : { result, isError }) });
    const display: DisplayItem[] = [
      { kind: "user", text: "Read motion:gsap-plugins and make a storyboard." },
      card({ name: "motion:motion-graphics" }, "---\nname: motion-graphics\n---\n# Motion graphics"),
      // As read_skill takes a name: spaces around it and ".md" dropped, a character outside a-z, 0-9, _ and - read as "-".
      card({ name: " motion:motion design.md " }, "---\nname: motion-design\n---"),
      card({ name: "gsap-core" }, "---\nname: gsap-core\n---"),
      card({ name: "motion:gsap-timeline" }, 'ERROR: skill "motion:gsap-timeline" not found.', true),
      // Still running, or cut off when the app closed: no result.
      card({ name: "motion:gsap-utils" }),
      // A reference file is not the skill's instructions.
      card({ name: "motion:gsap-plugins", file: "references/x.md" }, "# x"),
      card({ name: "mograph", file: "references/storyboard.md" }, "# Storyboards"),
      { kind: "tool", name: "mograph_list_assets", args: JSON.stringify({ name: "motion:gsap-plugins" }), result: "(no assets yet)" },
      { kind: "tool", name: "read_skill", args: "{not json", result: "text" },
      { kind: "assistant", text: "I read motion:gsap-plugins." },
    ];
    expect([...skillsReadIn(display)].sort()).toEqual(["gsap-core", "motion:motion-design", "motion:motion-graphics"]);
    expect(boardSkillsGate(skillsReadIn(display))).toBeNull();
    expect(boardSkillsGate(skillsReadIn(display.slice(0, 2)))).toMatch(/^read `motion:motion-design` with read_skill first/);
    expect(skillsReadIn([])).toEqual(new Set());
  });

  it("names the state for the page and the panel", () => {
    expect(storyboardState(null, true)).toBe("needed");
    expect(storyboardState(null, false)).toBe("none");
    expect(storyboardState(proposed(), false)).toBe("proposed");
    expect(storyboardState(changed().board, false)).toBe("changed");
    expect(storyboardStatusLabel(proposed())).toBe("Revision 1 · waiting for your approval");
    expect(storyboardStatusLabel(changed().board)).toBe("Revision 3 · changed since approval");
    expect(storyboardStatusLabel({ status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1), built: revision(example(), 1) })).toBe("Approved (revision 1)");
  });
});

describe("a change is measured against the board the video was built to (review 2026-12-05)", () => {
  const to = (): StoryboardDraft => reorderShots(example(), ["hook", "map", "route", "logo"]).draft;
  const reworded = (d: StoryboardDraft, id: string, read: string): StoryboardDraft => ({ ...d, shots: d.shots.map((s) => (s.id === id ? { ...s, read } : s)) });

  it("an approved board the video was never built to (a stopped or failed build): the next approval builds it all, nothing is held", () => {
    const never: MographStoryboard = { status: "changed", revisions: [revision(example(), 1), revision(to(), 2, "artist")], approved: revision(example(), 1) };
    expect(approvalMessage(never)).toBe("Storyboard approved. Revision 2: 4 shots, 10.2 s, the hook by 0.6 s, a final hold of 1 s. Build the video from it in one write: one folder per shot named by its id, with the shot's in/out.");
    expect(approvalScope(never)).toBeUndefined();
    expect(builtToApproved(never)).toBe(false);
  });

  it("built to revision 1: a change lists what differs from it, and holds the rest", () => {
    const b: MographStoryboard = { status: "changed", revisions: [revision(example(), 1), revision(to(), 2, "artist")], approved: revision(example(), 1), built: revision(example(), 1) };
    expect(approvalMessage(b).split("\n")[0]).toBe("Storyboard change approved. Revision 2 changes approved revision 1. Change only these shots and leave the others as they are:");
    expect(approvalScope(b)).toEqual(["hook", "logo"]);
  });

  it("a change approved but not built yet is part of the next one: its shots are not held either", () => {
    // Built to 1; 2 (logo reworded) was approved and its build failed; 3 rewords the map as well.
    const two = reworded(example(), "logo", "Metro 2033: out now");
    const three = reworded(two, "map", "Every line on one map");
    const b: MographStoryboard = { status: "changed", revisions: [revision(example(), 1), revision(two, 2), revision(three, 3)], approved: revision(two, 2), built: revision(example(), 1) };
    expect(approvalMessage(b).split("\n").slice(1).map((l) => l.replace(/:.*/, ""))).toEqual(["- map", "- logo"]);
    expect(approvalScope(b)).toEqual(["hook", "route"]);
  });

  it("an approved board the video is not built to yet can be built again; one it is built to cannot", () => {
    const waiting: MographStoryboard = { status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1) };
    expect(builtToApproved(waiting)).toBe(false);
    expect(storyboardStatusLabel(waiting)).toBe("Approved (revision 1) · not built yet");
    expect(describeStoryboard(waiting, false)[0]).toMatch(/^Storyboard: revision 1 approved\. Build to it: /);
    const done: MographStoryboard = { ...waiting, built: revision(example(), 1) };
    expect(builtToApproved(done)).toBe(true);
    expect(storyboardStatusLabel(done)).toBe("Approved (revision 1)");
    // A note says nothing about the video: a board built to it, apart from its note, is built.
    expect(builtToApproved({ ...done, approved: { ...revision(example(), 2), note: "Lines from the brief." } })).toBe(true);
  });

  it("once built, the board is a record, not an order: the artist's timing in the timeline stands", () => {
    const done: MographStoryboard = { status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1), built: revision(example(), 1) };
    const first = describeStoryboard(done, false)[0];
    expect(first).toMatch(/^Storyboard: revision 1 approved; the video was built to it\./);
    expect(first).not.toMatch(/Build to it/);
    expect(boardToBuild(done)).toBeNull();
    expect(boardToBuild({ ...done, built: undefined })).toEqual(revision(example(), 1));
    // Nothing to build while a change waits for approval.
    expect(boardToBuild({ status: "changed", revisions: [revision(example(), 1), revision(to(), 2)], approved: revision(example(), 1) })).toBeNull();
    // Built to 1, approved 2: the change lines say what is still to do.
    const two = reworded(example(), "logo", "Metro 2033: out now");
    const later: MographStoryboard = { status: "approved", revisions: [revision(example(), 1), revision(two, 2)], approved: revision(two, 2), built: revision(example(), 1) };
    expect(describeStoryboard(later, false)).toContain('- change: logo: reworded: "Metro 2033: out now"');
  });

  it("a saved board keeps what the video was built to, and drops a copy that is not a board", () => {
    const b: MographStoryboard = { status: "approved", revisions: [revision(example(), 1)], approved: revision(example(), 1), built: revision(example(), 1) };
    expect(loadStoryboard(JSON.parse(JSON.stringify(b)))).toEqual(b);
    expect(loadStoryboard(JSON.parse(JSON.stringify({ ...b, built: { rev: 1 } })))).toEqual({ status: "approved", revisions: b.revisions, approved: b.approved });
    // A build of a board never approved is no build.
    expect(loadStoryboard(JSON.parse(JSON.stringify({ status: "proposed", revisions: b.revisions, built: b.built })))).toEqual({ status: "proposed", revisions: b.revisions });
  });
});

describe("needsStoryboard", () => {
  const agentVersion = { source: "agent" as const };
  const artistVersion = { source: "artist" as const };
  const revertVersion = { source: "revert" as const };
  const builtByHand: MographSpec = { ...starterSpec("Hand made"), approach: { id: "recreate-html", reason: "The artist built this one in the editor." } };
  const board: MographStoryboard = { status: "proposed", revisions: [revision(example(), 1)] };

  /** The starter as the timeline editor leaves it: the approach is never changed there. */
  const edited = (edit: (s: MographSpec) => void): MographSpec => {
    const s = starterSpec("New");
    edit(s);
    return s;
  };
  /** A video the artist built in the editor from the starter: objects dropped in, keyframed, the length set. */
  const handMade = edited((s) => {
    s.meta.durationMs = 20_000;
    s.elements.push({ id: "shot1", type: "text", text: "Step one", props: { x: 100, y: 200, width: 600, fontSize: 48 } });
    s.tracks.push({ target: "shot1", property: "opacity", keyframes: [{ t: 2000, value: 0 }, { t: 2500, value: 1 }] });
  });

  it("is true only for a fresh project: no board, no video from the agent, the starter spec", () => {
    const table: Array<[string, Parameters<typeof needsStoryboard>[0], boolean]> = [
      ["fresh project", { versions: [], spec: starterSpec("New") }, true],
      ["fresh project, renamed", { versions: [], spec: starterSpec("Another name") }, true],
      ["fresh project, artist checkpoint only", { versions: [artistVersion], spec: starterSpec("New") }, true],
      ["fresh project, null board", { storyboard: null, versions: [], spec: starterSpec("New") }, true],
      ["has a board", { storyboard: board, versions: [], spec: starterSpec("New") }, false],
      ["agent video", { versions: [artistVersion, agentVersion], spec: starterSpec("New") }, false],
      ["artist-built spec, no versions", { versions: [], spec: builtByHand }, false],
    ];
    for (const [what, p, want] of table) expect([what, needsStoryboard(p)]).toEqual([what, want]);
  });

  it("a video the artist built in the editor from the starter needs none; the starter moved, retimed, reworded or trimmed still does (review 2026-12-05)", () => {
    const table: Array<[string, Parameters<typeof needsStoryboard>[0], boolean]> = [
      ["built by hand from the starter", { versions: [], spec: handMade }, false],
      ["built by hand, with checkpoints", { versions: [artistVersion, artistVersion], spec: handMade }, false],
      ["the starter's title moved and reworded", { versions: [], spec: edited((s) => ((s.elements[0].props!.x = 40), (s.elements[0].text = "Hello"))) }, true],
      ["the starter made longer and its title keyframed", { versions: [], spec: edited((s) => ((s.meta.durationMs = 4000), s.tracks.push({ target: "title", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 900, value: 40 }] }))) }, true],
      ["the starter with its line deleted", { versions: [], spec: edited((s) => ((s.elements = s.elements.filter((e) => e.id !== "rule")), (s.tracks = s.tracks.filter((t) => t.target !== "rule")))) }, true],
      // Save version, an edit, Go back: the starter is restored, and it is still the starter.
      ["went back to the starter", { versions: [artistVersion, artistVersion, revertVersion], spec: edited((s) => (s.elements[0].props!.x = 40)) }, true],
      ["went back to a video built by hand", { versions: [artistVersion, revertVersion], spec: handMade }, false],
    ];
    for (const [what, p, want] of table) expect([what, needsStoryboard(p)]).toEqual([what, want]);
  });
});

describe("sameDraft, currentRevision and approvedDraft", () => {
  it("compares what a board says, not when or by whom it was saved", () => {
    expect(sameDraft(revision(example(), 1), revision(example(), 4, "artist"))).toBe(true);
    expect(sameDraft(example(), { ...example(), holdMs: 900 })).toBe(false);
    expect(sameDraft(example(), { ...example(), style: undefined })).toBe(false);
    const b: MographStoryboard = { status: "approved", revisions: [revision(example(), 1), revision(example(), 2, "artist")], approved: revision(example(), 1) };
    expect(currentRevision(b).rev).toBe(2);
    expect(approvedDraft(b)).toEqual(example());
    expect(approvedDraft({ ...b, status: "changed" })).toBeNull();
    expect(approvedDraft(null)).toBeNull();
  });
});

describe("shotPrints and the scope of an approved change", () => {
  const spec = (): MographSpec => {
    const s = starterSpec("Metro");
    s.meta.durationMs = 10_200;
    s.folders = { hook: { in: 0, out: 1200 }, route: { in: 1200, out: 5000, colorTag: "red" }, map: { in: 5000, out: 8000 } };
    s.elements = [
      { id: "bg", type: "shape", shape: "rect", props: { width: 1280, height: 720, fill: "#0d1117" } },
      { id: "lamp", type: "shape", shape: "ellipse", folder: "hook", props: { width: 40, height: 40, fill: "#e5534b" } },
      { id: "line", type: "shape", shape: "rect", folder: "route", props: { width: 400, height: 6, fill: "#e5534b" } },
      { id: "dot", type: "shape", shape: "ellipse", parent: "line", props: { width: 10, height: 10 } },
      { id: "routeTitle", type: "text", text: "Your route", folder: "route", props: { fontSize: 48 } },
      { id: "stations", type: "text", text: "Every station", folder: "map", props: { fontSize: 48 } },
    ];
    s.tracks = [
      { target: "lamp", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] },
      { target: "line", property: "scaleX", keyframes: [{ t: 1200, value: 0 }, { t: 2400, value: 1 }] },
      { target: "dot", property: "x", keyframes: [{ t: 1200, value: 0 }, { t: 2400, value: 400 }] },
      { target: "stations", property: "opacity", keyframes: [{ t: 5000, value: 0 }, { t: 5400, value: 1 }] },
    ];
    s.gsap = { tweens: [{ target: ["routeTitle", "stations"], from: { opacity: 0 }, duration: 0.4, position: 1.2 }, { target: "routeTitle", to: { y: 20 }, duration: 0.3 }] };
    return s;
  };

  it("does not change when anything outside the shot changes, or when the spec is written in another order", () => {
    const before = shotPrints(spec(), ["hook", "route"]);
    expect([...before.keys()]).toEqual(["hook", "route"]);
    const other = spec();
    other.elements.find((e) => e.id === "stations")!.text = "All the stations";
    other.elements.find((e) => e.id === "bg")!.props!.fill = "#000000";
    other.folders!.map = { in: 4800, out: 8000 };
    other.tracks.reverse();
    other.elements.reverse();
    const route = other.elements.find((e) => e.id === "line")!;
    other.elements[other.elements.indexOf(route)] = { props: route.props, folder: route.folder, shape: route.shape, type: route.type, id: route.id };
    expect(shotPrints(other, ["hook", "route"])).toEqual(before);
    expect(shotPrints(spec(), ["hook", "route"])).toEqual(before);
  });

  it("changes when the shot's folder, objects, their children, tracks or tweens change", () => {
    const base = shotPrints(spec(), ["route"]).get("route");
    const edits: Array<[string, (s: MographSpec) => void]> = [
      ["folder window", (s) => (s.folders!.route = { in: 1300, out: 5000, colorTag: "red" })],
      ["an object", (s) => (s.elements.find((e) => e.id === "routeTitle")!.text = "Your way")],
      ["a child of one", (s) => (s.elements.find((e) => e.id === "dot")!.props!.width = 12)],
      ["a track", (s) => (s.tracks[1].keyframes[1].t = 2600)],
      ["a child's track", (s) => (s.tracks[2].keyframes[1].value = 380)],
      ["a tween with several targets", (s) => (s.gsap!.tweens[0].duration = 0.6)],
      ["a new object", (s) => s.elements.push({ id: "extra", type: "text", text: "x", folder: "route" })],
    ];
    for (const [what, edit] of edits) {
      const s = spec();
      edit(s);
      expect([what, shotPrints(s, ["route"]).get("route")]).not.toEqual([what, base]);
    }
    // A shot with nothing in it still has a print, and it is not another shot's.
    expect(shotPrints(spec(), ["logo"]).get("logo")).toBeTypeOf("string");
    expect(shotPrints(spec(), ["logo"]).get("logo")).not.toBe(shotPrints(spec(), ["map"]).get("map"));
  });

  it("a print follows the curve, defaults and labels a shot's tweens use, not only the tweens as written (review 2026-12-05)", () => {
    const eased = (): MographSpec => {
      const s = spec();
      s.gsap = { eases: { snap: { custom: "0.2,0.8,0.3,1" } }, labels: { route: 1.2 }, tweens: [{ target: "routeTitle", from: { opacity: 0 }, duration: 0.4, ease: "snap", position: "route" }, { target: "stations", from: { opacity: 0 }, position: 5 }] };
      return s;
    };
    const base = shotPrints(eased(), ["route", "map"]);
    const edits: Array<[string, (s: MographSpec) => void, "route" | "map"]> = [
      ["the curve the tween names", (s) => (s.gsap!.eases!.snap = { custom: "0.7,0,0.2,1" }), "route"],
      ["the label it starts at", (s) => (s.gsap!.labels!.route = 1.5), "route"],
      ["the default duration a tween without one takes", (s) => (s.gsap!.defaults = { duration: 1 }), "map"],
      ["the default ease", (s) => (s.gsap!.defaults = { ease: "power4.out" }), "map"],
    ];
    for (const [what, edit, shot] of edits) {
      const s = eased();
      edit(s);
      expect([what, shotPrints(s, [shot]).get(shot)]).not.toEqual([what, base.get(shot)]);
    }
    // A curve no tween of the shot uses is not part of it.
    const other = eased();
    other.gsap!.eases!.unused = { custom: "0.5,0,0.5,1" };
    expect(shotPrints(other, ["route", "map"])).toEqual(base);
  });

  it("appending a shot after the last one, or removing the last one, touches the shot whose role at the end changes (review 2026-12-05)", () => {
    const three = withShots([{ id: "a", startMs: 0, endMs: 1000, read: "A" }, { id: "b", startMs: 1000, endMs: 2000, read: "B" }, { id: "c", startMs: 2000, endMs: 3000, read: "C" }], { hookMs: 600, holdMs: 800, style: undefined });
    const plus = { ...three, shots: [...three.shots, { id: "d", startMs: 3000, endMs: 4000, read: "D" }] };
    // c no longer runs to the end: its folder needs an out, so it cannot be held as it was.
    expect(unaffectedShots(three, plus)).toEqual(["a", "b"]);
    expect(storyboardChangeLines(three, plus)).toEqual([`d: new, ${formatTime(3000)}–${formatTime(4000)}: "D"`, `c: no longer the last shot: its folder ends at ${formatTime(3000)} ("out": 3000)`]);
    // b now ends the video: the final hold is in it.
    const minus = { ...three, shots: three.shots.slice(0, 2) };
    expect(unaffectedShots(three, minus)).toEqual(["a"]);
    expect(storyboardChangeLines(three, minus)).toEqual([`c: removed (was ${formatTime(2000)}–${formatTime(3000)}): delete its folder and objects`, `b: now the last shot: its folder runs to the end, and nothing in it moves after ${formatTime(1200)} (the final hold of 0.8 s)`]);
    // A new last shot that is itself new or changed is listed once, for that.
    const swapped = { ...three, shots: [three.shots[0], { ...three.shots[2], startMs: 1000, endMs: 2000 }, { ...three.shots[1], startMs: 2000, endMs: 3000 }] };
    expect(storyboardChangeLines(three, swapped).map((l) => l.split(":")[0])).toEqual(["c", "b"]);
  });

  it("leaves out of the scope every shot an approved change touches", () => {
    const to = reorderShots(example(), ["hook", "map", "route", "logo"]).draft;
    expect(unaffectedShots(example(), to)).toEqual(["hook", "logo"]);
    expect(unaffectedShots(example(), { ...example(), hookMs: 300 })).toEqual(["route", "map", "logo"]);
    expect(unaffectedShots(example(), { ...example(), holdMs: 800 })).toEqual(["hook", "route", "map"]);
    expect(unaffectedShots(example(), { ...example(), style: "Light." })).toEqual([]);
    expect(unaffectedShots(example(), example())).toEqual(["hook", "route", "map", "logo"]);
    const scope = storyboardScope(spec(), example(), to);
    expect(scope.shots).toEqual(["hook", "logo"]);
    expect(scope.prints).toEqual(shotPrints(spec(), ["hook", "logo"]));
  });
});

describe("loadStoryboard", () => {
  const saved = (b: unknown): unknown => JSON.parse(JSON.stringify(b));

  it("reads a saved board back as it was", () => {
    const b: MographStoryboard = { status: "approved", revisions: [revision(example(), 1), revision(example(), 2, "artist")], approved: revision(example(), 1) };
    expect(loadStoryboard(saved(b))).toEqual(b);
    const p: MographStoryboard = { status: "proposed", revisions: [revision(example(), 1)] };
    expect(loadStoryboard(saved(p))).toEqual(p);
  });

  it("drops what is not a board, and revisions that are not valid", () => {
    for (const raw of [undefined, null, "board", 4, [], {}, { status: "proposed", revisions: [] }, { status: "proposed", revisions: [{ rev: 1 }] }]) expect(loadStoryboard(raw)).toBeNull();
    const bad = { ...revision(example(), 2), hookMs: 5000 };
    const noRev = { ...revision(example(), 3), rev: 0 };
    const noBy = { ...revision(example(), 4), by: "someone" };
    const b = loadStoryboard(saved({ status: "proposed", revisions: [revision(example(), 1), bad, noRev, noBy, revision(example(), 5)] }))!;
    expect(b.revisions.map((r) => r.rev)).toEqual([1, 5]);
    expect(currentRevision(b).rev).toBe(5);
  });

  it("keeps only the newest revisions", () => {
    const many = Array.from({ length: 30 }, (_, i) => revision(example(), i + 1));
    const b = loadStoryboard(saved({ status: "proposed", revisions: many }))!;
    expect(b.revisions).toHaveLength(STORYBOARD_LIMITS.maxRevisions);
    expect(b.revisions[0].rev).toBe(11);
    expect(currentRevision(b).rev).toBe(30);
  });

  it("never claims an approval it cannot show", () => {
    const other = { ...example(), holdMs: 900 };
    // No approved copy: waiting for approval, whatever the status said.
    expect(loadStoryboard(saved({ status: "approved", revisions: [revision(example(), 1)] }))!.status).toBe("proposed");
    expect(loadStoryboard(saved({ status: "approved", revisions: [revision(example(), 1)], approved: { ...revision(example(), 1), shots: [] } }))).toEqual({ status: "proposed", revisions: [revision(example(), 1)] });
    // An approved copy that differs from the current revision: a change waiting for approval.
    expect(loadStoryboard(saved({ status: "approved", revisions: [revision(example(), 1), revision(other, 2)], approved: revision(example(), 1) }))!.status).toBe("changed");
    expect(loadStoryboard(saved({ status: "proposed", revisions: [revision(example(), 1), revision(other, 2)], approved: revision(example(), 1) }))!.status).toBe("changed");
    expect(loadStoryboard(saved({ status: "whatever", revisions: [revision(example(), 1)], approved: revision(example(), 1) }))!.status).toBe("changed");
  });
});
