/**
 * Bug #44 — Cast & Sets review → "Write prompts (N unreviewed — text only
 * where unmapped)" with entries left unmarked.
 *
 * Before: the Write action ran the prompt writer and nothing else, so every
 * entry the user had just chosen to use as text only was left exactly as it
 * was: still "No reference matched", still counted "to review" (and the
 * assistant's prompt tool kept refusing over it). These pin:
 *  - all unmarked: a prompt is written for every shot, and every entry with no
 *    reference is saved as text only (the row's own "Text only" decision);
 *    no reference is cited or asked for for them;
 *  - mixed: marked entries (mapped + confirmed, text only, create later) keep
 *    their path; an unconfirmed model guess keeps its references; only the
 *    unmapped, unmarked entries go text only;
 *  - other callers (the assistant's tool, per-shot regenerate) mark nothing;
 *  - a writing failure names every shot it left unwritten, says so at error
 *    level (not "done"), and a second Write fills them in.
 */
import { afterAll, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Production, ProductionShot } from "../src/shared/ipc.js";

vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

const model = vi.hoisted(() => ({
  calls: [] as string[],
  /** Shot numbers whose writing request fails (scene call and per-shot retry alike). */
  failShots: new Set<string>(),
}));
vi.mock("@core", () => ({
  ChatClient: class {
    async completeOnce(_model: string, messages: Array<{ role: string; content: string }>): Promise<{ text: string }> {
      const user = messages.find((m) => m.role === "user")?.content ?? "";
      model.calls.push(user);
      if (user.includes("Build the STORY BIBLE")) {
        return {
          text: JSON.stringify({
            synopsis: "Ada slips into the junk-drawer city, faces the paperclip gang and takes back the rusty key.",
            worldPremise: "A miniature city inside a kitchen junk drawer.",
            assumptions: [],
            scenes: [
              { number: 1, title: "Alley", location: "Matchbox Alley", beat: "Ada sets out." },
              { number: 2, title: "Shelf", location: "Thimble Shelf", beat: "Ada takes the key." },
            ],
            entities: [
              { name: "Ada", kind: "character", descriptor: "small girl in a yellow raincoat" },
              { name: "Paperclip Gang", kind: "character", descriptor: "a gang of bent paperclips", refNames: ["Clip One", "Clip Two"] },
              { name: "Matchbox Alley", kind: "location", descriptor: "narrow alley of stacked matchboxes" },
              { name: "Thimble Shelf", kind: "location", descriptor: "a shelf of thimbles and spools" },
              { name: "Rusty Key", kind: "prop", descriptor: "an old iron key, orange with rust" },
            ],
            shotPlans: [
              { number: "0100", purpose: "establish", present: ["Ada", "Matchbox Alley"], mustCite: [] },
              { number: "0200", purpose: "threat", present: ["Paperclip Gang", "Matchbox Alley"], mustCite: ["Clip One"] },
              { number: "0300", purpose: "the grab", present: ["Ada", "Rusty Key", "Thimble Shelf"], mustCite: [] },
              { number: "0400", purpose: "payoff", present: ["Ada", "Rusty Key", "Thimble Shelf"], mustCite: [] },
            ],
          }),
        };
      }
      // Only the shots to write carry the AUTHORITATIVE marker (context lines don't).
      const nums = [...user.matchAll(/^(\d{4}) \| script audio:.*script visual \(AUTHORITATIVE\)/gm)].map((m) => m[1]);
      if (nums.some((n) => model.failShots.has(n))) throw new Error("overloaded_error: the model is busy");
      return { text: JSON.stringify({ prompts: nums.map((n) => ({ number: n, prompt: `WRITTEN ${n}: the shot as the script says.` })) }) };
    }
  },
}));

