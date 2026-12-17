/**
 * Drafts on screen (components/production/draft-ui.tsx): the mark, its
 * countdown, the Upgrade panel and its costs, one upgrade per draft however
 * often it is clicked, and the question before an export.
 *
 * `window.cascade` is a fake here: what it is asked, and how often, is the
 * evidence. What main does with the request is in draft-upgrade.test.ts and
 * higgsfield-cli.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Fragment, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DraftUpgradeOptions, DraftUpgradeRequest, GenerationRow, GraphGenItem, Production, ProductionShot } from "../src/shared/ipc.js";
import { DraftDot, DraftMark, DraftProvider, OriginalDraftLine } from "../src/renderer/src/components/production/draft-ui.js";
import { AssemblyPanel } from "../src/renderer/src/components/production/assembly.js";
import { GenHistoryStrip } from "../src/renderer/src/components/NodeGraphModal.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as any).ResizeObserver = ROStub;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).window = (globalThis as any).window ?? {};
const gWin = (globalThis as any).window as Record<string, any>;

// ---- fixtures ---------------------------------------------------------------

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const DRAFT = "boards/0100/video/draft.mp4";
const DRAFT_2 = "boards/0200/video/draft-2.mp4";
const OLD_DRAFT = "boards/0300/video/draft-old.mp4";
const FINAL = "boards/0100/video/final.mp4";
const PLAIN = "boards/0100/video/plain.mp4";

/** A draft take whose window ends `leftMs` from NOW. */
function draftTake(rel: string, jobId: string, leftMs: number, over: Partial<GraphGenItem> = {}): GraphGenItem {
  const expiresAt = new Date(NOW + leftMs).toISOString();
  return {
    path: rel, prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", at: new Date(NOW + leftMs - 7 * DAY).toISOString(), jobId,
    size: { width: 854, height: 480 },
    draft: { provider: "higgsfield-cli", jobId, createdAt: new Date(NOW + leftMs - 7 * DAY).toISOString(), expiresAt },
    ...over,
  };
}

const shot = (id: string, number: string, gens: GraphGenItem[]): ProductionShot => ({
  id, number, audio: "", visual: "",
  graphVideoNodes: [{ id: "vid0", prompt: "", gens, genIndex: 0 }],
  graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
});

function production(shots: ProductionShot[], over: Partial<Production> = {}): Production {
  return {
    meta: { id: "prod-1", name: "Test", folder: "C:/nowhere", createdAt: "", updatedAt: "", stepDone: 0, shotCount: shots.length },
    currentStep: 5, visualStyle: "", styles: [], scenes: [{ number: 1, title: "S1", shots }], characters: [], products: [],
    openArt: { model: "auto", resolution: "1k" }, status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
    ...over,
  };
}

const SIX_DAYS = 6 * DAY + 4 * HOUR + 10 * 60_000;
const oneDraft = (): Production => production([shot("s1", "0100", [draftTake(DRAFT, "d1", SIX_DAYS), { path: PLAIN, prompt: "p", model: "m", at: "" }])]);

const OPTIONS: DraftUpgradeOptions = {
  expiresAt: new Date(NOW + SIX_DAYS).toISOString(),
  expired: false,
  finalize: [{ resolution: "1080p", credits: 80 }, { resolution: "4k", credits: 140 }],
  regenerate: [{ resolution: "720p", credits: 35 }],
};
const EXPIRED_OPTIONS: DraftUpgradeOptions = {
  expiresAt: new Date(NOW - HOUR).toISOString(),
  expired: true,
  finalize: [],
  regenerate: [{ resolution: "720p", credits: 35 }, { resolution: "1080p", credits: 80 }, { resolution: "4k", credits: 140 }],
};

/** A promise the test settles when it chooses. */
function held<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

