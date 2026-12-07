/**
 * Mograph Assistant, main side: the agent's tools and the fix-pass loop they
 * enforce, JSON Patch edits, the cost readout, the frame recorder and the
 * ffmpeg command lines. Everything runs against fakes: no model, no window.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_IMAGES_TEXT } from "@core";
import { applyPatch } from "../src/shared/mograph/patch.js";
import { starterSpec, validateSpec, type MographSpec } from "../src/shared/mograph/spec.js";
import { MAX_FIX_PASSES, type MographAsset } from "../src/shared/mograph/types.js";
import type { RenderReport } from "../src/shared/mograph/check.js";
import { BOARD_SKILLS, currentRevision, storyboardScope, type MographStoryboard, type StoryboardDraft, type StoryboardRevision, type StoryboardToolHost } from "../src/shared/mograph/storyboard.js";
import { MAX_REJECTED, fixPassesUsed, makeMographTools, newGenerationState, type MographToolHost } from "../src/main/mograph/tools.js";
import { addUsage, costOf, formatCost, stripImages } from "../src/main/mograph/session.js";
import { emptyTally } from "../src/shared/usage.js";
import { buildEncodeArgs, buildSoundArgs, captureFrame, exportVideo, frameCount, frameName, frameTimeMs, recordFrames, renderCheck, sweepStaleExportDirs } from "../src/main/mograph/render.js";
import type { StageDriver } from "../src/main/mograph/stage-window.js";
import { buildNarrationMixArgs, generateVoiceover, listVoices, narrationCues, overrideTtsEndpoint, speak, type FetchLike } from "../src/main/mograph/voiceover.js";

const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);

function fakeHost(over: Partial<MographToolHost> = {}, reports: RenderReport[] = [], start: MographSpec = starterSpec("Start")) {
  let spec: MographSpec = start;
  const commits: Array<{ spec: MographSpec; label: string }> = [];
  const checks: Array<{ pass: number; issues: string[] }> = [];
  const assets: MographAsset[] = [{ rel: "assets/dashboard.png", name: "dashboard.png", bytes: 10, kind: "image", width: 1920, height: 1080 }];
  let n = 0;
  const host: MographToolHost = {
    getSpec: () => spec,
    commitSpec: (s, label) => {
      spec = s;
      commits.push({ spec: s, label });
    },
    listAssets: () => assets,
    renderCheck: async () => ({ report: reports[n++] ?? { issues: [], times: [0, 1000] }, images: [] }),
    onCheck: (pass, issues) => checks.push({ pass, issues }),
    ...over,
  };
  return { host, commits, checks, current: () => spec };
}

const good = (title: string): MographSpec => ({ ...starterSpec(title), approach: { id: "explainer", reason: "A title card told with text and a line." } });

describe("mograph tools: every write is validated, saved, rendered and checked", () => {
  it("saves a valid spec, renders it and reports a clean check", async () => {
    const { host, commits, checks } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const out = text(await tools.mograph_set_spec.run({ spec: good("Hello") }, ""));
    expect(out).toMatch(/^Saved \(first version of this request\)/);
    expect(out).toMatch(/Render check passed/);
    expect(commits).toHaveLength(1);
    expect(checks).toEqual([{ pass: 0, issues: [] }]);
    expect(fixPassesUsed(gen)).toBe(0);
  });

  it("refuses an invalid spec with path-named errors and does not spend a fix pass", async () => {
    const { host, commits } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const bad = { ...good("x"), tracks: [{ target: "nope", property: "opacity", keyframes: [{ t: 0, value: 1 }] }] };
    const out = text(await tools.mograph_set_spec.run({ spec: bad }, ""));
    expect(out).toMatch(/^Not saved: the spec is invalid/);
    expect(out).toMatch(/tracks\[0\]\.target "nope" is not an element id/);
    expect(commits).toHaveLength(0);
    expect(gen.writes).toBe(0);
  });

  it("accepts a spec sent as a JSON string (some models do)", async () => {
    const { host, commits } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    await tools.mograph_set_spec.run({ spec: JSON.stringify(good("As text")) }, "");
    expect(commits[0]?.spec.meta.title).toBe("As text");
  });

  it("refuses an image that is not one of the project's assets", async () => {
    const { host, commits } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    const spec = { ...good("Demo"), elements: [...good("Demo").elements, { id: "shot", type: "image", src: "assets/invented.png" }] };
    const out = text(await tools.mograph_set_spec.run({ spec }, ""));
    expect(out).toMatch(/uses assets\/invented\.png, which is not in this project/);
    expect(out).toMatch(/assets\/dashboard\.png {2}1920x1080/);
    expect(commits).toHaveLength(0);
  });

  it("never lets the agent write the app-owned voiceover field", async () => {
    const { host, current } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    await tools.mograph_set_spec.run({ spec: { ...good("V"), voiceover: { file: "assets/x.mp3", text: "hi", voiceId: "abcdefgh", durationMs: 1 } } }, "");
    expect(current().voiceover).toBeUndefined();
  });

  it("gives the agent the first version plus at most 3 fix passes, then refuses", async () => {
    const problem: RenderReport = { issues: ['Text "title" is cut off at the right edge.'], times: [0] };
    const { host, commits, checks } = fakeHost({}, [problem, problem, problem, problem, problem]);
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const outs: string[] = [];
    for (let i = 0; i < 6; i++) outs.push(text(await tools.mograph_set_spec.run({ spec: good(`Try ${i}`) }, "")));
    expect(MAX_FIX_PASSES).toBe(3);
    expect(commits).toHaveLength(4); // first version + 3 fix passes
    expect(outs[0]).toMatch(/3 fix passes left/);
    expect(outs[1]).toMatch(/^Saved \(fix pass 1 of 3\)/);
    expect(outs[3]).toMatch(/^Saved \(fix pass 3 of 3\)/);
    expect(outs[3]).toMatch(/No fix passes are left/);
    expect(outs[4]).toMatch(/^Not saved: this request has used its 3 fix passes/);
    expect(outs[4]).toMatch(/cut off at the right edge/);
    expect(outs[5]).toMatch(/^Not saved/);
    expect(checks.map((c) => c.pass)).toEqual([0, 1, 2, 3]);
    expect(fixPassesUsed(gen)).toBe(3);
  });

  it("stops a run of invalid specs instead of looping forever", async () => {
    const { host } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    let last = "";
    for (let i = 0; i < MAX_REJECTED; i++) last = text(await tools.mograph_set_spec.run({ spec: { version: 1 } }, ""));
    expect(last).toMatch(/Stop calling the spec tools/);
  });

  it("patches one value of the current spec and runs the same check", async () => {
    const { host, current, checks } = fakeHost();
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    await tools.mograph_set_spec.run({ spec: good("Patch me") }, "");
    const out = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/tracks/0/keyframes/1/t", value: 900 }] }, ""));
    expect(out).toMatch(/^Saved \(fix pass 1 of 3\)/);
    expect(current().tracks[0].keyframes[1].t).toBe(900);
    expect(checks).toHaveLength(2);
  });

  it("a patch that would break the spec is refused with the reason", async () => {
    const { host, current } = fakeHost();
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    const before = current();
    const out = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/tracks/0/keyframes/1/t", value: -5 }] }, ""));
    expect(out).toMatch(/Not saved: the spec is invalid/);
    expect(current()).toBe(before);
  });

  it("attaches screenshots for a model that can see, and none for one that cannot", async () => {
    const withImages: Partial<MographToolHost> = { renderCheck: async (_s, want) => ({ report: { issues: [], times: [0] }, images: want ? ["data:image/jpeg;base64,AAAA"] : [] }) };
    const seeing = makeMographTools(fakeHost(withImages).host, newGenerationState.bind(null), { vision: true });
    const blind = makeMographTools(fakeHost(withImages).host, newGenerationState.bind(null), { vision: false });
    const a = await seeing.mograph_set_spec.run({ spec: good("See") }, "");
    const b = await blind.mograph_set_spec.run({ spec: good("See") }, "");
    expect((a as { modelImages?: string[] }).modelImages).toHaveLength(1);
    expect(typeof b).toBe("string");
  });

  it("has no tool that writes files or runs commands", () => {
    const tools = makeMographTools(fakeHost({ captureUrl: async () => ({}) as never, captureScreen: async () => ({}) as never, viewAsset: async () => null }).host, newGenerationState.bind(null), { vision: true });
    expect(Object.keys(tools).sort()).toEqual(["mograph_build_explainer", "mograph_capture_screen", "mograph_capture_url", "mograph_get_spec", "mograph_list_assets", "mograph_patch_spec", "mograph_render_check", "mograph_set_spec", "mograph_view_asset"]);
    expect(tools.mograph_capture_url.requiresApproval).toBe(true);
    expect(tools.mograph_capture_screen.requiresApproval).toBe(true);
  });

  it("offers the storyboard tool only when the project has a storyboard", () => {
    const tools = makeMographTools(fakeHost({ storyboard: boardHost(null, true).storyboard }).host, newGenerationState.bind(null), { vision: false });
    expect(Object.keys(tools).sort()).toEqual(["mograph_build_explainer", "mograph_get_spec", "mograph_list_assets", "mograph_patch_spec", "mograph_propose_storyboard", "mograph_render_check", "mograph_set_spec"]);
    expect(tools.mograph_propose_storyboard.requiresApproval).toBe(false);
  });

  it("captures only http(s) pages", async () => {
    const calls: string[] = [];
    const { host } = fakeHost({ captureUrl: async (a) => (calls.push(a.url), { rel: "assets/p.png", name: "p.png", bytes: 1, kind: "image", width: 1440, height: 900 }) });
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_capture_url.run({ url: "file:///C:/secret.txt" }, ""))).toMatch(/only http and https/);
    expect(text(await tools.mograph_capture_url.run({ url: "javascript:alert(1)" }, ""))).toMatch(/only http and https/);
    expect(text(await tools.mograph_capture_url.run({ url: "https://example.com/app", width: 99999 }, ""))).toMatch(/Captured assets\/p\.png {2}1440x900/);
    expect(calls).toEqual(["https://example.com/app"]);
  });
});

const AT = "2026-12-05T10:00:00.000Z";
/** Three shots: intro 0-2 s, route 2-5 s, end 5-7 s; the hook by 0.6 s, a final hold of 1 s. */
const board3 = (): StoryboardDraft => ({
  shots: [
    { id: "intro", startMs: 0, endMs: 2000, read: "Metro at night" },
    { id: "route", startMs: 2000, endMs: 5000, read: "Your route, drawn" },
    { id: "end", startMs: 5000, endMs: 7000, read: "Ride with us" },
  ],
  hookMs: 600,
  holdMs: 1000,
});
const reworded = (d: StoryboardDraft, id: string, read: string): StoryboardDraft => ({ ...d, shots: d.shots.map((s) => (s.id === id ? { ...s, read } : s)) });
const rev = (d: StoryboardDraft, n: number): StoryboardRevision => ({ ...structuredClone(d), rev: n, at: AT, by: "agent" });
const proposedBoard = (): MographStoryboard => ({ status: "proposed", revisions: [rev(board3(), 1)] });
const approvedBoard = (d: StoryboardDraft = board3(), n = 1): MographStoryboard => ({ status: "approved", revisions: [rev(d, n)], approved: rev(d, n) });
const changedBoard = (): MographStoryboard => ({ status: "changed", revisions: [rev(board3(), 1), rev(reworded(board3(), "route", "Your route, in red"), 2)], approved: rev(board3(), 1) });