import { applyMagicRefDecision, generateMagicPrompts } from "../src/main/pipeline.js";
import { magicCastNeeds, magicCastReviewCount } from "../src/shared/magic-refs.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-cast-text-only-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const shot = (id: string, number: string, visual: string): ProductionShot => ({ id, number, audio: "", visual, prompt: `OWN ${number}` }) as ProductionShot;
function prod(): Production {
  return {
    meta: { id: "p1", name: "Junk Drawer", folder: tmp },
    magicEnabled: false,
    scenes: [
      { number: 1, title: "Alley", shots: [shot("s1", "0100", "Ada steps into the alley."), shot("s2", "0200", "The paperclip gang blocks the alley.")] },
      { number: 2, title: "Shelf", shots: [shot("s3", "0300", "Ada grabs the rusty key."), shot("s4", "0400", "Ada holds the key up.")] },
    ],
    characters: [],
    products: [],
    references: [
      { id: "r-clip1", name: "Clip One", imagePath: "references/clip1.png", purpose: "subject", shotIds: [] },
      { id: "r-clip2", name: "Clip Two", imagePath: "references/clip2.png", purpose: "subject", shotIds: [] },
      { id: "r-ada", name: "Ada Sheet", imagePath: "references/ada.png", purpose: "subject", shotIds: [] },
    ],
    referenceCategories: [],
    styles: [],
    assets: { outDir: "out" },
  } as unknown as Production;
}
const SHOTS = ["s1", "s2", "s3", "s4"];
const statuses = (p: Production): Record<string, string> => Object.fromEntries(magicCastNeeds(p).map((n) => [n.entityName, n.status]));
const tagsIn = (p: Production): string[] => Object.values(p.magicPrompts ?? {}).flatMap((t) => [...t.matchAll(/@\[([^\]]+)\]/g)].map((m) => m[1]));
type Line = [string, string | undefined];

/** The review's first stage: the Story Bible, nothing written yet. */
async function reviewed(): Promise<Production> {
  model.calls.length = 0;
  model.failShots.clear();
  const p = prod();
  await generateMagicPrompts(p, "key", "model", () => {}, undefined, undefined, { bibleOnly: true });
  expect(p.magicPrompts ?? {}).toEqual({});
  return p;
}