interface Calls {
  options: string[];
  upgrades: DraftUpgradeRequest[];
  restores: Array<[string, string]>;
  builds: number;
}
let calls: Calls;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  calls = { options: [], upgrades: [], restores: [], builds: 0 };
  gWin.cascade = {
    draftUpgradeOptions: async (_id: string, rel: string) => { calls.options.push(rel); return OPTIONS; },
    upgradeDraft: async (_id: string, req: DraftUpgradeRequest) => { calls.upgrades.push(req); return oneDraft(); },
    restoreTakeVersion: async (_id: string, rel: string, versionRel: string) => { calls.restores.push([rel, versionRel]); return oneDraft(); },
    assemblyBuild: async () => { calls.builds++; return oneDraft(); },
    assemblyRender: async () => oneDraft(),
    assemblyOpenFolder: async () => {},
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  document.body.querySelectorAll(".draft-panel").forEach((el) => el.remove());
  vi.useRealTimers();
});

/** Let promises settle and effects run (no time passes). */
const settle = async (): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
/** Let `ms` pass with the app open. */
const pass = async (ms: number): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const click = async (el: Element | null | undefined): Promise<void> => {
  expect(el, "something to click").toBeTruthy();
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** The workspace's part: holds the production, applies what comes back. */
function Workspace({ initial, rows, children }: { initial: Production; rows?: GenerationRow[]; children: (prod: Production) => ReactNode }) {
  const [prod, setProd] = useState(initial);
  return createElement(DraftProvider, { prod, rows: rows ?? [], onProduction: setProd, children: children(prod) });
}
async function mount(initial: Production, children: (prod: Production) => ReactNode, rows?: GenerationRow[]): Promise<void> {
  await act(async () => { root.render(createElement(Workspace, { initial, rows, children })); });
  await settle();
}

const bar = (): HTMLElement | null => host.querySelector(".draft-bar");
const chip = (): HTMLElement | null => host.querySelector(".draft-chip");
const panel = (): HTMLElement | null => document.body.querySelector(".draft-panel");
const confirmBtn = (): HTMLButtonElement => panel()!.querySelector("[data-draft-confirm]") as HTMLButtonElement;
const rowsOf = (el: HTMLElement): string[] => [...el.querySelectorAll(".draft-panel-row")].map((r) => r.textContent ?? "");

const marks = (prod: Production): ReactNode => createElement(Fragment, null,
  createElement("div", { id: "big" }, createElement(DraftMark, { rel: prod.scenes[0].shots[0].graphVideoNodes![0].gens![0].path })),
  createElement("div", { id: "small" }, createElement(DraftMark, { rel: prod.scenes[0].shots[0].graphVideoNodes![0].gens![0].path, variant: "compact" })),
  createElement("div", { id: "plain" }, createElement(DraftMark, { rel: PLAIN })),
);

// ---- the mark ----------------------------------------------------------------

describe("the mark on a draft", () => {
  it("a normal preview: \"480p Draft · 6d left\" and Upgrade; a small one: \"DRAFT · 6d\" with the words on hover; an ordinary take: nothing", async () => {
    await mount(oneDraft(), marks);
    expect(bar()!.querySelector(".draft-bar-text")!.textContent).toBe("480p Draft · 6d left");
    expect(bar()!.querySelector(".draft-bar-btn")!.textContent).toBe("Upgrade");
    expect(chip()!.textContent).toBe("DRAFT · 6d");
    expect(chip()!.getAttribute("title")).toBe("480p draft — 6 days left to upgrade.");
    expect(chip()!.querySelector("svg")).toBeTruthy();
    expect(host.querySelector("#plain")!.innerHTML).toBe("");
  });

  it("is found by a media address as well as by a path, and a strip's tile gets a letter", async () => {
    await mount(oneDraft(), () => createElement(Fragment, null,
      createElement(DraftMark, { src: `cascade-media://prod-1/${encodeURIComponent(DRAFT)}?v=3` }),
      createElement(DraftDot, { rel: DRAFT }),
      createElement(DraftDot, { rel: PLAIN }),
      createElement(DraftMark, { src: "data:video/mp4;base64,AAAA" }),
    ));
    expect(host.querySelectorAll(".draft-bar")).toHaveLength(1);
    const dots = host.querySelectorAll(".draft-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0].getAttribute("title")).toBe("480p draft — 6 days left to upgrade.");
  });

  it("counts down with the app left open: days, then hours in the last day, then \"Upgrade expired\"", async () => {
    await mount(oneDraft(), marks);
    expect(bar()!.textContent).toContain("6d left");
    await pass(5 * DAY + 4 * HOUR); // 1d 0h 10m left
    expect(bar()!.textContent).toContain("1d left");
    await pass(17 * HOUR + 15 * 60_000); // 6h 55m left
    expect(bar()!.textContent).toContain("7h left");
    expect(chip()!.textContent).toBe("DRAFT · 7h");
    expect(chip()!.getAttribute("title")).toBe("480p draft — 7 hours left to upgrade.");
    await pass(6 * HOUR + 54 * 60_000 + 30_000); // 30 s left
    expect(bar()!.textContent).toContain("1h left");
    // The end itself is not waited for by the half-minute tick: it shows on time.
    await pass(31_000);
    expect(bar()!.querySelector(".draft-bar-text")!.textContent).toBe("480p Draft · Upgrade expired");
    expect(bar()!.classList.contains("is-expired")).toBe(true);
    expect(chip()!.textContent).toBe("DRAFT · expired");
    // No "Upgrade" for a draft that cannot be upgraded.
    expect(bar()!.querySelector(".draft-bar-btn")!.textContent).toBe("New take");
  });

  it("a click on the mark does not reach the preview under it", async () => {
    let cardClicks = 0;
    await mount(oneDraft(), () => createElement("div", { onClick: () => { cardClicks++; }, onPointerDown: () => { cardClicks++; } },
      createElement(DraftMark, { rel: DRAFT }), createElement(DraftMark, { rel: DRAFT, variant: "compact" })));
    await click(bar()!.querySelector(".draft-bar-btn"));
    await click(bar());
    await click(chip());
    expect(panel()).toBeTruthy();
    // A press on the mark does not start a drag of what is under it (and, as
    // a press outside the panel, closes the panel).
    await act(async () => { chip()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    await act(async () => { bar()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(cardClicks).toBe(0);
    expect(panel()).toBeNull();
  });

  it("an upgrade that is rendering, in the generation log, shows on the mark whoever sent it (and after a restart)", async () => {
    const row = {
      id: "row-1", shotId: "s1", state: "rendering", at: "", media: "video",
      receipt: { historyId: "f1", prompt: "", model: "higgsfield-cli:seedance_2_5", resolution: "1080p", at: "", finalizesDraft: "d1" },
    } as unknown as GenerationRow;
    await mount(oneDraft(), marks, [row]);
    expect(bar()!.querySelector(".draft-bar-text")!.textContent).toBe("Upgrading to 1080p…");
    expect(bar()!.querySelector(".draft-bar-btn")).toBeNull();
    expect(chip()!.textContent).toBe("DRAFT · upgrading");
  });
});

// ---- the panel ---------------------------------------------------------------

describe("the Upgrade panel", () => {
  it("opens beside the mark, says what it is, and cannot be confirmed while the costs are being checked", async () => {
    const asked = held<DraftUpgradeOptions>();
    gWin.cascade.draftUpgradeOptions = (_id: string, rel: string) => { calls.options.push(rel); return asked.promise; };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));

    const p = panel()!;
    expect(p.querySelector(".draft-panel-title")!.textContent).toBe("Upgrade this draft");
    expect(p.querySelector(".draft-panel-sub")!.textContent).toBe("Same take, finalized at higher resolution.");
    expect(p.querySelector(".draft-panel-expiry")!.textContent).toBe("Expires in 6d 4h.");
    expect(p.querySelector(".draft-panel-where")!.textContent).toBe("Shot 0100 · 480p draft");
    expect(p.querySelector("video.draft-panel-thumb")!.getAttribute("src")).toContain(encodeURIComponent(DRAFT));
    expect(p.textContent).toContain("Checking live costs");
    expect(confirmBtn().disabled).toBe(true);
    expect(confirmBtn().textContent).toBe("Checking cost…");
    await click(confirmBtn());
    expect(calls.upgrades).toEqual([]);
    expect(calls.options).toEqual([DRAFT]);

    await act(async () => { asked.resolve(OPTIONS); });
    await settle();
    expect(confirmBtn().disabled).toBe(false);
  });

  it("lists each upgrade with the provider's price, and every other resolution as a new take that may differ", async () => {
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    const p = panel()!;
    expect(rowsOf(p)).toEqual([
      "1080p — Finalize same take80 credits",
      "4K — Finalize same take140 credits",
      "720p — Generate a new take35 credits",
    ]);
    expect(p.querySelector(".draft-panel-section")!.textContent).toBe("Other resolutions");
    expect(p.querySelector(".draft-panel-warn")!.textContent).toBe("A new generation is not this take at a higher resolution. It may look different.");
    // A new take is never called an upgrade, and is never chosen for the user.
    expect(p.querySelector('[data-choice="regenerate:720p"]')!.textContent).not.toMatch(/finalize|upgrade/i);
    expect(confirmBtn().textContent).toBe("Upgrade to 1080p · 80 credits");

    await click(p.querySelector('[data-choice="finalize:4k"] input'));
    expect(confirmBtn().textContent).toBe("Upgrade to 4K · 140 credits");
    await click(p.querySelector('[data-choice="regenerate:720p"] input'));
    expect(confirmBtn().textContent).toBe("Generate new 720p take · 35 credits");
    // Nothing was sent by looking and choosing.
    expect(calls.upgrades).toEqual([]);
  });

  it("an upgrade with no price cannot be chosen, and says why; a computer that cannot send upgrades says so", async () => {
    gWin.cascade.draftUpgradeOptions = async () => ({
      ...OPTIONS,
      blocked: "Upgrading a draft needs Higgsfield CLI 1.2.3 or newer. This computer has 1.1.25.",
      finalize: [{ resolution: "1080p", credits: null, unavailable: "Needs Higgsfield CLI 1.2.3 or newer." }],
    });
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    const p = panel()!;
    expect(p.querySelector(".draft-panel-error")!.textContent).toContain("needs Higgsfield CLI 1.2.3 or newer");
    const row = p.querySelector('[data-choice="finalize:1080p"]')!;
    expect((row.querySelector("input") as HTMLInputElement).disabled).toBe(true);
    expect(row.textContent).toContain("Needs Higgsfield CLI 1.2.3 or newer.");
    expect(confirmBtn().disabled).toBe(true);
    expect(confirmBtn().textContent).toBe("Pick a resolution");
  });

  it("costs that could not be checked: nothing can be sent, and they can be asked for again", async () => {
    let fail = true;
    gWin.cascade.draftUpgradeOptions = async (_id: string, rel: string) => {
      calls.options.push(rel);
      if (fail) throw new Error("Error invoking remote method 'production:draftUpgradeOptions': Error: Higgsfield did not answer.");
      return OPTIONS;
    };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    expect(panel()!.querySelector(".draft-panel-error")!.textContent).toContain("The costs could not be checked, so nothing can be sent yet. Higgsfield did not answer.");
    expect(confirmBtn().disabled).toBe(true);
    fail = false;
    await click(panel()!.querySelector(".draft-panel-link"));
    expect(calls.options).toEqual([DRAFT, DRAFT]);
    expect(confirmBtn().textContent).toBe("Upgrade to 1080p · 80 credits");
  });

  it("confirming sends that one request, closes the panel, and the mark says what is running", async () => {
    const job = held<Production>();
    gWin.cascade.upgradeDraft = (_id: string, req: DraftUpgradeRequest) => { calls.upgrades.push(req); return job.promise; };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    await click(confirmBtn());
    expect(calls.upgrades).toEqual([{ rel: DRAFT, resolution: "1080p", mode: "finalize" }]);
    expect(panel()).toBeNull();
    expect(bar()!.querySelector(".draft-bar-text")!.textContent).toBe("Upgrading to 1080p…");
    // The draft stays where it is, and usable, until the final lands.
    expect(bar()!.getAttribute("data-draft-rel")).toBe(DRAFT);

    // The final takes the draft's place: the mark goes with the draft.
    const upgraded = production([shot("s1", "0100", [{
      path: FINAL, prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", at: "", jobId: "f1",
      fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p" },
      versions: [draftTake(DRAFT, "d1", SIX_DAYS, { draft: { ...draftTake(DRAFT, "d1", SIX_DAYS).draft!, replacedBy: { path: FINAL, jobId: "f1", resolution: "1080p", at: "" } } })],
    }])]);
    await act(async () => { job.resolve(upgraded); });
    await settle();
    expect(bar()).toBeNull();
    expect(chip()).toBeNull();
  });

  it("a double click, and a second click from anywhere while it runs, send one request", async () => {
    const job = held<Production>();
    gWin.cascade.upgradeDraft = (_id: string, req: DraftUpgradeRequest) => { calls.upgrades.push(req); return job.promise; };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    const button = confirmBtn();
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls.upgrades).toHaveLength(1);

    // The small mark of the same draft, while the first is still running.
    await click(chip());
    expect(confirmBtn().disabled).toBe(true);
    expect(confirmBtn().textContent).toBe("Upgrading to 1080p…");
    expect([...panel()!.querySelectorAll("input")].every((i) => (i as HTMLInputElement).disabled)).toBe(true);
    await click(confirmBtn());
    expect(calls.upgrades).toHaveLength(1);
    await act(async () => { job.resolve(oneDraft()); });
    await settle();
  });

  it("the window ends while the panel is open: the upgrades are gone, the costs are asked again, and nothing is sent as an upgrade", async () => {
    const almost = production([shot("s1", "0100", [draftTake(DRAFT, "d1", 2 * 60_000)])]);
    gWin.cascade.draftUpgradeOptions = async (_id: string, rel: string) => {
      calls.options.push(rel);
      return Date.now() >= NOW + 2 * 60_000 ? EXPIRED_OPTIONS : { ...OPTIONS, expiresAt: new Date(NOW + 2 * 60_000).toISOString() };
    };
    await mount(almost, marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    expect(panel()!.querySelector(".draft-panel-expiry")!.textContent).toBe("Expires in 2 min.");
    expect(confirmBtn().textContent).toBe("Upgrade to 1080p · 80 credits");

    await pass(2 * 60_000 + 100);
    const p = panel()!;
    expect(p.querySelector(".draft-panel-expiry")!.textContent).toBe("Upgrade expired.");
    expect(p.querySelector(".draft-panel-sub")!.textContent).toContain("The upgrade window has ended.");
    expect(calls.options).toEqual([DRAFT, DRAFT]);
    expect(rowsOf(p)).toEqual([
      "720p — Generate a new take35 credits",
      "1080p — Generate a new take80 credits",
      "4K — Generate a new take140 credits",
    ]);
    expect(p.querySelector(".draft-panel-section")!.textContent).toBe("Generate a new take");
    // Nothing is chosen for the user, and the button cannot send.
    expect(confirmBtn().disabled).toBe(true);
    await click(confirmBtn());
    expect(calls.upgrades).toEqual([]);
    await click(p.querySelector('[data-choice="regenerate:1080p"] input'));
    expect(confirmBtn().textContent).toBe("Generate new 1080p take · 80 credits");
    await click(confirmBtn());
    expect(calls.upgrades).toEqual([{ rel: DRAFT, resolution: "1080p", mode: "regenerate" }]);
  });

  it("an upgrade that fails leaves the draft as it was, says why in plain words, and can be tried again", async () => {
    let fail = true;
    gWin.cascade.upgradeDraft = async (_id: string, req: DraftUpgradeRequest) => {
      calls.upgrades.push(req);
      if (fail) throw new Error("Error invoking remote method 'production:upgradeDraft': Error: Higgsfield could not be reached. Nothing was sent.");
      return oneDraft();
    };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    await click(confirmBtn());
    expect(bar()!.classList.contains("is-failed")).toBe(true);
    expect(bar()!.querySelector(".draft-bar-text")!.textContent).toBe("480p Draft · 6d left");
    expect(bar()!.querySelector(".draft-bar-btn")!.textContent).toBe("Retry");
    expect(bar()!.getAttribute("title")).toBe("The last upgrade did not go through: Higgsfield could not be reached. Nothing was sent.");

    await click(bar()!.querySelector(".draft-bar-btn"));
    expect(panel()!.querySelector(".draft-panel-error")!.textContent).toBe("The last try did not go through. The draft is unchanged. Higgsfield could not be reached. Nothing was sent.");
    fail = false;
    await click(confirmBtn());
    expect(calls.upgrades).toHaveLength(2);
    expect(bar()!.classList.contains("is-failed")).toBe(false);
  });

  it("a refusal's words reach the user without the error's own name in front (seen in the built app, 2026-12-11)", async () => {
    gWin.cascade.upgradeDraft = async () => {
      throw new Error("Error invoking remote method 'production:upgradeDraft': Error: DraftUpgradeBlockedError: Upgrading a draft needs the Higgsfield CLI 1.2.3 or newer. The draft is unchanged.");
    };
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    await click(confirmBtn());
    expect(bar()!.getAttribute("title")).toBe("The last upgrade did not go through: Upgrading a draft needs the Higgsfield CLI 1.2.3 or newer. The draft is unchanged.");
  });

  it("a draft that was put back in place of its final offers that final for free, and no second upgrade", async () => {
    const restored = production([shot("s1", "0100", [draftTake(DRAFT, "d1", SIX_DAYS, {
      draft: { ...draftTake(DRAFT, "d1", SIX_DAYS).draft!, replacedBy: { path: FINAL, jobId: "f1", resolution: "1080p", at: "" } },
      versions: [{ path: FINAL, prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", at: "", jobId: "f1", fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p" } }],
    })])]);
    await mount(restored, marks);
    expect(bar()!.querySelector(".draft-bar-btn")!.textContent).toBe("Use upgrade");
    await click(bar()!.querySelector(".draft-bar-btn"));
    const p = panel()!;
    expect(p.querySelector(".draft-panel-final")!.textContent).toContain("This draft was already upgraded to 1080p. The upgraded take is kept.");
    expect(p.querySelector('[data-choice^="finalize:"]')).toBeNull();
    await click(p.querySelector(".draft-panel-final button"));
    expect(calls.restores).toEqual([[DRAFT, FINAL]]);
    expect(calls.upgrades).toEqual([]);
  });

  it("Cancel and Escape close it and send nothing", async () => {
    await mount(oneDraft(), marks);
    await click(bar()!.querySelector(".draft-bar-btn"));
    await click(panel()!.querySelector(".draft-panel-cancel"));
    expect(panel()).toBeNull();
    await click(bar()!.querySelector(".draft-bar-btn"));
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(panel()).toBeNull();
    expect(calls.upgrades).toEqual([]);
  });
});

// ---- the original draft under a final --------------------------------------------

describe("a final's history line", () => {
  const upgraded = (): Production => production([shot("s1", "0100", [{
    path: FINAL, prompt: "a paper boat", model: "higgsfield-cli:seedance_2_5", at: "", jobId: "f1", size: { width: 1920, height: 1080 },
    fromDraft: { jobId: "d1", path: DRAFT, resolution: "1080p" },
    versions: [draftTake(DRAFT, "d1", SIX_DAYS, { draft: { ...draftTake(DRAFT, "d1", SIX_DAYS).draft!, replacedBy: { path: FINAL, jobId: "f1", resolution: "1080p", at: "" } } })],
  }])]);

  it("names the original 480p draft, shows it, and puts it back only on Restore", async () => {
    const viewed: Array<[string, string]> = [];
    await mount(upgraded(), () => createElement(Fragment, null,
      createElement(OriginalDraftLine, { rel: FINAL, onView: (rel: string, url: string) => { viewed.push([rel, url]); } }),
      createElement(OriginalDraftLine, { rel: PLAIN }),
      createElement(DraftMark, { rel: FINAL }),
      createElement(DraftMark, { rel: DRAFT }),
    ));
    // The final is not a draft, and the draft under it is not one on screen.
    expect(host.querySelector(".draft-mark")).toBeNull();
    const lines = host.querySelectorAll(".draft-original");
    expect(lines).toHaveLength(1);
    expect(lines[0].querySelector(".draft-original-name")!.textContent).toBe("Original 480p draft");
    const [view, restore] = [...lines[0].querySelectorAll("button")];
    expect([view.textContent, restore.textContent]).toEqual(["View", "Restore"]);
    expect(restore.getAttribute("title")).toBe("Put the 480p draft back in this take's place. The 1080p take is kept and can be put back.");

    await click(view);
    expect(viewed).toEqual([[DRAFT, `cascade-media://prod-1/${encodeURIComponent(DRAFT)}`]]);
    expect(calls.restores).toEqual([]);
    await click(restore);
    expect(calls.restores).toEqual([[FINAL, DRAFT]]);
  });

  it("a node with a single take still opens its history when that take keeps a draft (found in the built app, 2026-12-11)", async () => {
    const strip = (rel: string, key: string): ReactNode => createElement("div", { id: key, key }, createElement(GenHistoryStrip, {
      items: [{ url: `cascade-media://prod-1/${encodeURIComponent(rel)}`, prompt: "p", path: rel }],
      selected: 0, media: "video" as const, onSelect: () => {}, onContextMenu: () => {},
      history: { kind: "video" as const, nodeId: "vid0", title: "Video" },
    }));
    await mount(upgraded(), () => createElement(Fragment, null, strip(FINAL, "final"), strip(PLAIN, "plain")));
    const opener = host.querySelector("#final .prod-graph-gen-history");
    expect(opener, "the way into the history").toBeTruthy();
    expect(opener!.getAttribute("title")).toBe("Show every stored take (1) and the original 480p draft");
    // An ordinary node with a few takes is as it was: the strip shows them all.
    expect(host.querySelector("#plain .prod-graph-gen-history")).toBeNull();
  });
});

// ---- before an export --------------------------------------------------------------

describe("an export that carries drafts", () => {
  const withDrafts = (): Production => production([
    shot("s1", "0100", [draftTake(DRAFT, "d1", SIX_DAYS)]),
    shot("s2", "0200", [draftTake(DRAFT_2, "d2", 7 * HOUR)]),
    shot("s3", "0300", [draftTake(OLD_DRAFT, "d3", -HOUR)]),
    shot("s4", "0400", [{ path: "boards/0400/video/plain.mp4", prompt: "p", model: "m", at: "" }]),
  ]);
  const dialog = (): HTMLElement | null => host.querySelector(".prod-export-drafts");
  const buttonNamed = (name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
  const panelOf = (prod: Production): ReactNode => createElement(AssemblyPanel, { prod, onApply: (p: Promise<Production>) => { void p.catch(() => {}); }, log: [] });

  it("asks first: how many, which can be upgraded and for how long, which have expired", async () => {
    await mount(withDrafts(), panelOf);
    expect(host.querySelector("[data-export-drafts]")!.textContent).toContain("3 clips in this export are 480p drafts.");
    await click(buttonNamed("Build package"));
    expect(calls.builds).toBe(0);
    const d = dialog()!;
    expect(d.querySelector(".prod-edit-title")!.textContent).toBe("This export has 480p drafts");
    expect(d.querySelector(".prod-vision-text")!.textContent).toContain("3 clips in this export are 480p drafts.");
    expect([...d.querySelectorAll("[data-export-open] li")].map((li) => li.textContent)).toEqual(["Shot 01006d left", "Shot 02007h left"]);
    expect([...d.querySelectorAll("[data-export-expired] li")].map((li) => li.textContent)).toEqual(["Shot 0300Only a new take can raise the resolution"]);
    expect(d.textContent).toContain("Can be upgraded (2)");
    expect(d.textContent).toContain("Upgrade expired (1)");
  });

  it("\"Upgrade all\" carries the live cost of each draft added up, and sends one upgrade for each, once", async () => {
    gWin.cascade.draftUpgradeOptions = async (_id: string, rel: string) => {
      calls.options.push(rel);
      return { ...OPTIONS, finalize: [{ resolution: "1080p", credits: rel === DRAFT ? 80 : 160 }, { resolution: "4k", credits: 140 }] };
    };
    const job = held<Production>();
    gWin.cascade.upgradeDraft = (_id: string, req: DraftUpgradeRequest) => { calls.upgrades.push(req); return job.promise; };
    await mount(withDrafts(), panelOf);
    await click(buttonNamed("Build package"));
    const all = dialog()!.querySelector("[data-upgrade-all]") as HTMLButtonElement;
    // Only the drafts that can be upgraded are priced: the expired one is not asked about.
    expect([...calls.options].sort()).toEqual([DRAFT, DRAFT_2].sort());
    expect(all.textContent).toBe("Upgrade all to 1080p · 240 credits");
    await act(async () => {
      all.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      all.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls.upgrades).toEqual([
      { rel: DRAFT, resolution: "1080p", mode: "finalize" },
      { rel: DRAFT_2, resolution: "1080p", mode: "finalize" },
    ]);
    // The export itself was not started, and the panel says what is going on.
    expect(calls.builds).toBe(0);
    expect(dialog()).toBeNull();
    expect(host.querySelector("[data-export-drafts]")!.textContent).toContain("Upgrading 2 drafts… Export again when they are done.");
    await act(async () => { job.resolve(withDrafts()); });
    await settle();
  });

  it("the price is not shown, and nothing can be sent, until every draft's cost is known; a draft with no price is left out and named", async () => {
    const first = held<DraftUpgradeOptions>();
    gWin.cascade.draftUpgradeOptions = (_id: string, rel: string) =>
      rel === DRAFT ? first.promise : Promise.resolve({ ...OPTIONS, finalize: [{ resolution: "1080p", credits: null, unavailable: "Higgsfield gave no price for this upgrade just now." }] });
    await mount(withDrafts(), panelOf);
    await click(buttonNamed("Build package"));
    const all = (): HTMLButtonElement => dialog()!.querySelector("[data-upgrade-all]") as HTMLButtonElement;
    expect(all().textContent).toBe("Checking cost…");
    expect(all().disabled).toBe(true);
    await act(async () => { first.resolve(OPTIONS); });
    await settle();
    expect(all().textContent).toBe("Upgrade 1 to 1080p · 80 credits");
    expect([...dialog()!.querySelectorAll("[data-export-open] li")].map((li) => li.textContent)).toEqual([
      "Shot 01006d left",
      "Shot 0200Higgsfield gave no price for this upgrade just now.",
    ]);
  });

  it("\"Export anyway\" exports as it is, \"Cancel\" does nothing, and an export with no drafts is not asked about", async () => {
    await mount(withDrafts(), panelOf);
    await click(buttonNamed("Build package"));
    await click(buttonNamed("Cancel"));
    expect(dialog()).toBeNull();
    expect(calls.builds).toBe(0);
    await click(buttonNamed("Build package"));
    await click(buttonNamed("Export anyway"));
    expect(dialog()).toBeNull();
    expect(calls.builds).toBe(1);
    expect(calls.upgrades).toEqual([]);

    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await mount(production([shot("s4", "0400", [{ path: "boards/0400/video/plain.mp4", prompt: "p", model: "m", at: "" }])]), panelOf);
    expect(host.querySelector("[data-export-drafts]")).toBeNull();
    await click(buttonNamed("Build package"));
    expect(dialog()).toBeNull();
    expect(calls.builds).toBe(2);
  });
});