/**
 * The project's storyboard as the tools see it. A proposal is a new revision; against an approved board it is a change.
 * `read`: the skills the project's conversation has read (both motion skills a proposal needs, unless a test says otherwise).
 */
function boardHost(initial: MographStoryboard | null, needs = false, read: Iterable<string> = BOARD_SKILLS) {
  let board = initial;
  const proposed: StoryboardDraft[] = [];
  const skills = new Set(read);
  const storyboard: StoryboardToolHost = {
    get: () => board,
    needs: () => !board && needs,
    skillsRead: () => skills,
    propose: (d) => {
      proposed.push(d);
      const revisions = [...(board?.revisions ?? []), rev(d, (board ? currentRevision(board).rev : 0) + 1)];
      board = { status: board?.approved ? "changed" : "proposed", revisions, ...(board?.approved ? { approved: board.approved } : {}) };
      return board;
    },
  };
  return { storyboard, proposed, board: () => board, read: skills };
}

/** A spec built to board3: one folder per shot with its in/out, every move done by the final hold. */
const builtSpec = (): MographSpec => ({
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Three short shots told with words and a line." },
  meta: { title: "Metro", width: 1280, height: 720, fps: 30, durationMs: 7000, background: "#0d1117" },
  folders: { intro: { out: 2000 }, route: { in: 2000, out: 5000 }, end: { in: 5000 } },
  elements: [
    { id: "title", type: "text", folder: "intro", text: "Metro at night", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc", opacity: 0 } },
    { id: "line", type: "shape", folder: "route", shape: "rect", props: { x: 100, y: 360, width: 600, height: 6, fill: "#e5534b" } },
    { id: "logo", type: "text", folder: "end", text: "Ride with us", props: { x: 100, y: 300, width: 1080, fontSize: 64, color: "#f0f6fc", opacity: 0 } },
  ],
  tracks: [
    { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 400, value: 1 }] },
    { target: "line", property: "x", keyframes: [{ t: 2000, value: 100 }, { t: 4000, value: 500 }] },
    { target: "logo", property: "opacity", keyframes: [{ t: 5000, value: 0 }, { t: 5800, value: 1 }] },
  ],
});

