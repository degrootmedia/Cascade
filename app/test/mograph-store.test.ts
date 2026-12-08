/**
 * Mograph projects on disk: versions that protect the artist's edits, assets
 * that can only be plain files inside the project, the media host that serves
 * them, and specs from a newer app that must survive being opened by this one.
 */
import * as fs from "node:fs";
import nodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mograph-store-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import * as store from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import { moveKeyframe } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec } from "../src/shared/mograph/spec.js";
import { currentRevision, sameDraft, storyboardStatusLabel, type StoryboardDraft } from "../src/shared/mograph/storyboard.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { ipcContract } from "../src/shared/ipc.js";

/** The production the videos belong to; its folder is `<data>/Test film`. */
const PROD = useTestProduction(dataDir);
const film = (...parts: string[]): string => path.join(dataDir, "Test film", ...parts);
const doc = (id: string): string => path.join(dataDir, "mograph-videos", `${id}.json`);

beforeEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  useTestProduction(dataDir);
});

describe("mograph project store", () => {
  it("creates a video that plays at once: its document in app data, its files in the production's folder under its name", () => {
    const p = store.createProject(PROD, "Launch film");
    expect(store.isMographId(p.id)).toBe(true);
    expect(p.spec.meta.title).toBe("Launch film");
    expect(p.productionId).toBe(PROD);
    expect(fs.existsSync(doc(p.id))).toBe(true);
    expect(store.projectDir(p.id)).toBe(film("mograph", "Launch film"));
    expect(fs.existsSync(film("mograph", "Launch film", "assets"))).toBe(true);
    expect(store.outDir(p.id)).toBe(film("out", "mograph"));
    expect(store.listProjects(PROD).map((m) => m.title)).toEqual(["Launch film"]);
    // Nothing else is written in app data (where chats live), and the old projects' folder is not made.
    expect(fs.readdirSync(dataDir).sort()).toEqual(["Test film", "mograph-videos"]);
  });

  it("an agent write is a version, and the artist's unsaved-as-version edits are kept first", () => {
    const p = store.createProject(PROD, "V");
    const artist = moveKeyframe(p.spec, 0, 1, 1200);
    store.commitSpec(store.loadProject(p.id), artist, "artist", "");
    expect(store.loadProject(p.id).versions).toHaveLength(0);
    const fromAgent = { ...starterSpec("From the agent"), approach: { id: "explainer" as const, reason: "A fresh title card." } };
    const after = store.commitSpec(store.loadProject(p.id), fromAgent, "agent", "Agent version");
    expect(after.versions.map((v) => [v.source, v.label])).toEqual([["artist", "Starting point"], ["agent", "Agent version"]]);
    expect(after.versions[0].spec.tracks[0].keyframes[1].t).toBe(1200);
    expect(after.spec.meta.title).toBe("From the agent");
    expect(after.rev).toBe(2);
    // The project takes the video's name, so the list and the header agree after a restart.
    expect(store.listProjects(PROD).map((m) => m.title)).toEqual(["From the agent"]);
    // A second agent write with no artist edit in between adds one version, not two.
    const again = store.commitSpec(store.loadProject(p.id), { ...fromAgent, meta: { ...fromAgent.meta, title: "Again" } }, "agent", "Agent fix");
    expect(again.versions.map((v) => v.label)).toEqual(["Starting point", "Agent version", "Agent fix"]);
  });

  it("stores assets as plain file names only, never a path out of the project", () => {
    const p = store.createProject(PROD, "A");
    expect(store.safeAssetName("..\\..\\secret.png")).toBe("secret.png");
    expect(store.safeAssetName("../../etc/passwd")).toBe("passwd");
    expect(store.safeAssetName("we<ird>:na|me?.png")).toBe("we_ird__na_me_.png");
    const rel = store.writeAsset(p.id, "../../shot.png", Buffer.from("png"));
    expect(rel).toBe("assets/shot.png");
    expect(store.writeAsset(p.id, "shot.png", Buffer.from("png2"))).toBe("assets/shot (2).png");
    expect(store.listAssets(p.id).map((a) => a.rel)).toEqual(["assets/shot (2).png", "assets/shot.png"]);
    expect(store.assetAbs(p.id, "assets/shot.png")).toBe(film("mograph", "A", "assets", "shot.png"));
    expect(store.assetAbs(p.id, "assets/../../../settings.json")).toBeNull();
    expect(store.assetAbs(p.id, "out/x.mp4")).toBeNull();
    expect(() => store.importAssetFile(p.id, "C:/Windows/system.ini")).toThrow(/Only image files/);
    expect(store.deleteAsset(p.id, "assets/shot.png")).toBe(true);
    expect(store.listAssets(p.id).map((a) => a.rel)).toEqual(["assets/shot (2).png"]);
  });

  it("keeps a Lottie file under a name the spec accepts, lists it as an animation, and never as an image", async () => {
    const p = store.createProject(PROD, "L");
    const info = { width: 200, height: 100, durationMs: 1500 };
    const rel = await store.addImported(p.id, "My Confetti.json", ".lottie.json", { bytes: Buffer.from("{}") }, info);
    expect(rel).toBe("assets/My Confetti.lottie.json");
    // A second one of the same name, and one already named *.lottie.json, both keep the compound ending.
    expect(await store.addImported(p.id, "My Confetti.lottie.json", ".lottie.json", { bytes: Buffer.from("{}") }, info)).toBe("assets/My Confetti (2).lottie.json");
    const listed = store.listAssets(p.id);
    expect(listed.map((a) => [a.rel, a.kind, a.width, a.height, a.durationMs])).toEqual([
      ["assets/My Confetti (2).lottie.json", "lottie", 200, 100, 1500],
      ["assets/My Confetti.lottie.json", "lottie", 200, 100, 1500],
    ]);
    const spec = starterSpec("L");
    spec.elements.push({ id: "anim", type: "lottie", src: rel });
    expect(validateSpec(spec).ok).toBe(true);
    expect(store.deleteAsset(p.id, rel)).toBe(true);
    expect(store.listAssets(p.id).map((a) => a.rel)).toEqual(["assets/My Confetti (2).lottie.json"]);
  });

  it("serves media only for its own host names", () => {
    const p = store.createProject(PROD, "M");
    expect(store.assetBaseFor(p.id)).toBe(`cascade-media://mograph-${p.id}/`);
    expect(store.mediaFolderForHost(`mograph-${p.id}`)).toBe(film("mograph", "M"));
    expect(store.mediaFolderForHost(p.id)).toBeNull(); // a production id is not ours
    expect(store.mediaFolderForHost("mograph-..")).toBeNull();
    expect(store.mediaFolderForHost("mograph-abc-missing")).toBeNull();
    expect(() => store.projectDir("../sessions")).toThrow(/Invalid Mograph video id/);
  });

  it("opens a project whose spec came from a newer app without destroying that spec", () => {
    const p = store.createProject(PROD, "Future");
    const file = doc(p.id);
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const future = { version: 99, somethingNew: true };
    raw.spec = future;
    // A later mtime, so the store re-reads the file instead of serving its cache.
    fs.writeFileSync(file, JSON.stringify(raw));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const opened = store.loadProject(p.id);
    expect(opened.spec.version).toBe(1);
    expect(opened.unreadableSpec).toEqual(future);
    store.saveProject(opened);
    expect((JSON.parse(fs.readFileSync(file, "utf8")) as { unreadableSpec: unknown }).unreadableSpec).toEqual(future);
  });

  it("archives a deleted video's document and leaves its files in the production's folder", () => {
    const p = store.createProject(PROD, "Gone");
    store.writeAsset(p.id, "a.png", Buffer.from("x"));
    expect(store.removeProject(p.id)).toBe(true);
    expect(store.listProjects(PROD)).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, "mograph-videos", "archive", `${p.id}.json`))).toBe(true);
    expect(fs.existsSync(film("mograph", "Gone", "assets", "a.png"))).toBe(true);
    expect(() => store.loadProject(p.id)).toThrow(/no longer exists/);
    expect(store.mediaFolderForHost(`mograph-${p.id}`)).toBeNull();
    // A new video of the same name does not mix its files with the old ones.
    expect(store.projectDir(store.createProject(PROD, "Gone").id)).toBe(film("mograph", "Gone (2)"));
  });

  it("archives a deleted video's document even when Windows briefly refuses to move it", () => {
    const p = store.createProject(PROD, "Locked");
    store.writeAsset(p.id, "a.png", Buffer.from("x"));
    const real = nodeFs.renameSync;
    const refused = new Map<string, number>();
    // Antivirus or the indexer holds what was just written: each move is refused twice, then goes through.
    nodeFs.renameSync = (from, to) => {
      const n = refused.get(String(from)) ?? 0;
      refused.set(String(from), n + 1);
      if (n < 2) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      real(from, to);
    };
    syncBuiltinESMExports();
    try {
      expect(store.removeProject(p.id)).toBe(true);
    } finally {
      nodeFs.renameSync = real;
      syncBuiltinESMExports();
    }
    expect(store.listProjects(PROD)).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, "mograph-videos", "archive", `${p.id}.json`))).toBe(true);
    expect(fs.existsSync(film("mograph", "Locked", "assets", "a.png"))).toBe(true);
  });

  it("names the version it keeps before going back to an older one", () => {
    const p = store.createProject(PROD, "Back");
    const first = starterSpec("Back");
    store.commitSpec(p, { ...first, meta: { ...first.meta, durationMs: 5000 } }, "agent", "Agent version");
    const edited = store.loadProject(p.id);
    store.commitSpec(edited, { ...edited.spec, meta: { ...edited.spec.meta, durationMs: 7000 } }, "artist", "");
    const now = store.loadProject(p.id);
    const target = now.versions.find((v) => v.source === "agent")!;
    const after = store.commitSpec(now, target.spec, "revert", `Back to "${target.label}"`);
    expect(after.spec.meta.durationMs).toBe(5000);
    expect(after.versions.slice(-2).map((v) => [v.source, v.label, v.spec.meta.durationMs])).toEqual([
      ["artist", "Before going back", 7000],
      ["revert", 'Back to "Agent version"', 5000],
    ]);
  });
});

