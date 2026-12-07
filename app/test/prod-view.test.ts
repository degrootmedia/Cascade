/**
 * The Production Assistant's view state (`prod-view.ts`): which tool is in front of the page, what each production
 * remembers, which tools stay mounted, and who answers Undo/Redo.
 */
import { describe, expect, it } from "vitest";
import { KEPT_MOUNTED, PROD_TOOLS, isProdPanel, keepMounted, readStoredPanel, storePanel, undoOwner, type KeptState } from "../src/renderer/src/components/production/prod-view.js";

function memoryStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  };
}

describe("the tools", () => {
  it("are, in order: Moodboard, Image Suite, Mograph Suite (beta), 3D Suite (beta), Expenses", () => {
    expect(PROD_TOOLS.map((t) => `${t.label}${t.beta ? " (beta)" : ""}`)).toEqual(["Moodboard", "Image Suite", "Mograph Suite (beta)", "3D Suite (beta)", "Expenses"]);
  });
  it("never name a page by a number", () => {
    for (const t of PROD_TOOLS) expect(`${t.label} ${t.title}`).not.toMatch(/\bstep\s*\d|\b\d\s*·/i);
  });
  it("know their own names", () => {
    for (const t of PROD_TOOLS) expect(isProdPanel(t.panel)).toBe(true);
    expect(isProdPanel("suite")).toBe(false);
    expect(isProdPanel(null)).toBe(false);
  });
});

describe("each production remembers the tool it was left on", () => {
  it("per production, and the page when none", () => {
    const s = memoryStorage();
    storePanel(s, "p1", "mograph");
    storePanel(s, "p2", "image");
    expect(readStoredPanel(s, "p1")).toBe("mograph");
    expect(readStoredPanel(s, "p2")).toBe("image");
    expect(readStoredPanel(s, "p3")).toBeNull();
    storePanel(s, "p1", null);
    expect(readStoredPanel(s, "p1")).toBeNull();
    expect(s.data.has("cascade.prod.panel.p1")).toBe(false);
  });
  it("ignores what it can't read, and works with no storage at all", () => {
    const s = memoryStorage();
    s.setItem("cascade.prod.panel.p1", "suite");
    expect(readStoredPanel(s, "p1")).toBeNull();
    expect(readStoredPanel(null, "p1")).toBeNull();
    expect(() => storePanel(null, "p1", "image")).not.toThrow();
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(readStoredPanel(throwing, "p1")).toBeNull();
    expect(() => storePanel(throwing, "p1", "image")).not.toThrow();
  });
});

describe("tools that stay mounted", () => {
  it("are the two suites with live editors", () => {
    expect([...KEPT_MOUNTED].sort()).toEqual(["model3d", "mograph"]);
  });
  it("collect as they are opened, and are let go when another production opens", () => {
    let k: KeptState = { prodId: null, panels: [] };
    k = keepMounted(k, "p1", null);
    expect(k.panels).toEqual([]);
    k = keepMounted(k, "p1", "mograph");
    k = keepMounted(k, "p1", "image");
    k = keepMounted(k, "p1", "model3d");
    k = keepMounted(k, "p1", null);
    expect(k).toEqual({ prodId: "p1", panels: ["mograph", "model3d"] });
    k = keepMounted(k, "p2", null);
    expect(k).toEqual({ prodId: "p2", panels: [] });
    k = keepMounted(k, null, null);
    expect(k).toEqual({ prodId: null, panels: [] });
  });
  it("hand back the same state when nothing changed (no render loop)", () => {
    const k = keepMounted({ prodId: null, panels: [] }, "p1", "mograph");
    expect(keepMounted(k, "p1", "mograph")).toBe(k);
    expect(keepMounted(k, "p1", "image")).toBe(k);
    expect(keepMounted(k, "p1", null)).toBe(k);
  });
});

describe("who answers Undo and Redo", () => {
  it("the video in Mograph Suite, nobody in 3D Suite, the production everywhere else", () => {
    expect(undoOwner("mograph")).toBe("panel");
    expect(undoOwner("model3d")).toBe("none");
    for (const p of [null, "moodboard", "image", "expenses"] as const) expect(undoOwner(p)).toBe("production");
  });
});