describe("storyboard first: the gate", () => {
  const writers = async (tools: ReturnType<typeof makeMographTools>): Promise<string[]> =>
    [
      await tools.mograph_set_spec.run({ spec: good("Hi") }, ""),
      await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/meta/title", value: "X" }] }, ""),
      await tools.mograph_build_explainer.run({ title: "T", reason: "A process in steps.", scenes: [{ template: "statement", text: "Hi." }] }, ""),
      await tools.mograph_generate_images.run({ images: [{ prompt: "a tunnel", style: "photo", name: "tunnel" }] }, ""),
    ].map(text);

  it("refuses the spec tools and pictures while a storyboard is needed, waits for approval, or has a change waiting; each refusal counts", async () => {
    const cases: Array<[string, MographStoryboard | null, boolean, RegExp]> = [
      ["needed", null, true, /No storyboard yet\. Propose one with mograph_propose_storyboard and wait for the user's approval before any spec or picture\./],
      ["proposed", proposedBoard(), false, /Storyboard revision 1 waits for the user's approval in the Storyboard tab\. Nothing can be written until they approve it\.$/],
      ["changed", changedBoard(), false, /Storyboard revision 2 waits for the user's approval in the Storyboard tab\. Nothing can be written until they approve it or discard the change\.$/],
    ];
    for (const [state, board, needs, message] of cases) {
      const ordered: unknown[] = [];
      const { host, commits } = fakeHost({ storyboard: boardHost(board, needs).storyboard, generateImages: async (r) => (ordered.push(r), []) });
      const gen = newGenerationState();
      const outs = await writers(makeMographTools(host, () => gen, { vision: false }));
      for (const out of outs) expect([state, out]).toEqual([state, expect.stringMatching(message)]);
      expect(outs.slice(0, 3).every((o) => o.startsWith("Not saved: "))).toBe(true);
      expect(outs[3]).toMatch(/^Nothing was made: /);
      expect([state, commits, ordered, gen.rejected, gen.writes]).toEqual([state, [], [], 4, 0]);
    }
  });

  it("stops a model that keeps trying, like any run of refused calls", async () => {
    const { host } = fakeHost({ storyboard: boardHost(proposedBoard()).storyboard });
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    let last = "";
    for (let i = 0; i < MAX_REJECTED; i++) last = text(await tools.mograph_set_spec.run({ spec: good("Again") }, ""));
    expect(last).toMatch(/Stop calling the spec tools and tell the user/);
  });

  it("leaves reading, checking and looking open while the board waits", async () => {
    const { host } = fakeHost({ storyboard: boardHost(proposedBoard()).storyboard, viewAsset: async () => ({ dataUrl: "data:image/png;base64,AAAA", scale: 1 }) });
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: true });
    expect(text(await tools.mograph_get_spec.run({}, ""))).toMatch(/^Current spec:/);
    expect(text(await tools.mograph_list_assets.run({}, ""))).toMatch(/assets\/dashboard\.png/);
    expect(text(await tools.mograph_render_check.run({}, ""))).toMatch(/^Render check passed/);
    expect(text(await tools.mograph_view_asset.run({ path: "assets/dashboard.png" }, ""))).toMatch(/is attached/);
    expect(gen.rejected).toBe(0);
  });

  it("lets every writer through once the board is approved, and a project without a storyboard host is never gated", async () => {
    for (const over of [{ storyboard: boardHost(approvedBoard()).storyboard }, {}] as Array<Partial<MographToolHost>>) {
      const { host, commits } = fakeHost({ ...over, generateImages: async () => [{ error: "no credits." }] });
      const gen = newGenerationState();
      const outs = await writers(makeMographTools(host, () => gen, { vision: false }));
      expect(outs.slice(0, 3).every((o) => o.startsWith("Saved"))).toBe(true);
      expect(outs[3]).toMatch(/"tunnel" was not made: no credits\./);
      expect([commits.length, gen.rejected]).toEqual([3, 0]);
    }
    expect(makeMographTools(fakeHost().host, newGenerationState.bind(null), { vision: false }).mograph_propose_storyboard).toBeUndefined();
  });
});

describe("storyboard first: mograph_propose_storyboard", () => {
  const style = "Background #0d1117, titles 64 px weight 700, moves 400 ms power2.out.";

  it("saves the board for the user's approval and tells the agent to stop and wait for Approve", async () => {
    const b = boardHost(null, true);
    const { host, commits } = fakeHost({ storyboard: b.storyboard });
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const out = text(await tools.mograph_propose_storyboard.run({ ...board3(), style }, ""));
    expect(out).toMatch(/^Storyboard revision 1 saved: 3 shots, 7 s, the hook by 0\.6 s, a final hold of 1 s\. It is shown to the user in the Storyboard tab\./);
    expect(out).toMatch(/Stop here: do not write the spec, patch it, build an explainer or make images\./);
    expect(out).toMatch(/until the user presses Approve in the Storyboard tab/);
    expect(out).not.toMatch(/Changes against/);
    expect(b.proposed).toEqual([{ ...board3(), style }]);
    expect(b.board()?.status).toBe("proposed");
    expect([gen.proposals, gen.rejected, gen.writes, commits.length]).toEqual([1, 0, 0, 0]);
  });

  it("reads a shot list sent as JSON text (some models do)", async () => {
    const b = boardHost(null, true);
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_propose_storyboard.run({ ...board3(), shots: JSON.stringify(board3().shots) }, ""))).toMatch(/^Storyboard revision 1 saved/);
    expect(b.proposed).toEqual([board3()]);
  });

  it("refuses an invalid board with every error, and counts it", async () => {
    const b = boardHost(null, true);
    const gen = newGenerationState();
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, () => gen, { vision: false });
    const gap = { ...board3(), shots: board3().shots.map((s) => (s.id === "route" ? { ...s, startMs: 2500 } : s)), holdMs: 2000 };
    const out = text(await tools.mograph_propose_storyboard.run(gap, ""));
    expect(out).toMatch(/^Not saved: the storyboard is invalid\. Fix every item and propose it again\./);
    expect(out).toMatch(/1\. shots\[1\]\.startMs must be 2000, where shots\[0\] \("intro"\) ends/);
    expect(out).toMatch(/2\. holdMs must be a whole number of ms from 800 to 1200/);
    expect([b.proposed.length, gen.rejected, gen.proposals]).toEqual([0, 1, 0]);
  });

  it("refuses the same board twice and a fourth proposal in one request", async () => {
    const b = boardHost(null, true);
    const gen = newGenerationState();
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, () => gen, { vision: false });
    const propose = async (d: StoryboardDraft): Promise<string> => text(await tools.mograph_propose_storyboard.run({ ...d }, ""));
    expect(await propose(board3())).toMatch(/^Storyboard revision 1 saved/);
    expect(await propose(board3())).toMatch(/^Not saved: this is the same as revision 1, which already waits for the user's approval in the Storyboard tab\./);
    expect(await propose({ ...board3(), hookMs: 500 })).toMatch(/^Storyboard revision 2 saved/);
    expect(await propose({ ...board3(), hookMs: 400 })).toMatch(/^Storyboard revision 3 saved/);
    expect(await propose({ ...board3(), hookMs: 300 })).toBe("Not saved: you proposed 3 storyboards in this request. Stop and tell the user.");
    expect([b.proposed.length, gen.proposals, gen.rejected]).toEqual([3, 3, 2]);
  });

  it("against an approved board, lists what the proposal changes and any warnings", async () => {
    const b = boardHost(approvedBoard());
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_propose_storyboard.run({ ...board3() }, ""))).toMatch(/^Not saved: this is the storyboard the user approved \(revision 1\)\./);
    const out = text(await tools.mograph_propose_storyboard.run({ ...reworded(board3(), "route", "Your route. In red.") }, ""));
    expect(out).toMatch(/^Storyboard revision 2 saved/);
    expect(out).toContain('Changes against approved revision 1:\n- route: reworded: "Your route. In red."');
    expect(out).toMatch(/Check these \(it was saved as it is\):\n- shots\[1\]\.read \("route"\) looks like more than one sentence/);
    expect(b.board()?.status).toBe("changed");
  });
});