describe("Mograph Suite's videos live in their production's folder", () => {
  const OTHER = "mt0002-otherfilm";
  const both = (): void =>
    store.setProductions((id) => (id === PROD ? { name: "Test film", folder: film() } : id === OTHER ? { name: "Other", folder: path.join(dataDir, "Other") } : null));

  it("lists each production's own videos, and names each folder after its video, once per production", () => {
    both();
    const a = store.createProject(PROD, "Intro");
    const b = store.createProject(PROD, "Intro");
    const c = store.createProject(OTHER, "Intro");
    expect(store.listProjects(PROD).map((m) => m.id).sort()).toEqual([a.id, b.id].sort());
    expect(store.listProjects(OTHER).map((m) => m.id)).toEqual([c.id]);
    expect(store.projectDir(a.id)).toBe(film("mograph", "Intro"));
    expect(store.projectDir(b.id)).toBe(film("mograph", "Intro (2)"));
    // Their exports and frames share the production's out/mograph: each is named after its own folder, never the title.
    expect([store.fileStem(a), store.fileStem(b)]).toEqual(["Intro", "Intro (2)"]);
    expect(store.projectDir(c.id)).toBe(path.join(dataDir, "Other", "mograph", "Intro"));
    expect(store.productionFor(c.id)).toEqual({ id: OTHER, name: "Other", folder: path.join(dataDir, "Other") });
  });

  it("makes a folder name Windows accepts from any title, keeping accents", () => {
    expect(store.folderName("Café: the <best> one?")).toBe("Café_ the _best_ one_");
    expect(store.folderName("Before/After\\Now")).toBe("Before_After_Now");
    expect(store.folderName("..")).toBe("Video");
    expect(store.folderName(" trailing. ")).toBe("trailing");
    expect(store.folderName("con")).toBe("con video");
    expect(store.folderName("NUL.txt")).toBe("NUL.txt video");
    expect(store.folderName("x".repeat(200))).toHaveLength(80);
  });

  it("a stored folder that is a path is never followed", () => {
    const p = store.createProject(PROD, "Safe");
    const raw = JSON.parse(fs.readFileSync(doc(p.id), "utf8")) as Record<string, unknown>;
    raw.folder = "../../outside";
    fs.writeFileSync(doc(p.id), JSON.stringify(raw));
    fs.utimesSync(doc(p.id), new Date(), new Date(Date.now() + 5000));
    expect(store.projectDir(p.id)).toBe(film("mograph", "Safe"));
  });

  it("a renamed video's folder takes the new name when synced, with its files", () => {
    const p = store.createProject(PROD, "Draft");
    store.writeAsset(p.id, "logo.png", Buffer.from("x"));
    store.renameProject(p.id, "Launch teaser");
    expect(store.projectDir(p.id)).toBe(film("mograph", "Draft")); // a rename alone moves nothing
    store.syncFolder(p.id);
    expect(store.projectDir(p.id)).toBe(film("mograph", "Launch teaser"));
    expect(store.assetAbs(p.id, "assets/logo.png")).toBe(film("mograph", "Launch teaser", "assets", "logo.png"));
    expect(fs.existsSync(film("mograph", "Draft"))).toBe(false);
    // Only the case changes: the same folder, renamed.
    store.renameProject(p.id, "launch teaser");
    store.syncFolder(p.id);
    expect(store.projectDir(p.id)).toBe(film("mograph", "launch teaser"));
    expect(fs.readdirSync(film("mograph"))).toEqual(["launch teaser"]);
    // A name with a number already is the title's: nothing moves.
    const twin = store.createProject(PROD, "launch teaser");
    expect(store.syncFolder(twin.id).folder).toBe("launch teaser (2)");
  });

  it("keeps the old folder when Windows refuses the rename, and tries again next time", () => {
    const p = store.createProject(PROD, "Busy");
    store.writeAsset(p.id, "clip.png", Buffer.from("x"));
    store.renameProject(p.id, "Renamed");
    const real = nodeFs.renameSync;
    nodeFs.renameSync = () => {
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    };
    syncBuiltinESMExports();
    try {
      expect(store.syncFolder(p.id).folder).toBe("Busy");
    } finally {
      nodeFs.renameSync = real;
      syncBuiltinESMExports();
    }
    expect(store.assetAbs(p.id, "assets/clip.png")).toBe(film("mograph", "Busy", "assets", "clip.png"));
    expect(store.syncFolder(p.id).folder).toBe("Renamed");
    expect(store.assetAbs(p.id, "assets/clip.png")).toBe(film("mograph", "Renamed", "assets", "clip.png"));
  });

  it("a production that is gone makes no video and serves none", () => {
    const p = store.createProject(PROD, "Orphan");
    store.setProductions(() => null);
    expect(() => store.createProject(PROD, "New")).toThrow(/production is gone/);
    expect(store.mediaFolderForHost(`mograph-${p.id}`)).toBeNull();
    expect(store.productionFor(p.id)).toBeNull();
    expect(() => store.assetsDir(p.id)).toThrow(/production is gone/);
  });

  it("a production archived or deleted takes its videos' documents along, and leaves its folder alone", () => {
    both();
    const a = store.createProject(PROD, "One");
    const b = store.createProject(PROD, "Two");
    const keep = store.createProject(OTHER, "Kept");
    store.writeAsset(a.id, "a.png", Buffer.from("x"));
    expect(store.removeProductionVideos(PROD, "archive").sort()).toEqual([a.id, b.id].sort());
    expect(store.listProjects(PROD)).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, "mograph-videos", "archive", `${a.id}.json`))).toBe(true);
    expect(fs.existsSync(film("mograph", "One", "assets", "a.png"))).toBe(true);
    expect(store.listProjects(OTHER).map((m) => m.id)).toEqual([keep.id]);
    expect(store.removeProductionVideos(OTHER, "delete")).toEqual([keep.id]);
    expect(fs.existsSync(doc(keep.id))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "mograph-videos", "archive", `${keep.id}.json`))).toBe(false);
  });
});

