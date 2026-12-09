/**
 * Strip labels on the Animatic Editor's timeline.
 *
 * A video or image strip reads as the shot it is tied to (`Shot <number>`,
 * from the clip's `shotId`, never from its file name), a shot-sequence strip
 * as the sequence's name, and a strip tied to neither as its name or file
 * name: never blank. Audio strips keep their file names.
 */
import { describe, expect, it } from "vitest";
import type { Production, TimelineClip } from "../src/shared/ipc.js";
import { clipFileName, clipStripLabel, timelineStripNames } from "../src/shared/ipc.js";

type Named = Pick<Production, "scenes" | "shotSequences">;
const shot = (id: string, number: string) => ({ id, number, description: "", status: "pending" }) as unknown as Production["scenes"][number]["shots"][number];
const production = (shots: [id: string, number: string][], sequences: [id: string, name: string][] = []): Named => ({
  scenes: [{ number: 1, title: "Scene 1", shots: shots.map(([id, number]) => shot(id, number)) }] as unknown as Production["scenes"],
  shotSequences: sequences.map(([id, name]) => ({ id, name, shotIds: [] })),
});

const video = (over: Partial<TimelineClip> = {}): TimelineClip =>
  ({ id: "c", trackId: "v1", sourceKind: "video", srcRel: "videos/take 7 - final.mp4", sourceInSec: 0, sourceOutSec: 4, timelineStartSec: 0, ...over });
const image = (over: Partial<TimelineClip> = {}): TimelineClip =>
  ({ id: "i", trackId: "v1", sourceKind: "still", srcRel: "boards/frame_012.jpg", holdSec: 3, timelineStartSec: 0, ...over });

describe("clipStripLabel", () => {
  const names = timelineStripNames(production([["s1", "0100"], ["s2", "0200"]], [["q1", "Sequence 01"]]));

  it("a video strip tied to a shot reads as the shot, not its file", () => {
    expect(clipStripLabel(video({ shotId: "s1" }), names)).toBe("Shot 0100");
  });

  it("an image strip tied to a shot reads as the shot, not its file", () => {
    expect(clipStripLabel(image({ shotId: "s2" }), names)).toBe("Shot 0200");
  });

  it("the number comes from the shot the clip is tied to, whatever the file is called", () => {
    // A file named like another shot must not relabel the strip.
    expect(clipStripLabel(video({ shotId: "s2", srcRel: "videos/shot_0100_v3.mp4" }), names)).toBe("Shot 0200");
    // A file named like a shot, tied to none, stays a file name.
    expect(clipStripLabel(video({ srcRel: "videos/shot_0100_v3.mp4" }), names)).toBe("shot_0100_v3.mp4");
  });

  it("follows the shot when it is renumbered, moved, or the clip is tied to another shot", () => {
    const clip = video({ shotId: "s1" });
    expect(clipStripLabel(clip, timelineStripNames(production([["s1", "0150"], ["s2", "0200"]])))).toBe("Shot 0150");
    // Reordered: the shot keeps its id, the label its new number.
    expect(clipStripLabel(clip, timelineStripNames(production([["s2", "0100"], ["s1", "0200"]])))).toBe("Shot 0200");
    expect(clipStripLabel({ ...clip, shotId: "s2" }, names)).toBe("Shot 0200");
  });

  it("a shot-sequence strip carries the sequence's name", () => {
    expect(clipStripLabel(video({ sequenceId: "q1", memberShotIds: ["s1", "s2"] }), names)).toBe("Sequence 01");
  });

  it("a strip tied to no shot keeps its name, or else its file name: never blank", () => {
    expect(clipStripLabel(video(), names)).toBe("take 7 - final.mp4");
    expect(clipStripLabel(image(), names)).toBe("frame_012.jpg");
    expect(clipStripLabel(video({ name: "B-roll" }), names)).toBe("B-roll");
    // Tied to a shot that has since been deleted, or one with no number.
    expect(clipStripLabel(video({ shotId: "gone" }), names)).toBe("take 7 - final.mp4");
    expect(clipStripLabel(video({ shotId: "s1" }), timelineStripNames(production([["s1", "  "]])))).toBe("take 7 - final.mp4");
    expect(clipStripLabel(video({ sequenceId: "gone" }), names)).toBe("take 7 - final.mp4");
    // Nothing to go by at all.
    expect(clipStripLabel(video({ srcRel: undefined }), names)).toBe("Clip");
    expect(clipStripLabel({ id: "b", trackId: "v1", sourceKind: "blank", holdSec: 2, timelineStartSec: 0 }, names)).toBe("Blank");
  });

  it("audio strips are labelled as before, by name or file, even when tied to a shot", () => {
    const audio: TimelineClip = { id: "a", trackId: "a1", sourceKind: "audio", srcRel: "voiceover/line 3.mp3", sourceInSec: 0, sourceOutSec: 4, timelineStartSec: 0 };
    expect(clipStripLabel(audio, names)).toBe("line 3.mp3");
    expect(clipStripLabel({ ...audio, name: "VO line 3" }, names)).toBe("VO line 3");
    expect(clipStripLabel({ ...audio, shotId: "s1" }, names)).toBe("line 3.mp3");
  });
});

describe("clipFileName", () => {
  it("is the last part of the clip's path", () => {
    expect(clipFileName(video())).toBe("take 7 - final.mp4");
    expect(clipFileName(video({ srcRel: "loose.mp4" }))).toBe("loose.mp4");
    expect(clipFileName(video({ srcRel: undefined }))).toBeUndefined();
  });
});

describe("timelineStripNames", () => {
  it("reads every scene's shots and tolerates a production with no sequences", () => {
    const names = timelineStripNames({
      scenes: [
        { number: 1, title: "One", shots: [shot("a", "0100")] },
        { number: 2, title: "Two", shots: [shot("b", "0200")] },
      ] as unknown as Production["scenes"],
    });
    expect([...names.shotNumbers]).toEqual([["a", "0100"], ["b", "0200"]]);
    expect(names.sequenceNames.size).toBe(0);
  });
});
