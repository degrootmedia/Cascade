/**
 * The Magic Sequence Prompt writer (main): what it tells the model, how it
 * holds the reply to the chosen length (one retry quoting the problem, then a
 * plain error with nothing replaced), and which reference chips survive.
 */
import { describe, it, expect } from "vitest";
import type { Production, ShotSequence } from "../src/shared/ipc.js";
import {
  claimSequenceMagicWrite,
  finishSequenceMagicPrompt,
  magicSubmissionRefusal,
  sceneSubmissionPlan,
  sequenceMagicContext,
  sequenceMagicMessages,
  SequenceMagicError,
  unreadableFramesRefusal,
  validSequenceTarget,
  writeSequenceMagicPrompt,
  type SequenceMagicMessage,
} from "../src/main/sequence-magic.js";
import { checkSequenceTimecodes } from "../src/shared/sequence-magic.js";

function production(): { p: Production; seq: ShotSequence } {
  const seq = {
    id: "seq1",
    name: "Harbour run",
    shotIds: ["s1", "s2"],
    graph: {
      id: "seq1",
      number: "Harbour run",
      audio: "",
      visual: "",
      style: "st1",
      graphVideoNodes: [{ id: "vid0", prompt: "" }],
      graphSequence: { segments: [{ shotId: "s1", durationSec: 3, prompt: "Mara walks the pier at dawn." }, { shotId: "s2", durationSec: 4, prompt: "" }] },
    },
  } as unknown as ShotSequence;
  const p = {
    meta: { id: "prod1" },
    scenes: [{ id: "sc1", shots: [
      { id: "s1", number: 1, visual: "Pier", audio: "" },
      { id: "s2", number: 2, visual: "Boat leaves", audio: "MARA: Not today." },
    ] }],
    characters: [{ id: "c1", name: "Mara", aliases: ["Captain"], key: "woman, 40s, red coat" }],
    products: [{ id: "p1", name: "Lantern" }],
    references: [
      { id: "r1", name: "Dock", categoryId: "cat1", visualSummary: "wooden dock in fog" },
      { id: "r2", name: "Moody grade", categoryId: "catS" },
    ],
    referenceCategories: [{ id: "cat1", name: "Locations" }, { id: "catS", name: "Looks", kind: "style" }],
    styles: [{ id: "st1", name: "Noir", prompt: "high-contrast black and white" }],
    shotSequences: [seq],
  } as unknown as Production;
  return { p, seq };
}

const shotPrompt = () => "Boat pulls away from the dock.";

describe("sequenceMagicContext", () => {
  it("reads the member shots in timeline order, the style and the given references (unknown and frame ids skipped)", () => {
    const { p, seq } = production();
    const ctx = sequenceMagicContext(p, seq, ["r1", "c1", "seqframe:s1", "gone", "p1", "r2"], 45, shotPrompt);
    expect(ctx.targetSec).toBe(45);
    expect(ctx.style).toBe("high-contrast black and white");
    expect(ctx.scenes).toEqual([
      { shot: "Shot 1", seconds: 3, description: "Mara walks the pier at dawn.", dialogue: "" },
      { shot: "Shot 2", seconds: 4, description: "Boat pulls away from the dock.", dialogue: "MARA: Not today." },
    ]);
    expect(ctx.references.map((r) => [r.id, r.name, r.kind, r.styleOnly ?? false])).toEqual([
      ["r1", "Dock", "Locations", false],
      ["c1", "Mara", "Character", false],
      ["p1", "Lantern", "Product", false],
      ["r2", "Moody grade", "Looks", true],
    ]);
  });
});

describe("sequenceMagicMessages", () => {
  it("states the timecode rule and the exact end, and names the only tags allowed", () => {
    const { p, seq } = production();
    const [system, user] = sequenceMagicMessages(sequenceMagicContext(p, seq, ["c1"], 90, shotPrompt));
    expect(system.content).toMatch(/\[0:00–0:04\]/);
    expect(system.content).toMatch(/first scene starts at 0:00/);
    expect(system.content).toMatch(/no gaps and no overlaps/);
    expect(system.content).toMatch(/last scene ends exactly at 1:30/);
    expect(system.content).toMatch(/exactly 90 seconds/);
    expect(system.content).toMatch(/Never write any other @\[\.\.\.\] tag/);
    expect(user.content).toMatch(/Length: 1:30 \(90 seconds\)/);
    expect(user.content).toMatch(/storyboard timing adds up to 0:07; re-pace them to 1:30/);
    expect(user.content).toMatch(/1\. Shot 1 \(3s\): Mara walks the pier at dawn\./);
    expect(user.content).toMatch(/Dialogue \/ sound: MARA: Not today\./);
    expect(user.content).toMatch(/- @\[Mara\] \(Character\): woman, 40s, red coat/);
  });
  it("with no references, asks for no tags", () => {
    const { p, seq } = production();
    const [system] = sequenceMagicMessages(sequenceMagicContext(p, seq, [], 10, shotPrompt));
    expect(system.content).toMatch(/no reference images: write no @\[\.\.\.\] tags/);
  });
});

