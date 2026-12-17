/**
 * Stable take numbers (D3): T1 is the oldest take of a list and a number never
 * moves when newer takes arrive. Takes made before numbers existed are
 * numbered oldest first on load; a newly recorded take gets the next number
 * when it is saved; a version swap (draft → final upgrade, Restore) keeps the
 * place's number.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import type { GraphGenItem, ProductionShot } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-takeno-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { numberShotTakes, numberTakeList, takeNumberLabel } from "../src/shared/take-numbers.js";
import { loadProduction, saveProduction, newProduction } from "../src/main/productions.js";
import { swapTakeVersion } from "../src/main/pipeline.js";

const take = (p: string, at: string, over: Partial<GraphGenItem> = {}): GraphGenItem => ({ path: p, prompt: "", model: "m", at, ...over });

describe("numberTakeList", () => {
  it("numbers an un-numbered newest-first list oldest first", () => {
    const list = [take("c", "2026-12-03T00:00:00Z"), take("b", "2026-12-02T00:00:00Z"), take("a", "2026-12-01T00:00:00Z")];
    expect(numberTakeList(list)).toBe(true);
    expect(list.map((t) => [t.path, t.takeNo])).toEqual([["c", 3], ["b", 2], ["a", 1]]);
    expect(numberTakeList(list)).toBe(false);
  });

  it("keeps existing numbers when a new take lands on top", () => {
    const list = [take("b", "2026-12-02T00:00:00Z", { takeNo: 2 }), take("a", "2026-12-01T00:00:00Z", { takeNo: 1 })];
    list.unshift(take("c", "2026-12-03T00:00:00Z"));
    numberTakeList(list);
    expect(list.map((t) => t.takeNo)).toEqual([3, 2, 1]);
  });

  it("continues after the highest number when older takes were removed", () => {
    const list = [take("x", "2026-12-09T00:00:00Z"), take("t7", "", { takeNo: 7 }), take("t5", "", { takeNo: 5 })];
    numberTakeList(list);
    expect(list.map((t) => t.takeNo)).toEqual([8, 7, 5]);
  });

  it("orders by date when every new take has one, else by list position", () => {
    // A late result merged below a newer take: date order wins.
    const dated = [take("late", "2026-12-01T00:00:00Z"), take("new", "2026-12-05T00:00:00Z")];
    numberTakeList(dated);
    expect(dated.map((t) => [t.path, t.takeNo])).toEqual([["late", 1], ["new", 2]]);
    const undated = [take("top", ""), take("bottom", "not a date")];
    numberTakeList(undated);
    expect(undated.map((t) => [t.path, t.takeNo])).toEqual([["top", 2], ["bottom", 1]]);
  });

  it("replaces an invalid number", () => {
    const list = [take("a", "", { takeNo: 0 }), take("b", "", { takeNo: 1.5 as number })];
    numberTakeList(list);
    expect(list.map((t) => t.takeNo)).toEqual([2, 1]);
  });

  it("numbers each video list of a shot on its own; image lists are left alone", () => {
    const shot = {
      id: "s1", number: "0100", audio: "", visual: "",
      graphImageGens: [take("i.jpg", "")],
      graphVideoNodes: [
        { id: "vid0", gens: [take("v0b", ""), take("v0a", "")] },
        { id: "vid1", gens: [take("v1a", "")] },
      ],
      graphTweenBlocks: [{ id: "tw0", startRefId: "a", endRefId: "b", prompt: "", startSec: 0, durationSec: 2, gens: [take("tw", "")] }],
    } as unknown as ProductionShot;
    numberShotTakes(shot);
    expect(shot.graphVideoNodes!.map((n) => n.gens!.map((g) => g.takeNo))).toEqual([[2, 1], [1]]);
    expect(shot.graphTweenBlocks![0].gens![0].takeNo).toBe(1);
    expect(shot.graphImageGens![0].takeNo).toBeUndefined();
  });
});

describe("takeNumberLabel", () => {
  it("reads the stored number, else counts from the oldest", () => {
    expect(takeNumberLabel([{ takeNo: 9 }, { takeNo: 4 }], 0)).toBe("T9");
    expect(takeNumberLabel([{}, {}, {}], 0)).toBe("T3");
    expect(takeNumberLabel([{}, {}, {}], 2)).toBe("T1");
  });
});

describe("take numbers through the save funnel", () => {
  let id: string;
  beforeAll(() => {
    fs.mkdirSync(prodParent, { recursive: true });
    id = newProduction("TakeNoProd", prodParent).meta.id;
  });
  afterAll(() => {
    fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
  });

  it("backfills old takes on save, numbers a new take next, and keeps them across a version swap", () => {
    const p = loadProduction(id)!;
    p.scenes = [{
      number: 1, title: "S1",
      shots: [{
        id: "s1", number: "0100", audio: "", visual: "",
        graphVideoNodes: [{ id: "vid0", genIndex: 0, gens: [
          take("boards/0100/video/b.mp4", "2026-12-02T00:00:00Z"),
          take("boards/0100/video/a.mp4", "2026-12-01T00:00:00Z"),
        ] }],
      } as unknown as ProductionShot],
    }];
    saveProduction(p);
    const gensOf = () => loadProduction(id)!.scenes[0].shots[0].graphVideoNodes![0].gens!;
    expect(gensOf().map((g) => g.takeNo)).toEqual([2, 1]);

    const q = loadProduction(id)!;
    const node = q.scenes[0].shots[0].graphVideoNodes![0];
    node.gens = [take("boards/0100/video/c-draft.mp4", "2026-12-03T00:00:00Z", {
      versions: [take("boards/0100/video/c-final.mp4", "2026-12-04T00:00:00Z")],
    }), ...node.gens!];
    saveProduction(q);
    expect(gensOf().map((g) => [g.path, g.takeNo])).toEqual([
      ["boards/0100/video/c-draft.mp4", 3],
      ["boards/0100/video/b.mp4", 2],
      ["boards/0100/video/a.mp4", 1],
    ]);
    expect(gensOf()[0].versions![0].takeNo).toBeUndefined();

    const r = loadProduction(id)!;
    expect(swapTakeVersion(r, r.scenes[0].shots[0], "boards/0100/video/c-draft.mp4", "boards/0100/video/c-final.mp4")).toBe(true);
    saveProduction(r);
    const top = gensOf()[0];
    expect(top.path).toBe("boards/0100/video/c-final.mp4");
    expect(top.takeNo).toBe(3);
    expect(top.versions![0].path).toBe("boards/0100/video/c-draft.mp4");
    expect(top.versions![0].takeNo).toBeUndefined();
  });
});
