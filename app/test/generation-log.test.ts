/**
 * The generation log's store (`main/generation-log.ts`): one file per
 * production, one row for every job a provider accepted.
 *
 * A row is the only way a result that outlived its wait is fetched later, so
 * each rule here was a way to lose a paid result:
 * - a row is on disk the moment it is added, and a new store reads it back;
 * - one job id is one row;
 * - only "no such file" means there are no rows: a file that cannot be read
 *   or parsed throws, and is left as it was;
 * - a write that fails keeps the row in memory and goes out with the next
 *   change;
 * - a row still rendering is never dropped, however many rows have ended.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { GenerationRow, PendingImageGen, PendingVideoGen } from "../src/shared/ipc.js";
import { ENDED_ROW_CAP, GenerationLogUnreadableError, createGenerationLog } from "../src/main/generation-log.js";

const P = "prod-1";

const roots: string[] = [];
/** A folder that does not exist yet, inside a temp root (the store makes it). */
function logDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-genlog-"));
  roots.push(root);
  return path.join(root, "generations");
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const image = (historyId?: string): PendingImageGen => ({
  ...(historyId ? { historyId } : { url: "https://vendor.example/result.png" }),
  prompt: "a castle at dusk",
  model: "higgsfield-cli:nano",
  at: "2026-12-10T08:00:00.000Z",
});
const video = (historyId: string): PendingVideoGen => ({ historyId, prompt: "the camera pans", model: "openart:kling", at: "2026-12-10T08:00:00.000Z" });

/** A clock that moves one second each time it is read. */
function clock(start = "2026-12-10T09:00:00.000Z"): () => string {
  let t = Date.parse(start);
  return () => {
    const iso = new Date(t).toISOString();
    t += 1000;
    return iso;
  };
}
function ids(prefix = "row"): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}
const fileOf = (dir: string, name = P): string => path.join(dir, `${name}.json`);
const onDisk = (dir: string, name = P): GenerationRow[] => (JSON.parse(fs.readFileSync(fileOf(dir, name), "utf8")) as { rows: GenerationRow[] }).rows;

describe("a row is on disk the moment it is added", () => {
  it("add writes the production's file, and a new store on the same folder reads the row back (a restart)", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, now: clock(), newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });

    expect(row).toMatchObject({ id: "row-1", state: "rendering", at: "2026-12-10T09:00:00.000Z", media: "image", shotId: "s1" });
    expect(row.receipt).toEqual(image("job-A"));
    expect(row.endedAt).toBeUndefined();
    // The whole file, through a temp file that is gone afterwards.
    expect(JSON.parse(fs.readFileSync(fileOf(dir), "utf8"))).toEqual({ version: 1, rows: [row] });
    expect(fs.readdirSync(dir)).toEqual([`${P}.json`]);

    const restarted = createGenerationLog({ dir });
    expect(restarted.rows(P)).toEqual([row]);
    expect(restarted.get(P, row.id)).toEqual(row);
    expect(restarted.byJobId(P, "job-A")).toEqual(row);
    expect(restarted.byJobId(P, "job-other")).toBeUndefined();
  });

  it("keeps each production in its own file", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    const a = log.add("prod-a", { media: "image", shotId: "s1", receipt: image("job-A") });
    const b = log.add("prod-b", { media: "video", shotId: "s9", receipt: video("job-B") });
    expect(onDisk(dir, "prod-a")).toEqual([a]);
    expect(onDisk(dir, "prod-b")).toEqual([b]);
    expect(log.byJobId("prod-a", "job-B")).toBeUndefined();
  });

  it("hands out copies: changing a returned row changes nothing in the store", () => {
    const log = createGenerationLog({ dir: logDir(), newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    row.state = "stopped";
    row.receipt.prompt = "changed";
    log.rows(P)[0].shotId = "other";
    expect(log.get(P, row.id)).toMatchObject({ state: "rendering", shotId: "s1", receipt: { prompt: "a castle at dusk" } });
  });
});

