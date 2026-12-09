/**
 * Tries the programs that come with Cascade the way Cascade uses them: voice input writes down a spoken sentence,
 * Higgsfield and OpenArt give their models and options through Cascade's own reading of them, Node's npm fetches
 * Forma into an empty folder and Node runs it, and Forma is fetched the way a team computer fetches it, started, and
 * builds and saves a model.
 *
 * It is what Publisher's "Update and Test" runs before a newer program is kept (tools.lock.json, forma.lock.json):
 *
 *   npm run check:tools -- --record FILE [names]   note how they answer now (all of them, or the ones named)
 *   npm run check:tools -- --compare FILE          try the same ones as they are now, and hold that against FILE
 *   npm run check:tools [names]                    only try them
 *
 * Between the two, the newer versions are put in the lists and fetched (`npm run fetch:tools`; Forma is fetched here).
 * A newer program passes when it works and still gives everything Cascade read from the one before. One that cannot
 * be tried on this computer is pointed out, unless the one before could be: then it fails.
 *
 * Each finding is one line on stdout: `passed`, `skipped` or `failed`, a tab, and the words for the person. Exit 1
 * when a program failed (never for --record: what does not work now is noted, and said at the compare).
 *
 * Nothing here costs money or changes an account: only version, account and catalog questions are asked. A paid
 * generation is not tried, and the compare says so for a paid service that changed.
 *
 * Windows only, as the programs are. It keeps Forma and (when Cascade has none on this computer) a small speech model
 * in %LOCALAPPDATA%\cascade-check-tools, so a second run fetches less.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { McpManager } from "../src/main/mcp.js";
import { FORMA_SERVER, FORMA_VERSION, formaInstalled, nodeWithNpm, runProgram, setUpForma, type NodeWithNpm } from "../src/main/model3d/forma-setup.js";
import { boundsSize, glbStatsFile } from "../src/main/model3d/glb-stats.js";
import { FORMA_TOOLS } from "../src/main/model3d/script.js";
import { defaultCliRun, type CliRun } from "../src/main/providers/cli-run.js";
import { HiggsfieldCliProvider, getHiggsfieldCliStatus } from "../src/main/providers/higgsfield-cli.js";
import { OpenArtCliProvider, getOpenArtCliStatus } from "../src/main/providers/openart-cli.js";
import { ensureWhisperModel, isModelReady, spawnRun, transcribeWav, whisperModelPath } from "../src/main/voice.js";
import type { CliModelSchema, OpenArtModelChoice } from "../src/shared/ipc/media.js";

const APP = path.resolve(__dirname, "..");
const CACHE = path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), "cascade-check-tools");

// --------------------------------------------------------------------------------------------- what came of a try

/** What came of trying one program. */
export type Outcome =
  /** It works. `did`: what it did, to follow its name ("Forma 0.4.5 ..."). `facts`: what Cascade read from it. */
  | { version: string; did: string; facts: string[]; sample?: string[] }
  /** It could not be tried on this computer (not signed in, nothing to speak with). To follow its name. */
  | { version: string; untried: string }
  /** It was tried, and does not work. To follow its name. */
  | { version: string; broken: string };

export interface Line {
  state: "passed" | "skipped" | "failed";
  words: string;
}

/** The programs, by their names in the lists, as a person knows them. Making something with a `paid` one costs credits. */
export const PROGRAMS: Record<string, { name: string; paid?: true }> = {
  whisper: { name: "Voice input" },
  higgsfield: { name: "Higgsfield", paid: true },
  openart: { name: "OpenArt", paid: true },
  node: { name: "Node" },
  forma: { name: "Forma" },
};

/** What to say of a program that was only tried. */
export function triedLine(id: string, now: Outcome): Line {
  const called = `${PROGRAMS[id].name} ${now.version}`;
  if ("broken" in now) return { state: "failed", words: `${called} ${now.broken}.` };
  if ("untried" in now) return { state: "skipped", words: `${called} ${now.untried}.` };
  return { state: "passed", words: `${called} ${now.did}.` };
}

/**
 * What to say of a program as it is now, held against how it answered before. It fails when it does not work, when
 * it no longer gives something Cascade read from the one before, or when it cannot be tried where the one before
 * could (a newer program that no longer finds the sign-in); what it gives in addition is fine.
 */
