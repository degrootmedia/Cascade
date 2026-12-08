/**
 * Getting a gallery model ready for Tripo's texturing (2026-12-08). Cascade sends a model for texturing only with
 * packed UVs: every part has UVs (`TEXCOORD_0`) inside the 0-1 square, and no two places that share a material share a
 * place of the square, within a part or between parts. Tripo keeps the UVs it is given exactly, and bakes one texture
 * per part and material (measured on a live job, 2026-12-08: the crash test dummy's five parts and five materials came
 * back with five textures). So parts of different materials may each fill the whole square, and parts that share a
 * material are packed together. A model without UVs gets Tripo's own layout.
 *
 * Forma writes no UVs unless asked (`unwrap()`, forma-3d 0.4.5: LSCM charts packed into 0-1, one part at a time, so
 * each part fills the whole square). `addUvs` rebuilds a Forma model from its saved script, unwraps every part that has
 * no UVs, and Cascade packs the parts that share a material together (uv-pack.ts). The gallery's .glb is replaced only
 * once the result is checked: the same parts, triangles, bounds and materials (probed on a real model: the render is
 * byte for byte the same), and UVs that pass. Free and local.
 *
 * A model's UVs can also be packed by hand in Blender and exported over `<name>.glb`. Its script then no longer builds
 * that file: `glbAgainstScript` says so (the script records the hash of the .glb it was written with), and nothing that
 * rebuilds from the script (Add UVs, a refinement loop) may run on it, or it would undo the user's work.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { MODEL3D_UV_COLLAPSED, MODEL3D_UV_OVERLAP, PICTURE_STALE_MS, blenderUvSteps, type Model3dTexturing } from "../../shared/model3d.js";
import { readGlb } from "../mograph/model-import.js";
import { glbStats, type GlbPartStats, type GlbStats } from "./glb-stats.js";
import { scriptGlbSha, scriptText, type SceneScript } from "./script.js";
import { packFormaExport } from "./uv-pack.js";

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** A .glb newer than its script by more than this (a script saved before scripts kept the .glb's hash) was changed after. */
const LEGACY_SLACK_MS = 2000;

/** Forma's unwrap, as its own docs recommend it: charts split at 45 degrees, 1% of the square between islands. */
export const UNWRAP = "unwrap(angle=45, margin=0.01)";

/** A verdict's words inside a sentence: its first letter lower case, part names as they are ("overlapping on baseOverlap"). */
export const inSentence = (words: string): string => (words ? words[0]!.toLowerCase() + words.slice(1) : words);