describe("one job id is one row", () => {
  it("the same job id added twice gives the first row back and writes no second one", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, now: clock(), newId: ids() });
    const told = vi.fn();
    log.subscribe(told);
    const first = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    // The second call names another shot and prompt: the row of the job stands.
    const second = log.add(P, { media: "image", shotId: "s2", receipt: { ...image("job-A"), prompt: "another prompt" } });

    expect(second).toEqual(first);
    expect(log.rows(P)).toEqual([first]);
    expect(onDisk(dir)).toEqual([first]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("the same job id in another production is another row", () => {
    const log = createGenerationLog({ dir: logDir(), newId: ids() });
    const a = log.add("prod-a", { media: "image", shotId: "s1", receipt: image("job-A") });
    const b = log.add("prod-b", { media: "image", shotId: "s1", receipt: image("job-A") });
    expect(b.id).not.toBe(a.id);
  });

  it("a receipt without a job id (a result URL only) makes a row each time", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    const first = log.add(P, { media: "image", shotId: "s1", receipt: image() });
    const second = log.add(P, { media: "image", shotId: "s1", receipt: image() });
    expect(second.id).not.toBe(first.id);
    expect(log.rows(P).map((r) => r.id)).toEqual([first.id, second.id]);
    expect(onDisk(dir)).toHaveLength(2);
    expect(log.byJobId(P, "")).toBeUndefined();
  });
});

describe("patch", () => {
  it("changes the state and stamps endedAt once, when the row leaves rendering", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, now: clock(), newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });

    // A check that found nothing: still rendering, no end.
    const checked = log.patch(P, row.id, { checkedAt: "2026-12-10T09:30:00.000Z", checks: 1 });
    expect(checked).toMatchObject({ state: "rendering", checks: 1, checkedAt: "2026-12-10T09:30:00.000Z" });
    expect(checked?.endedAt).toBeUndefined();

    const failed = log.patch(P, row.id, { state: "failed", note: "the vendor refused the prompt" });
    expect(failed).toMatchObject({ state: "failed", note: "the vendor refused the prompt" });
    expect(failed?.endedAt).toBeTruthy();
    expect(failed!.endedAt! > row.at).toBe(true);

    // A later change keeps the time it ended.
    const later = log.patch(P, row.id, { note: "said again" });
    expect(later?.endedAt).toBe(failed?.endedAt);
    expect(later?.note).toBe("said again");

    // Who asked and what was sent never change.
    expect(later).toMatchObject({ id: row.id, shotId: "s1", media: "image", at: row.at, receipt: image("job-A") });
    // It is on disk.
    expect(createGenerationLog({ dir }).get(P, row.id)).toEqual(later);
  });

  it("a row added already ended gets its endedAt", () => {
    const log = createGenerationLog({ dir: logDir(), now: clock(), newId: ids() });
    const row = log.add(P, { media: "video", shotId: "s1", receipt: video("job-V"), state: "failed", note: "cancelled" });
    expect(row.state).toBe("failed");
    expect(row.endedAt).toBeTruthy();
    const kept = log.add(P, { media: "video", shotId: "s1", receipt: video("job-W"), state: "landed", endedAt: "2026-12-01T00:00:00.000Z" });
    expect(kept.endedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("answers undefined for a row that is not there, and writes nothing", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir });
    const told = vi.fn();
    log.subscribe(told);
    expect(log.patch(P, "no-such-row", { state: "stopped" })).toBeUndefined();
    expect(told).not.toHaveBeenCalled();
    expect(fs.existsSync(fileOf(dir))).toBe(false);
  });

  it("`clear` takes note, arrived and path off the row", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    log.patch(P, row.id, { state: "landed", note: "a download failed earlier", arrived: true, path: "boards/0100/shot-0100-x.jpg", billed: true });
    expect(log.get(P, row.id)).toMatchObject({ note: "a download failed earlier", arrived: true, path: "boards/0100/shot-0100-x.jpg" });

    const cleared = log.patch(P, row.id, { clear: ["note", "arrived", "path"] })!;
    expect("note" in cleared).toBe(false);
    expect("arrived" in cleared).toBe(false);
    expect("path" in cleared).toBe(false);
    // What was not named stays.
    expect(cleared).toMatchObject({ state: "landed", billed: true });
    const stored = onDisk(dir)[0];
    expect(stored).toEqual(cleared);
    expect("clear" in stored).toBe(false);
  });

  it("clears one field and sets another in the same patch", () => {
    const log = createGenerationLog({ dir: logDir(), newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    log.patch(P, row.id, { note: "network error" });
    const landed = log.patch(P, row.id, { state: "landed", path: "boards/a.jpg", arrived: true, clear: ["note"] })!;
    expect(landed).toMatchObject({ state: "landed", path: "boards/a.jpg", arrived: true });
    expect("note" in landed).toBe(false);
  });

  it("`refHashes` lands on the receipt and nowhere else", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    const patched = log.patch(P, row.id, { refHashes: ["aa11", "bb22"] })!;
    expect(patched.receipt).toEqual({ ...image("job-A"), refHashes: ["aa11", "bb22"] });
    expect("refHashes" in patched).toBe(false);
    expect(onDisk(dir)[0].receipt.refHashes).toEqual(["aa11", "bb22"]);
    // An empty list is no hashes: the receipt keeps what it had.
    expect(log.patch(P, row.id, { refHashes: [] })!.receipt.refHashes).toEqual(["aa11", "bb22"]);
  });
});