export function comparedLines(id: string, before: Outcome, now: Outcome): Line[] {
  const { name, paid } = PROGRAMS[id];
  const called = `${name} ${now.version}`;
  if ("untried" in now && "facts" in before) {
    return [{ state: "failed", words: `${called} ${now.untried}. That did work ${now.version === before.version ? "a moment ago" : `with ${before.version}`}.` }];
  }
  if (!("facts" in now)) return [triedLine(id, now)];
  const lines: Line[] = [];
  if (!("facts" in before)) {
    lines.push({ state: "passed", words: `${called} ${now.did}. ${before.version} could not be tried before it, so there was nothing to hold it against.` });
  } else {
    const has = new Set(now.facts);
    const gone = before.facts.filter((fact) => !has.has(fact));
    if (gone.length) {
      const more = gone.length > 3 ? ` (and ${gone.length - 3} more)` : "";
      return [{ state: "failed", words: `${called} did not give Cascade everything ${before.version} gave. Missing: ${gone.slice(0, 3).join("; ")}${more}.` }];
    }
    lines.push({ state: "passed", words: `${called} ${now.did}${now.version === before.version ? "" : `, as ${before.version} did`}.` });
  }
  if (paid && now.version !== before.version) {
    lines.push({ state: "skipped", words: `Nothing was generated with ${called}, because that costs credits. Make one picture with it in Cascade before you release.` });
  }
  return lines;
}

/** `count` of a list, spread over it from first to last, so that a sample is not all of one kind. */
export function spread<T>(list: readonly T[], count: number): T[] {
  if (list.length <= count) return [...list];
  return Array.from({ length: count }, (_, i) => list[Math.round((i * (list.length - 1)) / (count - 1))]);
}