describe("storyboard first: a proposal waits for the two motion skills (2026-12-06)", () => {
  const NONE = "Not saved: read `motion:motion-graphics` and `motion:motion-design` with read_skill first; the board's style, timing and avoid-list come from them.";

  it("refuses until both are read: nothing saved, counted as a refused call and not as one of the request's proposals", async () => {
    const b = boardHost(null, true, []);
    const gen = newGenerationState();
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, () => gen, { vision: false });
    const propose = async (d: StoryboardDraft): Promise<string> => text(await tools.mograph_propose_storyboard.run({ ...d }, ""));
    expect(await propose(board3())).toBe(NONE);
    expect([b.proposed, b.board(), gen.proposals, gen.rejected]).toEqual([[], null, 0, 1]);
    b.read.add("motion:motion-graphics");
    expect(await propose(board3())).toBe("Not saved: read `motion:motion-design` with read_skill first (`motion:motion-graphics` is read); the board's style, timing and avoid-list come from them.");
    expect([b.proposed.length, gen.proposals, gen.rejected]).toEqual([0, 0, 2]);
    // Both read: the same board goes through, and the refusals did not use up any of the request's three proposals.
    b.read.add("motion:motion-design");
    expect(await propose(board3())).toMatch(/^Storyboard revision 1 saved: 3 shots, 7 s/);
    expect(await propose({ ...board3(), hookMs: 500 })).toMatch(/^Storyboard revision 2 saved/);
    expect(await propose({ ...board3(), hookMs: 400 })).toMatch(/^Storyboard revision 3 saved/);
    expect(await propose({ ...board3(), hookMs: 300 })).toBe("Not saved: you proposed 3 storyboards in this request. Stop and tell the user.");
    expect([b.proposed.length, gen.proposals]).toEqual([3, 3]);
  });

  it("a change to an approved board waits for them too, and refusing it changes nothing", async () => {
    const b = boardHost(approvedBoard(), false, ["motion:gsap-core"]);
    const tools = makeMographTools(fakeHost({ storyboard: b.storyboard }).host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_propose_storyboard.run({ ...reworded(board3(), "route", "Your route, in red") }, ""))).toBe(NONE);
    expect([b.proposed, b.board()]).toEqual([[], approvedBoard()]);
  });

  it("the tool's description says so", () => {
    const description = makeMographTools(fakeHost({ storyboard: boardHost(null, true).storyboard }).host, newGenerationState.bind(null), { vision: false }).mograph_propose_storyboard.definition.function.description;
    expect(description).toContain("Read `motion:motion-graphics` and `motion:motion-design` with read_skill first: it is refused until both are read.");
  });
});

