/**
 * A video node's clip wired straight into another video prompt's reference
 * socket (no saved reference): the ids such a wire is stored under, the take
 * it sends, what happens when its node is deleted, and the 720p working copy
 * made for the upload when the node's "Downsample reference video to 720p" is
 * ticked.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  dropGenRefsOfRemovedNodes,
  genRefLabel,
  genRefTakePath,
  isTweenGenKeyframe,
  isVideoClipRef,
  isVideoGenRef,
  parseVideoClipRef,
  sameGenRef,
  unusableRefsMessage,
  wiredClips,
  type GraphGenItem,
  type GraphVideoNode,
  type ProductionShot,
} from "../src/shared/ipc.js";
import { clip720pFileName, oversizeWiredClips, probeWiredClips, wiredClips720p } from "../src/main/wired-clips.js";

const gen = (p: string): GraphGenItem => ({ path: p, prompt: "", model: "auto", at: "2026-12-10T10:00:00.000Z" });

const shot = (over: Partial<ProductionShot> = {}): ProductionShot =>
  ({ id: "s1", number: "0100", audio: "", visual: "", ...over }) as ProductionShot;

/** Two Video nodes, an Edit Video node, a Genjutsu node, an Edit Image node. */
const wiredShot = (): ProductionShot =>
  shot({
    graphImageGens: [gen("boards/still-new.jpg"), gen("boards/still-old.jpg")],
    graphImageGenIndex: 1,
    graphEditNodes: [{ id: "edit0", prompt: "", gens: [gen("boards/edit-a.jpg")] }],
    graphVideoNodes: [
      { id: "vid0", prompt: "", gens: [gen("videos/v0-new.mp4"), gen("videos/v0-old.mp4")], genIndex: 1 },
      { id: "vid1", prompt: "", gens: [gen("videos/v1.mp4")] },
      { id: "ev0", mode: "edit", prompt: "", gens: [gen("videos/e0.mp4")] },
      { id: "gm0", mode: "genjutsu-motion", prompt: "" },
    ],
  });

describe("the ids a direct wire is stored under", () => {
  it("a video node's clip is named by its canvas id, in either spelling of the first node", () => {
    expect(parseVideoClipRef("videogen")).toBe("vid0");
    expect(parseVideoClipRef("videogen:vid0")).toBe("vid0");
    expect(parseVideoClipRef("videogen:vid3")).toBe("vid3");
    expect(parseVideoClipRef("editvideo")).toBe("ev0");
    expect(parseVideoClipRef("editvideo:ev2")).toBe("ev2");
    expect(parseVideoClipRef("editvideo:gm0")).toBe("gm0");
  });

  it("nothing else is a clip: pictures, prompts, references, an empty id", () => {
    for (const id of ["imagegen", "editgen", "editgen:edit0", "videoprompt", "videoprompt:vid1", "editvideoprompt", "ref-m1abc-x9", "videogen:", "editvideo:", "tween", ""]) {
      expect(parseVideoClipRef(id), id).toBeNull();
      expect(isVideoClipRef(id), id).toBe(false);
    }
  });

  it("a direct wire is a picture node's frame or a video node's clip; only pictures are in-betweener keyframes", () => {
    for (const id of ["imagegen", "editgen", "editgen:edit2", "videogen", "videogen:vid1", "editvideo", "editvideo:gs0"]) {
      expect(isVideoGenRef(id), id).toBe(true);
    }
    expect(isVideoGenRef("ref-m1abc-x9")).toBe(false);
    expect(isTweenGenKeyframe("videogen")).toBe(false);
    expect(isTweenGenKeyframe("editvideo:ev1")).toBe(false);
    expect(isTweenGenKeyframe("editgen:edit2")).toBe(true);
  });

  it("two spellings of one node are the same wire; different nodes are not", () => {
    expect(sameGenRef("videogen", "videogen:vid0")).toBe(true);
    expect(sameGenRef("editvideo:ev0", "editvideo")).toBe(true);
    expect(sameGenRef("editgen", "editgen:edit0")).toBe(true);
    expect(sameGenRef("imagegen", "imagegen")).toBe(true);
    expect(sameGenRef("videogen", "videogen:vid1")).toBe(false);
    expect(sameGenRef("videogen", "editvideo")).toBe(false);
    expect(sameGenRef("editgen:edit0", "editgen:edit1")).toBe(false);
    expect(sameGenRef("editgen:edit0", "imagegen")).toBe(false);
    expect(sameGenRef("imagegen", "videogen")).toBe(false);
    expect(sameGenRef("ref-a", "ref-b")).toBe(false);
  });

  it("is called what its node is called on the canvas", () => {
    expect(genRefLabel("imagegen")).toBe("Image node frame");
    // Numbered like the edit node's canvas title, so two edit nodes wired
    // into one prompt never share a chip (bug #46).
    expect(genRefLabel("editgen:edit1")).toBe("Edit node #2 frame");
    expect(genRefLabel("editgen")).toBe("Edit node #1 frame");
    expect(genRefLabel("videogen")).toBe("Video node #1 clip");
    expect(genRefLabel("videogen:vid0")).toBe("Video node #1 clip");
    expect(genRefLabel("videogen:vid2")).toBe("Video node #3 clip");
    expect(genRefLabel("editvideo")).toBe("Edit video node #1 clip");
    expect(genRefLabel("editvideo:ev1")).toBe("Edit video node #2 clip");
    // The two Genjutsu kinds by their canvas titles, so their chips never
    // collide ("Genjutsu Motion Transfer #1", "Genjutsu Object Swap #2").
    expect(genRefLabel("editvideo:gm0")).toBe("Genjutsu Motion Transfer node #1 clip");
    expect(genRefLabel("editvideo:gs1")).toBe("Genjutsu Object Swap node #2 clip");
  });
});