/** The words of a text and nothing else, to hold what was written down against what was said. */
export const wordsOf = (text: string): string => (text.toLowerCase().match(/[a-z0-9']+/g) ?? []).join(" ");

/** How many of the words that were said are in what was written down, in the order they were said. */
export function wordsKept(said: string, written: string): number {
  const a = wordsOf(said).split(" ").filter(Boolean);
  const b = wordsOf(written).split(" ").filter(Boolean);
  // The longest row of words the two share, with others in between.
  let row = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = word === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
}

/**
 * A program's questions one after the other. Cascade's reading of a service asks some in the background (prices)
 * while others are waited for, and a question asked beside another is sometimes not answered: here that would look
 * like a program that gives less.
 */
export function oneAtATime(run: CliRun): CliRun {
  let last: Promise<unknown> = Promise.resolve();
  return (args, opts) => {
    const answer = last.then(() => run(args, opts));
    last = answer.catch(() => undefined);
    return answer;
  };
}

/**
 * What Cascade read from a media service: its models, and the options of the sampled ones, one fact each. An option
 * is a fact per value, so that a newer program that offers more still gives every fact.
 */
export function catalogFacts(models: readonly OpenArtModelChoice[], schemas: ReadonlyArray<CliModelSchema | null>, workflows: readonly string[] = []): string[] {
  const facts = models.map((m) => `the ${m.videoInput ? "video" : "image"} model ${m.id}`);
  for (const id of workflows) facts.push(`the workflow ${id}`);
  for (const schema of schemas) {
    if (!schema) continue;
    const of = schema.jobType;
    for (const field of schema.fields) {
      facts.push(`${of}'s option ${field.name}`);
      for (const value of field.values ?? []) facts.push(`${of}'s ${field.name} ${value}`);
    }
    for (const ratio of schema.aspectRatios) facts.push(`${of}'s shape ${ratio}`);
    for (const seconds of schema.durations) facts.push(`${of}'s length of ${seconds} s`);
    for (const role of schema.roles) facts.push(`${of}'s input ${role}`);
  }
  return facts;
}

/** `--record FILE [names]`, `--compare FILE`, or `[names]`. Throws in words on anything else. */
export function parseArgs(args: readonly string[]): { mode: "record" | "compare" | "try"; file: string | null; ids: string[] } {
  const mode = args[0] === "--record" ? "record" : args[0] === "--compare" ? "compare" : "try";
  const file = mode === "try" ? null : (args[1] ?? null);
  if (mode !== "try" && !file) throw new Error(`${args[0]} needs the file to ${mode === "record" ? "write" : "read"}.`);
  const ids = args.slice(mode === "try" ? 0 : 2);
  if (mode === "compare" && ids.length) throw new Error("--compare tries the programs its file names: none are named with it.");
  for (const id of ids) if (!PROGRAMS[id]) throw new Error(`There is no program called "${id}" (there are: ${Object.keys(PROGRAMS).join(", ")}).`);
  return { mode, file, ids: ids.length ? [...new Set(ids)] : Object.keys(PROGRAMS) };
}

// ------------------------------------------------------------------------------------------------- the tries

class Broken extends Error {}
class Untried extends Error {}

const lastLine = (text: string): string => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").replace(/\.$/, "").slice(0, 400);

/** A program's entry in tools.lock.json. */
function listed(id: string): { version: string; sha256: string } {
  const list = JSON.parse(fs.readFileSync(path.join(APP, "tools.lock.json"), "utf8")) as Record<string, { version: string; sha256: string }>;
  if (!list[id]) throw new Error(`tools.lock.json has no "${id}".`);
  return list[id];
}

/** A file of a program in `app/resources`, which must be the version the list names (fetch-tools.mjs stamps it). */
function fetched(id: string, file: string): string {
  const { version, sha256 } = listed(id);
  let stamp = "";
  try {
    stamp = fs.readFileSync(path.join(APP, "resources", id, ".tool.json"), "utf8");
  } catch {
    /* never fetched */
  }
  if (stamp !== JSON.stringify({ version, sha256 })) throw new Broken(NOT_FETCHED);
  return path.join(APP, "resources", id, file);
}

/** For a program that `npm run fetch:tools` has not put in app/resources yet (Publisher does that before it asks). */
const NOT_FETCHED = "has not been downloaded into this copy of Cascade yet (`npm run fetch:tools` does that)";

/**
 * Forma in `dir`, started by `node` as Cascade starts it. Where the version this Cascade names is not in `dir` yet,
 * that Node's npm fetches it first (`fetched` says whether it did). The caller shuts it down. What goes wrong is
 * thrown in words that follow "Forma <version>".
 */
async function formaStarted(dir: string, node: NodeWithNpm | null, work: string): Promise<{ mcp: McpManager; fetched: boolean }> {
  const fetchedNow = !formaInstalled(dir);
  let entry: { command: string; args: string[] };
  try {
    entry = await setUpForma({ dir, node });
  } catch (e) {
    throw new Broken(`could not be set up: ${reason(e)}`);
  }
  const mcp = new McpManager(path.join(work, "mcp.json"));
  mcp.setCommandServer(FORMA_SERVER, entry.command, entry.args);
  await mcp.reload();
  const status = mcp.getStatuses().find((s) => s.name === FORMA_SERVER);
  if (status?.status !== "connected") {
    await mcp.shutdown();
    throw new Broken(`${fetchedNow ? "was fetched, but " : ""}does not start: ${reason(status?.error ?? "no reason given")}`);
  }
  return { mcp, fetched: fetchedNow };
}

async function tryNode(work: string): Promise<Outcome> {
  const { version } = listed("node");
  const node = fetched("node", "node.exe");
  const said = await runProgram(node, ["--version"], APP);
  if (said.code !== 0) throw new Broken(`does not start${said.output ? `: ${lastLine(said.output)}` : ""}`);
  if (said.output.trim() !== `v${version}`) throw new Broken(`says it is ${said.output.trim()}`);
  const versions: string[] = [];
  for (const cli of ["npm", "npx"]) {
    const answer = await runProgram(node, [fetched("node", `node_modules/npm/bin/${cli}-cli.js`), "--version"], APP);
    // Its last line that is a version: a warning may come before it.
    const its = answer.output.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d+\.\d+\.\d+\S*$/.test(l)).at(-1);
    if (answer.code !== 0 || !its) throw new Broken(`starts, but its ${cli} does not: ${lastLine(answer.output) || "it said nothing"}`);
    versions.push(its);
  }
  // Then as Cascade uses it: its npm fetches Forma into an empty folder, and it runs Forma.
  try {
    const forma = await formaStarted(path.join(work, "forma"), nodeWithNpm(node, undefined), work);
    await forma.mcp.shutdown();
  } catch (e) {
    if (!(e instanceof Broken)) throw e;
    throw new Broken(`starts, and so do its npm and npx, but with it Forma ${FORMA_VERSION} ${e.message}`);
  }
  return { version, did: `starts, and so do its npm and npx (${versions[0]}); its npm fetched Forma ${FORMA_VERSION}, and it ran it`, facts: [] };
}

const SENTENCE = "The quick brown fox jumps over the lazy dog.";

/** Have Windows speak a sentence into a file of the kind voice input records (16 kHz, one channel). False when it cannot. */
async function spoken(sentence: string, file: string): Promise<boolean> {
  const quoted = (text: string): string => `'${text.replace(/'/g, "''")}'`;
  const script = [
    "Add-Type -AssemblyName System.Speech",
    "$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
    "$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    `$voice.SetOutputToWaveFile(${quoted(file)}, $format)`,
    `$voice.Speak(${quoted(sentence)})`,
    "$voice.Dispose()",
  ].join("; ");
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { code } = await runProgram(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], path.dirname(file));
  try {
    // More than its header and a second of sound.
    return code === 0 && fs.statSync(file).size > 44 + 32_000;
  } catch {
    return false;
  }
}

/** A speech model: the one Cascade already has on this computer, else a small one of the check's own. */
async function speechModel(): Promise<string> {
  const cascades = path.join(process.env.APPDATA ?? "", "cascade-app", "whisper");
  for (const model of ["base.en", "small.en", "tiny.en"] as const) if (isModelReady(cascades, model)) return whisperModelPath(cascades, model);
  return ensureWhisperModel(path.join(CACHE, "whisper"), "tiny.en");
}

async function tryWhisper(work: string): Promise<Outcome> {
  const { version } = listed("whisper");
  const bin = fetched("whisper", "whisper-cli.exe");
  const help = await runProgram(bin, ["--help"], work);
  // A file it needs that is missing (the Visual C++ runtime) ends it before it says anything.
  if (help.code !== 0) throw new Broken(`does not start${help.output ? `: ${lastLine(help.output)}` : " (a file it needs may be missing)"}`);
  const wav = path.join(work, "said.wav");
  if (!(await spoken(SENTENCE, wav))) throw new Untried("starts, but this computer could not speak a sentence for it to write down, so that was not tried");
  let modelPath = "";
  try {
    modelPath = await speechModel();
  } catch (e) {
    throw new Untried(`starts, but its speech model could not be downloaded (${reason(e)}), so writing down speech was not tried`);
  }
  let text = "";
  const enough = AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS);
  try {
    text = await transcribeWav({ bin, modelPath, wavPath: wav, outBase: path.join(work, "heard"), language: "en" }, (file, argv, opts) => spawnRun(file, argv, { ...opts, signal: enough }));
  } catch (e) {
    if (enough.aborted) throw new Broken("starts, but was still writing down one spoken sentence after two minutes");
    throw new Broken(`starts, but could not write down a spoken sentence: ${reason(e)}`);
  }
  // Held against the sentence itself, not against what the version before wrote: a newer one may hear a word of a
  // computer's voice differently, and still works. One that writes down little of it, or nothing, does not.
  const wrote = text.replace(/\s+/g, " ").trim().slice(0, 200);
  const said = wordsOf(SENTENCE).split(" ").length;
  const kept = wordsKept(SENTENCE, text);
  if (!wordsOf(text)) throw new Broken("starts, but wrote down nothing of a spoken sentence");
  if (kept < said - 2) throw new Broken(`starts, but wrote down a spoken sentence as "${wrote}"`);
  const did = wordsOf(text) === wordsOf(SENTENCE) ? "wrote down a spoken sentence word for word" : `wrote down a spoken sentence with ${kept} of its ${said} words right ("${wrote}")`;
  return { version, did, facts: [] };
}