describe("Cast & Sets → Write prompts, unmarked entries as text only", () => {
  it("all unmarked: every shot gets a prompt and every entry with no reference is saved as text only", async () => {
    const p = await reviewed();
    expect(statuses(p)).toEqual({ Ada: "unmapped", "Paperclip Gang": "review", "Matchbox Alley": "unmapped", "Thimble Shelf": "unmapped", "Rusty Key": "unmapped" });
    expect(magicCastReviewCount(p)).toBe(5);

    const lines: Line[] = [];
    model.calls.length = 0;
    await generateMagicPrompts(p, "key", "model", (m, l) => lines.push([m, l]), undefined, undefined, { unmappedTextOnly: true });

    // Every shot: a prompt from this run, in use.
    for (const id of SHOTS) expect(p.magicPrompts?.[id]).toMatch(/^WRITTEN \d{4}: /);
    expect(p.magicEnabled).toBe(true);
    // The shots' own prompts stay underneath.
    expect(p.scenes.flatMap((s) => s.shots).map((s) => s.prompt)).toEqual(["OWN 0100", "OWN 0200", "OWN 0300", "OWN 0400"]);
    // The entries: text only, saved as the user's decision; the unconfirmed guess keeps its references.
    expect(statuses(p)).toEqual({ Ada: "text-only", "Paperclip Gang": "review", "Matchbox Alley": "text-only", "Thimble Shelf": "text-only", "Rusty Key": "text-only" });
    expect(magicCastReviewCount(p)).toBe(1);
    const decided = Object.values(p.magicRefDecisions ?? {}).filter((d) => d?.textOnly).map((d) => d!.entityName).sort();
    expect(decided).toEqual(["Ada", "Matchbox Alley", "Rusty Key", "Thimble Shelf"]);
    // Text only: nothing cited or asked for them; the guess is still cited.
    expect(tagsIn(p).filter((t) => ["Ada", "Ada Sheet", "Matchbox Alley", "Thimble Shelf", "Rusty Key"].includes(t))).toEqual([]);
    expect(p.magicPrompts?.s2).toContain("@[Clip One]");
    const asked = model.calls.join("\n").split("\n").filter((l) => /^(0100|0300|0400) \| script audio/.test(l));
    expect(asked).toHaveLength(3);
    for (const l of asked) expect(l).not.toMatch(/MUST cite/);
    // The bible the user reviewed was used (no second read of the script).
    expect(model.calls.some((c) => c.includes("Build the STORY BIBLE"))).toBe(false);
    // Feedback: what was marked, and how many prompts were written.
    for (const name of ["Ada", "Matchbox Alley", "Thimble Shelf", "Rusty Key"]) {
      expect(lines.some(([m]) => m === `Cast & Sets: ${name} marked text-only (no reference).`)).toBe(true);
    }
    expect(lines.at(-1)).toEqual(["Magic Prompt updated 4 of 4 prompt(s) — enabled.", "done"]);
  });

  it("mixed: marked entries keep their path; only unmapped, unmarked entries go text only", async () => {
    const p = await reviewed();
    applyMagicRefDecision(p, "Ada", { refIds: ["r-ada"], confirmed: true }, () => {});
    applyMagicRefDecision(p, "Matchbox Alley", { textOnly: true }, () => {});
    applyMagicRefDecision(p, "Rusty Key", { pendingCreate: true }, () => {});
    expect(statuses(p)).toEqual({ Ada: "ready", "Paperclip Gang": "review", "Matchbox Alley": "text-only", "Thimble Shelf": "unmapped", "Rusty Key": "pending-create" });
    const before = structuredClone(p.magicRefDecisions);

    await generateMagicPrompts(p, "key", "model", () => {}, undefined, undefined, { unmappedTextOnly: true });

    expect(statuses(p)).toEqual({ Ada: "ready", "Paperclip Gang": "review", "Matchbox Alley": "text-only", "Thimble Shelf": "text-only", "Rusty Key": "pending-create" });
    // The marked entries' decisions are exactly as the user left them.
    for (const [k, d] of Object.entries(before ?? {})) expect(p.magicRefDecisions?.[k]).toEqual(d);
    for (const id of SHOTS) expect(p.magicPrompts?.[id]).toMatch(/^WRITTEN /);
    // Ada's mapped reference is cited where she appears.
    for (const id of ["s1", "s3", "s4"]) expect(p.magicPrompts?.[id]).toContain("@[Ada Sheet]");
  });

  it("other callers (the assistant's tool, per-shot regenerate) mark nothing", async () => {
    const p = await reviewed();
    await generateMagicPrompts(p, "key", "model", () => {});
    await generateMagicPrompts(p, "key", "model", () => {}, undefined, ["s3"]);
    expect(p.magicRefDecisions).toBeUndefined();
    expect(statuses(p)).toEqual({ Ada: "unmapped", "Paperclip Gang": "review", "Matchbox Alley": "unmapped", "Thimble Shelf": "unmapped", "Rusty Key": "unmapped" });
  });

  it("a writing failure names the shots left unwritten, at error level, and the next Write fills them in", async () => {
    const p = await reviewed();
    model.failShots = new Set(["0300", "0400"]);
    const lines: Line[] = [];
    await generateMagicPrompts(p, "key", "model", (m, l) => lines.push([m, l]), undefined, undefined, { unmappedTextOnly: true });

    expect(p.magicPrompts?.s1).toMatch(/^WRITTEN /);
    expect(p.magicPrompts?.s2).toMatch(/^WRITTEN /);
    expect(p.magicPrompts?.s3).not.toMatch(/^WRITTEN /);
    expect(p.magicPrompts?.s4).not.toMatch(/^WRITTEN /);
    // Each failed shot is named on its own line…
    for (const n of ["0300", "0400"]) expect(lines.some(([m, l]) => l === "error" && m.includes(`shot ${n}`) && /kept the previous text/.test(m))).toBe(true);
    // …and the summary is not a success: it names them and says how to retry.
    const [summary, level] = lines.at(-1)!;
    expect(level).toBe("error");
    expect(summary).toMatch(/2 of 4/);
    expect(summary).toContain("0300, 0400");
    expect(summary).toMatch(/Regenerate/);

    model.failShots.clear();
    const retry: Line[] = [];
    await generateMagicPrompts(p, "key", "model", (m, l) => retry.push([m, l]), undefined, undefined, { unmappedTextOnly: true });
    for (const id of SHOTS) expect(p.magicPrompts?.[id]).toMatch(/^WRITTEN /);
    expect(retry.at(-1)).toEqual(["Magic Prompt updated 4 of 4 prompt(s) — enabled.", "done"]);
  });
});