describe("mograph IPC", () => {
  it("declares its own channels and none of Chat's or Production's", () => {
    const mine = Object.keys(ipcContract).filter((c) => c.startsWith("mograph:"));
    expect(mine.length).toBeGreaterThanOrEqual(20);
    for (const c of mine) expect((ipcContract as Record<string, { method: string }>)[c].method).toMatch(/Mograph/);
  });

  it("rejects ids that could be paths, oversized payloads and non-image data", () => {
    const id = "mabc123-x9z";
    expect(() => validateIpcArgs("mograph:open", [id])).not.toThrow();
    for (const bad of ["../x", "a/b", "", "UPPER-case", 5, null]) expect(() => validateIpcArgs("mograph:open", [bad])).toThrow(/IPC validation/);
    expect(() => validateIpcArgs("mograph:saveSpec", [id, 0, starterSpec()])).not.toThrow();
    expect(() => validateIpcArgs("mograph:saveSpec", [id, -1, starterSpec()])).toThrow();
    expect(() => validateIpcArgs("mograph:saveSpec", [id, 0, "not a spec"])).toThrow();
    expect(() => validateIpcArgs("mograph:deleteAsset", [id, "assets/../../x.png"])).toThrow();
    expect(() => validateIpcArgs("mograph:deleteAsset", [id, "assets/shot (2).png"])).not.toThrow();
    expect(() => validateIpcArgs("mograph:addAssetData", [id, "a.png", "data:text/html;base64,AAAA"])).toThrow();
    expect(() => validateIpcArgs("mograph:addAssetData", [id, "a.png", "data:image/png;base64,AAAA"])).not.toThrow();
    expect(() => validateIpcArgs("mograph:revealExport", [id, "..\\..\\evil.exe"])).toThrow();
    expect(() => validateIpcArgs("mograph:revealExport", [id, "My video frame 1.20s.png"])).not.toThrow();
    // "Use in storyboard": one of the video's MP4 exports, by name, and a shot id.
    expect(() => validateIpcArgs("mograph:useInStoryboard", [id, "Intro 20261207-101500.mp4", "shot-1"])).not.toThrow();
    for (const file of ["../out.mp4", "..\\out.mp4", "Intro frame 1.20s.png", ""]) expect(() => validateIpcArgs("mograph:useInStoryboard", [id, file, "shot-1"])).toThrow(/IPC validation/);
    expect(() => validateIpcArgs("mograph:useInStoryboard", [id, "Intro.mp4", ""])).toThrow(/IPC validation/);
    expect(() => validateIpcArgs("mograph:useInStoryboard", [id, "Intro.mp4"])).toThrow(/IPC validation/);
    expect(() => validateIpcArgs("mograph:exportFrame", [id, 1200])).not.toThrow();
    for (const bad of [-1, Number.NaN, "0", 1e12]) expect(() => validateIpcArgs("mograph:exportFrame", [id, bad])).toThrow();
    expect(() => validateIpcArgs("mograph:voiceover", [id, "../voices"])).toThrow();
    expect(() => validateIpcArgs("mograph:send", [id, ""])).toThrow();
    expect(() => validateIpcArgs("mograph:setTtsKey", [null])).not.toThrow();
  });

  it("declares the storyboard actions", () => {
    expect(ipcContract["mograph:approveStoryboard"]).toEqual({ method: "approveMographStoryboard", kind: "invoke" });
    expect(ipcContract["mograph:reorderStoryboard"]).toEqual({ method: "reorderMographStoryboard", kind: "invoke" });
    expect(ipcContract["mograph:discardStoryboardChange"]).toEqual({ method: "discardMographStoryboardChange", kind: "invoke" });
  });

  it("checks the storyboard actions' arguments: an id, a revision from 1, an order of shot ids, and nothing more", () => {
    const id = "mabc123-x9z";
    const ok = (channel: string, args: unknown[]): void => expect(() => validateIpcArgs(channel, args)).not.toThrow();
    const bad = (channel: string, args: unknown[]): void => expect(() => validateIpcArgs(channel, args), JSON.stringify(args)).toThrow(/IPC validation/);
    ok("mograph:approveStoryboard", [id, 1]);
    ok("mograph:approveStoryboard", [id, 12]);
    for (const rev of [0, -1, 1.5, "1", null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) bad("mograph:approveStoryboard", [id, rev]);
    bad("mograph:approveStoryboard", ["../x", 1]);
    bad("mograph:approveStoryboard", [id]);
    bad("mograph:approveStoryboard", [id, 1, "more"]);

    ok("mograph:reorderStoryboard", [id, 2, ["hook", "map", "route-2"]]);
    ok("mograph:reorderStoryboard", [id, 1, Array.from({ length: 24 }, (_, i) => `s${i}`)]);
    for (const order of [[], ["a", "a"], ["Hook"], ["a/b"], ["x".repeat(25)], [1], "hook", null, Array.from({ length: 25 }, (_, i) => `s${i}`)]) bad("mograph:reorderStoryboard", [id, 2, order]);
    bad("mograph:reorderStoryboard", [id, 0, ["a"]]);
    bad("mograph:reorderStoryboard", ["UPPER-case", 1, ["a"]]);
    bad("mograph:reorderStoryboard", [id, 1]);
    bad("mograph:reorderStoryboard", [id, 1, ["a"], "more"]);

    ok("mograph:discardStoryboardChange", [id]);
    bad("mograph:discardStoryboardChange", ["a/b"]);
    bad("mograph:discardStoryboardChange", []);
    bad("mograph:discardStoryboardChange", [id, 1]);
  });
});

describe("mograph storyboard lifecycle (store)", () => {
  const board = (): StoryboardDraft => ({
    shots: [
      { id: "hook", startMs: 0, endMs: 1200, read: "The tunnels are dark" },
      { id: "route", startMs: 1200, endMs: 5000, read: "Your route, drawn line by line" },
      { id: "logo", startMs: 5000, endMs: 7000, read: "Metro 2033" },
    ],
    hookMs: 600,
    holdMs: 1000,
  });
  /** Read the project file again, as after a restart (a later mtime, so the store's cache is not used). */
  const reload = (id: string): store.MographProject => {
    const file = doc(id);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    return store.loadProject(id);
  };
  const untouched = (p: store.MographProject) => [p.rev, p.versions.length, JSON.stringify(p.spec)];

  it("proposes, approves, reorders and discards a change without touching the spec, its rev or its versions", () => {
    const p = store.createProject(PROD, "Board");
    const before = untouched(p);

    const proposed = store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    expect(proposed.status).toBe("proposed");
    expect(proposed.revisions.map((r) => [r.rev, r.by])).toEqual([[1, "agent"]]);
    expect(proposed.approved).toBeUndefined();
    const again = store.proposeStoryboard(store.loadProject(p.id), { ...board(), hookMs: 500 }, "agent");
    expect([again.status, currentRevision(again).rev, currentRevision(again).hookMs]).toEqual(["proposed", 2, 500]);

    expect(() => store.approveStoryboard(store.loadProject(p.id), 1)).toThrow("The storyboard changed. Look at the new one first.");
    const approved = store.approveStoryboard(store.loadProject(p.id), 2);
    expect(approved.status).toBe("approved");
    expect(approved.approved && sameDraft(approved.approved, currentRevision(approved))).toBe(true);
    expect(approved.approved?.rev).toBe(2);
    // Once the video is built to it, there is nothing to approve (until then Approve builds it again).
    store.markBuilt(store.loadProject(p.id), { ...board(), hookMs: 500 });
    expect(() => store.approveStoryboard(store.loadProject(p.id), 2)).toThrow("Nothing to approve.");

    expect(() => store.reorderStoryboard(store.loadProject(p.id), 1, ["route", "hook", "logo"])).toThrow("The storyboard changed. Look at the new one first.");
    expect(() => store.reorderStoryboard(store.loadProject(p.id), 2, ["route", "hook"])).toThrow("The new order must name every shot once.");
    // The same order is not a new revision.
    expect(currentRevision(store.reorderStoryboard(store.loadProject(p.id), 2, ["hook", "route", "logo"])).rev).toBe(2);
    const moved = store.reorderStoryboard(store.loadProject(p.id), 2, ["route", "hook", "logo"]);
    expect(moved.status).toBe("changed");
    expect(currentRevision(moved).by).toBe("artist");
    expect(currentRevision(moved).shots.map((s) => [s.id, s.startMs, s.endMs])).toEqual([["route", 0, 3800], ["hook", 3800, 5000], ["logo", 5000, 7000]]);
    expect(moved.approved?.rev).toBe(2);

    const back = store.discardStoryboardChange(store.loadProject(p.id));
    expect(back.status).toBe("approved");
    // The approved board is the current one again, under a new number that both say.
    expect(back.revisions.map((r) => r.rev)).toEqual([1, 2, 3, 4]);
    expect(back.approved?.rev).toBe(4);
    expect(sameDraft(currentRevision(back), { ...board(), hookMs: 500 })).toBe(true);
    expect(() => store.discardStoryboardChange(store.loadProject(p.id))).toThrow("There is no change to discard.");

    // An agent proposal on an approved board is a change that waits for approval.
    const changed = store.proposeStoryboard(store.loadProject(p.id), { ...board(), holdMs: 900 }, "agent");
    expect([changed.status, currentRevision(changed).rev, changed.approved?.rev]).toEqual(["changed", 5, 4]);

    expect(untouched(store.loadProject(p.id))).toEqual(before);
  });

  it("an approved board the video was not built to can be approved again, to build it; once built there is nothing to approve (review 2026-12-05)", () => {
    const p = store.createProject(PROD, "Retry");
    store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    const first = store.approveStoryboard(store.loadProject(p.id), 1);
    expect([first.status, first.approved?.rev, first.built]).toEqual(["approved", 1, undefined]);
    // The build stopped before it wrote anything: Approve builds it again, and the board is as it was.
    const again = store.approveStoryboard(store.loadProject(p.id), 1);
    expect(again).toEqual(first);
    // A write that passed the checks of another board than the approved one is no build of it.
    expect(store.markBuilt(store.loadProject(p.id), { ...board(), holdMs: 900 }).built).toBeUndefined();
    // One that differs only in its note is (review 2, 2026-12-05).
    const built = store.markBuilt(store.loadProject(p.id), { ...board(), note: "Written before the note." });
    expect(built.built?.rev).toBe(1);
    expect(sameDraft(built.built!, board())).toBe(true);
    expect(() => store.approveStoryboard(store.loadProject(p.id), 1)).toThrow("Nothing to approve.");
    expect(reload(p.id).storyboard?.built?.rev).toBe(1);
    // A change keeps what the video was built to until the change is built.
    const changed = store.proposeStoryboard(store.loadProject(p.id), { ...board(), holdMs: 900 }, "agent");
    expect([changed.status, changed.built?.rev]).toEqual(["changed", 1]);
    expect(store.approveStoryboard(store.loadProject(p.id), 2).built?.rev).toBe(1);
    // Its write is being saved: built to no board until one passes (review 2, 2026-12-05).
    expect(store.clearBuilt(store.loadProject(p.id)).built).toBeUndefined();
    expect(reload(p.id).storyboard?.built).toBeUndefined();
    expect(store.markBuilt(store.loadProject(p.id), { ...board(), holdMs: 900 }).built?.rev).toBe(2);
  });

  it("a revision that asks the same of the video as the approved one is approved as it is (review 2026-12-05)", () => {
    const p = store.createProject(PROD, "Same");
    store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    store.approveStoryboard(store.loadProject(p.id), 1);
    store.markBuilt(store.loadProject(p.id), board());
    // Moved away and back: the approved board again, nothing to approve.
    store.reorderStoryboard(store.loadProject(p.id), 1, ["route", "hook", "logo"]);
    const back = store.reorderStoryboard(store.loadProject(p.id), 2, ["hook", "route", "logo"]);
    expect([back.status, currentRevision(back).rev, back.approved?.rev, back.built?.rev]).toEqual(["approved", 3, 3, 1]);
    // The agent proposes the approved board after a change of its own.
    store.proposeStoryboard(store.loadProject(p.id), { ...board(), holdMs: 900 }, "agent");
    const agentBack = store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    expect([agentBack.status, agentBack.approved?.rev]).toEqual(["approved", 5]);
    // A new note only: nothing in the video changes, so nothing waits; the approved copy carries the note.
    const noted = store.proposeStoryboard(store.loadProject(p.id), { ...board(), note: "The voice is the user's own." }, "agent");
    expect([noted.status, noted.approved?.rev, noted.approved?.note]).toEqual(["approved", 6, "The voice is the user's own."]);
    expect(reload(p.id).storyboard?.status).toBe("approved");
    expect(() => store.approveStoryboard(store.loadProject(p.id), 6)).toThrow("Nothing to approve.");
  });

  it("going back to a version from before the build leaves the video built to no board; going back to the build or after keeps it (review 2, 2026-12-05)", () => {
    const p = store.createProject(PROD, "Going back");
    store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    store.approveStoryboard(store.loadProject(p.id), 1);
    const built = { ...store.loadProject(p.id).spec, meta: { ...store.loadProject(p.id).spec.meta, durationMs: 7000 } };
    store.commitSpec(store.loadProject(p.id), built, "agent", "Agent version");
    store.markBuilt(store.loadProject(p.id), board());
    // The artist's own edit after the build, kept as a version.
    store.commitSpec(store.loadProject(p.id), moveKeyframe(built, 0, 1, 900), "artist", "");
    store.pushVersion(store.loadProject(p.id), store.loadProject(p.id).spec, "artist", "Mine");
    store.saveProject(store.loadProject(p.id));
    const version = (label: string): string => store.loadProject(p.id).versions.find((v) => v.label === label)!.id;
    expect(store.loadProject(p.id).versions.map((v) => v.label)).toEqual(["Starting point", "Agent version", "Mine"]);

    // To the build itself, or to the artist's version after it: still built to revision 1.
    expect(store.revertSpec(store.loadProject(p.id), version("Agent version")).storyboard?.built?.rev).toBe(1);
    expect(store.revertSpec(store.loadProject(p.id), version("Mine")).storyboard?.built?.rev).toBe(1);
    expect(reload(p.id).storyboard?.built?.rev).toBe(1);
    // To the starting point, from before the build: the video is built to no board, and Approve builds it again.
    const back = store.revertSpec(store.loadProject(p.id), version("Starting point"));
    expect(back.spec.meta.durationMs).not.toBe(7000);
    expect(back.storyboard?.built).toBeUndefined();
    expect(storyboardStatusLabel(back.storyboard!)).toBe("Approved (revision 1) · not built yet");
    expect(store.approveStoryboard(store.loadProject(p.id), 1).status).toBe("approved");
    expect(reload(p.id).storyboard?.built).toBeUndefined();
    expect(() => store.revertSpec(store.loadProject(p.id), "gone")).toThrow("That version no longer exists.");
  });

  it("refuses what is not a valid board, and an order that would leave one, saving nothing", () => {
    const p = store.createProject(PROD, "Refused");
    expect(() => store.approveStoryboard(store.loadProject(p.id), 1)).toThrow("There is no storyboard yet.");
    expect(() => store.reorderStoryboard(store.loadProject(p.id), 1, ["a"])).toThrow("There is no storyboard yet.");
    expect(() => store.discardStoryboardChange(store.loadProject(p.id))).toThrow("There is no storyboard yet.");
    expect(() => store.proposeStoryboard(store.loadProject(p.id), { ...board(), hookMs: 5000 }, "agent")).toThrow(/hookMs/);
    expect(store.loadProject(p.id).storyboard).toBeUndefined();

    // The last shot would be 500 ms: too short for any final hold.
    const short: StoryboardDraft = { shots: [{ id: "a", startMs: 0, endMs: 2000, read: "A" }, { id: "b", startMs: 2000, endMs: 2500, read: "B" }, { id: "c", startMs: 2500, endMs: 4000, read: "C" }], hookMs: 600, holdMs: 1000 };
    store.proposeStoryboard(store.loadProject(p.id), short, "agent");
    expect(() => store.reorderStoryboard(store.loadProject(p.id), 1, ["a", "c", "b"])).toThrow(/holdMs/);
    expect(store.loadProject(p.id).storyboard?.revisions).toHaveLength(1);
  });

  it("keeps the board through a restart, a rename and an artist's edit, and keeps only the newest 20 revisions", () => {
    const p = store.createProject(PROD, "Kept");
    store.proposeStoryboard(store.loadProject(p.id), board(), "agent");
    store.approveStoryboard(store.loadProject(p.id), 1);
    store.renameProject(p.id, "Kept, renamed");
    store.commitSpec(store.loadProject(p.id), moveKeyframe(store.loadProject(p.id).spec, 0, 1, 900), "artist", "");
    const opened = reload(p.id);
    expect(opened.storyboard?.status).toBe("approved");
    expect(opened.storyboard && sameDraft(currentRevision(opened.storyboard), board())).toBe(true);

    for (let i = 0; i < 25; i++) store.proposeStoryboard(store.loadProject(p.id), { ...board(), hookMs: 100 + i }, "agent");
    // The file itself keeps 20, not only what is read from it.
    expect((JSON.parse(fs.readFileSync(doc(p.id), "utf8")) as { storyboard: { revisions: unknown[] } }).storyboard.revisions).toHaveLength(20);
    const many = reload(p.id).storyboard!;
    expect(many.revisions).toHaveLength(20);
    expect([many.revisions[0].rev, currentRevision(many).rev, many.status, many.approved?.rev]).toEqual([7, 26, "changed", 1]);
  });

  it("opens a project whose saved storyboard is broken, without it", () => {
    const p = store.createProject(PROD, "Broken");
    const file = doc(p.id);
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    raw.storyboard = { status: "approved", revisions: [{ rev: 1, at: "x", by: "agent", shots: "none" }] };
    fs.writeFileSync(file, JSON.stringify(raw));
    const opened = reload(p.id);
    expect(opened.storyboard).toBeUndefined();
    expect(opened.spec.meta.title).toBe("Broken");
  });
});