const TRANSCRIBE_TIMEOUT_MS = 2 * 60 * 1000;

/** The options of the sampled models, one model after the other. One that gave none is asked once more. */
async function optionsOf(provider: { modelOptions(id: string): Promise<CliModelSchema | null> }, ids: readonly string[]): Promise<Array<CliModelSchema | null>> {
  const read = (id: string): Promise<CliModelSchema | null> => provider.modelOptions(id).catch(() => null);
  const schemas: Array<CliModelSchema | null> = [];
  for (const id of ids) schemas.push((await read(id)) ?? (await read(id)));
  return schemas;
}

/** The sample of before where there is one, so that the same models are asked about; else a spread of what is listed. */
const sampleOf = (before: Outcome | undefined, models: readonly OpenArtModelChoice[], count: number): string[] =>
  before && "sample" in before && before.sample ? before.sample : spread(models.map((m) => m.id).sort(), count);

async function tryHiggsfield(before?: Outcome): Promise<Outcome> {
  const { version } = listed("higgsfield");
  const binary = fetched("higgsfield", "hf.exe");
  const run = oneAtATime(defaultCliRun(binary));
  const status = await getHiggsfieldCliStatus(binary, run);
  if (!status.version) throw new Broken("does not start");
  if (!status.version.includes(version)) throw new Broken(`says it is "${status.version}"`);
  if (!status.authenticated) throw new Untried("starts, but Higgsfield is not signed in on this computer, so reading its models was not tried");
  const provider = new HiggsfieldCliProvider({ binary: () => binary, run });
  const models = await provider.listModelChoices();
  if (!models.length) throw new Broken("starts, but gave Cascade no models");
  const workflows = await provider.listWorkflowChoices().then((list) => list.map((w) => w.id), () => []);
  const sample = sampleOf(before, models, 12);
  const schemas = await optionsOf(provider, sample);
  if (!schemas.some(Boolean)) throw new Broken(NO_OPTIONS);
  const read = `${models.length} models, ${workflows.length} workflows and the options of ${schemas.filter(Boolean).length} models`;
  return { version, did: `gave Cascade its ${read}`, facts: catalogFacts(models, schemas, workflows), sample };
}