describe("the take a direct wire sends", () => {
  it("is the take selected on the source node, whichever kind of node", () => {
    const s = wiredShot();
    expect(genRefTakePath(s, "imagegen")).toBe("boards/still-old.jpg");
    expect(genRefTakePath(s, "editgen:edit0")).toBe("boards/edit-a.jpg");
    expect(genRefTakePath(s, "editgen")).toBe("boards/edit-a.jpg");
    expect(genRefTakePath(s, "videogen")).toBe("videos/v0-old.mp4");
    expect(genRefTakePath(s, "videogen:vid0")).toBe("videos/v0-old.mp4");
    expect(genRefTakePath(s, "videogen:vid1")).toBe("videos/v1.mp4");
    expect(genRefTakePath(s, "editvideo")).toBe("videos/e0.mp4");
  });

  it("follows the selection: another take chosen on the source node is what the next submit sends", () => {
    const s = wiredShot();
    s.graphVideoNodes![0].genIndex = 0;
    expect(genRefTakePath(s, "videogen")).toBe("videos/v0-new.mp4");
  });

  it("is nothing when the node is gone, holds no take, or the id is a reference's", () => {
    const s = wiredShot();
    expect(genRefTakePath(s, "videogen:vid7")).toBeUndefined();
    expect(genRefTakePath(s, "editvideo:gm0")).toBeUndefined();
    expect(genRefTakePath(s, "editgen:edit5")).toBeUndefined();
    expect(genRefTakePath(s, "ref-m1abc-x9")).toBeUndefined();
    expect(genRefTakePath(shot(), "imagegen")).toBeUndefined();
  });

  it("wiredClips lists the clips that will travel, in wire order, once per node, without the pictures", () => {
    const s = wiredShot();
    expect(wiredClips(s, ["imagegen", "editvideo", "ref-m1abc-x9", "videogen:vid1", "videogen:vid7", "editvideo:gm0", "videogen:vid1", "editvideo:ev0"])).toEqual([
      { refId: "editvideo", name: "Edit video node #1 clip", relPath: "videos/e0.mp4" },
      { refId: "videogen:vid1", name: "Video node #2 clip", relPath: "videos/v1.mp4" },
    ]);
    expect(wiredClips(s, undefined)).toEqual([]);
    expect(wiredClips(s, [42, null])).toEqual([]);
  });

  it("a provider that sends no video reference refuses a wired clip by name", () => {
    const clips = wiredClips(wiredShot(), ["videogen:vid1", "imagegen"]).map((c) => ({ name: c.name, media: "video" as const }));
    expect(unusableRefsMessage("openart-cli", clips)).toContain('"Video node #2 clip" (video)');
    expect(unusableRefsMessage("higgsfield-cli", clips)).toBeNull();
    expect(unusableRefsMessage("openart-cli", wiredClips(wiredShot(), ["imagegen"]).map((c) => ({ name: c.name, media: "video" as const })))).toBeNull();
  });
});

