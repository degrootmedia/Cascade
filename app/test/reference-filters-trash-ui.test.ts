/**
 * Design references in the panel: the filters, the "Purge unused references"
 * preview and the project Trash dialog — and the whole page wired to the real
 * main-side purge and Trash on a real project folder.
 *
 * What these pin:
 *  - Filters compose (media type x usage), and "Used" is the in-use icon's own
 *    verdict: a tile carrying the icon never shows under Unused.
 *  - The purge preview names what will move (count, total size, list) and
 *    nothing moves before Confirm.
 *  - Deleting moves a reference's file into `trash/references`; Restore brings
 *    reference and file back; Empty Trash is the only permanent delete and
 *    asks first, stating the count, the size and that it cannot be undone.
 *
 * The accounting itself (one fixture per usage source) and the Trash's disk
 * behaviour are pinned in reference-purge-trash.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createElement, Fragment, act } from "react";
import { createRoot } from "react-dom/client";
import type { CustomRef, Production, ReferencePurgePreview, ReferenceTrashListing } from "../src/shared/ipc.js";

const { dataDir, prodParent } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const root = `${base}/opencode/cascade-ref-trash-ui-${process.pid}-${Date.now()}`;
  return { dataDir: `${root}/userdata`, prodParent: `${root}/ws` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { referenceUsage } from "../src/shared/reference-usage.js";
import { ReferenceCategorySection, referenceMatchesFilters } from "../src/renderer/src/components/production/references.js";
import { PurgePreviewDialog, ReferenceTrashDialog, formatBytes, trashCountWords } from "../src/renderer/src/components/production/reference-trash.js";
import { referenceDeleteReasons } from "../src/shared/reference-purge.js";
import { ProductionWorkspace } from "../src/renderer/src/components/ProductionWorkspace.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";
import { loadProduction, saveProduction, newProduction, resetProductionLoadCacheForTests, type ProductionFile } from "../src/main/productions.js";
import { installProductionHistory, resetProductionHistoryForTests } from "../src/main/production-history.js";
import { assetPath, setReferenceImage } from "../src/main/pipeline.js";
import {
  reservedReferencePaths,
  trashReplacedPicture,
  dropTrashItem,
  emptyReferenceTrash,
  listReferenceTrash,
  planReferencePurge,
  purgeReferences,
  resetReferenceTrashForTests,
  restoreReferenceFromTrash,
  saveOrRollBack,
  trashReferences,
} from "../src/main/reference-trash.js";

class ROStub { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = ROStub;

const W = globalThis.window as unknown as {
  KeyboardEvent: typeof KeyboardEvent;
  MouseEvent: typeof MouseEvent;
  localStorage: Storage;
  cascade: Record<string, unknown>;
};

afterAll(() => fs.rmSync(path.dirname(dataDir), { recursive: true, force: true }));

const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
function mountInto(element: ReturnType<typeof createElement>): HTMLDivElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => { root.render(element); });
  return host;
}
async function unmountAll(): Promise<void> {
  for (const m of mounted.splice(0)) {
    await act(async () => { m.root.unmount(); });
    document.body.removeChild(m.host);
  }
}
afterEach(async () => {
  await unmountAll();
  W.localStorage.clear();
});

const flush = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function waitFor(what: string, cond: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await flush(5);
  }
  expect(cond(), what).toBe(true);
}
async function click(el: Element | null | undefined, what = "button"): Promise<void> {
  expect(el, what).toBeTruthy();
  await act(async () => { (el as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); });
}
function press(key: string, target: EventTarget = document.body): void {
  act(() => { target.dispatchEvent(new W.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}

const tiles = (host: ParentNode): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>(".prod-ref"));
const nameOf = (tile: HTMLElement): string => (tile.querySelector(".prod-ref-edit-name") as HTMLInputElement | null)?.value ?? "???";
const tileNames = (host: ParentNode): string[] => tiles(host).map(nameOf);
const tileNamed = (host: ParentNode, name: string): HTMLElement => {
  const tile = tiles(host).find((t) => nameOf(t) === name);
  expect(tile, `tile "${name}"`).toBeTruthy();
  return tile!;
};
const hasIcon = (tile: HTMLElement): boolean => !!tile.querySelector(".prod-ref-inuse");
const categoriesShown = (host: ParentNode): string[] =>
  Array.from(host.querySelectorAll<HTMLInputElement>(".prod-category .prod-category-name")).map((i) => i.value);
function radio(host: ParentNode, group: "Media type" | "Usage", label: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>(`.prod-ref-seg[aria-label="${group}"] [role="radio"]`)).find((b) => b.textContent === label);
  expect(button, `${group}: ${label}`).toBeTruthy();
  return button!;
}
const filterCount = (host: ParentNode): string | null => host.querySelector(".prod-ref-filter-count")?.textContent ?? null;
const dialog = (label: string): HTMLElement | null => document.body.querySelector(`[role="dialog"][aria-label="${label}"]`);
const dialogButton = (label: string, text: string | RegExp): HTMLButtonElement | null =>
  Array.from(dialog(label)?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => (typeof text === "string" ? b.textContent?.trim() === text : text.test(b.textContent ?? ""))) ?? null;
const listed = (label: string, list: string): string[] =>
  Array.from(dialog(label)?.querySelectorAll(`ul[aria-label="${list}"] .prod-ref-purge-name`) ?? []).map((n) => n.textContent ?? "");

// ---------------------------------------------------------------- sizes

describe("formatBytes", () => {
  it("reads as a person would say it", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(812)).toBe("812 bytes");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(3482)).toBe("3.4 KB");
    expect(formatBytes(13_002_342)).toBe("12.4 MB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
    expect(formatBytes(1.2 * 1024 ** 3)).toBe("1.2 GB");
  });
  it("never shows a nonsense size", () => {
    expect(formatBytes(Number.NaN)).toBe("0 bytes");
    expect(formatBytes(-5)).toBe("0 bytes");
  });
});

// ---------------------------------------------------------------- the filters

const CATEGORIES = [{ id: "cA", name: "Vehicles" }, { id: "cB", name: "Sets" }];
const REFS: CustomRef[] = [
  { id: "img-free", name: "Loose still", imagePath: "references/loose.png", shotIds: [] },
  { id: "img-used", name: "Hero car", categoryId: "cA", imagePath: "references/hero-car.png", shotIds: [] },
  { id: "vid-used", name: "Car pass", categoryId: "cA", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
  { id: "aud-free", name: "Engine hum", categoryId: "cA", media: "audio", mediaPath: "references/hum.mp3", shotIds: [] },
  { id: "vid-free", name: "Drone test", categoryId: "cB", media: "video", mediaPath: "references/drone.mp4", shotIds: [] },
  { id: "vid-mood", name: "Mood loop", categoryId: "cB", media: "video", mediaPath: "references/mood.mp4", shotIds: [] },
  { id: "card", name: "No picture yet", categoryId: "cB", shotIds: [] },
];
/** The project those references sit in: one cited, one attached to a shot,
 *  one placed on the moodboard. The icon's map is the app's own. */
