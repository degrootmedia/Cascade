/**
 * `npm run check:tools` (scripts/check-tools.ts): Cascade tries the programs that come with it the way it uses them,
 * for Publisher's "Update and Test". The tries themselves need the real programs, a sign-in and the network, and are
 * run for real before a newer program is kept. Here: what is said of a try, and when a newer program passes.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PROGRAMS, catalogFacts, comparedLines, oneAtATime, parseArgs, spread, triedLine, wordsKept, wordsOf, type Outcome } from "../scripts/check-tools.js";
import type { CliModelSchema, CliOptionField, OpenArtModelChoice } from "../src/shared/ipc/media.js";

const app = path.resolve(__dirname, "..");
const works = (version: string, facts: string[], did = "gave Cascade its 2 models"): Outcome => ({ version, did, facts });

describe("a newer program held against the one before", () => {
  it("passes when it still gives everything Cascade read before; what it gives in addition is fine", () => {
    expect(comparedLines("node", works("24.23.0", [], "starts"), works("24.24.0", [], "starts"))).toEqual([{ state: "passed", words: "Node 24.24.0 starts, as 24.23.0 did." }]);
    expect(comparedLines("forma", works("0.4.5", ["the tool eval", "the part top of oak"], "built a model"), works("0.4.6", ["the part top of oak", "the tool eval", "the tool sweep"], "built a model"))).toEqual([
      { state: "passed", words: "Forma 0.4.6 built a model, as 0.4.5 did." },
    ]);
  });

  it("fails when something Cascade read before is gone, and names it", () => {
    const before = works("1.1.25", ["the image model a", "the image model b", "the video model c", "a's option resolution", "a's resolution 2k"]);
    expect(comparedLines("higgsfield", before, works("1.2.3", ["the image model a", "a's option resolution"]))).toEqual([
      { state: "failed", words: "Higgsfield 1.2.3 did not give Cascade everything 1.1.25 gave. Missing: the image model b; the video model c; a's resolution 2k." },
    ]);
    expect(comparedLines("higgsfield", before, works("1.2.3", []))[0].words).toBe(
      "Higgsfield 1.2.3 did not give Cascade everything 1.1.25 gave. Missing: the image model a; the image model b; the video model c (and 2 more)."
    );
  });

  it("fails when it does not work, and is pointed out when it could not be tried on this computer", () => {
    const before = works("b5454", [], "wrote down a spoken sentence word for word");
    expect(comparedLines("whisper", before, { version: "b5907", broken: "does not start (a file it needs may be missing)" })).toEqual([
      { state: "failed", words: "Voice input b5907 does not start (a file it needs may be missing)." },
    ]);
    expect(comparedLines("openart", { version: "0.1.1", untried: "starts, but OpenArt is not signed in on this computer, so reading its models was not tried" }, { version: "0.1.2", untried: "starts, but OpenArt is not signed in on this computer, so reading its models was not tried" })).toEqual([
      { state: "skipped", words: "OpenArt 0.1.2 starts, but OpenArt is not signed in on this computer, so reading its models was not tried." },
    ]);
  });

  it("fails when it cannot be tried where the one before could: a newer program that no longer finds the sign-in is not kept", () => {
    const signedOut = "starts, but Higgsfield is not signed in on this computer, so reading its models was not tried";
    expect(comparedLines("higgsfield", works("1.1.25", ["the image model a"]), { version: "1.2.3", untried: signedOut })).toEqual([
      { state: "failed", words: `Higgsfield 1.2.3 ${signedOut}. That did work with 1.1.25.` },
    ]);
    // The same version, a moment later (somebody signed out meanwhile): not a pass either.
    expect(comparedLines("higgsfield", works("1.1.25", ["the image model a"]), { version: "1.1.25", untried: signedOut })[0]).toEqual({ state: "failed", words: `Higgsfield 1.1.25 ${signedOut}. That did work a moment ago.` });
  });

  it("says so when there was nothing to hold it against", () => {
    expect(comparedLines("forma", { version: "0.4.5", broken: "could not be set up: npm error" }, works("0.4.6", ["the tool eval"], "built a model"))).toEqual([
      { state: "passed", words: "Forma 0.4.6 built a model. 0.4.5 could not be tried before it, so there was nothing to hold it against." },
    ]);
  });

  it("a paid service that changed is pointed out: nothing was generated with it", () => {
    const facts = ["the image model a"];
    expect(comparedLines("higgsfield", works("1.1.25", facts), works("1.2.3", facts))).toEqual([
      { state: "passed", words: "Higgsfield 1.2.3 gave Cascade its 2 models, as 1.1.25 did." },
      { state: "skipped", words: "Nothing was generated with Higgsfield 1.2.3, because that costs credits. Make one picture with it in Cascade before you release." },
    ]);
    // The same version tried twice is not a change, and one that failed is not released anyway.
    expect(comparedLines("openart", works("0.1.1", facts), works("0.1.1", facts))).toEqual([{ state: "passed", words: "OpenArt 0.1.1 gave Cascade its 2 models." }]);
    expect(comparedLines("openart", works("0.1.1", facts), works("0.1.2", []))).toHaveLength(1);
  });

  it("a program that was only tried is said in the same words", () => {
    expect(triedLine("node", works("24.23.0", [], "starts, and so do its npm and npx (11.21.3)"))).toEqual({ state: "passed", words: "Node 24.23.0 starts, and so do its npm and npx (11.21.3)." });
    expect(triedLine("node", { version: "24.23.0", broken: "does not start" })).toEqual({ state: "failed", words: "Node 24.23.0 does not start." });
    expect(triedLine("higgsfield", { version: "1.1.25", untried: "starts, but Higgsfield is not signed in on this computer, so reading its models was not tried" }).state).toBe("skipped");
  });
});

describe("what Cascade reads from a media service", () => {
  const model = (id: string, video = false): OpenArtModelChoice => ({ id, displayName: id, description: "", imageInput: !video, videoInput: video, cost: null });
  const field = (name: string, values?: string[]): CliOptionField => ({ name, flag: name, aliases: [], kind: values ? "enum" : "integer", group: "core", ...(values ? { values } : {}), emit: "value", source: "parameters" });
  const schema = (jobType: string, fields: CliOptionField[], more: Partial<CliModelSchema> = {}): CliModelSchema => ({ jobType, cliVersion: null, fetchedAt: 0, fields, aspectRatios: [], durations: [], roles: [], raw: null, ...more });

  it("is a fact per model, workflow, option and value, so a program that offers more still gives every one", () => {
    const before = catalogFacts([model("hf:flux"), model("hf:veo", true)], [schema("flux", [field("resolution", ["1k", "2k"]), field("width")], { aspectRatios: ["1:1"], roles: ["imagereferences"] }), null], ["hf:workflow:studio"]);
    expect(before).toEqual([
      "the image model hf:flux",
      "the video model hf:veo",
      "the workflow hf:workflow:studio",
      "flux's option resolution",
      "flux's resolution 1k",
      "flux's resolution 2k",
      "flux's option width",
      "flux's shape 1:1",
      "flux's input imagereferences",
    ]);
    const now = catalogFacts(
      [model("hf:flux"), model("hf:new"), model("hf:veo", true)],
      [schema("flux", [field("resolution", ["1k", "2k", "4k"]), field("width"), field("seed")], { aspectRatios: ["1:1", "16:9"], roles: ["imagereferences"] }), schema("veo", [field("duration")], { durations: [4, 8] })],
      ["hf:workflow:studio"]
    );
    expect(before.filter((fact) => !now.includes(fact))).toEqual([]);
    expect(now).toContain("veo's length of 8 s");
    // A value Cascade offered that is gone is a fact that is gone.
    const less = catalogFacts([model("hf:flux"), model("hf:veo", true)], [schema("flux", [field("resolution", ["1k"]), field("width")], { aspectRatios: ["1:1"], roles: ["imagereferences"] })], ["hf:workflow:studio"]);
    expect(before.filter((fact) => !less.includes(fact))).toEqual(["flux's resolution 2k"]);
  });

  it("samples models from the whole list, first to last", () => {
    expect(spread(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"], 4)).toEqual(["a", "d", "g", "j"]);
    expect(spread(["a", "b"], 4)).toEqual(["a", "b"]);
    expect(new Set(spread(Array.from({ length: 102 }, (_, i) => i), 12)).size).toBe(12);
  });

  it("asks a program one question at a time, in the order they were asked, whatever came of the one before", async () => {
    const order: string[] = [];
    let open = 0;
    const run = oneAtATime(async (args) => {
      expect(++open, "never two at once").toBe(1);
      order.push(`asked ${args[0]}`);
      await new Promise((answered) => setTimeout(answered, args[0] === "slow" ? 40 : 5));
      order.push(`answered ${args[0]}`);
      open--;
      if (args[0] === "fails") throw new Error("no answer");
      return { code: 0, stdout: args[0], stderr: "" };
    });
    const answers = await Promise.allSettled([run(["slow"]), run(["fails"]), run(["last"])]);
    expect(order).toEqual(["asked slow", "answered slow", "asked fails", "answered fails", "asked last", "answered last"]);
    expect(answers.map((a) => (a.status === "fulfilled" ? a.value.stdout : "rejected"))).toEqual(["slow", "rejected", "last"]);
  });
});

describe("voice input, held against the sentence that was spoken", () => {
  const said = "The quick brown fox jumps over the lazy dog.";

  it("looks at the words alone", () => {
    expect(wordsOf(" The quick, brown fox - it's 9!\n")).toBe("the quick brown fox it's 9");
    expect(wordsOf("[BLANK_AUDIO]")).toBe("blank audio");
    expect(wordsOf("...")).toBe("");
  });

  it("counts the words that were written down in the order they were said", () => {
    expect(wordsKept(said, " The quick brown fox jumps over the lazy dog.\n")).toBe(9);
    // A word heard differently, one left out, some put in: the others still count.
    expect(wordsKept(said, "The quick brown box jumps over the lazy dog")).toBe(8);
    expect(wordsKept(said, "Quick brown fox jumps over a lazy dog")).toBe(7);
    expect(wordsKept(said, "Well, the quick brown fox, um, jumps over the lazy dog!")).toBe(9);
    // Nothing of it, and the right words in no order, are not the sentence.
    expect(wordsKept(said, "[BLANK_AUDIO]")).toBe(0);
    expect(wordsKept(said, "")).toBe(0);
    expect(wordsKept(said, "dog lazy the over jumps fox brown quick the")).toBe(3);
  });
});

describe("how the check is run", () => {
  it("notes all the programs or the ones named, compares the ones its file names, or only tries them", () => {
    expect(parseArgs(["--record", "before.json"])).toEqual({ mode: "record", file: "before.json", ids: ["whisper", "higgsfield", "openart", "node", "forma"] });
    expect(parseArgs(["--record", "before.json", "forma", "node", "forma"])).toEqual({ mode: "record", file: "before.json", ids: ["forma", "node"] });
    expect(parseArgs(["--compare", "before.json"]).mode).toBe("compare");
    expect(parseArgs(["whisper"])).toEqual({ mode: "try", file: null, ids: ["whisper"] });
    expect(() => parseArgs(["--compare"])).toThrow("--compare needs the file to read.");
    expect(() => parseArgs(["--record"])).toThrow("--record needs the file to write.");
    expect(() => parseArgs(["--compare", "before.json", "forma"])).toThrow("none are named with it");
    expect(() => parseArgs(["--record", "before.json", "blender"])).toThrow('There is no program called "blender" (there are: whisper, higgsfield, openart, node, forma).');
  });

  it("knows every program of the lists: one added to a list without a try here fails this", () => {
    const tools = Object.keys(JSON.parse(fs.readFileSync(path.join(app, "tools.lock.json"), "utf8")) as object);
    expect(Object.keys(PROGRAMS).sort()).toEqual([...tools, "forma"].sort());
    expect(fs.existsSync(path.join(app, "forma.lock.json"))).toBe(true);
  });

  it("is `npm run check:tools`, run with a tool that is in Cascade's own packages", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    expect(pkg.scripts["check:tools"]).toBe("tsx scripts/check-tools.ts");
    expect(pkg.devDependencies.tsx).toBeTruthy();
  });

  // Outside the test runner, as Publisher runs it: the whole script loads, and a file that names no program is nothing to try.
  it.runIf(process.platform === "win32")("starts as a program of its own, says what is wrong with how it was asked, and fails nothing when there is nothing to try", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-check-"));
    try {
      const run = (...args: string[]) => spawnSync(process.execPath, [path.join(app, "node_modules", "tsx", "dist", "cli.mjs"), path.join(app, "scripts", "check-tools.ts"), ...args], { cwd: app, encoding: "utf8" });
      fs.writeFileSync(path.join(dir, "before.json"), "{}");
      const nothing = run("--compare", path.join(dir, "before.json"));
      expect([nothing.status, nothing.stdout, nothing.stderr]).toEqual([0, "", ""]);
      const wrong = run("--record", path.join(dir, "new.json"), "blender");
      expect([wrong.status, wrong.stdout]).toEqual([2, ""]);
      expect(wrong.stderr).toContain('There is no program called "blender"');
      expect(fs.existsSync(path.join(dir, "new.json"))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