describe("deleting a node takes its direct wires out of every other node", () => {
  const nodes = (): GraphVideoNode[] => [
    { id: "vid0", prompt: "", refIds: ["ref-a", "videogen:vid1", "editgen:edit0", "imagegen", "editvideo"] },
    { id: "vid2", prompt: "", refIds: ["videogen", "editgen:edit1"] },
    { id: "ev0", mode: "edit", prompt: "", refIds: ["videogen:vid1", "videogen:vid0"] },
    { id: "ev1", mode: "edit", prompt: "" },
  ];

  it("a deleted video node, in either spelling", () => {
    const out = dropGenRefsOfRemovedNodes(nodes(), { videoIds: new Set(["vid1", "vid0"]) });
    expect(out.map((n) => n.refIds)).toEqual([
      ["ref-a", "editgen:edit0", "imagegen", "editvideo"],
      ["editgen:edit1"],
      [],
      undefined,
    ]);
  });

  it("a deleted Edit Image node (its id is handed out again too)", () => {
    const out = dropGenRefsOfRemovedNodes(nodes(), { editIds: new Set(["edit0"]) });
    expect(out[0].refIds).toEqual(["ref-a", "videogen:vid1", "imagegen", "editvideo"]);
    expect(out[1].refIds).toEqual(["videogen", "editgen:edit1"]);
  });

  it("never the image node's frame, a saved reference, or a node that was not deleted", () => {
    const before = nodes();
    const out = dropGenRefsOfRemovedNodes(before, { editIds: new Set(["edit7"]), videoIds: new Set(["vid9", "imagegen", "ref-a"]) });
    expect(out).toEqual(before);
    // Nodes that lose nothing are handed back as they are (no needless save).
    out.forEach((n, i) => expect(n).toBe(before[i]));
  });

  it("a later node that takes the freed id is not sent unasked", () => {
    // vid1 was wired into vid0, then deleted; a new Video node gets the id vid1.
    const cleaned = dropGenRefsOfRemovedNodes([{ id: "vid0", prompt: "", refIds: ["videogen:vid1"] }], { videoIds: new Set(["vid1"]) });
    const s = shot({ graphVideoNodes: [...cleaned, { id: "vid1", prompt: "", gens: [gen("videos/new-node.mp4")] }] });
    expect(wiredClips(s, s.graphVideoNodes![0].refIds)).toEqual([]);
  });
});