const FILTER_PROD = {
  meta: { id: "p-filter", name: "Prod", folder: "C:/ws/prod", createdAt: "", updatedAt: "", stepDone: 0, shotCount: 1 },
  scenes: [{ number: 1, title: "One", shots: [{ id: "s1", number: "0100", audio: "", visual: "", prompt: "@[Hero car] turns in.", refIds: ["vid-used"] }] }],
  characters: [],
  products: [],
  references: REFS,
  referenceCategories: CATEGORIES,
  moodboard: { version: 1, nodes: [{ refId: "vid-mood", x: 0, y: 0, w: 10, h: 10, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } },
} as unknown as Production;
const USAGE = referenceUsage(FILTER_PROD);

let sectionSeq = 0;
function renderSection(extra: Record<string, unknown> = {}): HTMLDivElement {
  const noop = () => {};
  W.cascade = { showImageMenu: async () => {} };
  return mountInto(createElement(ReferenceCategorySection, {
    prodId: `filters-${++sectionSeq}`,
    categories: CATEGORIES,
    items: REFS,
    usage: USAGE,
    onAddCategory: noop,
    onRenameCategory: noop,
    onAddReference: noop,
    onAttach: noop,
    onRemove: noop,
    onRename: noop,
    onMove: noop,
    onReorder: noop,
    onGenerate: noop,
    onRescan: noop,
    ...extra,
  } as never));
}

describe("referenceMatchesFilters", () => {
  const by = (media: "all" | "image" | "video", use: "all" | "used" | "unused"): string[] =>
    REFS.filter((r) => referenceMatchesFilters(r, USAGE, media, use)).map((r) => r.name);

  it("the fixture is what the tests below assume: three references carry the icon", () => {
    expect([...USAGE.keys()].sort()).toEqual(["img-used", "vid-mood", "vid-used"]);
  });
  it("media type and usage compose", () => {
    expect(by("all", "all")).toEqual(REFS.map((r) => r.name));
    expect(by("video", "all")).toEqual(["Car pass", "Drone test", "Mood loop"]);
    expect(by("image", "all")).toEqual(["Loose still", "Hero car", "No picture yet"]);
    expect(by("all", "used")).toEqual(["Hero car", "Car pass", "Mood loop"]);
    expect(by("all", "unused")).toEqual(["Loose still", "Engine hum", "Drone test", "No picture yet"]);
    expect(by("video", "unused")).toEqual(["Drone test"]);
    expect(by("video", "used")).toEqual(["Car pass", "Mood loop"]);
    expect(by("image", "used")).toEqual(["Hero car"]);
    expect(by("image", "unused")).toEqual(["Loose still", "No picture yet"]);
  });
  it("with no usage known, nothing counts as used", () => {
    expect(REFS.filter((r) => referenceMatchesFilters(r, undefined, "all", "used"))).toEqual([]);
    expect(REFS.filter((r) => referenceMatchesFilters(r, undefined, "all", "unused"))).toHaveLength(REFS.length);
  });
});

describe("the reference panel's filters", () => {
  it("start on All / All and show every reference", () => {
    const host = renderSection();
    expect(tileNames(host)).toHaveLength(REFS.length);
    expect(radio(host, "Media type", "All").getAttribute("aria-checked")).toBe("true");
    expect(radio(host, "Usage", "All").getAttribute("aria-checked")).toBe("true");
    expect(filterCount(host)).toBeNull();
    expect(categoriesShown(host)).toEqual(["Uncategorized", "Vehicles", "Sets"]);
  });

  it("unused videos only: just the video references without the in-use icon", async () => {
    const host = renderSection();
    await click(radio(host, "Media type", "Videos"));
    await click(radio(host, "Usage", "Unused"));
    expect(tileNames(host)).toEqual(["Drone test"]);
    expect(tiles(host).some(hasIcon)).toBe(false);
    expect(filterCount(host)).toBe(`1 of ${REFS.length} shown`);
    expect(radio(host, "Media type", "Videos").getAttribute("aria-checked")).toBe("true");
    expect(radio(host, "Usage", "Unused").getAttribute("aria-checked")).toBe("true");
    expect(radio(host, "Usage", "All").getAttribute("aria-checked")).toBe("false");
    // Categories with nothing to show step aside.
    expect(categoriesShown(host)).toEqual(["Sets"]);
  });

  it("the filter and the icon never disagree, in any combination", async () => {
    const host = renderSection();
    // What the panel itself draws, before any filter.
    const withIcon = new Set(tiles(host).filter(hasIcon).map(nameOf));
    const all = tileNames(host);
    expect([...withIcon].sort()).toEqual(["Car pass", "Hero car", "Mood loop"]);
    for (const media of ["All", "Images", "Videos"]) {
      await click(radio(host, "Media type", media));
      await click(radio(host, "Usage", "All"));
      const ofMedia = tileNames(host);

      await click(radio(host, "Usage", "Unused"));
      const unused = tileNames(host);
      expect(tiles(host).filter(hasIcon).map(nameOf), `${media}: a tile with the icon under Unused`).toEqual([]);
      expect(unused.filter((n) => withIcon.has(n)), `${media}: an icon-carrying reference under Unused`).toEqual([]);

      await click(radio(host, "Usage", "Used"));
      const used = tileNames(host);
      expect(tiles(host).every(hasIcon), `${media}: every tile under Used carries the icon`).toBe(true);
      expect(used.filter((n) => !withIcon.has(n)), `${media}: a reference without the icon under Used`).toEqual([]);

      // Together the two halves are exactly what the media filter alone shows.
      expect([...used, ...unused].sort(), `${media}: Used + Unused`).toEqual([...ofMedia].sort());
    }
    await click(radio(host, "Media type", "All"));
    await click(radio(host, "Usage", "All"));
    expect(tileNames(host)).toEqual(all);
  });

  it("a moodboard-placed reference carries the icon, so it is Used, never Unused", async () => {
    const host = renderSection();
    expect(hasIcon(tileNamed(host, "Mood loop"))).toBe(true);
    await click(radio(host, "Media type", "Videos"));
    await click(radio(host, "Usage", "Used"));
    expect(tileNames(host)).toEqual(["Car pass", "Mood loop"]);
    await click(radio(host, "Usage", "Unused"));
    expect(tileNames(host)).not.toContain("Mood loop");
  });

  it("Images are picture references and cards waiting for one; audio shows only under All", async () => {
    const host = renderSection();
    await click(radio(host, "Media type", "Images"));
    expect(tileNames(host).sort()).toEqual(["Hero car", "Loose still", "No picture yet"]);
    await click(radio(host, "Media type", "Videos"));
    expect(tileNames(host).sort()).toEqual(["Car pass", "Drone test", "Mood loop"]);
    await click(radio(host, "Media type", "All"));
    expect(tileNames(host)).toContain("Engine hum");
  });

  it("Clear filters brings everything back", async () => {
    const host = renderSection();
    await click(radio(host, "Usage", "Used"));
    expect(tileNames(host)).toHaveLength(3);
    const clear = Array.from(host.querySelectorAll<HTMLButtonElement>(".prod-ref-filters button")).find((b) => b.textContent === "Clear filters");
    await click(clear, "Clear filters");
    expect(tileNames(host)).toHaveLength(REFS.length);
    expect(filterCount(host)).toBeNull();
    expect(categoriesShown(host)).toEqual(["Uncategorized", "Vehicles", "Sets"]);
  });

  it("says so when nothing matches", async () => {
    const host = renderSection({ usage: undefined });
    await click(radio(host, "Usage", "Used"));
    expect(tileNames(host)).toEqual([]);
    expect(host.querySelector(".prod-ref-filter-empty")?.textContent).toBe("No references match these filters.");
    expect(filterCount(host)).toBe(`0 of ${REFS.length} shown`);
    expect(categoriesShown(host)).toEqual([]);
  });

  it("filtering changes nothing about the references", async () => {
    const calls: string[] = [];
    const spy = (name: string) => () => { calls.push(name); };
    const host = renderSection({ onRemove: spy("remove"), onMove: spy("move"), onReorder: spy("reorder"), onRename: spy("rename"), onRenameCategory: spy("renameCategory") });
    await click(radio(host, "Media type", "Videos"));
    await click(radio(host, "Usage", "Unused"));
    await click(radio(host, "Usage", "All"));
    await click(radio(host, "Media type", "All"));
    expect(calls).toEqual([]);
  });

  it("the enlarged view steps only through what the filter shows", async () => {
    const host = renderSection();
    const shownName = (): string | null => document.body.querySelector(".prod-ref-lightbox figcaption")?.textContent?.split(" — ")[0].split(" · ")[0] ?? null;
    await click(radio(host, "Media type", "Images"));
    await click(tileNamed(host, "Loose still").querySelector(".prod-ref-zoom"), "magnifier");
    expect(shownName()).toBe("Loose still");
    press("ArrowRight");
    expect(shownName()).toBe("Hero car");
    // Unfiltered, the next stop would be the video "Car pass".
    press("ArrowRight");
    expect(shownName()).toBe("Hero car");
    // Filtering the enlarged reference out of view closes it.
    await click(radio(host, "Media type", "Videos"));
    expect(document.body.querySelector(".prod-ref-lightbox")).toBeNull();
  });

  it("a selected reference that is filtered out of view is no longer selected", async () => {
    const host = renderSection();
    await click(tileNamed(host, "Drone test"), "tile");
    expect(host.querySelector(".prod-ref-selection")?.textContent).toContain("1 selected");
    await click(radio(host, "Media type", "Images"));
    // Nothing is selected any more, and the bar says where the selection went
    // (2026-12-17: a selection never shrinks without a word).
    expect(host.querySelector(".prod-ref.selected")).toBeNull();
    expect(host.querySelector(".prod-ref-selection-count")).toBeNull();
    expect(host.querySelector(".prod-ref-selection")?.textContent).toContain("1 reference left the selection because it is no longer shown.");
    // Showing it again does not bring a stale selection back.
    await click(radio(host, "Media type", "All"));
    expect(host.querySelector(".prod-ref.selected")).toBeNull();
    expect(host.querySelector(".prod-ref-selection-count")).toBeNull();
    await click(host.querySelector(".prod-ref-selection button"), "Dismiss");
    expect(host.querySelector(".prod-ref-selection")).toBeNull();
  });

  it("offers Purge and the Trash (count and size) only where the page wires them", async () => {
    const bare = renderSection();
    expect(bare.querySelector(".prod-ref-purge-btn")).toBeNull();
    expect(bare.querySelector(".prod-ref-trash-btn")).toBeNull();

    const opened: string[] = [];
    const host = renderSection({ onPurge: () => opened.push("purge"), onOpenTrash: () => opened.push("trash"), trash: { count: 2, bytes: 3482 } });
    expect(host.querySelector(".prod-ref-purge-btn")?.textContent?.trim()).toBe("Purge unused references…");
    expect(host.querySelector(".prod-ref-trash-btn")?.textContent?.trim()).toBe("Trash (2 · 3.4 KB)");
    await click(host.querySelector(".prod-ref-purge-btn"));
    await click(host.querySelector(".prod-ref-trash-btn"));
    expect(opened).toEqual(["purge", "trash"]);

    const empty = renderSection({ onOpenTrash: () => {}, trash: { count: 0, bytes: 0 } });
    expect(empty.querySelector(".prod-ref-trash-btn")?.textContent?.trim()).toBe("Trash (0)");
    const unread = renderSection({ onOpenTrash: () => {}, trash: null });
    expect(unread.querySelector(".prod-ref-trash-btn")?.textContent?.trim()).toBe("Trash");
  });
});

// ---------------------------------------------------------------- the purge preview

const PREVIEW: ReferencePurgePreview = {
  items: [
    { id: "r-spare", name: "Spare", kind: "image", category: "Uncategorized", sizeBytes: 2048 },
    { id: "r-drone", name: "Drone test", kind: "video", category: "Sets", sizeBytes: 5 * 1024 * 1024 },
  ],
  totalBytes: 2048 + 5 * 1024 * 1024,
  usedCount: 3,
  keptWithoutIcon: [{ id: "r-old", name: "Old pick", reasons: ["cited in a stashed shot prompt"] }],
  emptyCards: [],
};
const PURGE = "Purge unused references";

function renderPurge(over: Record<string, unknown> = {}): { confirmed: () => number; closed: () => number } {
  let confirmed = 0;
  let closed = 0;
  mountInto(createElement(PurgePreviewDialog, { preview: PREVIEW, busy: false, onConfirm: () => { confirmed += 1; }, onClose: () => { closed += 1; }, ...over } as never));
  return { confirmed: () => confirmed, closed: () => closed };
}

describe("the purge preview", () => {
  it("says it is still checking until main answers", () => {
    renderPurge({ preview: null });
    expect(dialog(PURGE)?.textContent).toContain("Checking every place a reference can be used");
    expect(dialogButton(PURGE, /Move .* to Trash/)).toBeNull();
  });

  it("shows how many references will be purged, their total size, and the list", () => {
    renderPurge();
    const summary = dialog(PURGE)!.querySelector(".prod-ref-purge-summary")!.textContent!;
    expect(summary).toContain("2 references");
    expect(summary).toContain(formatBytes(PREVIEW.totalBytes));
    expect(summary).toContain("5.0 MB");
    expect(listed(PURGE, "References that will be purged")).toEqual(["Spare", "Drone test"]);
    const rows = Array.from(dialog(PURGE)!.querySelectorAll('ul[aria-label="References that will be purged"] li')).map((li) => li.textContent);
    expect(rows[0]).toContain("Image · Uncategorized · 2.0 KB");
    expect(rows[1]).toContain("Video · Sets · 5.0 MB");
    expect(dialog(PURGE)!.textContent).toContain("Nothing is deleted");
  });

  it("names the references the wider check keeps even though they carry no icon, and why", () => {
    renderPurge();
    const kept = dialog(PURGE)!.querySelector("details.prod-ref-purge-kept")!;
    expect(kept.querySelector("summary")!.textContent).toBe("1 reference without the in-use icon is kept");
    expect(listed(PURGE, "References kept by the wider check")).toEqual(["Old pick"]);
    expect(kept.textContent).toContain("cited in a stashed shot prompt");
    expect(kept.textContent).toContain("what might be a use");
  });

  it("says how many unused cards with no picture it leaves alone, and why", async () => {
    renderPurge();
    expect(dialog(PURGE)!.querySelector(".prod-ref-purge-empty")).toBeNull();
    await unmountAll();
    renderPurge({ preview: { ...PREVIEW, emptyCards: [{ id: "r-e1", name: "Kitchen" }, { id: "r-e2", name: "Alley" }] } });
    const line = dialog(PURGE)!.querySelector(".prod-ref-purge-empty")!;
    expect(line.textContent).toBe("2 unused cards with no picture are left alone: purging them would free nothing. Delete them from the panel if you don't want them.");
    expect(line.getAttribute("title")).toBe("Kitchen, Alley");
    // They are not in the list, and not in the count the button states.
    expect(listed(PURGE, "References that will be purged")).toEqual(["Spare", "Drone test"]);
    expect(dialogButton(PURGE, "Move 2 references to Trash")).toBeTruthy();
    await unmountAll();
    renderPurge({ preview: { ...PREVIEW, items: [], totalBytes: 0, emptyCards: [{ id: "r-e1", name: "Kitchen" }] } });
    expect(dialog(PURGE)!.textContent).toContain("Nothing to purge: every reference with a picture or media file is used somewhere in this project.");
    expect(dialog(PURGE)!.querySelector(".prod-ref-purge-empty")!.textContent).toContain("1 unused card with no picture is left alone: purging it would free nothing.");
    expect(dialogButton(PURGE, /Move/)).toBeNull();
  });

  it("nothing happens before Confirm; Cancel and Escape just close", async () => {
    const calls = renderPurge();
    expect(calls.confirmed()).toBe(0);
    await click(dialogButton(PURGE, "Cancel"));
    expect([calls.confirmed(), calls.closed()]).toEqual([0, 1]);
    press("Escape", dialog(PURGE)!);
    expect([calls.confirmed(), calls.closed()]).toEqual([0, 2]);
  });

  it("Confirm is one explicit button that states the count", async () => {
    const calls = renderPurge();
    const confirm = dialogButton(PURGE, "Move 2 references to Trash");
    await click(confirm, "confirm");
    expect([calls.confirmed(), calls.closed()]).toEqual([1, 0]);
  });

  it("while the purge runs it can't be confirmed twice or closed", async () => {
    const calls = renderPurge({ busy: true });
    const confirm = dialogButton(PURGE, "Moving…")!;
    expect(confirm.disabled).toBe(true);
    expect(dialogButton(PURGE, "Cancel")!.disabled).toBe(true);
    press("Escape", dialog(PURGE)!);
    expect(calls.closed()).toBe(0);
  });

  it("with nothing unused there is nothing to confirm", () => {
    renderPurge({ preview: { ...PREVIEW, items: [], totalBytes: 0 } });
    expect(dialog(PURGE)!.textContent).toContain("Nothing to purge: every reference is used somewhere in this project.");
    expect(dialogButton(PURGE, /Move/)).toBeNull();
    expect(dialogButton(PURGE, "Close")).toBeTruthy();
  });

  it("one reference reads in the singular", () => {
    renderPurge({ preview: { ...PREVIEW, items: [PREVIEW.items[0]], totalBytes: 2048 } });
    expect(dialog(PURGE)!.querySelector(".prod-ref-purge-summary")!.textContent).toContain("1 reference is not used anywhere in this project, 2.0 KB in total.");
    expect(dialogButton(PURGE, "Move 1 reference to Trash")).toBeTruthy();
  });

  it("reports a failure in words and keeps the preview up", () => {
    renderPurge({ error: "Nothing was purged: the disk is full" });
    expect(dialog(PURGE)!.querySelector('[role="alert"]')!.textContent).toBe("Nothing was purged: the disk is full");
    expect(dialogButton(PURGE, "Move 2 references to Trash")!.disabled).toBe(false);
  });

  it("after a purge that skipped something, says what moved and what stayed, with the reason", async () => {
    const calls = renderPurge({ result: { purged: [{ id: "r-spare", name: "Spare" }], skipped: [{ id: "r-drone", name: "Drone test", reason: "now in use: wired into Shot 0100" }] } });
    const text = dialog(PURGE)!.textContent!;
    expect(text).toContain("Moved 1 reference to the Trash.");
    expect(text).toContain("1 reference was left alone:");
    expect(text).toContain("Drone test");
    expect(text).toContain("now in use: wired into Shot 0100");
    expect(dialogButton(PURGE, /Move/)).toBeNull();
    await click(dialogButton(PURGE, "Done"));
    expect(calls.closed()).toBe(1);
  });
});

// ---------------------------------------------------------------- the Trash dialog

const LISTING: ReferenceTrashListing = {
  dir: "trash/references",
  totalBytes: 2048 + 5 * 1024 * 1024,
  items: [
    { id: "item-b", refId: "r-drone", name: "Drone test", kind: "video", reason: "purge", deletedAt: "2026-12-16T10:05:00.000Z", sizeBytes: 5 * 1024 * 1024 },
    { id: "item-a", refId: "r-spare", name: "Spare", kind: "image", reason: "delete", deletedAt: "2026-12-16T10:00:00.000Z", sizeBytes: 2048, picturePath: "trash/references/item-a/spare.png" },
  ],
} as ReferenceTrashListing;

function renderTrash(over: Record<string, unknown> = {}): { restored: string[]; emptied: string[][]; closed: () => number; rerender: (next: Record<string, unknown>) => void } {
  const restored: string[] = [];
  const emptied: string[][] = [];
  let closed = 0;
  const props = (extra: Record<string, unknown>) => ({ prodId: "p-trash", listing: LISTING, onRestore: (id: string) => { restored.push(id); }, onEmpty: (ids: string[]) => { emptied.push(ids); }, onClose: () => { closed += 1; }, ...extra });
  mountInto(createElement(ReferenceTrashDialog, props(over) as never));
  const entry = mounted[mounted.length - 1];
  return { restored, emptied, closed: () => closed, rerender: (next) => act(() => { entry.root.render(createElement(ReferenceTrashDialog, props(next) as never)); }) };
}

describe("the Trash dialog", () => {
  it("shows the count, the total size and where the Trash lives", () => {
    renderTrash();
    const summary = dialog("Trash")!.querySelector(".prod-ref-trash-summary")!.textContent!;
    expect(summary).toContain("2 references");
    expect(summary).toContain(formatBytes(LISTING.totalBytes));
    expect(summary).toContain("trash/references");
    expect(listed("Trash", "Trashed references")).toEqual(["Drone test", "Spare"]);
    const rows = Array.from(dialog("Trash")!.querySelectorAll(".prod-ref-trash-list li")).map((li) => li.textContent ?? "");
    expect(rows[0]).toContain("Video · 5.0 MB · purged");
    expect(rows[1]).toContain("Image · 2.0 KB · deleted");
  });

  it("shows a trashed picture from where it now is on disk", () => {
    renderTrash();
    const img = dialog("Trash")!.querySelector(".prod-ref-trash-list img") as HTMLImageElement;
    expect(decodeURIComponent(img.getAttribute("src")!)).toContain("trash/references/item-a/spare.png");
    expect(decodeURIComponent(img.getAttribute("src")!)).toContain("p-trash");
  });

  it("Restore names the one item", async () => {
    const calls = renderTrash();
    const restore = Array.from(dialog("Trash")!.querySelectorAll<HTMLButtonElement>(".prod-ref-trash-list button"));
    expect(restore.map((b) => b.textContent?.trim())).toEqual(["Restore", "Restore"]);
    await click(restore[1]);
    expect(calls.restored).toEqual(["item-a"]);
    expect(calls.emptied).toEqual([]);
  });

  it("Empty Trash asks first: the count, the size, and that it cannot be undone", async () => {
    const calls = renderTrash();
    await click(dialogButton("Trash", /Empty Trash/));
    expect(calls.emptied, "nothing is deleted by opening the question").toEqual([]);
    const ask = dialog("Empty the Trash")!;
    expect(ask.querySelector("h3")!.textContent).toBe("Empty the Trash?");
    const warning = ask.querySelector(".prod-ref-trash-warning")!.textContent!;
    expect(warning).toBe(`This permanently deletes 2 references (${formatBytes(LISTING.totalBytes)}) from this project. It cannot be undone.`);

    await click(dialogButton("Empty the Trash", "Delete 2 references permanently"));
    expect(calls.emptied).toEqual([["item-b", "item-a"]]);
  });

  it("a replaced picture is listed as that, and counted apart from deleted references", async () => {
    const picture = { id: "item-p", refId: "r-hero", name: "Hero", kind: "image", deletedAt: "2026-12-17T10:00:00.000Z", reason: "picture", sizeBytes: 1024, picturePath: "trash/references/item-p/hero.png" } as const;
    const listing = { ...LISTING, items: [picture, ...LISTING.items], totalBytes: LISTING.totalBytes + 1024 };
    renderTrash({ listing });
    expect(dialog("Trash")!.querySelector(".prod-ref-trash-summary")!.textContent).toContain("2 references and 1 replaced picture");
    const row = dialog("Trash")!.querySelector(".prod-ref-trash-list li")!;
    expect(row.textContent).toContain("Hero");
    expect(row.textContent).toContain("Image · 1.0 KB · picture replaced");
    expect(row.querySelector("button")!.getAttribute("title")).toContain("as a reference of its own");
    await click(dialogButton("Trash", /Empty Trash/));
    expect(dialog("Empty the Trash")!.querySelector(".prod-ref-trash-warning")!.textContent).toBe(`This permanently deletes 2 references and 1 replaced picture (${formatBytes(listing.totalBytes)}) from this project. It cannot be undone.`);
    expect(dialogButton("Empty the Trash", "Delete 2 references and 1 replaced picture permanently")).toBeTruthy();
    expect(trashCountWords([picture])).toBe("1 replaced picture");
    expect(trashCountWords([picture, picture])).toBe("2 replaced pictures");
    expect(trashCountWords(LISTING.items)).toBe("2 references");
  });

  it("Cancel and Escape back out of the question without deleting or closing the Trash", async () => {
    const calls = renderTrash();
    await click(dialogButton("Trash", /Empty Trash/));
    await click(dialogButton("Empty the Trash", "Cancel"));
    expect(dialog("Empty the Trash")).toBeNull();
    expect(dialog("Trash")).toBeTruthy();

    await click(dialogButton("Trash", /Empty Trash/));
    press("Escape", dialog("Empty the Trash")!);
    expect(dialog("Empty the Trash")).toBeNull();
    expect(dialog("Trash")).toBeTruthy();
    expect([calls.emptied.length, calls.closed()]).toEqual([0, 0]);
  });

  it("the question deletes exactly what it counted, and ends when the Trash changes under it", async () => {
    const calls = renderTrash();
    await click(dialogButton("Trash", /Empty Trash/));
    // The Trash is re-read (say an undo put one back) while the question is up.
    calls.rerender({ listing: { ...LISTING, items: [LISTING.items[0]], totalBytes: LISTING.items[0].sizeBytes } });
    expect(dialog("Empty the Trash"), "a stale count is never confirmed").toBeNull();
    expect(listed("Trash", "Trashed references")).toEqual(["Drone test"]);
    expect(calls.emptied).toEqual([]);
  });

  it("an empty Trash says so and has nothing to empty", () => {
    renderTrash({ listing: { dir: "trash/references", totalBytes: 0, items: [] } });
    expect(dialog("Trash")!.textContent).toContain("The Trash is empty.");
    expect(dialogButton("Trash", /Empty Trash/)!.disabled).toBe(true);
  });

  it("while an item is restoring, nothing else can be started", () => {
    const calls = renderTrash({ busyId: "item-a" });
    const buttons = Array.from(dialog("Trash")!.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.every((b) => b.disabled)).toBe(true);
    expect(buttons.map((b) => b.textContent?.trim())).toContain("Restoring…");
    press("Escape", dialog("Trash")!);
    expect(calls.closed()).toBe(0);
  });

  it("a failure is shown in the dialog", () => {
    renderTrash({ error: "Couldn't restore it: That item is no longer in the Trash." });
    expect(dialog("Trash")!.querySelector('[role="alert"]')!.textContent).toBe("Couldn't restore it: That item is no longer in the Trash.");
  });
});

// ---------------------------------------------------------------- the page, over the real Trash

let prod: ProductionFile;
let id: string;
let seq = 0;
/** Every whole-document save the page itself sent (main's own saves are not here). */
const savesFromRenderer: Production[] = [];

const abs = (rel: string): string => assetPath(prod, rel);
const onDisk = (rel: string): boolean => fs.existsSync(abs(rel));
const read = (rel: string): string => fs.readFileSync(abs(rel), "utf8");
function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.writeFileSync(abs(rel), content, "utf8");
}
const doc = (): ProductionFile => loadProduction(id)!;
const trashFolders = (): string[] => {
  try { return fs.readdirSync(abs("trash/references")); } catch { return []; }
};
/** Every file under the project Trash, by name. */
const trashedFiles = (): string[] => trashFolders().flatMap((f) => fs.readdirSync(abs(`trash/references/${f}`)).filter((n) => n !== "item.json")).sort();
const wire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const noEmit = (): void => {};