/** A service that lists its models and gives the options of none of the ones asked about: Cascade could not offer any. */
const NO_OPTIONS = "starts and lists its models, but gave Cascade the options of none of the ones it was asked about";

async function tryOpenArt(before?: Outcome): Promise<Outcome> {
  const { version } = listed("openart");
  const binary = fetched("openart", "openart.exe");
  const run = oneAtATime(defaultCliRun(binary));
  const status = await getOpenArtCliStatus(binary, run);
  if (!status.version) throw new Broken("does not start");
  if (!status.version.includes(version)) throw new Broken(`says it is "${status.version}"`);
  if (!status.authenticated) throw new Untried("starts, but OpenArt is not signed in on this computer, so reading its models was not tried");
  const provider = new OpenArtCliProvider({ binary: () => binary, run });
  const models = await provider.listModelChoices();
  if (!models.length) throw new Broken("starts, but gave Cascade no models");
  // Each model's options take several questions here, so fewer are sampled.
  const sample = sampleOf(before, models, 4);
  const schemas = await optionsOf(provider, sample);
  if (!schemas.some(Boolean)) throw new Broken(NO_OPTIONS);
  return { version, did: `gave Cascade its ${models.length} models and the options of ${schemas.filter(Boolean).length} models`, facts: catalogFacts(models, schemas), sample };
}

/** A small side table of three parts in two materials: what 3D Suite's agent writes. */
const TABLE = [
  'units("mm")',
  'foot = cyl(150, 20, z0=0) | mat("oak", color=(0.55, 0.38, 0.22), roughness=0.7)',
  'post = cyl(25, 380, z0=20) | mat("steel", color=(0.6, 0.6, 0.62), metallic=0.8, roughness=0.3)',
  'top = cyl(250, 30, z0=400) | mat("oak", color=(0.55, 0.38, 0.22), roughness=0.7)',
].join("\n");