describe("720p working copies of wired clips (only when the node's tick is on)", () => {
  let dir: string;
  let work: string;
  const heights: Record<string, number | null> = {};
  let transcodes: [string, string][];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-wired-clips-test-"));
    work = path.join(dir, "work");
    transcodes = [];
    for (const k of Object.keys(heights)) delete heights[k];
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const abs = (rel: string): string => path.join(dir, rel);
  const put = (rel: string, bytes: string, height: number | null): void => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel), bytes);
    heights[abs(rel)] = height;
  };
  const deps = (over: { transcode?: (src: string, dest: string) => Promise<void> } = {}) => ({
    dir: work,
    abs,
    probe: async (p: string) => {
      const h = heights[p];
      if (h === undefined) throw new Error("no such file");
      return h === null ? null : { width: Math.round((h * 16) / 9), height: h };
    },
    transcode: over.transcode ?? (async (src: string, dest: string) => {
      transcodes.push([src, dest]);
      fs.writeFileSync(dest, `720p of ${fs.readFileSync(src, "utf8")}`);
    }),
  });
  const clip = (rel: string, n = 1) => ({ refId: `videogen:vid${n}`, name: `Video node #${n + 1} clip`, relPath: rel });

  it("a clip over 720p gets a working file; one at 720p or under, or unreadable, uploads as it is", async () => {
    put("videos/big.mp4", "BIG", 1080);
    put("videos/exact.mp4", "EXACT", 720);
    put("videos/small.mp4", "SMALL", 480);
    put("videos/odd.mp4", "ODD", null);
    const out = await wiredClips720p(
      [clip("videos/big.mp4", 1), clip("videos/exact.mp4", 2), clip("videos/small.mp4", 3), clip("videos/odd.mp4", 4), clip("videos/missing.mp4", 5)],
      deps()
    );
    expect([...out.keys()]).toEqual(["videos/big.mp4"]);
    const file = out.get("videos/big.mp4")!;
    expect(path.dirname(file)).toBe(work);
    expect(path.extname(file)).toBe(".mp4");
    expect(fs.readFileSync(file, "utf8")).toBe("720p of BIG");
    // The take itself is untouched, and nothing is left behind but the one file.
    expect(fs.readFileSync(abs("videos/big.mp4"), "utf8")).toBe("BIG");
    expect(fs.readdirSync(work)).toEqual([path.basename(file)]);
  });

  it("the same take is transcoded once; a take whose file changed is transcoded again", async () => {
    put("videos/big.mp4", "BIG", 1080);
    const first = (await wiredClips720p([clip("videos/big.mp4")], deps())).get("videos/big.mp4")!;
    const again = (await wiredClips720p([clip("videos/big.mp4")], deps())).get("videos/big.mp4")!;
    expect(again).toBe(first);
    expect(transcodes).toHaveLength(1);
    // Regenerated over the same path: other bytes, a later time.
    fs.writeFileSync(abs("videos/big.mp4"), "BIGGER TAKE");
    fs.utimesSync(abs("videos/big.mp4"), new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
    const changed = (await wiredClips720p([clip("videos/big.mp4")], deps())).get("videos/big.mp4")!;
    expect(changed).not.toBe(first);
    expect(fs.readFileSync(changed, "utf8")).toBe("720p of BIGGER TAKE");
    expect(transcodes).toHaveLength(2);
  });

  it("the working file is written under another name first: a transcode that fails leaves nothing to upload", async () => {
    put("videos/big.mp4", "BIG", 1080);
    const failing = deps({
      transcode: async (_src, dest) => {
        fs.writeFileSync(dest, "half a file");
        throw new Error("encoder stopped");
      },
    });
    await expect(wiredClips720p([clip("videos/big.mp4")], failing)).rejects.toThrow("encoder stopped");
    expect(fs.readdirSync(work)).toEqual([]);
    // The next try starts clean and succeeds.
    const out = await wiredClips720p([clip("videos/big.mp4")], deps());
    expect(fs.readFileSync(out.get("videos/big.mp4")!, "utf8")).toBe("720p of BIG");
  });

  it("the working file's name follows the take's path, size and time", () => {
    const a = clip720pFileName("C:/p/videos/a.mp4", 100, 1000);
    expect(a).toMatch(/^clip-[0-9a-f]{24}-720p\.mp4$/);
    expect(clip720pFileName("C:/p/videos/a.mp4", 100, 1000)).toBe(a);
    expect(clip720pFileName("C:/p/videos/b.mp4", 100, 1000)).not.toBe(a);
    expect(clip720pFileName("C:/p/videos/a.mp4", 101, 1000)).not.toBe(a);
    expect(clip720pFileName("C:/p/videos/a.mp4", 100, 2000)).not.toBe(a);
  });

  it("after a failure with the tick off: only clips proven over 720p are named, and not while the job is pending or on OpenArt CLI", async () => {
    put("videos/big.mp4", "BIG", 1080);
    put("videos/small.mp4", "SMALL", 720);
    put("videos/odd.mp4", "ODD", null);
    const probed = await probeWiredClips([clip("videos/big.mp4", 1), clip("videos/small.mp4", 2), clip("videos/odd.mp4", 3), clip("videos/missing.mp4", 4)], abs, deps().probe);
    expect(probed.map((c) => c.height)).toEqual([1080, 720, null, null]);
    expect(oversizeWiredClips({ clips: probed, hasPending: false, providerId: "higgsfield-cli" }).map((c) => `${c.name} ${c.height}`)).toEqual(["Video node #2 clip 1080"]);
    expect(oversizeWiredClips({ clips: probed, hasPending: true, providerId: "higgsfield-cli" })).toEqual([]);
    expect(oversizeWiredClips({ clips: probed, hasPending: false, providerId: "openart-cli" })).toEqual([]);
    expect(oversizeWiredClips({ clips: [], hasPending: false, providerId: "openart" })).toEqual([]);
  });
});