/** `window.cascade` as the page sees it, each call doing what the main
 *  handler does (`main/index.ts`): load, act, save (rolling the file moves
 *  back if the save fails), answer with the saved document. */
const RED_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
/** Make the delete's usage check fail, as an unreadable store makes it. */
let deleteCheckFails = false;
function cascadeOverMain(): Record<string, unknown> {
  const load = (pid: string): ProductionFile => {
    const p = loadProduction(pid);
    if (!p) throw new Error("Production not found.");
    return p;
  };
  const save = (p: ProductionFile, rollback: () => string[]): void => saveOrRollBack(() => saveProduction(p), rollback);
  return {
    boardThumbnail: async () => null,
    showImageMenu: async () => {},
    videoModelOptions: async () => null,
    videoEndFrameModels: async () => [],
    getOpenArtCredits: async () => null,
    listProductions: async () => [wire(doc().meta)],
    onProductionEvent: () => () => {},
    onBoardExternalUpdate: () => () => {},
    onReferencesExternalUpdate: () => () => {},
    checkExternalEdits: async () => {},
    loadProduction: async (pid: string) => wire(load(pid)),
    saveProduction: async (p: Production) => { savesFromRenderer.push(wire(p)); return wire(p); },
    removeReferenceFile: async () => {},
    getMcpStatus: async () => [],
    listOpenArtModels: async () => [],
    getMediaProvider: async () => "openart",
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    listModels: async () => [],
    getSettings: async () => ({}),
    getBoardPrompt: async () => "",
    updateBoardPrompt: async () => null,
    deleteReference: async (pid: string, refId: string) => {
      const p = load(pid);
      const done = trashReferences(p, [refId], noEmit);
      save(p, done.rollback);
      return wire(p);
    },
    // The picker hands back a picture; the handler replaces, saves, then trashes what was replaced.
    pickReferenceImage: async () => `data:image/png;base64,${RED_PNG.toString("base64")}`,
    setReferenceImage: async (pid: string, refId: string, dataUrl: string) => {
      const p = load(pid);
      const before = structuredClone((p.references ?? []).find((r) => r.id === refId)!);
      const { replaced } = setReferenceImage(p, refId, Buffer.from(dataUrl.split(",")[1], "base64"), () => ({ isEmpty: () => false }), reservedReferencePaths(p));
      saveProduction(p);
      if (replaced) trashReplacedPicture(p, before);
      return wire(p);
    },
    referenceDeleteReasons: async (pid: string, refId: string) => {
      if (deleteCheckFails) throw new Error("Couldn't read the Image Suite to check which references it uses, so nothing was purged.");
      return referenceDeleteReasons(load(pid), [], refId);
    },
    referencePurgePreview: async (pid: string) => wire(planReferencePurge(load(pid), [])),
    purgeReferences: async (pid: string, refIds: string[]) => {
      const p = load(pid);
      const done = purgeReferences(p, refIds, [], noEmit);
      if (done.purged.length) save(p, done.rollback);
      return wire({ production: p, purged: done.purged, skipped: done.skipped, trash: listReferenceTrash(p) });
    },
    listReferenceTrash: async (pid: string) => wire(listReferenceTrash(load(pid))),
    restoreReferenceFromTrash: async (pid: string, itemId: string) => {
      const p = load(pid);
      const done = restoreReferenceFromTrash(p, itemId, noEmit);
      save(p, done.rollback);
      dropTrashItem(p, itemId);
      return wire({ production: p, refId: done.ref.id, name: done.ref.name, trash: listReferenceTrash(p) });
    },
    emptyReferenceTrash: async (pid: string, itemIds: string[]) => {
      const p = load(pid);
      const done = emptyReferenceTrash(p, itemIds);
      return wire({ ...done, trash: listReferenceTrash(p) });
    },
  };
}