describe("only a missing file means there are no rows", () => {
  it("a production with no file has no rows, and reading makes no file", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir });
    expect(log.rows(P)).toEqual([]);
    expect(log.get(P, "x")).toBeUndefined();
    expect(log.byJobId(P, "job-A")).toBeUndefined();
    expect(fs.existsSync(dir)).toBe(false);
  });

  const unreadable: Array<[string, string]> = [
    ["cut off in the middle", '{"version":1,"rows":[{"id":"row-1","shotId":"s1"'],
    ["not JSON at all", "these are not the rows"],
    ["empty", ""],
    ["JSON null", "null"],
    ["an object without rows", '{"version":1}'],
    ["rows that are not a list", '{"version":1,"rows":{"row-1":{}}}'],
    ["a bare list", "[]"],
  ];
  it.each(unreadable)("a file that is %s throws GenerationLogUnreadableError from rows() and from add(), and is left as it was", (_name, text) => {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(dir), text, "utf8");
    const onWriteError = vi.fn();
    const told = vi.fn();
    const log = createGenerationLog({ dir, onWriteError });
    log.subscribe(told);

    expect(() => log.rows(P)).toThrow(GenerationLogUnreadableError);
    expect(() => log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") })).toThrow(GenerationLogUnreadableError);
    expect(() => log.get(P, "row-1")).toThrow(GenerationLogUnreadableError);
    expect(() => log.byJobId(P, "job-A")).toThrow(GenerationLogUnreadableError);
    expect(() => log.patch(P, "row-1", { state: "stopped" })).toThrow(GenerationLogUnreadableError);
    // It is not remembered as "no rows": asking again throws again.
    expect(() => log.rows(P)).toThrow(GenerationLogUnreadableError);

    // The file is the evidence: untouched, and nothing written beside it.
    expect(fs.readFileSync(fileOf(dir), "utf8")).toBe(text);
    expect(fs.readdirSync(dir)).toEqual([`${P}.json`]);
    expect(onWriteError).not.toHaveBeenCalled();
    expect(told).not.toHaveBeenCalled();
    // Another production of the same store is not affected.
    expect(log.rows("prod-fine")).toEqual([]);
  });

  it("says which file, and that nothing was sent", () => {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(dir), "{", "utf8");
    let caught: unknown;
    try {
      createGenerationLog({ dir }).rows(P);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GenerationLogUnreadableError);
    expect((caught as Error).name).toBe("GenerationLogUnreadableError");
    expect((caught as Error).message).toContain(fileOf(dir));
    expect((caught as Error).message).toContain("Nothing was sent");
  });

  it("a read error that is not 'no such file' throws too (the name is taken by a folder)", () => {
    const dir = logDir();
    fs.mkdirSync(fileOf(dir), { recursive: true });
    const log = createGenerationLog({ dir });
    expect(() => log.rows(P)).toThrow(GenerationLogUnreadableError);
    expect(() => log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") })).toThrow(GenerationLogUnreadableError);
    expect(fs.statSync(fileOf(dir)).isDirectory()).toBe(true);
  });

  it("a file fixed by hand is read on the next call", () => {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(dir), "{", "utf8");
    const log = createGenerationLog({ dir, newId: ids() });
    expect(() => log.rows(P)).toThrow(GenerationLogUnreadableError);
    const row: GenerationRow = { id: "kept-1", shotId: "s1", media: "image", state: "rendering", at: "2026-12-09T00:00:00.000Z", receipt: image("job-kept") };
    fs.writeFileSync(fileOf(dir), JSON.stringify({ version: 1, rows: [row] }), "utf8");
    expect(log.rows(P)).toEqual([row]);
  });
});