describe("storyboard first: a proposal that asks the same of the video as the approved board (review 2026-12-05)", () => {
  /** A host whose store approves such a revision at once, as the app's does, built to `built` (or not built yet). */
  const sameHost = (built: boolean) => {
    let board: MographStoryboard = { ...approvedBoard(), ...(built ? { built: rev(board3(), 1) } : {}) };
    const storyboard: StoryboardToolHost = {
      get: () => board,
      needs: () => false,
      skillsRead: () => new Set(BOARD_SKILLS),
      propose: (d) => {
        const r = rev(d, currentRevision(board).rev + 1);
        board = { status: "approved", revisions: [...board.revisions, r], approved: r, ...(board.built ? { built: board.built } : {}) };
        return board;
      },
    };
    return storyboard;
  };

  it("says it counts as approved and nothing waits; built already, the video is left as it is", async () => {
    const noted = { ...board3(), note: "The voice is the user's own." };
    const built = text(await makeMographTools(fakeHost({ storyboard: sameHost(true) }).host, newGenerationState.bind(null), { vision: false }).mograph_propose_storyboard.run(noted, ""));
    expect(built).toMatch(/^Storyboard revision 2 saved: 3 shots, 7 s, the hook by 0\.6 s, a final hold of 1 s\. It asks the same of the video as approved revision 1, so it counts as approved: nothing waits for the user's approval\./);
    expect(built).toContain("The video is already built to it: do not change the video for it.");
    expect(built).not.toMatch(/Stop here|waits for their approval/);
    const unbuilt = text(await makeMographTools(fakeHost({ storyboard: sameHost(false) }).host, newGenerationState.bind(null), { vision: false }).mograph_propose_storyboard.run(noted, ""));
    expect(unbuilt).toMatch(/counts as approved[\s\S]*Build the video to it\.$/);
  });
});

describe("storyboard first: the render check against the approved board", () => {
  it("adds the board's issues to the check: onCheck, the reply, the fix passes and issuesLeft", async () => {
    const { host, checks } = fakeHost({ storyboard: boardHost(approvedBoard()).storyboard });
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const out = text(await tools.mograph_set_spec.run({ spec: good("Short") }, ""));
    expect(checks[0].issues).toEqual(expect.arrayContaining([expect.stringMatching(/^Shot intro \(0:00\.00–0:02\.00\) has no folder named intro/), "The video is 0:03.00; the approved storyboard is 0:07.00. Set meta.durationMs to 7000."]));
    expect(out).toMatch(new RegExp(`Render check found ${checks[0].issues.length} problems`));
    expect(out).toMatch(/Fix these with mograph_patch_spec/);
    expect(gen.lastIssues).toEqual(checks[0].issues);
    expect(costOf(emptyTally(), gen, "anthropic", "m").issuesLeft).toBe(checks[0].issues.length);
    expect(text(await tools.mograph_render_check.run({}, ""))).toMatch(/The video is 0:03\.00; the approved storyboard is 0:07\.00/);
    // Built to the board: clean.
    expect(text(await tools.mograph_set_spec.run({ spec: builtSpec() }, ""))).toMatch(/Render check passed/);
    expect(checks[1].issues).toEqual([]);
    expect(costOf(emptyTally(), gen, "anthropic", "m").issuesLeft).toBe(0);
  });

  it("keeps the stage's own issues first, and adds nothing while a change waits for approval", async () => {
    const stage: RenderReport = { issues: ['"title" is never visible: its opacity stays at 0 at every checked instant.'], times: [0] };
    const { host, checks } = fakeHost({ storyboard: boardHost(approvedBoard()).storyboard }, [stage]);
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    await tools.mograph_set_spec.run({ spec: { ...builtSpec(), meta: { ...builtSpec().meta, durationMs: 8000 } } }, "");
    expect(checks[0].issues).toEqual([stage.issues[0], "The video is 0:08.00; the approved storyboard is 0:07.00. Set meta.durationMs to 7000."]);
    const waiting = makeMographTools(fakeHost({ storyboard: boardHost(changedBoard()).storyboard }, [], good("Short")).host, newGenerationState.bind(null), { vision: false });
    expect(text(await waiting.mograph_render_check.run({}, ""))).toMatch(/^Render check passed/);
  });

  it("only a write that passes the board checks records the build; a check alone never does, and a write that fails leaves the old record (review 2, 2026-12-05)", async () => {
    const log: string[] = [];
    const b = boardHost(approvedBoard());
    const storyboard: StoryboardToolHost = { ...b.storyboard, building: () => log.push("building"), built: (d) => log.push(`built ${d.shots.length} shots`) };
    const { host } = fakeHost({ storyboard, commitSpec: () => log.push("commit") }, [], builtSpec());
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    // The spec as it is follows the board, but nothing was written.
    expect(text(await tools.mograph_render_check.run({}, ""))).toMatch(/^Render check passed/);
    expect(log).toEqual([]);
    // A write that fails the board checks: the record goes before it is saved, and no new one is made.
    await tools.mograph_set_spec.run({ spec: good("Short") }, "");
    expect(log).toEqual(["building", "commit"]);
    // One that passes them is the build.
    await tools.mograph_set_spec.run({ spec: builtSpec() }, "");
    expect(log).toEqual(["building", "commit", "building", "commit", "built 3 shots"]);
    // A video built to its board already: a write is no build, and the record stays.
    log.length = 0;
    const done = { ...approvedBoard(), built: rev(board3(), 1) };
    const edits = makeMographTools(fakeHost({ storyboard: { ...boardHost(done).storyboard, building: () => log.push("building"), built: () => log.push("built") }, commitSpec: () => log.push("commit") }).host, newGenerationState.bind(null), { vision: false });
    await edits.mograph_set_spec.run({ spec: builtSpec() }, "");
    expect(log).toEqual(["commit"]);
  });

  it("after an approved change, a write that alters a shot the change leaves alone is an issue; the changed shot is free", async () => {
    const was = board3();
    const now = reworded(was, "route", "Your route, in red");
    const { host, checks } = fakeHost({ storyboard: boardHost(approvedBoard(now, 2)).storyboard }, [], builtSpec());
    const gen = newGenerationState();
    gen.scope = storyboardScope(builtSpec(), was, now);
    expect(gen.scope.shots).toEqual(["intro", "end"]);
    const tools = makeMographTools(host, () => gen, { vision: false });
    await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/elements/line/props/fill", value: "#4c8dff" }] }, "");
    expect(checks[0].issues).toEqual([]);
    const out = text(await tools.mograph_patch_spec.run({ ops: [{ op: "replace", path: "/elements/title/text", value: "Metro by night" }] }, ""));
    expect(checks[1].issues).toEqual(["This change also altered shot intro, which the approved change does not touch. Put it back as it was."]);
    expect(out).toMatch(/Render check found 1 problem:/);
    expect(text(await tools.mograph_render_check.run({}, ""))).toMatch(/altered shot intro/);
  });
});

describe("storyboard first: an explainer built shot by shot", () => {
  const sync = (): StoryboardDraft => ({
    shots: [
      { id: "intro", startMs: 0, endMs: 3000, read: "Sync, explained" },
      { id: "steps", startMs: 3000, endMs: 7500, read: "Connect, then upload" },
      { id: "end", startMs: 7500, endMs: 11_000, read: "Everyone sees the latest" },
    ],
    hookMs: 600,
    holdMs: 1000,
  });
  const scenes = (shots: Array<string | undefined>): unknown[] =>
    [
      { template: "title", heading: "Sync" },
      { template: "steps", steps: [{ label: "Connect" }, { label: "Upload" }], durationMs: 9999 },
      { template: "statement", text: "Everyone sees the latest." },
    ].map((s, i) => (shots[i] === undefined ? s : { ...s, shot: shots[i] }));
  const call = { title: "Sync", reason: "A process told in short steps." };

  it("gives each scene its shot's folder, times and length, and the result follows the board", async () => {
    const { host, checks, current } = fakeHost({ storyboard: boardHost(approvedBoard(sync())).storyboard });
    const tools = makeMographTools(host, newGenerationState.bind(null), { vision: false });
    expect(text(await tools.mograph_build_explainer.run({ ...call, scenes: scenes(["intro", "steps", "end"]) }, ""))).toMatch(/^Saved \(first version of this request\)/);
    const spec = current();
    expect(spec.meta.durationMs).toBe(11_000);
    expect(spec.folders).toEqual({ intro: { out: 3000 }, steps: { in: 3000, out: 7500 }, end: { in: 7500 } });
    expect([...new Set(spec.elements.map((e) => e.folder))]).toEqual(["intro", "steps", "end"]);
    expect(checks[0].issues).toEqual([]);
  });

  it("refuses an unknown shot, a shot used twice, the shots out of order and a shot too short for a scene; each counts", async () => {
    const refusals: Array<[unknown[], RegExp, StoryboardDraft?]> = [
      [scenes(["intro", "middle", "end"]), /1\. scenes\[1\]\.shot "middle" is not a shot of the approved storyboard \(intro, steps, end\)\./],
      [scenes(["intro", "intro", "end"]), /1\. scenes\[1\]\.shot "intro" is also the shot of scenes\[0\]: one scene per shot\./],
      [scenes(["steps", "intro", "end"]), /1\. The scenes must show the approved storyboard's shots in its order, one scene each: intro, steps, end \(they show steps, intro, end\)\./],
      [scenes(["intro", undefined, "end"]), /The scenes must show the approved storyboard's shots in its order, one scene each: intro, steps, end \(they show intro, no shot, end\)\./],
      [
        scenes(["hook", "body"]).slice(0, 2),
        /1\. scenes\[0\]\.shot "hook" lasts 0:01\.00; explainer scenes are at least 1\.5 s\. Merge it, or write the video with mograph_set_spec\./,
        { shots: [{ id: "hook", startMs: 0, endMs: 1000, read: "Look" }, { id: "body", startMs: 1000, endMs: 5000, read: "The point" }], hookMs: 600, holdMs: 1000 },
      ],
    ];
    for (const [list, message, d] of refusals) {
      const { host, commits } = fakeHost({ storyboard: boardHost(approvedBoard(d ?? sync())).storyboard });
      const gen = newGenerationState();
      const out = text(await makeMographTools(host, () => gen, { vision: false }).mograph_build_explainer.run({ ...call, scenes: list }, ""));
      expect(out).toMatch(/^Not built: fix these and call the tool again/);
      expect(out).toMatch(message);
      expect([commits.length, gen.rejected]).toEqual([0, 1]);
    }
    // No approved board to take a shot from.
    const { host } = fakeHost();
    expect(text(await makeMographTools(host, newGenerationState.bind(null), { vision: false }).mograph_build_explainer.run({ ...call, scenes: scenes(["intro"]) }, ""))).toMatch(/scenes\[0\]\.shot "intro": there is no approved storyboard to take it from\. Leave "shot" out\./);
  });
});

describe("applyPatch", () => {
  const doc = { a: { list: [1, 2, 3] }, b: "x" };
  it("adds, replaces and removes without touching the input", () => {
    const r = applyPatch(doc, [
      { op: "replace", path: "/b", value: "y" },
      { op: "add", path: "/a/list/-", value: 4 },
      { op: "remove", path: "/a/list/0" },
      { op: "add", path: "/c", value: { d: 1 } },
    ]);
    expect(r).toEqual({ ok: true, doc: { a: { list: [2, 3, 4] }, b: "y", c: { d: 1 } } });
    expect(doc).toEqual({ a: { list: [1, 2, 3] }, b: "x" });
  });
  it("explains a bad path", () => {
    expect(applyPatch(doc, [{ op: "replace", path: "/a/list/9", value: 0 }])).toMatchObject({ ok: false, error: expect.stringMatching(/index 9 is outside the array \(length 3\)/) });
    expect(applyPatch(doc, [{ op: "remove", path: "/nope" }])).toMatchObject({ ok: false, error: expect.stringMatching(/there is no "nope" to remove/) });
    expect(applyPatch(doc, [{ op: "replace", path: "b", value: 1 }])).toMatchObject({ ok: false, error: expect.stringMatching(/must start with "\/"/) });
    expect(applyPatch(doc, [])).toMatchObject({ ok: false });
  });
  it("refuses prototype paths", () => {
    expect(applyPatch(doc, [{ op: "add", path: "/__proto__/polluted", value: 1 }])).toMatchObject({ ok: false });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("cost readout", () => {
  it("adds up tokens across model calls and reports what the provider charged", () => {
    const total = emptyTally();
    addUsage(total, { prompt_tokens: 1000, completion_tokens: 200, cost_usd: 0.012, cache_read_input_tokens: 400 } as never);
    addUsage(total, { prompt_tokens: 1500, completion_tokens: 300, cost_usd: 0.02 } as never);
    const gen = { ...newGenerationState(), writes: 3, lastIssues: ["x"] };
    const cost = costOf(total, gen, "anthropic", "claude-sonnet-5-5");
    expect(cost).toMatchObject({ modelCalls: 2, inputTokens: 2500, outputTokens: 500, cachedTokens: 400, costUsd: 0.032, fixPasses: 2, issuesLeft: 1 });
    expect(cost.estimated).toBeUndefined();
    expect(formatCost(cost)).toBe("$0.03 · 2,500 tokens in (400 from cache), 500 out · 2 model calls · 2 of 3 fix passes · claude-sonnet-5-5");
  });
  it("reads the charge OpenRouter reports (usage.cost)", () => {
    const total = emptyTally();
    addUsage(total, { prompt_tokens: 10, completion_tokens: 5, cost: 0.0004, prompt_tokens_details: { cached_tokens: 3 } } as never);
    expect(costOf(total, newGenerationState(), "openrouter", "openai/gpt-x")).toMatchObject({ costUsd: 0.0004, cachedTokens: 3 });
  });
  it("estimates from list prices when no charge is reported, and says so", () => {
    const total = emptyTally();
    addUsage(total, { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 } as never);
    const cost = costOf(total, newGenerationState(), "openrouter", "m", { input: 1.5, output: 6 });
    expect(cost).toMatchObject({ costUsd: 9, estimated: true });
    expect(formatCost(cost)).toMatch(/^about \$9\.00 \(estimated from list prices\)/);
  });
  it("says so plainly when the provider reports no price at all", () => {
    const total = emptyTally();
    addUsage(total, { prompt_tokens: 10, completion_tokens: 5 } as never);
    expect(formatCost(costOf(total, newGenerationState(), "openai", "m"))).toMatch(/^price not reported by this provider · 10 tokens in, 5 out/);
  });
  it("keeps the words of the history but not the screenshots", () => {
    const out = stripImages([
      { role: "user", content: "hi" },
      { role: "user", content: [{ type: "text", text: TOOL_IMAGES_TEXT }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "user", content: [{ type: "text", text: "Animate @[Logo]" }, { type: "image_url", image_url: { url: "data:image/png;base64,BBBB" } }] },
    ] as never);
    expect(JSON.stringify(out)).not.toMatch(/base64/);
    expect(JSON.stringify(out[1])).toMatch(/1 render screenshot shown earlier, not kept/);
    expect(JSON.stringify(out[2])).toMatch(/1 tagged picture shown earlier, not kept/);
  });
});

function fakeStage(over: Partial<StageDriver> = {}) {
  const seeks: number[] = [];
  let shots = 0;
  const stage: StageDriver = {
    load: async () => ({ ok: true, errors: [], warnings: [] }),
    seek: async (ms) => void seeks.push(ms),
    screenshotPng: async () => Buffer.from(`png-${shots++}`),
    measure: async (times) => times.map((t) => ({ t, elements: [{ id: "title", x: 100, y: 100, w: 400, h: 80, opacity: 1 }, { id: "rule", x: 490, y: 400, w: 300, h: 4, opacity: 1 }], stateHash: String(t) })),
    ...over,
  };
  return { stage, seeks };
}

describe("recorder", () => {
  const spec = { ...starterSpec("Rec"), meta: { ...starterSpec("Rec").meta, fps: 10, durationMs: 500 } };

  it("counts frames from the length and frame rate, and times each frame", () => {
    expect(frameCount(spec)).toBe(5);
    expect([0, 1, 4].map((i) => frameTimeMs(spec, i))).toEqual([0, 100, 400]);
    expect(frameName(7)).toBe("f-000007.png");
    expect(frameCount(starterSpec())).toBe(90);
  });

  it("seeks to every frame in order and writes one PNG per frame", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-rec-"));
    try {
      const { stage, seeks } = fakeStage();
      const progress: number[] = [];
      const n = await recordFrames(stage, spec, "cascade-media://mograph-x/", dir, { onFrame: (d) => progress.push(d) });
      expect(n).toBe(5);
      expect(seeks).toEqual([0, 100, 200, 300, 400]);
      expect(fs.readdirSync(dir).sort()).toEqual(["f-000000.png", "f-000001.png", "f-000002.png", "f-000003.png", "f-000004.png"]);
      expect(fs.readFileSync(path.join(dir, "f-000003.png"), "utf8")).toBe("png-3");
      expect(progress).toEqual([1, 2, 3, 4, 5]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops when cancelled, and refuses to record with a missing image", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-rec-"));
    try {
      let frames = 0;
      await expect(recordFrames(fakeStage().stage, spec, "", dir, { isCancelled: () => frames++ >= 2 })).rejects.toThrow("Export cancelled");
      await expect(recordFrames(fakeStage({ load: async () => ({ ok: true, errors: [], warnings: ['Image "shot" could not load assets/a.png.'] }) }).stage, spec, "", dir)).rejects.toThrow(/could not load assets\/a\.png/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saves a single frame: the one the video shows at that moment", async () => {
    const { stage, seeks } = fakeStage();
    expect((await captureFrame(stage, spec, "", 250)).toString()).toBe("png-0");
    await captureFrame(stage, spec, "", 99_999); // past the end: the last frame
    await captureFrame(stage, spec, "", 300); // exactly on a frame
    expect(seeks).toEqual([200, 400, 300]);
    await expect(captureFrame(fakeStage({ load: async () => ({ ok: false, errors: ["bad"], warnings: [] }) }).stage, spec, "", 0)).rejects.toThrow(/could not be rendered: bad/);
  });

  it("encodes the frames to H.264 that plays everywhere, at the spec's frame rate", () => {
    const argv = buildEncodeArgs({ dir: "D", fps: 30, outAbs: "out.mp4" });
    expect(argv.slice(0, 6)).toEqual(["-y", "-framerate", "30", "-start_number", "0", "-i"]);
    expect(argv[6]).toBe(path.join("D", "f-%06d.png"));
    expect(argv).toEqual(expect.arrayContaining(["-c:v", "libx264", "-pix_fmt", "yuv420p", "+faststart"]));
    expect(argv[argv.length - 1]).toBe("out.mp4");
  });

  it("adds the voiceover without re-encoding the picture, cut to the video's length", () => {
    const argv = buildSoundArgs({ videoAbs: "v.mp4", tracks: [{ abs: "a.m4a" }], durationSec: 4, outAbs: "o.mp4" });
    expect(argv).toEqual(expect.arrayContaining(["-c:v", "copy", "-c:a", "aac", "-t", "4.000"]));
    expect(argv.join(" ")).toContain("[1:a]apad[a]");
  });

  it("export runs frames, then ffmpeg, then the voiceover mix, and cleans up its temp folder", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-exp-"));
    try {
      const calls: string[][] = [];
      const runFfmpeg = async (_bin: string, argv: string[]): Promise<void> => {
        calls.push(argv);
        fs.writeFileSync(argv[argv.length - 1], `video-${calls.length}`);
      };
      const out = path.join(root, "out", "final.mp4");
      const phases: string[] = [];
      const r = await exportVideo(fakeStage().stage, spec, "", out, [{ abs: path.join(root, "vo.m4a") }], { ffmpegBin: "ffmpeg", runFfmpeg, tempRoot: root, onProgress: (p) => phases.push(p) });
      // The export reports how long it took: the frames alone, and everything.
      expect(r).toEqual({ outAbs: out, frames: 5, hasAudio: true, framesMs: expect.any(Number), renderMs: expect.any(Number) });
      expect(r.renderMs).toBeGreaterThanOrEqual(r.framesMs);

      // With its own clock: the frames took 2 ticks, the whole export 5. A draft is asked of the stage, not worked out later.
      let tick = 0;
      const loads: unknown[][] = [];
      const draft = fakeStage({ load: async (...args) => (loads.push(args), { ok: true, errors: [], warnings: [] }) });
      const encode = async (_bin: string, argv: string[]): Promise<void> => fs.writeFileSync(argv[argv.length - 1], "draft");
      const timed = await exportVideo(draft.stage, spec, "", path.join(root, "out", "draft.mp4"), [], { ffmpegBin: "ffmpeg", runFfmpeg: encode, tempRoot: root, quality: "draft", now: () => tick++ * 1000 });
      expect(timed.framesMs).toBe(1000);
      expect(timed.renderMs).toBeGreaterThan(timed.framesMs);
      expect(loads[0][3]).toBe("draft");
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(expect.arrayContaining(["-t", "0.500"]));
      expect(fs.readFileSync(out, "utf8")).toBe("video-2");
      expect(phases.filter((p) => p === "frames")).toHaveLength(5);
      expect(fs.readdirSync(root).filter((f) => f.startsWith("cascade-mograph-"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("render check measures the stage and reports problems in words", async () => {
    const clean = await renderCheck(fakeStage().stage, spec, "", false);
    expect(clean.report.issues).toEqual([]);
    expect(clean.shots).toEqual([]);
    const off = await renderCheck(fakeStage({ measure: async (times) => times.map((t) => ({ t, elements: [{ id: "title", x: 5000, y: 100, w: 400, h: 80, opacity: 1 }], stateHash: String(t) })) }).stage, spec, "", true);
    expect(off.report.issues[0]).toMatch(/"title" is outside the 1280x720 frame/);
    expect(off.shots).toHaveLength(4);
    const rejected = await renderCheck(fakeStage({ load: async () => ({ ok: false, errors: ["bad"], warnings: [] }) }).stage, spec, "", true);
    expect(rejected.report.issues).toEqual(["The renderer rejected the spec: bad"]);
  });
});

describe("voiceover", () => {
  const narrated: MographSpec = { ...starterSpec("VO"), meta: { ...starterSpec("VO").meta, durationMs: 6000 }, narration: [{ t: 2500, text: " Second line. " }, { t: 200, text: "First line." }] };
  const audio = (): ArrayBuffer => new Uint8Array(400).buffer;

  it("speaks the cues in time order", () => {
    expect(narrationCues(narrated)).toEqual([{ t: 200, text: "First line." }, { t: 2500, text: "Second line." }]);
  });

  it("places each clip at its cue time on one track as long as the video", () => {
    const argv = buildNarrationMixArgs({ clips: [{ abs: "a.mp3", atMs: 200 }, { abs: "b.mp3", atMs: 2500 }], durationSec: 6, outAbs: "vo.m4a" });
    const graph = argv[argv.indexOf("-filter_complex") + 1];
    expect(graph).toContain("[0:a]aresample=44100,adelay=200:all=1[a0]");
    expect(graph).toContain("[1:a]aresample=44100,adelay=2500:all=1[a1]");
    expect(graph).toContain("[a0][a1]amix=inputs=2:normalize=0");
    expect(argv).toEqual(expect.arrayContaining(["-t", "6.000", "vo.m4a"]));
  });

  it("sends the key only as a header, and reports a line that runs into the next", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-vo-"));
    try {
      const requests: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
      const fetchImpl: FetchLike = async (url, init) => {
        requests.push({ url, headers: init.headers, body: init.body });
        return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => audio() };
      };
      const ff: string[][] = [];
      const r = await generateVoiceover(narrated, "voiceABC123", path.join(root, "assets", "voiceover.m4a"), {
        apiKey: "sk-secret-key",
        ffmpegBin: "ffmpeg",
        runFfmpeg: async (_b, argv) => {
          ff.push(argv);
          fs.writeFileSync(argv[argv.length - 1], "mixed audio");
        },
        probeDurationSec: async () => 3, // each clip is 3 s: the first runs past 2.5 s
        fetchImpl,
        tempRoot: root,
      });
      expect(requests).toHaveLength(2);
      expect(requests[0].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voiceABC123?output_format=mp3_44100_128");
      expect(requests[0].headers["xi-api-key"]).toBe("sk-secret-key");
      expect(requests[0].url + (requests[0].body ?? "")).not.toContain("sk-secret-key");
      expect(JSON.parse(requests[0].body ?? "{}")).toMatchObject({ text: "First line." });
      expect(r.characters).toBe("First line.".length + "Second line.".length);
      expect(r.text).toBe("First line.\nSecond line.");
      expect(r.warnings).toEqual(["Narration line 1 is still speaking for 0.7 s when line 2 starts. Move line 2 later or shorten line 1."]);
      expect(ff).toHaveLength(1);
      expect(fs.readdirSync(root).filter((f) => f.startsWith("cascade-mograph-vo-"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the voiceover the video already has when making a new one fails, and replaces it only when the new one is complete", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mograph-vo-keep-"));
    try {
      const narrated: MographSpec = { ...starterSpec("VO"), narration: [{ t: 0, text: "One line." }] };
      const out = path.join(root, "assets", "voiceover.m4a");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, "the first take");
      const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => audio() });
      const base = { apiKey: "k", ffmpegBin: "ffmpeg", probeDurationSec: async () => 1, fetchImpl, tempRoot: root };
      // ffmpeg starts writing its output, then fails.
      const failing = generateVoiceover(narrated, "voiceABC123", out, {
        ...base,
        runFfmpeg: async (_b, argv) => {
          fs.writeFileSync(argv[argv.length - 1], "half a fi");
          throw new Error("ffmpeg exited with code 1");
        },
      });
      await expect(failing).rejects.toThrow(/ffmpeg exited/);
      expect(fs.readFileSync(out, "utf8")).toBe("the first take");
      expect(fs.readdirSync(path.dirname(out))).toEqual(["voiceover.m4a"]);
      await generateVoiceover(narrated, "voiceABC123", out, { ...base, runFfmpeg: async (_b, argv) => fs.writeFileSync(argv[argv.length - 1], "the second take") });
      expect(fs.readFileSync(out, "utf8")).toBe("the second take");
      expect(fs.readdirSync(path.dirname(out))).toEqual(["voiceover.m4a"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explains a rejected key without echoing it, and refuses an empty narration", async () => {
    const denied: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}), arrayBuffer: async () => audio() });
    await expect(speak("sk-secret-key", "voiceABC123", "hi", denied)).rejects.toThrow("ElevenLabs rejected the API key.");
    await expect(speak("sk-secret-key", "voiceABC123", "hi", denied)).rejects.not.toThrow(/sk-secret-key/);
    await expect(listVoices("k", denied)).rejects.toThrow(/rejected the API key/);
    await expect(speak("k", "../../etc", "hi", denied)).rejects.toThrow("That voice id is not valid.");
    await expect(generateVoiceover(starterSpec(), "voiceABC123", "x.m4a", { apiKey: "k", ffmpegBin: "f", runFfmpeg: async () => {}, probeDurationSec: async () => 1 })).rejects.toThrow(/no narration yet/);
  });

  it("the test-only address override accepts nothing but this machine", () => {
    expect(() => overrideTtsEndpoint("https://evil.example.com")).toThrow(/only accepts a loopback address/);
    expect(() => overrideTtsEndpoint("http://127.0.0.1.evil.example.com:9000")).toThrow(/loopback/);
    expect(() => overrideTtsEndpoint("not a url")).toThrow();
  });

  it("lists voices by name", async () => {
    const ok: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ voices: [{ voice_id: "b2", name: "Zed" }, { voice_id: "a1", name: "Ada" }, { name: "no id" }] }), arrayBuffer: async () => audio() });
    expect(await listVoices("k", ok)).toEqual([{ id: "a1", name: "Ada" }, { id: "b2", name: "Zed" }]);
  });
});

describe("a spec the agent could write stays valid through the tools", () => {
  it("the starter spec is itself a valid spec", () => {
    expect(validateSpec(starterSpec("Any")).ok).toBe(true);
  });
});

describe("export leftovers", () => {
  it("removes frame folders an interrupted export left behind, and nothing recent or unrelated", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-sweep-test-"));
    try {
      const old = path.join(root, "cascade-mograph-old1");
      const recent = path.join(root, "cascade-mograph-new1");
      const other = path.join(root, "something-else");
      for (const d of [old, recent, other]) {
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, "frame-000001.png"), "x");
      }
      const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
      fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
      fs.utimesSync(other, twoDaysAgo, twoDaysAgo);
      const removed = await sweepStaleExportDirs(root);
      expect(removed).toBe(1);
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.existsSync(recent)).toBe(true); // another window may be exporting right now
      expect(fs.existsSync(other)).toBe(true);
      expect(await sweepStaleExportDirs(path.join(root, "missing"))).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops counting bad patches and bad scene lists as free tries", async () => {
    const commits: string[] = [];
    const host: MographToolHost = { getSpec: () => starterSpec("Any"), commitSpec: (_s, label) => void commits.push(label), listAssets: () => [], renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }), onCheck: () => {} };
    const gen = newGenerationState();
    const tools = makeMographTools(host, () => gen, { vision: false });
    const text = (r: unknown): string => (typeof r === "string" ? r : (r as { text: string }).text);
    let last = "";
    for (let i = 0; i < MAX_REJECTED + 2; i++) last = text(await tools.mograph_patch_spec.run({ ops: [{ op: "remove", path: "/elements/99" }] }, ""));
    expect(gen.rejected).toBe(MAX_REJECTED);
    expect(last).toMatch(/Stop calling the spec tools and tell the user/);
    expect(text(await tools.mograph_build_explainer.run({ title: "T", reason: "A process in steps.", scenes: [] }, ""))).toMatch(/Stop calling the spec tools and tell the user/);
    expect(commits).toEqual([]);
  });
});