const PAGE_REFS: CustomRef[] = [
  { id: "ref-hero", name: "Hero", imagePath: "references/hero.png", shotIds: [] },
  { id: "ref-clip", name: "Car pass", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
  { id: "ref-mood", name: "Mood", imagePath: "references/mood.png", shotIds: [] },
  { id: "ref-cut", name: "Cutaway", media: "video", mediaPath: "references/cutaway.mp4", shotIds: [] },
  { id: "ref-spare", name: "Spare", imagePath: "references/spare.png", shotIds: [] },
  { id: "ref-loose", name: "Loose clip", media: "video", mediaPath: "references/loose-clip.mp4", shotIds: [] },
  { id: "ref-old", name: "Old pick", imagePath: "references/old-pick.png", shotIds: [] },
];
const FILES: Record<string, string> = {
  "references/hero.png": "HERO-PICTURE",
  "references/car-pass.mp4": "CAR-PASS-CLIP-BYTES",
  "references/mood.png": "MOODBOARD-PICTURE",
  "references/cutaway.mp4": "CUTAWAY-ON-THE-TIMELINE",
  "references/spare.png": "SPARE",
  "references/loose-clip.mp4": "LOOSE-CLIP-BYTES!",
  "references/old-pick.png": "OLD-PICK",
};

async function openDesignPage(): Promise<HTMLElement> {
  W.cascade = cascadeOverMain();
  const host = mountInto(createElement(Fragment, null, createElement(ProductionWorkspace, {}), createElement(ConfirmHost)));
  await flush();
  await click(host.querySelector(".prod-card-open"), "open the production");
  await waitFor("the Design page's references", () => tiles(host).length > 0);
  await waitFor("the Trash count", () => /\(\d/.test(host.querySelector(".prod-ref-trash-btn")?.textContent ?? ""));
  return host;
}
const trashLabel = (host: HTMLElement): string => host.querySelector(".prod-ref-trash-btn")?.textContent?.trim() ?? "";
async function deleteTile(host: HTMLElement, name: string): Promise<void> {
  await click(tileNamed(host, name).querySelector(".prod-ref-del"), `delete ${name}`);
}

describe("the Design page over the real purge and Trash", () => {
  beforeEach(() => {
    fs.mkdirSync(prodParent, { recursive: true });
    installProductionHistory();
    resetProductionHistoryForTests();
    resetReferenceTrashForTests();
    savesFromRenderer.length = 0;
    deleteCheckFails = false;
    prod = newProduction(`TrashUi ${++seq}`, prodParent);
    id = prod.meta.id;
    for (const [rel, content] of Object.entries(FILES)) write(rel, content);
    const p = loadProduction(id)!;
    p.currentStep = 2;
    p.references = PAGE_REFS.map((r) => ({ ...r }));
    // Hero is cited, Car pass is attached to the shot, Mood sits on the
    // moodboard, Cutaway plays on the animatic timeline (all four carry the
    // icon); Old pick is cited only in a stashed prompt (no icon, but purge
    // keeps it); Spare and Loose clip are used nowhere.
    p.scenes = [{ number: 1, title: "One", shots: [{ id: "s1", number: "0100", audio: "", visual: "", prompt: "@[Hero] walks in.", refIds: ["ref-clip"] }] }] as never;
    p.moodboard = { version: 1, nodes: [{ refId: "ref-mood", x: 0, y: 0, w: 10, h: 10, z: 1 }], viewport: { x: 0, y: 0, zoom: 1 } };
    p.timeline = { version: 1, tracks: [{ id: "v1", kind: "video", name: "Video" }], clips: [{ id: "k1", trackId: "v1", sourceKind: "video", srcRel: "references/cutaway.mp4", timelineStartSec: 0, sourceInSec: 0, sourceOutSec: 1 }] } as never;
    p.promptOverrides = { "0100": "@[Old pick] from the first draft." };
    saveProduction(p);
    expect(doc().timeline?.clips.map((c) => c.srcRel)).toContain("references/cutaway.mp4");
    expect(doc().promptOverrides).toEqual({ "0100": "@[Old pick] from the first draft." });
  });

  it("opens with every reference, the icon on the four in use, and an empty Trash", async () => {
    const host = await openDesignPage();
    expect(tileNames(host)).toEqual(PAGE_REFS.map((r) => r.name));
    expect(tiles(host).filter(hasIcon).map(nameOf)).toEqual(["Hero", "Car pass", "Mood", "Cutaway"]);
    expect(trashLabel(host)).toBe("Trash (0)");
  });

  it("filters to unused videos: only video references without the icon", async () => {
    const host = await openDesignPage();
    await click(radio(host, "Media type", "Videos"));
    await click(radio(host, "Usage", "Unused"));
    // Cutaway plays on the animatic timeline: it carries the icon, so it is not here.
    expect(tileNames(host)).toEqual(["Loose clip"]);
    expect(tiles(host).some(hasIcon)).toBe(false);
    await click(radio(host, "Usage", "Used"));
    expect(tileNames(host)).toEqual(["Car pass", "Cutaway"]);
    expect(tiles(host).every(hasIcon)).toBe(true);
  });

  it("purge: the preview names exactly the references used nowhere, and nothing moves before Confirm", async () => {
    const host = await openDesignPage();
    await click(host.querySelector(".prod-ref-purge-btn"));
    await waitFor("the preview", () => listed(PURGE, "References that will be purged").length > 0);
    expect(listed(PURGE, "References that will be purged")).toEqual(["Spare", "Loose clip"]);
    const total = FILES["references/spare.png"].length + FILES["references/loose-clip.mp4"].length;
    const summary = dialog(PURGE)!.querySelector(".prod-ref-purge-summary")!.textContent!;
    expect(summary).toContain("2 references");
    expect(summary).toContain(formatBytes(total));
    // Old pick looks unused in the panel; the preview says why it stays.
    expect(listed(PURGE, "References kept by the wider check")).toEqual(["Old pick"]);
    expect(dialog(PURGE)!.querySelector(".prod-ref-purge-kept")!.textContent).toMatch(/stashed shot prompt/);

    // Nothing has been removed: not from the panel, the document or the disk.
    expect(tileNames(host)).toEqual(PAGE_REFS.map((r) => r.name));
    expect((doc().references ?? []).map((r) => r.name)).toEqual(PAGE_REFS.map((r) => r.name));
    for (const rel of Object.keys(FILES)) expect(onDisk(rel), rel).toBe(true);
    expect(trashFolders()).toEqual([]);

    // Cancel leaves it that way.
    await click(dialogButton(PURGE, "Cancel"));
    expect(dialog(PURGE)).toBeNull();
    expect(trashFolders()).toEqual([]);
    expect(tileNames(host)).toHaveLength(PAGE_REFS.length);
  });

  it("purge, confirmed: the files are in the Trash folder, the references are gone, the moodboard's one survives", async () => {
    const host = await openDesignPage();
    await click(host.querySelector(".prod-ref-purge-btn"));
    await waitFor("the preview", () => !!dialogButton(PURGE, "Move 2 references to Trash"));
    await click(dialogButton(PURGE, "Move 2 references to Trash"));
    await waitFor("the purge to finish", () => dialog(PURGE) === null);

    expect(tileNames(host)).toEqual(["Hero", "Car pass", "Mood", "Cutaway", "Old pick"]);
    expect((doc().references ?? []).map((r) => r.name)).toEqual(["Hero", "Car pass", "Mood", "Cutaway", "Old pick"]);
    expect(onDisk("references/spare.png")).toBe(false);
    expect(onDisk("references/loose-clip.mp4")).toBe(false);
    expect(trashedFiles()).toEqual(["loose-clip.mp4", "spare.png"]);
    // Kept: the moodboard's reference, the timeline's clip, the cited and attached ones.
    expect(read("references/mood.png")).toBe("MOODBOARD-PICTURE");
    expect(read("references/cutaway.mp4")).toBe("CUTAWAY-ON-THE-TIMELINE");
    expect(doc().moodboard!.nodes.map((n) => n.refId)).toEqual(["ref-mood"]);
    const total = FILES["references/spare.png"].length + FILES["references/loose-clip.mp4"].length;
    expect(trashLabel(host)).toBe(`Trash (2 · ${formatBytes(total)})`);

    // Purging again finds nothing.
    await click(host.querySelector(".prod-ref-purge-btn"));
    await waitFor("the second preview", () => /Nothing to purge/.test(dialog(PURGE)?.textContent ?? ""));
    expect(dialogButton(PURGE, /Move/)).toBeNull();
  });

  it("delete one reference, then restore it from the Trash: it is back in the panel with its file", async () => {
    const host = await openDesignPage();
    await deleteTile(host, "Spare");
    await waitFor("Spare to leave the panel", () => !tileNames(host).includes("Spare"));
    expect(document.querySelector(".confirm-layer"), "an unused reference deletes in one click").toBeNull();
    expect(onDisk("references/spare.png")).toBe(false);
    expect(trashedFiles()).toEqual(["spare.png"]);
    await waitFor("the Trash count", () => trashLabel(host) === `Trash (1 · ${formatBytes(5)})`);

    await click(host.querySelector(".prod-ref-trash-btn"));
    await waitFor("the Trash list", () => listed("Trash", "Trashed references").length === 1);
    expect(listed("Trash", "Trashed references")).toEqual(["Spare"]);
    await click(dialog("Trash")!.querySelector(".prod-ref-trash-list button"), "Restore");
    await waitFor("Spare to come back", () => tileNames(host).includes("Spare"));

    expect(tileNames(host).sort()).toEqual(PAGE_REFS.map((r) => r.name).sort());
    expect(read("references/spare.png")).toBe("SPARE");
    expect(trashFolders()).toEqual([]);
    const back = (doc().references ?? []).find((r) => r.name === "Spare")!;
    expect(back).toMatchObject({ id: "ref-spare", imagePath: "references/spare.png" });
    expect(trashLabel(host)).toBe("Trash (0)");
    expect(dialog("Trash")!.textContent).toContain("The Trash is empty.");
    // It works: the restored tile shows its picture from the references folder again.
    const img = tileNamed(host, "Spare").querySelector("img") as HTMLImageElement | null;
    expect(decodeURIComponent(img?.getAttribute("src") ?? "")).toContain("references/spare.png");
    // ...and can be deleted again like any other reference.
    await click(dialogButton("Trash", "Close"));
    await deleteTile(host, "Spare");
    await waitFor("Spare to leave again", () => !tileNames(host).includes("Spare"));
    expect(trashedFiles()).toEqual(["spare.png"]);
  });

  it("deleting a reference that is in use asks first and says it goes to the Trash", async () => {
    const host = await openDesignPage();
    await deleteTile(host, "Hero");
    const ask = document.querySelector(".confirm-layer")!;
    expect(ask, "the in-use question").toBeTruthy();
    expect(ask.textContent).toContain("It's in use — wired into Shot 0100 · tagged in Shot 0100. Deleting it removes it from those places, or leaves them without it.");
    expect(ask.textContent).toContain("The reference moves to the Trash");
    expect(ask.textContent).toContain("can be restored from there");
    expect(ask.textContent).not.toContain("can't be undone");
    expect(ask.textContent).not.toContain("couldn't check");
    expect(onDisk("references/hero.png"), "nothing moves before the answer").toBe(true);
    await click(ask.querySelector(".danger"), "Delete anyway");
    await waitFor("Hero to leave the panel", () => !tileNames(host).includes("Hero"));
    expect(trashedFiles()).toEqual(["hero.png"]);
  });

  it("a clip used only on the animatic timeline no longer deletes without a question", async () => {
    const host = await openDesignPage();
    await deleteTile(host, "Cutaway");
    await waitFor("the question", () => !!document.querySelector(".confirm-layer"));
    const ask = document.querySelector(".confirm-layer")!;
    expect(ask.textContent).toContain("It's in use — on the animatic timeline.");
    expect(onDisk("references/cutaway.mp4")).toBe(true);
    await click(Array.from(ask.querySelectorAll("button")).find((b) => !b.classList.contains("danger")), "Cancel");
    expect(tileNames(host)).toContain("Cutaway");
    expect(trashFolders()).toEqual([]);
  });

  it("a reference without the icon that purge would keep is asked about too, with the reason", async () => {
    const host = await openDesignPage();
    expect(hasIcon(tileNamed(host, "Old pick"))).toBe(false);
    await deleteTile(host, "Old pick");
    await waitFor("the question", () => !!document.querySelector(".confirm-layer"));
    const ask = document.querySelector(".confirm-layer")!;
    expect(ask.textContent).toContain("It's in use — cited in a stashed shot prompt.");
    await click(ask.querySelector(".danger"), "Delete anyway");
    await waitFor("Old pick to leave the panel", () => !tileNames(host).includes("Old pick"));
    expect(trashedFiles()).toEqual(["old-pick.png"]);
  });

  it("when the usage check can't be made the delete still asks, and says the check failed", async () => {
    const host = await openDesignPage();
    deleteCheckFails = true;
    await deleteTile(host, "Spare");
    await waitFor("the question", () => !!document.querySelector(".confirm-layer"));
    const ask = document.querySelector(".confirm-layer")!;
    expect(ask.textContent).toContain("Cascade couldn't check every place it might be used (Couldn't read the Image Suite");
    expect(ask.textContent).not.toContain("It's in use");
    expect(onDisk("references/spare.png"), "nothing moves before the answer").toBe(true);
    // With the icon's verdict to go on, it names that as well.
    await click(Array.from(ask.querySelectorAll("button")).find((b) => !b.classList.contains("danger")), "Cancel");
    await deleteTile(host, "Hero");
    await waitFor("the second question", () => /Delete Hero/.test(document.querySelector(".confirm-layer")?.textContent ?? ""));
    const second = document.querySelector(".confirm-layer")!.textContent!;
    expect(second).toContain("It's in use — wired into Shot 0100 · tagged in Shot 0100.");
    expect(second).toContain("couldn't check every place");
    expect(tileNames(host)).toEqual(PAGE_REFS.map((r) => r.name));
  });

  it("a second click while the delete is still checking does not ask twice or delete twice", async () => {
    const host = await openDesignPage();
    const del = tileNamed(host, "Hero").querySelector<HTMLButtonElement>(".prod-ref-del")!;
    act(() => { del.click(); del.click(); });
    await waitFor("the question", () => !!document.querySelector(".confirm-layer"));
    await flush(20);
    expect(document.querySelectorAll(".confirm-layer .danger")).toHaveLength(1);
  });

  it("Empty Trash permanently removes the files, only after the confirmation", async () => {
    const host = await openDesignPage();
    await deleteTile(host, "Spare");
    await waitFor("Spare to leave the panel", () => !tileNames(host).includes("Spare"));
    await deleteTile(host, "Loose clip");
    await waitFor("Loose clip to leave the panel", () => !tileNames(host).includes("Loose clip"));
    const total = FILES["references/spare.png"].length + FILES["references/loose-clip.mp4"].length;
    await waitFor("the Trash count", () => trashLabel(host) === `Trash (2 · ${formatBytes(total)})`);

    await click(host.querySelector(".prod-ref-trash-btn"));
    await waitFor("the Trash list", () => listed("Trash", "Trashed references").length === 2);
    await click(dialogButton("Trash", /Empty Trash/));
    expect(dialog("Empty the Trash")!.querySelector(".prod-ref-trash-warning")!.textContent)
      .toBe(`This permanently deletes 2 references (${formatBytes(total)}) from this project. It cannot be undone.`);
    expect(trashedFiles(), "asking deletes nothing").toEqual(["loose-clip.mp4", "spare.png"]);

    await click(dialogButton("Empty the Trash", "Delete 2 references permanently"));
    await waitFor("the Trash to empty", () => trashLabel(host) === "Trash (0)");
    expect(trashFolders()).toEqual([]);
    expect(onDisk("references/spare.png")).toBe(false);
    expect(onDisk("references/loose-clip.mp4")).toBe(false);
    // The panel and every other reference's file are untouched.
    expect(tileNames(host)).toEqual(["Hero", "Car pass", "Mood", "Cutaway", "Old pick"]);
    for (const rel of ["references/hero.png", "references/car-pass.mp4", "references/mood.png", "references/cutaway.mp4", "references/old-pick.png"]) expect(onDisk(rel), rel).toBe(true);
    expect(dialog("Trash")!.textContent).toContain("The Trash is empty.");
  });

  it("replacing a card's picture puts the old one in the Trash, and Restore brings it back as its own reference", async () => {
    const host = await openDesignPage();
    await click(tileNamed(host, "Spare").querySelector(".prod-ref-replace"), "replace Spare's picture");
    await waitFor("the Trash count", () => trashLabel(host) === `Trash (1 · ${formatBytes(5)})`);
    expect(trashedFiles(), "the replaced picture is in the Trash, not deleted").toEqual(["spare.png"]);
    expect(read(`trash/references/${trashFolders()[0]}/spare.png`)).toBe("SPARE");
    expect(tileNames(host), "the card is still in the panel").toEqual(PAGE_REFS.map((r) => r.name));
    const now = (doc().references ?? []).find((r) => r.id === "ref-spare")!.imagePath!;
    expect(now).not.toBe("references/spare.png");
    expect(fs.readFileSync(abs(now)).equals(RED_PNG)).toBe(true);

    await click(host.querySelector(".prod-ref-trash-btn"));
    await waitFor("the Trash list", () => listed("Trash", "Trashed references").length === 1);
    expect(dialog("Trash")!.querySelector(".prod-ref-trash-summary")!.textContent).toContain("1 replaced picture");
    expect(dialog("Trash")!.querySelector(".prod-ref-trash-list li")!.textContent).toContain("picture replaced");
    await click(dialog("Trash")!.querySelector(".prod-ref-trash-list button"), "Restore");
    await waitFor("the picture to come back", () => tileNames(host).includes("Spare.001"));
    expect(read("references/spare.png")).toBe("SPARE");
    expect(fs.readFileSync(abs(now)).equals(RED_PNG), "the card keeps the picture it has now").toBe(true);
    expect(trashFolders()).toEqual([]);
    expect(trashLabel(host)).toBe("Trash (0)");
    expect(savesFromRenderer, "main's saves are the only ones").toEqual([]);
  });

  it("the Trash is on disk: closing and reopening the project still shows it", async () => {
    let host = await openDesignPage();
    await deleteTile(host, "Loose clip");
    await waitFor("Loose clip to leave the panel", () => !tileNames(host).includes("Loose clip"));
    await unmountAll();
    // A new session: nothing in memory, only what the project folder holds.
    resetProductionLoadCacheForTests();
    resetProductionHistoryForTests();
    resetReferenceTrashForTests();

    host = await openDesignPage();
    expect(tileNames(host)).not.toContain("Loose clip");
    expect(trashLabel(host)).toBe(`Trash (1 · ${formatBytes(FILES["references/loose-clip.mp4"].length)})`);
    await click(host.querySelector(".prod-ref-trash-btn"));
    await waitFor("the Trash list", () => listed("Trash", "Trashed references").length === 1);
    await click(dialog("Trash")!.querySelector(".prod-ref-trash-list button"), "Restore");
    await waitFor("Loose clip to come back", () => tileNames(host).includes("Loose clip"));
    expect(read("references/loose-clip.mp4")).toBe("LOOSE-CLIP-BYTES!");
  });

  it("none of this writes the document from the page: main's saves are the only ones", async () => {
    const host = await openDesignPage();
    await deleteTile(host, "Spare");
    await waitFor("Spare to leave the panel", () => !tileNames(host).includes("Spare"));
    await click(radio(host, "Media type", "Videos"));
    await click(radio(host, "Usage", "Unused"));
    await flush(20);
    expect(savesFromRenderer).toHaveLength(0);
  });

  it("an edit on a tile the delete never redrew does not write the deleted reference back", async () => {
    // Hero sits in its own category: deleting Spare (Uncategorized) leaves
    // Hero's tile, and the callbacks it was drawn with, exactly as they were.
    const p = loadProduction(id)!;
    p.referenceCategories = [{ id: "cat-cast", name: "Cast" }];
    p.references = (p.references ?? []).map((r) => (r.id === "ref-hero" ? { ...r, categoryId: "cat-cast" } : r));
    saveProduction(p);

    const host = await openDesignPage();
    await deleteTile(host, "Spare");
    await waitFor("Spare to leave the panel", () => !tileNames(host).includes("Spare"));

    const purpose = tileNamed(host, "Hero").querySelector("select.prod-ref-purpose") as HTMLSelectElement;
    expect(purpose, "Hero's purpose picker").toBeTruthy();
    await act(async () => {
      purpose.value = "environment";
      purpose.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor("the purpose to be saved", () => savesFromRenderer.length > 0);

    const sent = savesFromRenderer[savesFromRenderer.length - 1];
    expect((sent.references ?? []).find((r) => r.id === "ref-hero")?.purpose).toBe("environment");
    expect((sent.references ?? []).map((r) => r.name), "the list the page saved").not.toContain("Spare");
    expect(tileNames(host), "the panel").not.toContain("Spare");
  });
});