async function tryForma(work: string): Promise<Outcome> {
  const version = FORMA_VERSION;
  let node: string;
  try {
    node = fetched("node", "node.exe");
  } catch (e) {
    if (e instanceof Broken) throw new Broken(`could not be fetched, because Cascade's own Node ${e.message}`);
    throw e;
  }
  // As a team computer has it: fetched by Cascade's own Node, into a folder that may hold the Forma of before.
  const { mcp, fetched: fetchedNow } = await formaStarted(path.join(CACHE, "forma"), nodeWithNpm(node, undefined), work);
  try {
    const lacking = FORMA_TOOLS.filter((tool) => !(`${FORMA_SERVER}__${tool}` in mcp.getTools()));
    if (lacking.length) throw new Broken(`starts, but no longer has the tool${lacking.length > 1 ? "s" : ""} ${lacking.join(", ")} that 3D Suite uses`);
    const ask = async (tool: string, args: Record<string, unknown>, what: string): Promise<void> => {
      let answer = "";
      try {
        answer = await mcp.callRaw(FORMA_SERVER, tool, args);
      } catch (e) {
        answer = `ERROR: ${reason(e)}`;
      }
      if (answer.startsWith("ERROR:")) throw new Broken(`starts, but could not ${what}: ${reason(answer.slice(6).trim())}`);
    };
    const glb = path.join(work, "table.glb");
    const png = path.join(work, "table.png");
    await ask("tx", { action: "reset" }, "empty its scene");
    await ask("eval", { code: TABLE }, "build a model from a script");
    await ask("export", { path: glb, scene: true }, "save the model");
    await ask("export", { path: png, view: "iso" }, "make a picture of the model");
    let stats;
    try {
      stats = glbStatsFile(glb);
    } catch (e) {
      throw new Broken(`starts, but the model it saved cannot be read: ${reason(e)}`);
    }
    const isPng = fs.existsSync(png) && fs.readFileSync(png).subarray(1, 4).toString("latin1") === "PNG";
    if (!isPng) throw new Broken("starts, but made no picture of the model");
    // In millimetres, to the nearest ten and largest first: the same whichever way a version turns or facets the model.
    const size = stats.bounds ? boundsSize(stats.bounds).map((m) => Math.round(m * 100) * 10).sort((a, b) => b - a).join(" x ") : "nothing";
    const facts = [
      ...FORMA_TOOLS.map((tool) => `the tool ${tool}`),
      ...stats.parts.map((part) => `the part ${part.name} of ${[...part.materials].sort().join(" and ") || "no material"}`).sort(),
      `a model of ${size} mm`,
      "a picture of the model",
    ];
    // Only what happened: a version that was tried here before is still in its folder, and is not fetched again.
    const came = fetchedNow ? "was fetched as a team computer fetches it, started" : "(fetched here before) started";
    return { version, did: `${came}, and built and saved a model of ${stats.parts.length} parts`, facts };
  } finally {
    await mcp.shutdown();
  }
}

/** Try one program. Never throws: what went wrong is the outcome. */
async function tried(id: string, before: Outcome | undefined): Promise<Outcome> {
  let version = "(unknown version)";
  let work: string | null = null;
  try {
    version = id === "forma" ? FORMA_VERSION : listed(id).version;
    work = fs.mkdtempSync(path.join(os.tmpdir(), `cascade-check-${id}-`));
    if (id === "node") return await tryNode(work);
    if (id === "whisper") return await tryWhisper(work);
    if (id === "higgsfield") return await tryHiggsfield(before);
    if (id === "openart") return await tryOpenArt(before);
    return await tryForma(work);
  } catch (e) {
    if (e instanceof Untried) return { version, untried: e.message };
    return { version, broken: e instanceof Broken ? e.message : `could not be tried: ${reason(e)}` };
  } finally {
    try {
      if (work) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* a file of it is still held: it is in the temporary folder, which Windows empties */
    }
  }
}

async function main(args: readonly string[]): Promise<number> {
  if (process.platform !== "win32") throw new Error("The programs that come with Cascade are tried on Windows only.");
  const { mode, file, ids } = parseArgs(args);
  const before = mode === "compare" ? (JSON.parse(fs.readFileSync(file!, "utf8")) as Record<string, Outcome>) : {};
  const now: Record<string, Outcome> = {};
  let failed = false;
  for (const id of mode === "compare" ? Object.keys(before).filter((known) => PROGRAMS[known]) : ids) {
    now[id] = await tried(id, before[id]);
    for (const { state, words } of mode === "compare" ? comparedLines(id, before[id], now[id]) : [triedLine(id, now[id])]) {
      console.log(`${state}\t${words}`);
      failed ||= state === "failed";
    }
  }
  if (mode === "record") fs.writeFileSync(file!, `${JSON.stringify(now, null, 2)}\n`);
  return failed && mode !== "record" ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  // Exits by itself: a provider may still be reading prices in the background, which nothing here waits for.
  main(process.argv.slice(2)).then(
    (code) => process.stdout.write("", () => process.exit(code)),
    (fault) => {
      console.error(fault instanceof Error ? fault.message : fault);
      process.exit(2);
    }
  );
}