describe("finishSequenceMagicPrompt", () => {
  const refs = [
    { id: "c1", name: "Mara", aliases: ["Captain"], kind: "Character", note: "" },
    { id: "r1", name: "Dock", kind: "Locations", note: "" },
    { id: "p1", name: "Lantern", kind: "Product", note: "" },
  ];
  it("keeps given chips (aliases and case to the exact name), turns others into plain words, appends the uncited, and lists ids in chip order", () => {
    const out = finishSequenceMagicPrompt("```\n[0:00–0:05] @[dock] at dawn; @[Captain] walks past @[Seagull].\n```", refs);
    expect(out.prompt).toBe("[0:00–0:05] @[Dock] at dawn; @[Mara] walks past Seagull.\n\n@[Lantern]");
    expect(out.referenceIds).toEqual(["r1", "c1", "p1"]);
  });
});

const good = "[0:00–0:03] @[Mara] on the pier.\n[0:03–0:07] The boat leaves.";

describe("writeSequenceMagicPrompt", () => {
  it("returns the first reply when its timing holds", async () => {
    const { p, seq } = production();
    const calls: SequenceMagicMessage[][] = [];
    const out = await writeSequenceMagicPrompt(sequenceMagicContext(p, seq, ["c1"], 7, shotPrompt), async (m) => { calls.push(m); return good; });
    expect(out).toEqual({ prompt: good, referenceIds: ["c1"], attempts: 1 });
    expect(calls).toHaveLength(1);
    expect(checkSequenceTimecodes(out.prompt, 7).ok).toBe(true);
  });

  it("sends a reply that misses the length back once, quoting what was wrong", async () => {
    const { p, seq } = production();
    const calls: SequenceMagicMessage[][] = [];
    const replies = ["[0:00–0:03] @[Mara] on the pier.\n[0:03–0:05] The boat leaves.", good];
    const out = await writeSequenceMagicPrompt(sequenceMagicContext(p, seq, ["c1"], 7, shotPrompt), async (m) => { calls.push(m); return replies.shift()!; });
    expect(out.attempts).toBe(2);
    expect(out.prompt).toBe(good);
    expect(calls[1].at(-1)!.content).toMatch(/The timecodes end at 0:05; the sequence is 0:07\./);
    expect(calls[1].at(-1)!.content).toMatch(/ends exactly at 0:07/);
  });

  it("fails plainly after a second miss (nothing to replace with)", async () => {
    const { p, seq } = production();
    const bad = "[0:00–0:03] a\n[0:04–0:07] b";
    await expect(writeSequenceMagicPrompt(sequenceMagicContext(p, seq, [], 7, shotPrompt), async () => bad))
      .rejects.toThrow(SequenceMagicError);
    await expect(writeSequenceMagicPrompt(sequenceMagicContext(p, seq, [], 7, shotPrompt), async () => bad))
      .rejects.toThrow(/didn't keep to 0:07 after two tries \(Gap between 0:03 and 0:04\.\)\. Nothing was replaced/);
    await expect(writeSequenceMagicPrompt(sequenceMagicContext(p, seq, [], 7, shotPrompt), async () => ""))
      .rejects.toThrow(/wrote nothing/);
  });

  it("passes a model failure through unchanged", async () => {
    const { p, seq } = production();
    await expect(writeSequenceMagicPrompt(sequenceMagicContext(p, seq, [], 7, shotPrompt), async () => { throw new Error("overloaded"); }))
      .rejects.toThrow("overloaded");
  });
});

describe("magicSubmissionRefusal", () => {
  const base = { memberFrameNames: ["Shot 0100", "Shot 0200"], sendable: ["Mara"], unsendable: [] as string[] };
  it("lets a prompt with a sendable general reference through", () => {
    expect(magicSubmissionRefusal({ ...base, prompt: "[0:00–0:05] @[Mara] runs." })).toBeNull();
  });
  it("refuses a member frame chip (Magic sends no scene frames), naming it", () => {
    const why = magicSubmissionRefusal({ ...base, prompt: "[0:00–0:05] @[Mara] as in @[shot 0100]." });
    expect(why).toMatch(/sends no scene frames, but it cites @\[Shot 0100\]/);
    expect(why).toMatch(/Nothing was submitted\.$/);
  });
  it("refuses @[source], a reference with nothing to read, and no reference at all", () => {
    expect(magicSubmissionRefusal({ ...base, prompt: "@[source] then @[Mara]" })).toMatch(/cites @\[source\]/);
    expect(magicSubmissionRefusal({ ...base, prompt: "@[Mara] @[Dock]", unsendable: ["Dock"] })).toMatch(/"Dock" is in the Magic Sequence Prompt but has no image/);
    expect(magicSubmissionRefusal({ ...base, prompt: "[0:00–0:05] a boat.", sendable: [] })).toMatch(/has no reference to send/);
  });
});

describe("validSequenceTarget", () => {
  it("accepts whole seconds from 1 to 600 only", () => {
    expect(validSequenceTarget(45)).toBe(45);
    expect(validSequenceTarget(600)).toBe(600);
    for (const bad of [0, 601, 4.5, "45", null, undefined, NaN]) expect(validSequenceTarget(bad)).toBeNull();
  });
});

describe("sceneSubmissionPlan (Scene References' inputs)", () => {
  it("member frames go first, with a source frame as before", () => {
    expect(sceneSubmissionPlan(2, 1)).toEqual({ refusal: null, withoutSource: false });
    expect(sceneSubmissionPlan(1, 0)).toEqual({ refusal: null, withoutSource: false });
  });
  it("with no frame yet, the Visuals' reference chips go out alone (as they did before the toggle), with no source frame", () => {
    expect(sceneSubmissionPlan(0, 2)).toEqual({ refusal: null, withoutSource: true });
  });
  it("with neither, nothing is sent and the person is told what to do", () => {
    expect(sceneSubmissionPlan(0, 0).refusal).toBe("Nothing to animate yet — generate the member frames first (or wire references in).");
  });
});

describe("one Magic Sequence Prompt write per sequence at a time (any window)", () => {
  it("a second claim for the same sequence is refused until the first is released", () => {
    const release = claimSequenceMagicWrite("p1", "sq1");
    expect(release).toBeTypeOf("function");
    expect(claimSequenceMagicWrite("p1", "sq1")).toBeNull();
    // Another sequence, or the same id in another production, is its own.
    const other = claimSequenceMagicWrite("p1", "sq2");
    const elsewhere = claimSequenceMagicWrite("p2", "sq1");
    expect(other).toBeTypeOf("function");
    expect(elsewhere).toBeTypeOf("function");
    release!();
    // Releasing twice doesn't free a later write's claim.
    const again = claimSequenceMagicWrite("p1", "sq1");
    expect(again).toBeTypeOf("function");
    release!();
    expect(claimSequenceMagicWrite("p1", "sq1")).toBeNull();
    again!(); other!(); elsewhere!();
    expect(claimSequenceMagicWrite("p1", "sq1")).toBeTypeOf("function");
  });

  it("the write handler claims the sequence before asking the model and always releases it", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const start = src.indexOf('handle("production:writeSequenceMagicPrompt"');
    const block = src.slice(start, src.indexOf("\n  });\n", start));
    const claim = block.indexOf("claimSequenceMagicWrite(id, sequenceId)");
    expect(claim).toBeGreaterThan(-1);
    expect(block.indexOf("if (!release) throw")).toBeGreaterThan(claim);
    expect(claim).toBeLessThan(block.indexOf("writeSequenceMagicPrompt(ctx"));
    expect(block).toMatch(/\} finally \{\n\s+release\(\);\n\s+\}$/);
  });
});