describe("a write that fails", () => {
  /** The temp file's name is taken by a folder: the write cannot happen. */
  const blockWrites = (dir: string): string => {
    const blocker = `${fileOf(dir)}.tmp`;
    fs.mkdirSync(blocker, { recursive: true });
    return blocker;
  };

  it("is reported, keeps the row in memory and does not throw; the next change writes everything", () => {
    const dir = logDir();
    const failures: Array<{ file: string; error: unknown }> = [];
    const log = createGenerationLog({ dir, newId: ids(), onWriteError: (file, error) => failures.push({ file, error }) });
    const told = vi.fn();
    log.subscribe(told);
    const blocker = blockWrites(dir);

    const first = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });

    expect(failures).toHaveLength(1);
    expect(failures[0].file).toBe(fileOf(dir));
    expect(failures[0].error).toBeInstanceOf(Error);
    // Not on disk, but not lost: the store still has it, and says so.
    expect(fs.existsSync(fileOf(dir))).toBe(false);
    expect(log.rows(P)).toEqual([first]);
    expect(log.byJobId(P, "job-A")).toEqual(first);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenLastCalledWith(P, [first]);

    // A change while it still cannot write is kept the same way.
    const patched = log.patch(P, first.id, { note: "checked once", checks: 1 })!;
    expect(failures).toHaveLength(2);
    expect(log.get(P, first.id)).toEqual(patched);

    // The obstacle is gone: the next change writes every row, the earlier one included.
    fs.rmdirSync(blocker);
    const second = log.add(P, { media: "video", shotId: "s2", receipt: video("job-B") });
    expect(failures).toHaveLength(2);
    expect(onDisk(dir)).toEqual([patched, second]);
    expect(createGenerationLog({ dir }).rows(P)).toEqual([patched, second]);
  });

  it("does not throw when nobody listens for write errors", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    blockWrites(dir);
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    expect(log.patch(P, row.id, { state: "stopped" })?.state).toBe("stopped");
    expect(log.rows(P)).toHaveLength(1);
  });
});

