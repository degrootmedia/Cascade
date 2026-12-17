/**
 * The one rule both views use to decide what a video generation is made
 * from (`shared/video-inputs.ts`): a source frame when there is one, else
 * the prompt's references alone, else a refusal that says what to do.
 */
import { describe, it, expect } from "vitest";
import { planVideoInputs, promptReferenceChips, sequenceSourceLine, videoSourceLine } from "../src/shared/video-inputs.js";

describe("planVideoInputs", () => {
  it("keeps the source frame whenever there is one, references or not", () => {
    expect(planVideoInputs({ surface: "node", hasSource: true, prompt: "@[Hero] walks" })).toEqual({ mode: "source" });
    expect(planVideoInputs({ surface: "classic", hasSource: true, prompt: "drift" })).toEqual({ mode: "source" });
    // A red @[source] chip with a frame behind it is the frame, as before.
    expect(planVideoInputs({ surface: "node", hasSource: true, prompt: "@[source] drifts" })).toEqual({ mode: "source" });
  });

  it("with no source frame, runs from the prompt's references alone (chips or wired clips)", () => {
    expect(planVideoInputs({ surface: "node", hasSource: false, prompt: "@[Hero] meets @[Villain]" })).toEqual({ mode: "references" });
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: "@[Hero] waves" })).toEqual({ mode: "references" });
    // A clip wired from another video node has no chip but is a reference.
    expect(planVideoInputs({ surface: "node", hasSource: false, prompt: "match this motion", wiredReferences: 1 })).toEqual({ mode: "references" });
  });

  it("refuses with the existing message (plus the reference alternative) when there is nothing to send", () => {
    const node = planVideoInputs({ surface: "node", hasSource: false, prompt: "camera pans left" });
    expect(node.mode).toBe("refused");
    expect(node.mode === "refused" && node.message).toMatch(/^No source frame — pipe a frame into the video node or generate one first, or plug a reference into its prompt/);
    expect(node.mode === "refused" && node.message).toMatch(/Nothing was submitted\.$/);
    const classic = planVideoInputs({ surface: "classic", hasSource: false, prompt: "camera pans left" });
    expect(classic.mode === "refused" && classic.message).toMatch(/^Generate or import a frame for this shot first — the frame is the video's source — or add a reference \(@\)/);
  });

  it("never counts the pinned @[source] tag as a reference, and refuses it with no source behind it", () => {
    expect(promptReferenceChips("@[source]\n\nRecreate @[Hero] @[hero] @[Rig]")).toEqual(["Hero", "Rig"]);
    const node = planVideoInputs({ surface: "node", hasSource: false, prompt: "@[source]\n\n@[Hero] walks" });
    expect(node.mode === "refused" && node.message).toMatch(/red @\[source\] chip.*nothing is wired into the video node's Source/);
    const classic = planVideoInputs({ surface: "classic", hasSource: false, prompt: "@[Source] and @[Hero]" });
    expect(classic.mode === "refused" && classic.message).toMatch(/cites @\[source\].*no frame/);
  });

  it("a wired Source with nothing to send is refused, never quietly replaced by the references", () => {
    const plan = planVideoInputs({ surface: "node", hasSource: false, sourceWired: true, prompt: "@[Hero] walks" });
    expect(plan.mode === "refused" && plan.message).toMatch(/Source is wired, but it has no frame to send yet/);
  });

  it("a plugged reference with nothing to send does not count: the job is refused, naming it", () => {
    const plan = planVideoInputs({ surface: "node", hasSource: false, prompt: "@[Hero] walks", wiredReferences: 0, unsentReferences: ["Video #2", "Video #2"] });
    expect(plan.mode).toBe("refused");
    expect(plan.mode === "refused" && plan.message).toMatch(/Nothing to send for "Video #2" \(/);
    expect(plan.mode === "refused" && plan.message).toMatch(/generate or re-import it, or unplug it/);
  });

  it("counts only chips that name a reference when the caller knows the reference list", () => {
    const known = (n: string) => n.toLowerCase() === "hero";
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: "@[Nobody] waves", isReference: known }).mode).toBe("refused");
    expect(planVideoInputs({ surface: "classic", hasSource: false, prompt: "@[Hero] waves", isReference: known }).mode).toBe("references");
  });
});

describe("sequenceSourceLine (a shot sequence in Scene References)", () => {
  it("names the scene frames and the references that go out", () => {
    expect(sequenceSourceLine({ frames: 2, references: 1 })).toEqual({ text: "Made from 2 scene frames and 1 reference", warn: false });
    expect(sequenceSourceLine({ frames: 1, references: 0 })).toEqual({ text: "Made from 1 scene frame", warn: false });
    expect(sequenceSourceLine({ frames: 3, references: 2 })).toEqual({ text: "Made from 3 scene frames and 2 references", warn: false });
  });
  it("with no frame yet, the references alone; with neither, nothing to animate (a warning)", () => {
    expect(sequenceSourceLine({ frames: 0, references: 2 })).toEqual({ text: "No scene frames yet: made from the Visuals' 2 references", warn: false });
    expect(sequenceSourceLine({ frames: 0, references: 1 })).toEqual({ text: "No scene frames yet: made from the Visuals' reference", warn: false });
    expect(sequenceSourceLine({ frames: 0, references: 0 })).toEqual({ text: "Nothing to animate yet: generate the member frames, or plug a reference into the Visuals", warn: true });
  });
});

describe("videoSourceLine", () => {
  it("says what the node's next take is made from", () => {
    expect(videoSourceLine({ sourceWired: true, hasShotFrame: false, promptReferences: 0 })).toEqual({ text: "Source: piped frame", warn: false });
    expect(videoSourceLine({ sourceWired: false, hasShotFrame: true, promptReferences: 2 })).toEqual({ text: "Source: shot frame", warn: false });
    expect(videoSourceLine({ sourceWired: false, hasShotFrame: false, promptReferences: 1 }).text).toBe("No source frame: made from the prompt's reference");
    expect(videoSourceLine({ sourceWired: false, hasShotFrame: false, promptReferences: 3 }).text).toBe("No source frame: made from the prompt's 3 references");
    expect(videoSourceLine({ sourceWired: false, hasShotFrame: false, promptReferences: 0 })).toEqual({ text: "No source frame: wire one in, or plug a reference into the prompt", warn: true });
  });
});