/** A share as people read it: "12%", "0.7%". */
const pct = (x: number): string => (x >= 0.1 ? `${Math.round(x * 100)}%` : `${(Math.round(x * 1000) / 10).toFixed(1)}%`);
/** Up to three names, then how many more. */
const names = (parts: readonly GlbPartStats[]): string => {
  const n = parts.map((p) => p.name);
  return n.length <= 3 ? n.join(", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`;
};

/** A part whose UVs mostly cover nothing (all at one point, or on a line): an overlap check alone would pass it. */
const collapsed = (p: GlbPartStats): boolean => p.uv.mapped > 0 && p.uv.zeroArea / p.uv.mapped > MODEL3D_UV_COLLAPSED;

/**
 * What a model's UVs are, in the panel's words, from its stats (`uvShared`: how much parts that share a material overlap
 * each other; parts of different materials each have a texture, so each may fill the whole square).
 */
export function uvVerdict(stats: Pick<GlbStats, "parts"> & Partial<Pick<GlbStats, "uvShared">>): Pick<Model3dTexturing, "uvs" | "words" | "detail"> {
  const solid = stats.parts.filter((p) => p.uv.triangles > 0);
  if (!solid.length) return { uvs: "unreadable", words: "The .glb has no surfaces to paint", detail: "" };
  const detail = solid
    .map((p) => {
      const u = p.uv;
      if (!u.mapped) return `${p.name}: no UVs`;
      const bits = [`${pct(u.coverage)} of the square used`, u.overlap > MODEL3D_UV_OVERLAP ? `${pct(u.overlap)} overlapping` : "no overlap"];
      if (u.mapped < u.triangles) bits.push(`${u.triangles - u.mapped} of ${u.triangles} triangles without UVs`);
      if (u.outside) bits.push(`${u.outside} triangles outside the 0-1 square`);
      if (collapsed(p)) bits.push(`${u.zeroArea} of ${u.mapped} triangles with no area in the square`);
      return `${p.name}: ${bits.join(", ")}`;
    })
    .join("\n");
  const none = solid.filter((p) => p.uv.mapped === 0);
  if (none.length === solid.length) return { uvs: "none", words: "None yet", detail };
  const problems: string[] = [];
  if (none.length) problems.push(`none on ${names(none)}`);
  const partly = solid.filter((p) => p.uv.mapped > 0 && p.uv.mapped < p.uv.triangles);
  if (partly.length) problems.push(`missing on part of ${names(partly)}`);
  const outside = solid.filter((p) => p.uv.outside > 0);
  if (outside.length) problems.push(`outside the 0-1 square on ${names(outside)}`);
  const flat = solid.filter(collapsed);
  if (flat.length) problems.push(`collapsed on ${names(flat)}`);
  const overlap = solid.filter((p) => p.uv.overlap > MODEL3D_UV_OVERLAP);
  if (overlap.length) problems.push(`overlapping on ${overlap.slice(0, 3).map((p) => `${p.name} (${pct(p.uv.overlap)})`).join(", ")}${overlap.length > 3 ? ` and ${overlap.length - 3} more` : ""}`);
  if (problems.length) {
    const words = problems.join("; ");
    return { uvs: "bad", words: words[0]!.toUpperCase() + words.slice(1), detail };
  }
  const shared = stats.uvShared ?? 0;
  if (solid.length > 1 && shared > MODEL3D_UV_OVERLAP) {
    return { uvs: "parts", words: `Parts that share a material overlap each other (${pct(shared)})`, detail: `${detail}\nParts that share a material, overlapping each other: ${pct(shared)} of what they cover` };
  }
  const materials = new Set(solid.flatMap((p) => p.materials)).size;
  if (solid.length === 1) return { uvs: "ready", words: "Packed, no overlap", detail };
  if (materials <= 1) return { uvs: "ready", words: `Packed together: ${solid.length} parts in one square, no overlap`, detail };
  return { uvs: "ready", words: `Packed by material: ${solid.length} parts, ${materials} materials, no overlap`, detail: `${detail}\nParts that share a material share one square; each material has a square of its own.` };
}

/**
 * Its picture says it still shows the model (a new .glb of the same shape): touched, so it does not read as stale. Only
 * a picture that showed the .glb before (`glbBefore`: the old .glb's time): one already stale stays so, and is drawn again.
 */
function pictureStillShows(work: string, stem: string, glbBefore: number): void {
  const now = new Date();
  for (const ext of ["png", "webp", "jpg", "jpeg"]) {
    const file = path.join(work, `${stem}.${ext}`);
    try {
      if (fs.existsSync(file) && glbBefore - fs.statSync(file).mtimeMs <= PICTURE_STALE_MS) fs.utimesSync(file, now, now);
    } catch {
      // A picture that cannot be touched is only redrawn later; the model is fine.
    }
  }
}

/** The glTF exporter that wrote a .glb ("Khronos glTF Blender I/O v5.4.12"), or undefined. */
function generatorOf(bytes: Buffer): string | undefined {
  try {
    const g = (readGlb(bytes)?.json as { asset?: { generator?: unknown } } | undefined)?.asset?.generator;
    return typeof g === "string" && g.trim() ? g.trim().slice(0, 80) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a gallery model has its Forma script, and whether its .glb is still the one that script wrote. A script that
 * records its .glb's hash is compared by hash; an older one by time (the script is written right after its .glb).
 */
export function glbAgainstScript(work: string, stem: string): { script: boolean; outside: { by?: string } | null } {
  const forma = path.join(work, `${stem}.forma`);
  const glb = path.join(work, `${stem}.glb`);
  if (!fs.existsSync(forma)) return { script: false, outside: null };
  if (!fs.existsSync(glb)) return { script: true, outside: null };
  try {
    const bytes = fs.readFileSync(glb);
    const want = scriptGlbSha(fs.readFileSync(forma, "utf8"));
    const changed = want ? sha256(bytes) !== want : fs.statSync(glb).mtimeMs > fs.statSync(forma).mtimeMs + LEGACY_SLACK_MS;
    if (!changed) return { script: true, outside: null };
    const by = generatorOf(bytes);
    return { script: true, outside: by ? { by } : {} };
  } catch {
    return { script: true, outside: null };
  }
}

/**
 * The .glb hash a script saved now records when the save did not write `<stem>.glb` (an .obj of that name, say), so the
 * .glb's mark stays as it was: the hash the last script recorded, or the .glb's own when that script (an older one)
 * recorded none and the .glb is still its. Null: the .glb was changed outside Cascade, and a new script would hide that.
 * Undefined: no .glb, or no script before, to speak for.
 */
export function keptGlbSha(work: string, stem: string): string | null | undefined {
  const glb = path.join(work, `${stem}.glb`);
  const { script, outside } = glbAgainstScript(work, stem);
  if (!script || !fs.existsSync(glb)) return undefined;
  if (outside) return null;
  try {
    return scriptGlbSha(fs.readFileSync(path.join(work, `${stem}.forma`), "utf8")) ?? sha256(fs.readFileSync(glb));
  } catch {
    return undefined;
  }
}

/** A gallery file replaced whole: written beside it, then renamed over it (a reader never sees half of it). */
export function replaceFile(abs: string, data: Buffer | string): void {
  const part = `${abs}.part`;
  try {
    fs.writeFileSync(part, data);
    fs.renameSync(part, abs);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
}

/** The words for a .glb changed outside Cascade, where a rebuild from its script is refused. */
export function outsideWords(stem: string, by?: string): string {
  return `${stem}.glb was changed outside Cascade${by ? ` (written by ${by})` : ""} after its Forma script was saved, so rebuilding it from the script would undo that change`;
}

/** Each model's answer, kept while its files are unchanged (a large .glb takes a moment to measure). */
const known = new Map<string, { key: string; value: Model3dTexturing }>();

/** Whether a gallery model can be textured, as its panel shows it; null when it has no .glb. */
export function texturingOf(work: string, stem: string): Model3dTexturing | null {
  const glb = path.join(work, `${stem}.glb`);
  const forma = path.join(work, `${stem}.forma`);
  let key: string;
  try {
    const g = fs.statSync(glb);
    const f = fs.existsSync(forma) ? fs.statSync(forma) : null;
    key = `${g.size}:${g.mtimeMs}:${f ? `${f.size}:${f.mtimeMs}` : "-"}`;
  } catch {
    return null;
  }
  const hit = known.get(glb);
  if (hit?.key === key) return hit.value;
  const against = glbAgainstScript(work, stem);
  let uv: Pick<Model3dTexturing, "uvs" | "words" | "detail">;
  try {
    uv = uvVerdict(glbStats(fs.readFileSync(glb), work));
  } catch (e) {
    uv = { uvs: "unreadable", words: `Cannot be checked: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, "")}`, detail: "" };
  }
  const value: Model3dTexturing = { ...uv, ...against };
  known.set(glb, { key, value });
  if (known.size > 64) known.delete(known.keys().next().value!);
  return value;
}

/**
 * Why a gallery model may not go to Tripo for texturing, in words for the agent (with the fix), or null when its UVs
 * are packed. Said before anything is uploaded or spent.
 */
export function uvRefusal(work: string, stem: string): string | null {
  const t = texturingOf(work, stem);
  if (!t || t.uvs === "ready") return null;
  if (t.uvs === "unreadable") return `Cascade cannot check the UVs of ${stem}.glb (${t.words.replace(/^Cannot be checked: /, "")}), and it sends a model for texturing only with packed UVs. Export it again as glTF Binary with Compression off.`;
  const what = `${stem}.glb is not ready for texturing (UVs: ${inSentence(t.words)}): Cascade sends a model for texturing only with packed UVs, the parts that share a material together in one square`;
  if (t.script && !t.outside)
    return t.uvs === "parts"
      ? `${what}. Pack them together first (free; the shape stays exactly as it is): model3d_add_uvs in Forma mode, or the "Pack UVs together" button in the model's panel. Then texture it.`
      : `${what}. Add them with Forma first (free; the shape stays exactly as it is): model3d_add_uvs in Forma mode, or the "Add UVs" button in the model's panel. Then texture it.`;
  const why = t.outside ? ` (${outsideWords(stem, t.outside.by)})` : " (it has no Forma script to rebuild it from)";
  return `${what}${why}. The user packs them by hand. ${blenderUvSteps(stem)} Cascade checks it again.`;
}

export interface AddUvsDeps {
  /** The gallery's folder. */
  work: string;
  /** Where the checks' exports go (app data, never the gallery). */
  scratch: string;
  stem: string;
  /** One call of the suite's Forma server (`tx`, `eval`, `export`): its answer's text. Throws when the server is gone. */
  call(op: string, args: Record<string, unknown>): Promise<string>;
  /** The server's scene script: the rebuild and the unwrap are recorded in it, as any evaluation is. */
  script: SceneScript;
  signal: AbortSignal;
  progress?(line: string): void;
}

const ok = (text: string): boolean => !/^(ERROR:|ERR\b)/.test(text.trimStart());
const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0]!.slice(0, 300);
/** A Forma part name the unwrap can be written for (a part is a named value; a `_` name is a local, not a part). */
const PART_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Add packed UVs to a Forma model of the gallery: rebuild it from its script, check that the rebuild is the gallery's
 * model, unwrap every part, check the result, then replace `<stem>.glb` and `<stem>.forma`. Throws in words, with the
 * gallery untouched, when any step does not hold. The scene holds the model with its UVs afterwards.
 */
export async function addUvs(d: AddUvsDeps): Promise<{ text: string; texturing: Model3dTexturing }> {
  const { work, stem } = d;
  const glb = path.join(work, `${stem}.glb`);
  const forma = path.join(work, `${stem}.forma`);
  if (!fs.existsSync(glb)) throw new Error(`There is no model "${stem}.glb" in the gallery.`);
  const against = glbAgainstScript(work, stem);
  if (!against.script) throw new Error(`${stem} has no Forma script (${stem}.forma), so Cascade cannot add UVs to it. ${blenderUvSteps(stem)}`);
  if (against.outside) throw new Error(`${outsideWords(stem, against.outside.by)}. Pack the UVs in that program instead and export over ${stem}.glb.`);
  const before = texturingOf(work, stem);
  if (before?.uvs === "ready") return { text: `${stem}.glb already has packed UVs (${inSentence(before.words)}): nothing to do.`, texturing: before };
  const now = glbStats(fs.readFileSync(glb), work);

  fs.mkdirSync(d.scratch, { recursive: true });
  const replayFile = path.join(d.scratch, `${stem}.replay.glb`);
  const uvFile = path.join(d.scratch, `${stem}.uv.glb`);
  const step = async (op: string, args: Record<string, unknown>, what: string): Promise<string> => {
    d.signal.throwIfAborted();
    const out = await d.call(op, args);
    d.signal.throwIfAborted();
    if (!ok(out)) throw new Error(`${what}: ${firstLine(out)}`);
    return out;
  };
  const written = (file: string): GlbStats => {
    if (!fs.existsSync(file)) throw new Error(`Forma said it wrote ${path.basename(file)}, but the file is not there.`);
    return glbStats(fs.readFileSync(file));
  };
  try {
    d.progress?.(`Rebuilding ${stem} from its script`);
    const code = fs.readFileSync(forma, "utf8");
    const reset = await d.call("tx", { action: "reset" });
    d.script.transacted("reset", "default", ok(reset));
    if (!ok(reset)) throw new Error(`Forma could not empty its scene: ${firstLine(reset)}`);
    const built = await d.call("eval", { code });
    d.script.evaluated(code, ok(built), built);
    d.signal.throwIfAborted();
    if (!ok(built)) throw new Error(`${stem}'s script did not build in Forma: ${firstLine(built)}`);
    await step("export", { path: replayFile, scene: true }, `Forma could not write the rebuilt ${stem}`);
    const replay = written(replayFile);
    if (replay.fingerprint !== now.fingerprint) throw new Error(`${stem}'s script does not rebuild ${stem}.glb as it is (a part's shape, place or material differs), so Cascade does not replace it. Pack the UVs in Blender instead.`);
    // Parts its script already unwraps (an earlier Add UVs) keep their UVs: only the others are unwrapped.
    const bare = replay.parts.filter((p) => p.uv.triangles > 0 && p.uv.mapped < p.uv.triangles).map((p) => p.name);
    const odd = bare.find((p) => !PART_NAME.test(p));
    if (odd) throw new Error(`The part "${odd}" of ${stem} is not a name Forma's unwrap can be written for.`);

    if (bare.length) {
      d.progress?.(`Adding UVs to ${stem}`);
      const unwrap = bare.map((p) => `${p} = ${p} | ${UNWRAP}`).join("\n");
      const out = await d.call("eval", { code: unwrap });
      d.script.evaluated(unwrap, ok(out), out);
      d.signal.throwIfAborted();
      if (!ok(out)) throw new Error(`Forma could not unwrap ${stem}: ${firstLine(out)}`);
    }
    await step("export", { path: uvFile, scene: true }, `Forma could not write ${stem} with its UVs`);
    // Forma gives each part the whole square: Cascade packs the parts that share a material together (uv-pack.ts), as
    // after every Forma export.
    d.progress?.(`Packing ${stem}'s UVs`);
    const pack = packFormaExport(uvFile);
    if (pack.error) throw new Error(`${pack.error.replace(/\.$/, "")}, so ${stem}.glb is left as it was.`);
    const after = written(uvFile);

    // The same model, with UVs: the same parts, each with its triangles, box and materials (seams add vertices only).
    const same = (a: GlbPartStats, b: GlbPartStats | undefined): boolean => {
      if (!b || a.triangles !== b.triangles || a.materials.join("|") !== b.materials.join("|")) return false;
      if (!a.bounds || !b.bounds) return a.bounds === b.bounds;
      const size = Math.max(1e-9, ...a.bounds.max.map((v, k) => v - a.bounds!.min[k]!));
      return [0, 1, 2].every((k) => Math.abs(a.bounds!.min[k]! - b.bounds!.min[k]!) <= size * 1e-6 && Math.abs(a.bounds!.max[k]! - b.bounds!.max[k]!) <= size * 1e-6);
    };
    const changed = now.parts.filter((p) => !same(p, after.parts.find((q) => q.name === p.name)));
    if (changed.length || after.parts.length !== now.parts.length) throw new Error(`Unwrapping changed ${changed.length ? names(changed) : "the parts"} of ${stem}, so Cascade does not replace it.`);
    const verdict = uvVerdict(after);
    if (verdict.uvs !== "ready") throw new Error(`Forma's unwrap of ${stem} is not packed (UVs: ${inSentence(verdict.words)}): pack the UVs in Blender instead.`);

    // Into the gallery: the .glb first, then the script that records it (a reader never sees a new script with the old .glb).
    const bytes = fs.readFileSync(uvFile);
    const glbBefore = fs.statSync(glb).mtimeMs;
    replaceFile(glb, bytes);
    replaceFile(forma, scriptText({ stem, files: [`${stem}.glb`], blocks: d.script.blocks(), unsure: d.script.unsure(), partial: false, at: new Date(), glbSha: sha256(bytes), uvPack: pack.packed }));
    // The shape is the same, so its picture still shows it (if it did before).
    pictureStillShows(work, stem, glbBefore);
    const texturing = texturingOf(work, stem)!;
    const text = !bare.length
      ? `Packed the UVs of ${stem}.glb (${inSentence(verdict.words)}); its shape is unchanged.`
      : pack.packed
        ? `Added UVs to ${stem}.glb with Forma and packed them (${inSentence(verdict.words)}); its shape is unchanged. Its script ${stem}.forma now ends with the unwrap.`
        : `Added packed UVs to ${stem}.glb with Forma (${inSentence(verdict.words)}); its shape is unchanged. Its script ${stem}.forma now ends with the unwrap.`;
    return { text, texturing };
  } finally {
    for (const f of [replayFile, uvFile]) fs.rmSync(f, { force: true });
  }
}