describe("rows that ended are capped; rows still rendering are not", () => {
  const base = Date.parse("2026-11-01T00:00:00.000Z");
  const at = (sec: number): string => new Date(base + sec * 1000).toISOString();
  const ended = (i: number, endedSec: number): GenerationRow => ({
    id: `ended-${i}`, shotId: "s1", media: "image", state: i % 2 ? "landed" : "failed",
    at: at(i), endedAt: at(endedSec), receipt: image(`job-e${i}`),
  });
  const rendering = (i: number): GenerationRow => ({
    // Sent before every ended row: the oldest rows of all.
    id: `rendering-${i}`, shotId: "s1", media: "video", state: "rendering", at: at(-1000 + i), receipt: video(`job-r${i}`),
  });
  const seed = (dir: string, rows: GenerationRow[]): void => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(dir), JSON.stringify({ version: 1, rows }), "utf8");
  };

  it("past the cap the row that ended longest ago goes first; rendering rows all stay", () => {
    const dir = logDir();
    // ENDED_ROW_CAP ended rows. Row 0 was sent first but ended last; row 5
    // ended first of all, row 9 second.
    const endedRows = Array.from({ length: ENDED_ROW_CAP }, (_, i) =>
      ended(i, i === 0 ? 900_000 : i === 5 ? 10 : i === 9 ? 20 : 100_000 + i)
    );
    const renderingRows = [rendering(0), rendering(1), rendering(2)];
    seed(dir, [...renderingRows, ...endedRows]);
    const log = createGenerationLog({ dir, now: () => "2026-12-10T12:00:00.000Z", newId: ids("new") });

    // Reading drops nothing, and neither does a new rendering row.
    expect(log.rows(P)).toHaveLength(ENDED_ROW_CAP + 3);
    const fresh = log.add(P, { media: "image", shotId: "s2", receipt: image("job-new-1") });
    expect(log.rows(P)).toHaveLength(ENDED_ROW_CAP + 4);

    // It ends: one over the cap. The row that ended first goes.
    log.patch(P, fresh.id, { state: "landed", path: "boards/new.jpg" });
    let rows = log.rows(P);
    const has = (id: string): boolean => rows.some((r) => r.id === id);
    expect(rows.filter((r) => r.state !== "rendering")).toHaveLength(ENDED_ROW_CAP);
    expect(has("ended-5")).toBe(false);
    expect(has("ended-9")).toBe(true);
    expect(has("ended-0")).toBe(true); // sent first, ended last: stays
    expect(has(fresh.id)).toBe(true);
    expect(rows.filter((r) => r.state === "rendering").map((r) => r.id)).toEqual(["rendering-0", "rendering-1", "rendering-2"]);

    // A row added already ended: the next one that ended longest ago goes.
    const dead = log.add(P, { media: "video", shotId: "s2", receipt: video("job-new-2"), state: "failed", note: "cancelled" });
    rows = log.rows(P);
    expect(rows.filter((r) => r.state !== "rendering")).toHaveLength(ENDED_ROW_CAP);
    expect(has("ended-9")).toBe(false);
    expect(has("ended-0")).toBe(true);
    expect(has(dead.id)).toBe(true);
    expect(has(fresh.id)).toBe(true);
    expect(rows.filter((r) => r.state === "rendering")).toHaveLength(3);

    // The file agrees with memory.
    expect(onDisk(dir).map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });

  it("an ended row without endedAt is aged by when it was sent", () => {
    const dir = logDir();
    const endedRows = Array.from({ length: ENDED_ROW_CAP }, (_, i) => ended(i, 100_000 + i));
    // Row 7 carries no endedAt (an older file): its `at` (7 s) is older than every endedAt.
    delete endedRows[7].endedAt;
    seed(dir, endedRows);
    const log = createGenerationLog({ dir, now: () => "2026-12-10T12:00:00.000Z", newId: ids("new") });
    log.add(P, { media: "image", shotId: "s2", receipt: image("job-new"), state: "stopped" });
    const idsNow = log.rows(P).map((r) => r.id);
    expect(idsNow).toHaveLength(ENDED_ROW_CAP);
    expect(idsNow).not.toContain("ended-7");
    expect(idsNow).toContain("ended-0");
  });

  it("more rendering rows than the cap are all kept, with the ended ones beside them", () => {
    const dir = logDir();
    const many = Array.from({ length: ENDED_ROW_CAP + 5 }, (_, i) => rendering(i));
    const endedRows = Array.from({ length: ENDED_ROW_CAP }, (_, i) => ended(i, 100_000 + i));
    seed(dir, [...many, ...endedRows]);
    const log = createGenerationLog({ dir, now: () => "2026-12-10T12:00:00.000Z", newId: ids("new") });

    // One more ends: an ended row is dropped, never a rendering one.
    log.add(P, { media: "image", shotId: "s2", receipt: image("job-new"), state: "failed", note: "x" });
    const rows = log.rows(P);
    expect(rows.filter((r) => r.state === "rendering")).toHaveLength(ENDED_ROW_CAP + 5);
    expect(rows.filter((r) => r.state !== "rendering")).toHaveLength(ENDED_ROW_CAP);
    expect(rows.some((r) => r.id === "ended-0")).toBe(false);

    // A rendering row that is stopped counts as ended from then on, and the
    // rows still rendering stay.
    log.patch(P, "rendering-3", { state: "stopped" });
    const after = log.rows(P);
    expect(after.filter((r) => r.state === "rendering")).toHaveLength(ENDED_ROW_CAP + 4);
    expect(after.filter((r) => r.state !== "rendering")).toHaveLength(ENDED_ROW_CAP);
    expect(after.some((r) => r.id === "rendering-3")).toBe(true);
    expect(after.some((r) => r.id === "ended-1")).toBe(false);
  });
});

