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
import { moveKeyframe } from "../src/shared/mograph/ops.js";
import { starterSpec, validateSpec } from "../src/shared/mograph/spec.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";
import { ipcContract } from "../src/shared/ipc.js";

beforeEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("mograph project store", () => {
  it("creates a project that plays at once, in its own folder under userData/mographs", () => {
    const p = store.createProject("Launch film");
    expect(store.isMographId(p.id)).toBe(true);
    expect(p.spec.meta.title).toBe("Launch film");
    expect(fs.existsSync(path.join(dataDir, "mographs", `${p.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "mographs", p.id, "assets"))).toBe(true);
    expect(store.listProjects().map((m) => m.title)).toEqual(["Launch film"]);
    // Nothing is written where chats or productions live.
    expect(fs.readdirSync(dataDir)).toEqual(["mographs"]);
  });

  it("an agent write is a version, and the artist's unsaved-as-version edits are kept first", () => {
    const p = store.createProject("V");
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
    expect(store.listProjects().map((m) => m.title)).toEqual(["From the agent"]);
    // A second agent write with no artist edit in between adds one version, not two.
    const again = store.commitSpec(store.loadProject(p.id), { ...fromAgent, meta: { ...fromAgent.meta, title: "Again" } }, "agent", "Agent fix");
    expect(again.versions.map((v) => v.label)).toEqual(["Starting point", "Agent version", "Agent fix"]);
  });

  it("stores assets as plain file names only, never a path out of the project", () => {
    const p = store.createProject("A");
    expect(store.safeAssetName("..\\..\\secret.png")).toBe("secret.png");
    expect(store.safeAssetName("../../etc/passwd")).toBe("passwd");
    expect(store.safeAssetName("we<ird>:na|me?.png")).toBe("we_ird__na_me_.png");
    const rel = store.writeAsset(p.id, "../../shot.png", Buffer.from("png"));
    expect(rel).toBe("assets/shot.png");
    expect(store.writeAsset(p.id, "shot.png", Buffer.from("png2"))).toBe("assets/shot (2).png");
    expect(store.listAssets(p.id).map((a) => a.rel)).toEqual(["assets/shot (2).png", "assets/shot.png"]);
    expect(store.assetAbs(p.id, "assets/shot.png")).toBe(path.join(dataDir, "mographs", p.id, "assets", "shot.png"));
    expect(store.assetAbs(p.id, "assets/../../../settings.json")).toBeNull();
    expect(store.assetAbs(p.id, "out/x.mp4")).toBeNull();
    expect(() => store.importAssetFile(p.id, "C:/Windows/system.ini")).toThrow(/Only image files/);
    expect(store.deleteAsset(p.id, "assets/shot.png")).toBe(true);
    expect(store.listAssets(p.id).map((a) => a.rel)).toEqual(["assets/shot (2).png"]);
  });

  it("keeps a Lottie file under a name the spec accepts, lists it as an animation, and never as an image", async () => {
    const p = store.createProject("L");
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
    const p = store.createProject("M");
    expect(store.assetBaseFor(p.id)).toBe(`cascade-media://mograph-${p.id}/`);
    expect(store.mediaFolderForHost(`mograph-${p.id}`)).toBe(path.join(dataDir, "mographs", p.id));
    expect(store.mediaFolderForHost(p.id)).toBeNull(); // a production id is not ours
    expect(store.mediaFolderForHost("mograph-..")).toBeNull();
    expect(store.mediaFolderForHost("mograph-abc-missing")).toBeNull();
    expect(() => store.projectDir("../sessions")).toThrow(/Invalid Mograph project id/);
  });

  it("opens a project whose spec came from a newer app without destroying that spec", () => {
    const p = store.createProject("Future");
    const file = path.join(dataDir, "mographs", `${p.id}.json`);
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

  it("archives a deleted project with its files", () => {
    const p = store.createProject("Gone");
    store.writeAsset(p.id, "a.png", Buffer.from("x"));
    expect(store.removeProject(p.id)).toBe(true);
    expect(store.listProjects()).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, "mographs", "archive", `${p.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "mographs", "archive", p.id, "assets", "a.png"))).toBe(true);
    expect(() => store.loadProject(p.id)).toThrow(/no longer exists/);
  });

  it("archives a deleted project even when Windows briefly refuses to move its file or its folder", () => {
    const p = store.createProject("Locked");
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
    expect(store.listProjects()).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, "mographs", "archive", `${p.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "mographs", "archive", p.id, "assets", "a.png"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "mographs", p.id))).toBe(false);
  });

  it("names the version it keeps before going back to an older one", () => {
    const p = store.createProject("Back");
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
    expect(() => validateIpcArgs("mograph:exportFrame", [id, 1200])).not.toThrow();
    for (const bad of [-1, Number.NaN, "0", 1e12]) expect(() => validateIpcArgs("mograph:exportFrame", [id, bad])).toThrow();
    expect(() => validateIpcArgs("mograph:voiceover", [id, "../voices"])).toThrow();
    expect(() => validateIpcArgs("mograph:send", [id, ""])).toThrow();
    expect(() => validateIpcArgs("mograph:setTtsKey", [null])).not.toThrow();
  });
});
