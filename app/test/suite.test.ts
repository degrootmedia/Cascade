/**
 * Image Suite tests: the session validator (path confinement + cap pruning),
 * the atomic session store round-trip, and the IPC-boundary path rejection.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-suite-${process.pid}-${Date.now()}` };
});

vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import {
  draftFromSuiteEntry,
  emptySuiteSession,
  isProductionRelative,
  normalizeSuiteSession,
  pruneSuiteSession,
  SUITE_ENTRY_CAP,
  suiteSourceParentId,
  suiteEntryState,
  newSuiteEntryId,
  SUITE_ENTRY_ID,
  type SuiteEntry,
} from "../src/shared/ipc/suite.js";
import {
  loadSuiteSession,
  saveSuiteSession,
  saveSuitePageState,
  removeSuiteEntry,
  upsertSuiteEntry,
  uniqueSuiteRel,
  imageExtFor,
  assertSuiteSessionWritable,
  onSuiteEntriesChanged,
  SuiteSessionUnreadableError,
} from "../src/main/suite.js";
import { validateIpcArgs } from "../src/shared/ipc-schemas.js";

function entry(id: string, overrides: Partial<SuiteEntry> = {}): SuiteEntry {
  return {
    id,
    parentId: null,
    kind: "generate",
    createdAt: new Date(1700000000000 + Number(id.replace(/\D/g, "")) * 1000).toISOString(),
    model: "openart:foo",
    resolution: "1k",
    prompt: "a test image",
    promptRefs: [],
    outputPath: `out/suite/${id}.png`,
    refIds: [],
    ...overrides,
  };
}

beforeEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});
afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("isProductionRelative", () => {
  it("accepts nested production-relative paths", () => {
    expect(isProductionRelative("out/suite/a.png")).toBe(true);
    expect(isProductionRelative("references/ref 1.jpg")).toBe(true);
  });
  it("rejects traversal, absolute, and drive-letter paths", () => {
    expect(isProductionRelative("../secrets.png")).toBe(false);
    expect(isProductionRelative("out/../../etc/passwd")).toBe(false);
    expect(isProductionRelative("/etc/passwd")).toBe(false);
    expect(isProductionRelative("C:/Windows/x.png")).toBe(false);
    expect(isProductionRelative("")).toBe(false);
    expect(isProductionRelative("a\0b")).toBe(false);
  });
});

describe("draftFromSuiteEntry (exact replay)", () => {
  it("copies the entry verbatim: prompt, model, refs, style, params", () => {
    const e = entry("1", {
      prompt: "Style: ink wash\n\na hero @[Gandalf]",
      styleId: "st1",
      aspectRatio: "4:3",
      refIds: ["r1", "r2"],
      params: { quality: "high" },
    });
    expect(draftFromSuiteEntry(e)).toEqual({
      mode: "generate",
      prompt: "Style: ink wash\n\na hero @[Gandalf]",
      model: "openart:foo",
      resolution: "1k",
      refIds: ["r1", "r2"],
      aspectRatio: "4:3",
      styleId: "st1",
      params: { quality: "high" },
    });
  });

  it("leaves absent optionals absent so a previous draft can't leak in", () => {
    const d = draftFromSuiteEntry(entry("2"));
    expect(d.aspectRatio).toBeUndefined();
    expect(d.sourceRefId).toBeUndefined();
    expect(d.sourcePath).toBeUndefined();
    expect(d.styleId).toBeUndefined();
    expect(d.params).toBeUndefined();
  });

  it("keeps an edit entry's source mutually exclusive and style-free", () => {
    const d = draftFromSuiteEntry(entry("3", { kind: "edit", prompt: "Style: ink wash\n\nbrighten it", sourcePath: "boards/0100/f.png", styleId: "st1" }));
    expect(d.prompt).toBe("brighten it");
    expect(d.mode).toBe("edit");
    expect(d.sourcePath).toBe("boards/0100/f.png");
    expect(d.sourceRefId).toBeUndefined();
    expect(d.styleId).toBeUndefined();
  });
});

describe("normalizeSuiteSession", () => {
  it("drops entries whose paths escape the production root", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1"), entry("2", { outputPath: "../evil.png" }), entry("3")],
      selectedId: "2",
      draft: { mode: "edit", prompt: "hi", model: "m", resolution: "1k", refIds: [] },
    });
    expect(s.entries.map((e) => e.id)).toEqual(["1", "3"]);
    // A selection pointing at a dropped entry resets.
    expect(s.selectedId).toBeNull();
    expect(s.draft.mode).toBe("edit");
  });

  it("returns an empty session for garbage input", () => {
    expect(normalizeSuiteSession(null)).toEqual(emptySuiteSession());
    expect(normalizeSuiteSession("nope")).toEqual(emptySuiteSession());
  });

  it("preserves the upscale mode on entries and the draft", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { kind: "upscale", sourcePath: "boards/0100/frame.jpg", prompt: "" })],
      selectedId: "1",
      draft: { mode: "upscale", prompt: "", model: "higgsfield-cli:bytedance_image_upscale", resolution: "4k", refIds: [] },
    });
    expect(s.entries[0].kind).toBe("upscale");
    expect(s.draft.mode).toBe("upscale");
  });

  it("carries a generate style id on the draft and entries", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { styleId: "st1" }), entry("2", { styleId: "" })],
      selectedId: "1",
      draft: { mode: "generate", prompt: "hi", model: "m", resolution: "1k", refIds: [], styleId: "st2" },
    });
    expect(s.entries[0].styleId).toBe("st1");
    expect(s.entries[1].styleId).toBeUndefined();
    expect(s.draft.styleId).toBe("st2");
  });

  it("carries sourcePath only when production-relative", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { sourcePath: "boards/0100/frame.jpg" }), entry("2", { sourcePath: "../x.jpg" })],
      selectedId: null,
      draft: { mode: "edit", prompt: "", model: "", resolution: "1k", refIds: [], sourcePath: "../draft.jpg" },
    });
    expect(s.entries[0].sourcePath).toBe("boards/0100/frame.jpg");
    expect(s.entries[1].sourcePath).toBeUndefined();
    expect(s.draft.sourcePath).toBeUndefined();
  });
});

describe("pending suite entries", () => {
  const receipt = { historyId: "hist-123", prompt: "a test image", model: "m1", resolution: "1k", aspectRatio: "16:9", at: "2026-10-16T00:00:00.000Z", refHashes: ["abc"], refUrls: ["https://cdn.example/ref.png"] };

  it("keeps a pending entry with no output file yet, receipt intact", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { outputPath: "", pending: receipt })],
      selectedId: "1",
      draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] },
    });
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].outputPath).toBe("");
    expect(s.entries[0].pending).toMatchObject({ historyId: "hist-123", model: "m1", refHashes: ["abc"] });
    expect(s.selectedId).toBe("1");
  });

  it("still drops a finished entry with an escaping path, pending or not", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { outputPath: "../evil.png", pending: receipt }), entry("2", { outputPath: "" })],
      selectedId: null,
      draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] },
    });
    expect(s.entries).toEqual([]);
  });

  it("drops a receipt with neither job id nor URL (unreclaimable)", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [entry("1", { pending: { prompt: "x", model: "m", at: "2026-10-16T00:00:00.000Z" } })],
      selectedId: null,
      draft: { mode: "generate", prompt: "", model: "", resolution: "1k", refIds: [] },
    });
    expect(s.entries[0].pending).toBeUndefined();
    expect(s.entries[0].outputPath).toBe("out/suite/1.png");
  });

  it("round-trips a pending entry through the on-disk store", () => {
    saveSuiteSession("prod-p", {
      version: 1,
      entries: [entry("9", { outputPath: "", pending: receipt })],
      selectedId: "9",
      draft: emptySuiteSession().draft,
    });
    const back = loadSuiteSession("prod-p");
    expect(back.entries).toHaveLength(1);
    expect(back.entries[0].pending?.historyId).toBe("hist-123");
    expect(back.entries[0].outputPath).toBe("");
  });

  // Found by review, 2026-12-17: the receipt's options were dropped on the way to disk, so a picture fetched
  // later was priced as the model's defaults (a 4-image job recorded as one).
  it("the options the job was sent with stay on the receipt: a later fetch is priced with them", () => {
    const params = { batch_size: "4", seed: 7, hd: true, tags: ["a", "b"], nested: { no: 1 }, nothing: null };
    saveSuiteSession("prod-params", {
      version: 1,
      entries: [entry("9", { outputPath: "", pending: { ...receipt, params } as never })],
      selectedId: null,
      draft: emptySuiteSession().draft,
    });
    expect(loadSuiteSession("prod-params").entries[0].pending?.params).toEqual({ batch_size: "4", seed: 7, hd: true, tags: ["a", "b"] });
  });

  it("'already paid' is kept beside a receipt only: a finished or failed entry never carries it", () => {
    const s = normalizeSuiteSession({
      version: 1,
      entries: [
        entry("held", { outputPath: "", pending: receipt, paid: true }),
        entry("done", { paid: true }),
        entry("dead", { outputPath: "", error: "no", paid: true }),
        entry("odd", { outputPath: "", pending: receipt, paid: "yes" as never }),
      ],
      selectedId: null,
      draft: emptySuiteSession().draft,
    });
    expect(s.entries.map((e) => [e.id, e.paid])).toEqual([["held", true], ["done", undefined], ["dead", undefined], ["odd", undefined]]);
  });
});

describe("pruneSuiteSession", () => {
  it("drops oldest leaf entries down to the cap", () => {
    const entries = Array.from({ length: SUITE_ENTRY_CAP + 12 }, (_, i) => entry(`e${String(i).padStart(4, "0")}`));
    const pruned = pruneSuiteSession({ version: 1, entries, selectedId: entries[0].id, draft: emptySuiteSession().draft });
    expect(pruned.entries).toHaveLength(SUITE_ENTRY_CAP);
    // The oldest were removed; the newest survive.
    expect(pruned.entries.some((e) => e.id === "e0000")).toBe(false);
    expect(pruned.entries.some((e) => e.id === `e${String(SUITE_ENTRY_CAP + 11).padStart(4, "0")}`)).toBe(true);
    expect(pruned.selectedId).toBeNull();
  });

  it("leaves a session within the cap untouched", () => {
    const s = { version: 1 as const, entries: [entry("1")], selectedId: "1", draft: emptySuiteSession().draft };
    expect(pruneSuiteSession(s)).toBe(s);
  });

  it("keeps an image an edit was made from; a Generate an older suite filed under an image does not keep it", () => {
    const pad = (i: number) => `e${String(i).padStart(4, "0")}`;
    const many = (second: Partial<SuiteEntry>) => {
      const entries = Array.from({ length: SUITE_ENTRY_CAP + 2 }, (_, i) => entry(pad(i)));
      entries[1] = { ...entries[1], ...second };
      return pruneSuiteSession({ version: 1, entries, selectedId: null, draft: emptySuiteSession().draft }).entries.map((e) => e.id);
    };
    // e0001 is an edit of e0000: e0000 stays while e0001 does; the next oldest leaves go.
    const edited = many({ kind: "edit", sourcePath: "out/suite/e0000.png" });
    expect(edited).toContain("e0000");
    expect(edited).not.toContain("e0001");
    expect(edited).not.toContain("e0002");
    // e0001 is a Generate filed under e0000 by the selection (stored parentId only): e0000 is a leaf like any other.
    const filed = many({ parentId: "e0000" });
    expect(filed).not.toContain("e0000");
    expect(filed).not.toContain("e0001");
    expect(filed).toContain("e0002");
  });
});

describe("suiteSourceParentId: the suite image an entry was made from", () => {
  const entries = [entry("1"), entry("2", { kind: "edit", sourcePath: "out/suite/1.png" }), entry("3", { kind: "upscale", sourcePath: "out\\suite\\2.png" })];
  it("an Edit or Upscale of a suite image: that image (whatever the path's slashes)", () => {
    expect(suiteSourceParentId(entries[1]!, entries)).toBe("1");
    expect(suiteSourceParentId(entries[2]!, entries)).toBe("2");
  });
  it("a Generate never has one, even with a stored parent; an edit of a reference or a frame has none", () => {
    expect(suiteSourceParentId(entry("4", { parentId: "1", sourcePath: "out/suite/1.png" }), entries)).toBeNull();
    expect(suiteSourceParentId(entry("5", { kind: "edit", sourceRefId: "r1" }), entries)).toBeNull();
    expect(suiteSourceParentId(entry("6", { kind: "edit", sourcePath: "boards/0100/shot-0100-a.jpg" }), entries)).toBeNull();
  });
  it("never itself", () => {
    expect(suiteSourceParentId(entry("7", { kind: "edit", sourcePath: "out/suite/7.png" }), [entry("7", { kind: "edit", sourcePath: "out/suite/7.png" })])).toBeNull();
  });
  it("a file name freed by a deletion and given to a later picture: the later picture is not the older edit's source (2026-12-08)", () => {
    // A (Suite.png) was edited into E, then deleted; G, made later, got the name Suite.png again.
    const later = [entry("20", { kind: "edit", sourcePath: "out/suite/Suite.png" }), entry("30", { outputPath: "out/suite/Suite.png" })];
    expect(suiteSourceParentId(later[0]!, later)).toBeNull();
    // An edit of G made after it is G's.
    const edit = entry("40", { kind: "edit", sourcePath: "out/suite/Suite.png" });
    expect(suiteSourceParentId(edit, [...later, edit])).toBe("30");
    // An entry being made now (no time yet): the newest picture of that name.
    expect(suiteSourceParentId({ id: "new", kind: "edit", sourcePath: "out/suite/Suite.png" }, [entry("10", { outputPath: "out/suite/Suite.png" }), ...later])).toBe("30");
  });
});

describe("suite session store", () => {
  it("round-trips a session through save + load", () => {
    const s = { version: 1 as const, entries: [entry("1")], selectedId: "1", draft: { ...emptySuiteSession().draft, prompt: "draft text" } };
    saveSuiteSession("p1", s);
    const loaded = loadSuiteSession("p1");
    expect(loaded.entries).toHaveLength(1);
    expect(loaded.selectedId).toBe("1");
    expect(loaded.draft.prompt).toBe("draft text");
    // Atomic write leaves no temp files.
    const files = fs.readdirSync(`${dataDir}/suites`);
    expect(files.filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("removes one entry and clears a dangling selection", () => {
    saveSuiteSession("p2", { version: 1, entries: [entry("1"), entry("2")], selectedId: "1", draft: emptySuiteSession().draft });
    const next = removeSuiteEntry("p2", "1");
    expect(next.entries.map((e) => e.id)).toEqual(["2"]);
    expect(next.selectedId).toBeNull();
  });

  it("upsert completes a pending entry in place (receipt first, file second)", () => {
    const pendingEntry = entry("7", {
      outputPath: "",
      pending: { historyId: "hist-7", prompt: "a test image", model: "m", at: "2026-10-16T00:00:00.000Z" },
    });
    upsertSuiteEntry("p7", pendingEntry);
    let s = loadSuiteSession("p7");
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].pending?.historyId).toBe("hist-7");
    // A receipt leaves the selection where it is: the picture that lands is what gets shown.
    expect(s.selectedId).toBeNull();
    const done = entry("7");
    upsertSuiteEntry("p7", done);
    s = loadSuiteSession("p7");
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].outputPath).toBe("out/suite/7.png");
    expect(s.entries[0].pending).toBeUndefined();
    expect(s.selectedId).toBe("7");
  });

  it("returns an empty session for an unknown production", () => {
    expect(loadSuiteSession("missing")).toEqual(emptySuiteSession());
  });
});

// 2026-12-17: queued generations went missing from History. Main put each job's entry in the session file; the
// page saved its own copy of the whole session 400 ms after any change to the draft and when it closed, and that
// copy only held the entries the page had been told of. A job sent before the suite was closed and opened again
// (or a receipt saved while its job ran) was wiped by the next save: the picture stayed in out/suite, in no History.
describe("History is main's: a page saves its draft and its selection, never the entries", () => {
  it("a page's save keeps every entry on disk, the ones the page never heard of included", () => {
    upsertSuiteEntry("q1", entry("1"));
    // The page loaded here: it knows entry 1. Then two jobs it did not send ended, one with a receipt only.
    upsertSuiteEntry("q1", entry("2"));
    upsertSuiteEntry("q1", entry("3", { outputPath: "", pending: { historyId: "hist-3", prompt: "a test image", model: "m", at: "2026-12-17T00:00:00.000Z" } }));
    saveSuitePageState("q1", { draft: { ...emptySuiteSession().draft, prompt: "the next idea" }, selectedId: "1" });
    const s = loadSuiteSession("q1");
    expect(s.entries.map((e) => e.id)).toEqual(["1", "2", "3"]);
    expect(s.entries[2]?.pending?.historyId).toBe("hist-3");
    expect(s.draft.prompt).toBe("the next idea");
    expect(s.selectedId).toBe("1");
  });

  it("entries a page sends along are not written (an old page, or anything else on the channel)", () => {
    upsertSuiteEntry("q2", entry("1"));
    upsertSuiteEntry("q2", entry("2"));
    const stale = { version: 1, entries: [entry("1")], selectedId: "1", draft: emptySuiteSession().draft };
    saveSuitePageState("q2", stale as never);
    expect(loadSuiteSession("q2").entries.map((e) => e.id)).toEqual(["1", "2"]);
  });

  it("a selection that names no saved entry is dropped", () => {
    upsertSuiteEntry("q3", entry("1"));
    saveSuitePageState("q3", { draft: emptySuiteSession().draft, selectedId: "gone" });
    expect(loadSuiteSession("q3").selectedId).toBeNull();
  });

  it("a failed job stays in History, with the reason (no picture, no receipt)", () => {
    upsertSuiteEntry("q4", entry("1"));
    upsertSuiteEntry("q4", entry("2", { outputPath: "", error: "Higgsfield generation failed: content policy" }));
    const s = loadSuiteSession("q4");
    expect(s.entries.map((e) => e.id)).toEqual(["1", "2"]);
    expect(s.entries[1]?.error).toBe("Higgsfield generation failed: content policy");
    expect(suiteEntryState(s.entries[1]!)).toBe("failed");
    // A failure is not what the page should jump to.
    expect(s.selectedId).toBe("1");
    // An entry with neither a picture, a receipt nor a reason is still not an entry.
    expect(normalizeSuiteSession({ version: 1, entries: [entry("9", { outputPath: "" })], selectedId: null, draft: emptySuiteSession().draft }).entries).toEqual([]);
  });

  it("a session file that cannot be read is never written over: every change is refused, and it says so", () => {
    upsertSuiteEntry("q5", entry("1"));
    const file = `${dataDir}/suites/q5.json`;
    fs.writeFileSync(file, "{ not json", "utf8");
    // The store trusts its parsed copy while the file's time is unchanged; a write in the same clock tick as the
    // store's own would go unseen. Give the broken file a time of its own.
    fs.utimesSync(file, new Date("2026-12-17T13:00:00.000Z"), new Date("2026-12-17T13:00:00.000Z"));
    expect(() => assertSuiteSessionWritable("q5")).toThrow(/could not read Image Suite's history/);
    expect(() => upsertSuiteEntry("q5", entry("2"))).toThrow(SuiteSessionUnreadableError);
    expect(() => saveSuitePageState("q5", { draft: emptySuiteSession().draft, selectedId: null })).toThrow(SuiteSessionUnreadableError);
    expect(() => removeSuiteEntry("q5", "1")).toThrow(SuiteSessionUnreadableError);
    expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
    // No file at all is an empty History, and can be written.
    expect(() => assertSuiteSessionWritable("q5-new")).not.toThrow();
  });

  it("every change to History is told, with the entries as saved; a page's save is not one", () => {
    const told: string[][] = [];
    const off = onSuiteEntriesChanged((productionId, entries) => {
      if (productionId === "q6") told.push(entries.map((e) => e.id));
    });
    try {
      upsertSuiteEntry("q6", entry("1"));
      upsertSuiteEntry("q6", entry("2"));
      saveSuitePageState("q6", { draft: emptySuiteSession().draft, selectedId: "2" });
      removeSuiteEntry("q6", "1");
      removeSuiteEntry("q6", "not there");
    } finally {
      off();
    }
    expect(told).toEqual([["1"], ["1", "2"], ["2"]]);
  });
});

describe("suite output helpers", () => {
  it("suffixes a taken filename", () => {
    const taken = new Set(["out/suite/Suite.png", "out/suite/Suite (2).png"]);
    expect(uniqueSuiteRel("out/suite", "Suite", "png", (r) => taken.has(r))).toBe("out/suite/Suite (3).png");
  });
  it("detects image formats from magic bytes", () => {
    expect(imageExtFor(Buffer.from([0xff, 0xd8, 0xff]))).toBe("jpg");
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP")]);
    expect(imageExtFor(webp)).toBe("webp");
    expect(imageExtFor(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe("png");
  });
});

describe("suite IPC validation", () => {
  // A page's save is its draft and its selection (History is main's): those are what is checked.
  it("rejects a saveSession draft whose source path leaves the production", () => {
    const payload = { draft: { ...emptySuiteSession().draft, sourcePath: "../evil.png" }, selectedId: null };
    expect(() => validateIpcArgs("suite:saveSession", ["p1", payload])).toThrow(/production-relative/);
    expect(() => validateIpcArgs("suite:saveSession", ["p1", { draft: { ...emptySuiteSession().draft, sourcePath: "out/suite/a.png" }, selectedId: null }])).not.toThrow();
  });
  it("rejects a saveSession with no state, or a selection that is not an id", () => {
    expect(() => validateIpcArgs("suite:saveSession", ["p1", undefined])).toThrow();
    expect(() => validateIpcArgs("suite:saveSession", ["p1", [emptySuiteSession().draft]])).toThrow();
    expect(() => validateIpcArgs("suite:saveSession", ["p1", { draft: emptySuiteSession().draft, selectedId: 42 }])).toThrow();
    expect(() => validateIpcArgs("suite:recheckEntry", ["p1", "e1"])).not.toThrow();
    expect(() => validateIpcArgs("suite:recheckEntry", ["p1", 42])).toThrow();
  });

  it("accepts a well-formed saveSession payload", () => {
    expect(() => validateIpcArgs("suite:saveSession", ["p1", { draft: emptySuiteSession().draft, selectedId: "1" }])).not.toThrow();
    expect(() => validateIpcArgs("suite:saveSession", ["p1", { draft: emptySuiteSession().draft, selectedId: null }])).not.toThrow();
  });

  it("a job's entry id, when the page sends one, is a plain key", () => {
    expect(() => validateIpcArgs("suite:generate", ["p1", { kind: "generate", prompt: "x" }])).not.toThrow();
    expect(() => validateIpcArgs("suite:generate", ["p1", { id: newSuiteEntryId(), kind: "generate", prompt: "x" }])).not.toThrow();
    expect(() => validateIpcArgs("suite:generate", ["p1", { id: "../../jobs", kind: "generate", prompt: "x" }])).toThrow(/id/);
    expect(() => validateIpcArgs("suite:generate", ["p1", { id: 7, kind: "generate", prompt: "x" }])).toThrow(/id/);
    expect(SUITE_ENTRY_ID.test(newSuiteEntryId())).toBe(true);
  });
});

describe("suite vendor-blindness", () => {
  it("never names a vendor or imports a main-side provider module", () => {
    const suiteDir = path.resolve(__dirname, "../src/renderer/src/features/suite");
    const files = fs.readdirSync(suiteDir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
    const forbidden: Array<[RegExp, string]> = [
      [/higgsfield(-cli)?:/i, "no vendor-namespaced id literals"],
      [/openart-cli:/i, "no vendor-namespaced id literals"],
      [/from\s+["'][^"']*\/main\//, "no main-process imports"],
      [/PROVIDER_CAPABILITIES|PROVIDER_META/, "no direct registry access"],
    ];
    const violations: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(path.join(suiteDir, f), "utf8");
      src.split("\n").forEach((line, i) => {
        for (const [re, why] of forbidden) {
          if (re.test(line)) violations.push(`${f}:${i + 1} ${why} :: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