describe("unreadableFramesRefusal (a member frame whose file can't be read)", () => {
  it("names the shot and its file, and says nothing was sent", () => {
    expect(unreadableFramesRefusal([{ shot: "0200", rel: "boards/0200/shot-0200-a.jpg" }]))
      .toBe("Shot 0200's frame can't be read (boards/0200/shot-0200-a.jpg is missing or damaged). Generate or import it again, then try once more. Nothing was submitted.");
  });
  it("names every such shot", () => {
    expect(unreadableFramesRefusal([{ shot: "0100", rel: "a.jpg" }, { shot: "0200", rel: "b.jpg" }, { shot: "0300", rel: "c.jpg" }]))
      .toBe("The frames of Shot 0100, Shot 0200 and Shot 0300 can't be read (a.jpg, b.jpg, c.jpg are missing or damaged). Generate or import them again, then try once more. Nothing was submitted.");
  });
  it("is null when every frame reads", () => {
    expect(unreadableFramesRefusal([])).toBeNull();
  });
});

describe("the Scene References handler uses that plan", () => {
  it("refuses unreadable member frames before counting chips or sending", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const start = src.indexOf('handle("production:generateSequenceVideo"');
    const block = src.slice(start, src.indexOf("async function runSequenceClip", start));
    expect(block).toContain("else unreadable.push({ shot: shot!.number, rel: frameRel });");
    const refusal = block.indexOf("unreadableFramesRefusal(unreadable)");
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(block.indexOf("sceneSubmissionPlan(inputs.length"));
    // The Scene References submission is the handler's last (the Magic one comes first).
    expect(refusal).toBeLessThan(block.lastIndexOf("await runSequenceClip("));
  });

  it("counts the Visuals' chips before refusing", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const start = src.indexOf('handle("production:generateSequenceVideo"');
    const block = src.slice(start, src.indexOf("async function runSequenceClip", start));
    expect(block).toContain("sceneSubmissionPlan(inputs.length, chipRefs.length)");
    expect(block).not.toMatch(/if \(!inputs\.length\) throw/);
  });
});