describe("subscribe", () => {
  it("is told after each change with the production's rows, and not after unsubscribing", () => {
    const log = createGenerationLog({ dir: logDir(), newId: ids() });
    const calls: Array<{ productionId: string; rows: GenerationRow[] }> = [];
    const unsubscribe = log.subscribe((productionId, rows) => calls.push({ productionId, rows }));

    const a = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ productionId: P, rows: [a] });

    const patched = log.patch(P, a.id, { state: "landed", path: "boards/a.jpg" })!;
    expect(calls).toHaveLength(2);
    expect(calls[1].rows).toEqual([patched]);

    const b = log.add("prod-2", { media: "video", shotId: "s1", receipt: video("job-B") });
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual({ productionId: "prod-2", rows: [b] });

    // Reads tell nobody.
    log.rows(P);
    log.get(P, a.id);
    expect(calls).toHaveLength(3);

    unsubscribe();
    log.patch(P, a.id, { clear: ["path"] });
    log.add(P, { media: "image", shotId: "s1", receipt: image("job-C") });
    expect(calls).toHaveLength(3);
  });

  it("the rows a listener gets are copies, and a listener that throws breaks nothing", () => {
    const dir = logDir();
    const log = createGenerationLog({ dir, newId: ids() });
    const second = vi.fn();
    log.subscribe((_id, rows) => {
      rows[0].state = "stopped";
      throw new Error("a window was closed");
    });
    log.subscribe(second);
    const row = log.add(P, { media: "image", shotId: "s1", receipt: image("job-A") });
    expect(row.state).toBe("rendering");
    expect(second).toHaveBeenCalledTimes(1);
    expect(log.get(P, row.id)?.state).toBe("rendering");
    expect(onDisk(dir)[0].state).toBe("rendering");
  });
});

describe("productionIds", () => {
  it("lists the productions with a file here and the ones read in this run", () => {
    const dir = logDir();
    const earlier = createGenerationLog({ dir, newId: ids() });
    earlier.add("prod-a", { media: "image", shotId: "s1", receipt: image("job-A") });
    earlier.add("prod-b", { media: "video", shotId: "s1", receipt: video("job-B") });
    // Other files in the folder are not productions.
    fs.writeFileSync(path.join(dir, "notes.txt"), "not a log", "utf8");
    fs.writeFileSync(path.join(dir, "prod-c.json.tmp"), "{}", "utf8");

    const log = createGenerationLog({ dir });
    expect(log.productionIds().sort()).toEqual(["prod-a", "prod-b"]);
    // Read, but never written (no rows yet): it is listed too.
    expect(log.rows("prod-opened")).toEqual([]);
    expect(log.productionIds().sort()).toEqual(["prod-a", "prod-b", "prod-opened"]);
  });

  it("is empty when the folder does not exist", () => {
    expect(createGenerationLog({ dir: logDir() }).productionIds()).toEqual([]);
  });
});

describe("a production id that is not a safe file name", () => {
  it("is written as one file in the log's folder and reads back under the same id", () => {
    const dir = logDir();
    const unsafe = 'Film: "Vol. 2" <cut?> a/b\\c|d 100% é';
    const log = createGenerationLog({ dir, newId: ids() });
    const row = log.add(unsafe, { media: "image", shotId: "s1", receipt: image("job-A") });

    // One file, directly in the folder (no path made from the id).
    const names = fs.readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toBe(`${encodeURIComponent(unsafe)}.json`);
    expect(fs.statSync(path.join(dir, names[0])).isFile()).toBe(true);

    const restarted = createGenerationLog({ dir });
    expect(restarted.productionIds()).toEqual([unsafe]);
    expect(restarted.rows(unsafe)).toEqual([row]);
    restarted.patch(unsafe, row.id, { state: "landed" });
    expect(fs.readdirSync(dir)).toEqual(names);
    expect(createGenerationLog({ dir }).get(unsafe, row.id)?.state).toBe("landed");
  });

  it("an ordinary id keeps its own name", () => {
    const dir = logDir();
    createGenerationLog({ dir }).add("mb3x9k2.a_b-C", { media: "image", shotId: "s1", receipt: image("job-A") });
    expect(fs.readdirSync(dir)).toEqual(["mb3x9k2.a_b-C.json"]);
    expect(createGenerationLog({ dir }).productionIds()).toEqual(["mb3x9k2.a_b-C"]);
  });
});
