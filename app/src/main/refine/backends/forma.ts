/**
 * The refinement loop's Forma backend: a 3D Suite gallery model that has its Forma script (`<name>.forma`), refined in
 * the suite's own Forma scene. The loop's folder keeps the starting point (`c0/`: the model's files, the .glb exported
 * again from its script so every checkpoint comes from the same exporter) and each candidate (`c<N>/`: the scene's
 * .glb, its preview and its script), with the four fixed views of each capture beside them. The gallery model is
 * written only by `accept`.
 *
 * The loop holds 3D Suite from `open` to `release` (session.ts refineHold): the suite's bar shows it with Stop, the chat
 * waits, and the scene is the loop's. Every scene the loop works on is rebuilt from a script (`tx reset`, one `eval`), the
 * way a saved model is rebuilt (script.ts; replay is byte for byte), and the suite's scene script records those calls,
 * so each checkpoint's script builds exactly what it holds.
 *
 * Units, found by code: the parts of the .glb (one node per named part). A part touching another depends on it (the
 * smaller on the larger): moving the body moves what sits on it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { AgentTool } from "@core";
import { modelNameError } from "../../../shared/model3d.js";
import type { CheckResult, Checkpoint, Evidence, JudgeRubric, RefineLoop, WorkUnit } from "../../../shared/refine/types.js";
import { loadModelFile } from "../../mograph/model-import.js";
import { boundsSize, glbStats, type GlbStats } from "../../model3d/glb-stats.js";
import type { Bounds } from "../../model3d/glb-plain.js";
import { NOTE, formaServers, scriptText, scriptUvPack } from "../../model3d/script.js";
import { packFormaExport } from "../../model3d/uv-pack.js";
import type { Model3dRefineHold, Model3dRefineHoldRequest } from "../../model3d/session.js";
import { glbAgainstScript, outsideWords } from "../../model3d/texturing.js";
import type { BackendSession, OwnCalls, RefineBackend, ReviseOutcome } from "../backend.js";
import { abortable, approvedUnchanged, failure, fingerprintChanges, freeStem, targetSizeCheck, textOf } from "./model3d-common.js";

export interface FormaRefineDeps {
  /** 3D Suite (model3d/register.ts): held by the loop from `open` to `release`. */
  suite: { refineHold(req: Model3dRefineHoldRequest): Promise<Model3dRefineHold> };
  /** The model 3D Suite's agent runs on (the judge's default), or null with no provider set. */
  builderModel(): string | null;
  /** The suite's own Stop (its bar): the loop stops. */
  stopLoop?(loopId: string): void;
  log?(line: string): void;
}

/** The fixed views of every capture: the same size and Forma's own lighting each pass. */
export const FORMA_VIEWS = [
  { view: "front", label: "front" },
  { view: "right", label: "right" },
  { view: "top", label: "top" },
  { view: "iso", label: "three-quarter" },
] as const;
export const FORMA_VIEW_SIZE = 768;
/** Triangles three.js (Mograph Suite, the start frames) draws without trouble, unless the subject says otherwise. */
export const DEFAULT_TRIANGLE_BUDGET = 100_000;
/** Boxes this close (metres) touch. */
const CONTACT = 1e-3;

/** What a capture records for the checks (saved in the loop's document: kept small). */
export interface FormaFacts {
  glb: string;
  glbError?: string;
  triangles: number;
  parts: Array<{ name: string; triangles: number; degenerate: number; boundary: number; nonManifold: number; wt?: string; nm?: number; size: number[] | null }>;
  /** Width x depth x height of the whole model, metres (glTF is Y up: width x, depth z, height y). */
  size: [number, number, number] | null;
  lint: Array<{ level: string; code: string; part?: string; text: string }>;
  lintError?: string;
  missing: string[];
  replay: "same" | "differs" | "failed";
  replayText?: string;
  importError?: string;
}

/** Forma's word on each part in an eval or inspect answer ("- body: V=8 F=12 WT=ok NM=0 ... size=[0.4,0.3,0.2]"). */
export function formaPartLines(text: string): Map<string, { wt: string; nm: number }> {
  const out = new Map<string, { wt: string; nm: number }>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*-\s+([^:\s][^:]*?):\s.*?\bWT=(\S+)\s+NM=(\d+)/.exec(line);
    if (m) out.set(m[1].trim(), { wt: m[2], nm: Number(m[3]) });
  }
  return out;
}

/**
 * Forma's lint answer ("OK lint: 0 findings", or "N finding(s)" and a line per finding: its level, its code, the part
 * and what it found). Read loosely: a finding names its part when one of the scene's part names is in its line.
 */
export function lintFindings(text: string, parts: readonly string[]): FormaFacts["lint"] {
  if (/\b0 findings?\b/i.test(text)) return [];
  const out: FormaFacts["lint"] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /\b(WARN(?:ING)?|INFO|ERROR|ERR)\b\W*([A-Z][A-Z0-9_]{2,})\b(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[3];
    // The part named first ("lid: 1 mm gap to body" is about the lid); of two names at one place, the longer.
    const at = (p: string): number => rest.search(new RegExp(`(?:^|(?<=[^\\w-]))${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^\\w-])`));
    const part = parts
      .map((p) => ({ p, i: at(p) }))
      .filter((x) => x.i >= 0)
      .sort((a, b) => a.i - b.i || b.p.length - a.p.length)[0]?.p;
    out.push({ level: m[1].startsWith("WARN") ? "WARN" : m[1].startsWith("ERR") ? "ERROR" : "INFO", code: m[2], ...(part ? { part } : {}), text: line.trim().slice(0, 300) });
  }
  return out;
}

/** What a lint code asks a builder to do. */
const LINT_FIX: Record<string, string> = {
  NEAR_GAP: "Move the part into contact with the part it nearly touches (a hair's gap reads as a mistake).",
  PART_INTERSECTION: "Move or resize the parts so they meet at a surface instead of passing through each other.",
  FLOATING_SHELL: "Join the loose pieces of the part, or make them parts of their own.",
  THIN_WALL: "Make the part thicker: it is paper-thin.",
  EXTREME_ASPECT: "Give the part sensible proportions: it is needle- or sheet-like.",
  INVALID_SOLID: "Rebuild the part as a closed, valid solid.",
  DEGENERATE_FACES: "Rebuild the part without zero-area faces.",
};

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex").slice(0, 32);
/** A file's whole sha256, as a saved script records its .glb (script.ts). */
const sha256File = (file: string): string => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const ok = (text: string): boolean => !/^(ERROR:|ERR\b)/.test(text.trimStart());
const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0].slice(0, 300);
const sizeOf = (b: Bounds | null): [number, number, number] | null => {
  if (!b) return null;
  const [x, y, z] = boundsSize(b);
  return [x, z, y];
};
const round = (v: number): number => Math.round(v * 1000) / 1000;

/** Two boxes touch or overlap (within CONTACT). */
function touching(a: Bounds, b: Bounds): boolean {
  return [0, 1, 2].every((k) => a.min[k] <= b.max[k] + CONTACT && b.min[k] <= a.max[k] + CONTACT);
}

/**
 * The parts as units: a part touching another depends on it, the smaller (by its box) on the larger, ties by name, so
 * the dependencies never go round in a circle.
 */
export function partUnits(stats: GlbStats): WorkUnit[] {
  const vol = (b: Bounds | null): number => (b ? boundsSize(b).reduce((p, v) => p * Math.max(v, 1e-6), 1) : 0);
  const rank = [...stats.parts].sort((a, b) => vol(b.bounds) - vol(a.bounds) || a.name.localeCompare(b.name)).map((p) => p.name);
  const order = new Map(rank.map((n, i) => [n, i]));
  return stats.parts.map((p) => {
    const deps = stats.parts.filter((q) => q !== p && p.bounds && q.bounds && order.get(q.name)! < order.get(p.name)! && touching(p.bounds, q.bounds)).map((q) => q.name);
    return { id: p.name, label: p.name, kind: "part" as const, dependsOn: deps, ...(deps.length ? { why: Object.fromEntries(deps.map((d) => [d, "contact"])) } : {}) };
  });
}

const RUBRIC: JudgeRubric = {
  categories: [
    { id: "brief", label: "Matches the brief", weight: 3, about: "Is it the object the brief asks for, with each thing the brief lists?" },
    { id: "form", label: "Form and proportions", weight: 2, about: "Silhouette and proportions read as the real object; parts are the right size relative to each other." },
    { id: "construction", label: "Construction", weight: 2, about: "Parts meet cleanly (no gaps, nothing passing through another), nothing floats, joints and supports make physical sense." },
    { id: "finish", label: "Finish", weight: 1, about: "Detail where it matters (bevels, handles, fasteners), clean surfaces, colours that separate the parts." },
  ],
  rules: [
    "The pictures are Forma's fixed views of the model (front, right, top, three-quarter), the same size and lighting for every candidate: compare like with like.",
    "Name the part (unit) each defect is in, by its name; a defect about the whole model names none.",
    "Judge the model, not the rendering: the flat lighting and background are Forma's own.",
  ],
};

export function createFormaRefineBackend(deps: FormaRefineDeps): RefineBackend {
  const stemOf = (loop: RefineLoop): string => loop.subject.id;

  async function open(loop: RefineLoop, loopDir: string, count?: OwnCalls): Promise<BackendSession> {
    const stem = stemOf(loop);
    // The subject is a gallery model by its name: never a path (it names files in the gallery folder).
    const bad = modelNameError(stem);
    if (bad) throw new Error(bad);
    const hold = await deps.suite.refineHold({
      productionId: loop.productionId,
      from: `Refinement loop · ${loop.subject.label}`,
      onStop: () => deps.stopLoop?.(loop.id),
      scene: true,
    });
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      hold.release();
    };
    try {
      const server = formaServers(hold.tools())[0];
      if (!server) throw new Error('No Forma server is running in 3D Suite: tick "3D Suite" next to Forma in Settings > MCP servers.');
      if (!hold.models().some((m) => m.stem === stem)) throw new Error(`"${stem}" is not a model in this production's 3D gallery.`);
      return session(loop, loopDir, stem, hold, server, release, count);
    } catch (e) {
      release();
      throw e;
    }
  }

  function session(loop: RefineLoop, loopDir: string, stem: string, hold: Model3dRefineHold, server: string, release: () => void, count?: OwnCalls): BackendSession {
    const script = hold.script(server);
    /** Where the loop's own scratch files go (the reviser's exports, the unit split, core's pictures). */
    const work = path.join(loopDir, "work");
    const labelOf = (id: string): string => loop.units.find((u) => u.id === id)?.label ?? id;

    /** One call of the Forma server; a Stop ends the wait. A call that throws (the server gone) is the loop's failure of `kind`. */
    async function call(op: string, args: Record<string, unknown>, signal: AbortSignal, kind: "renderer" | "checkpoint"): Promise<string> {
      signal.throwIfAborted();
      const tool: AgentTool | undefined = hold.tools()[`${server}__${op}`];
      if (!tool) throw failure(kind, `Forma (${server}) is not running in 3D Suite any more.`);
      fs.mkdirSync(work, { recursive: true });
      count?.toolCall();
      try {
        return textOf(await abortable(tool.run(args, work), signal));
      } catch (e) {
        if (signal.aborted) throw e;
        throw failure(kind, `Forma (${server}) failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    /** The scene rebuilt from a script file: emptied, then the whole script in one evaluation (recorded in the suite's script). */
    async function rebuild(file: string, signal: AbortSignal, kind: "renderer" | "checkpoint"): Promise<string> {
      let code: string;
      try {
        code = fs.readFileSync(file, "utf8");
      } catch (e) {
        throw failure("checkpoint", `The script ${path.basename(file)} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
      }
      const reset = await call("tx", { action: "reset" }, signal, kind);
      script.transacted("reset", "default", ok(reset));
      if (!ok(reset)) throw failure(kind, `Forma could not empty its scene: ${firstLine(reset)}`);
      const out = await call("eval", { code }, signal, kind);
      script.evaluated(code, ok(out), out);
      if (!ok(out)) throw failure(kind, `The script ${path.basename(file)} did not build in Forma: ${firstLine(out)}`);
      return out;
    }

    /** Export the scene. A .glb whose parts that share a material overlap each other in UV space is packed, as every Forma export in Cascade is (uv-pack.ts): true when it was. */
    async function exportTo(file: string, extra: Record<string, unknown>, signal: AbortSignal, kind: "renderer" | "checkpoint"): Promise<boolean> {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const out = await call("export", { path: file, scene: true, ...extra }, signal, kind);
      if (!ok(out)) throw failure(kind, `Forma could not write ${path.basename(file)}: ${firstLine(out)}`);
      if (!fs.existsSync(file)) throw failure(kind, `Forma said it wrote ${path.basename(file)}, but the file is not there.`);
      if (path.extname(file).toLowerCase() !== ".glb") return false;
      const pack = packFormaExport(file);
      if (pack.error) deps.log?.(`[refine forma] ${path.basename(file)}: ${pack.error}`);
      return pack.packed;
    }

    const formaFile = (cp: Checkpoint): string => {
      const name = cp.files.find((f) => f.endsWith(".forma"));
      if (!name) throw failure("checkpoint", `Checkpoint ${cp.dir} has no script.`);
      return path.join(loopDir, cp.dir, name);
    };
    const hasViews = (): boolean => fs.existsSync(path.join(hold.work, `${stem}-views.png`));
    /** The gallery model's own files (.glb, .forma) as hashes: recorded at the start, compared before Accept replaces them. */
    const galleryStamp = (): Record<string, string | null> =>
      Object.fromEntries([`${stem}.glb`, `${stem}.forma`].map((f) => {
        const file = path.join(hold.work, f);
        return [f, fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null];
      }));
    const stampFile = path.join(loopDir, "gallery-at-start.json");

    return {
      async begin({ from, signal }) {
        const dir = path.join(loopDir, "c0");
        fs.mkdirSync(dir, { recursive: true });
        if (!fs.existsSync(stampFile)) fs.writeFileSync(stampFile, JSON.stringify(galleryStamp(), null, 2));
        const copied: string[] = [];
        if (from) {
          for (const f of from.checkpoint.files) {
            if (f.endsWith(".gallery.glb")) continue;
            fs.copyFileSync(path.join(from.dir, from.checkpoint.dir, f), path.join(dir, f));
            copied.push(f);
          }
        } else {
          // A .glb changed outside Cascade (UVs packed in Blender): the script would rebuild it without that change.
          const { outside } = glbAgainstScript(hold.work, stem);
          if (outside) throw new Error(`${outsideWords(stem, outside.by)}: a Forma loop rebuilds from the script, so it cannot refine this model.`);
          for (const name of [`${stem}.glb`, `${stem}.forma`, `${stem}.png`, `${stem}-views.png`]) {
            const src = path.join(hold.work, name);
            if (!fs.existsSync(src)) continue;
            fs.copyFileSync(src, path.join(dir, name));
            copied.push(name);
          }
        }
        if (!copied.includes(`${stem}.forma`)) throw new Error(`"${stem}" has no saved Forma script (${stem}.forma), so the loop cannot rebuild it.`);
        hold.say("Rebuilding the model from its script");
        await rebuild(path.join(dir, `${stem}.forma`), signal, "checkpoint");
        // The starting point as the loop's exporter writes it, so its parts compare with every candidate's. A gallery
        // .glb that differs (written another way) is kept beside it.
        const glb = path.join(dir, `${stem}.glb`);
        const rebuilt = path.join(work, "c0-rebuilt.glb");
        await exportTo(rebuilt, {}, signal, "checkpoint");
        if (fs.existsSync(glb) && !fs.readFileSync(glb).equals(fs.readFileSync(rebuilt))) fs.renameSync(glb, path.join(dir, `${stem}.gallery.glb`));
        fs.copyFileSync(rebuilt, glb);
        if (!copied.includes(`${stem}.png`)) await exportTo(path.join(dir, `${stem}.png`), { view: "iso" }, signal, "checkpoint");
        const files = [...new Set([`${stem}.glb`, `${stem}.forma`, `${stem}.png`, ...copied.filter((f) => f === `${stem}-views.png`)])];
        return { dir: "c0", files };
      },

      async attach({ current, signal }) {
        if (current) {
          hold.say("Rebuilding the scene");
          await rebuild(formaFile(current), signal, "checkpoint");
        }
      },

      async units(signal) {
        const file = path.join(work, "units.glb");
        await exportTo(file, {}, signal, "renderer");
        return partUnits(glbStats(fs.readFileSync(file)));
      },

      async checkpoint(id, signal) {
        if (!script.blocks().length) throw failure("checkpoint", "The scene is empty, or the app did not see how it was built, so it cannot be saved with its script.");
        hold.say(`Saving ${id}`);
        const dir = path.join(loopDir, id);
        fs.mkdirSync(dir, { recursive: true });
        const files = [`${stem}.glb`, `${stem}.png`];
        const uvPack = await exportTo(path.join(dir, `${stem}.glb`), {}, signal, "checkpoint");
        await exportTo(path.join(dir, `${stem}.png`), { view: "iso" }, signal, "checkpoint");
        if (hasViews()) {
          await exportTo(path.join(dir, `${stem}-views.png`), { view: "quad" }, signal, "checkpoint");
          files.push(`${stem}-views.png`);
        }
        // The hash of the .glb it goes with: after an Accept, the gallery's script still knows its .glb (texturing.ts).
        const glbSha = sha256File(path.join(dir, `${stem}.glb`));
        const text = scriptText({ stem, files, blocks: script.blocks(), unsure: script.unsure(), partial: false, at: new Date(), glbSha, ...(uvPack ? { uvPack } : {}) });
        fs.writeFileSync(path.join(dir, `${stem}.forma`), text);
        return { dir: id, files: [`${stem}.glb`, `${stem}.forma`, ...files.slice(1)] };
      },

      async restore(cp, signal) {
        hold.say(`Putting back ${cp.dir}`);
        await rebuild(formaFile(cp), signal, "checkpoint");
      },

      async capture(id, signal) {
        hold.say(`Looking at ${id}`);
        const dir = path.join(loopDir, id);
        const pictures = [];
        for (const v of FORMA_VIEWS) {
          const name = `view-${v.view}.png`;
          await exportTo(path.join(dir, name), { view: v.view, size: FORMA_VIEW_SIZE }, signal, "renderer");
          pictures.push({ file: `${id}/${name}`, label: v.label });
        }
        const glbFile = path.join(dir, `${stem}.glb`);
        const bytes = fs.existsSync(glbFile) ? fs.readFileSync(glbFile) : Buffer.alloc(0);
        let stats: GlbStats | null = null;
        let glbError: string | undefined;
        try {
          stats = glbStats(bytes, dir);
        } catch (e) {
          glbError = e instanceof Error ? e.message : String(e);
        }
        const names = stats?.parts.map((p) => p.name) ?? [];
        // Forma's own word on each part (closed, manifold) and its craftsmanship checks, of the scene the checkpoint holds.
        const listed = formaPartLines(await call("inspect", {}, signal, "renderer"));
        const lintText = await call("inspect", { lint: true }, signal, "renderer");
        let importError: string | undefined;
        try {
          await loadModelFile(glbFile);
        } catch (e) {
          importError = e instanceof Error ? e.message : String(e);
        }
        signal.throwIfAborted();
        // The checkpoint's script, replayed alone, must give the same file. The scene then holds the replay (the same model).
        let replay: FormaFacts["replay"] = "failed";
        let replayText: string | undefined;
        const formaPath = path.join(dir, `${stem}.forma`);
        try {
          await rebuild(formaPath, signal, "renderer");
          const again = path.join(dir, "replay.glb");
          await exportTo(again, {}, signal, "renderer");
          replay = fs.readFileSync(again).equals(bytes) ? "same" : "differs";
        } catch (e) {
          if (signal.aborted) throw e;
          // The candidate fails the replay check (hard), so the best is put back after it.
          replayText = e instanceof Error ? e.message : String(e);
          deps.log?.(`[refine forma] replay of ${id} failed: ${replayText}`);
        }
        const facts: FormaFacts = {
          glb: `${id}/${stem}.glb`,
          ...(glbError ? { glbError } : {}),
          triangles: stats?.triangles ?? 0,
          parts: (stats?.parts ?? []).map((p) => {
            const f = listed.get(p.name);
            const s = sizeOf(p.bounds);
            return { name: p.name, triangles: p.triangles, degenerate: p.degenerate, boundary: p.boundaryEdges, nonManifold: p.nonManifoldEdges, ...(f ? { wt: f.wt, nm: f.nm } : {}), size: s ? s.map(round) : null };
          }),
          size: sizeOf(stats?.bounds ?? null),
          lint: ok(lintText) ? lintFindings(lintText, names) : [],
          ...(ok(lintText) ? {} : { lintError: firstLine(lintText) }),
          missing: stats?.missing ?? [],
          replay,
          ...(replayText ? { replayText: replayText.slice(0, 300) } : {}),
          ...(importError ? { importError: importError.slice(0, 300) } : {}),
        };
        return {
          pictures,
          fingerprints: Object.fromEntries((stats?.parts ?? []).map((p) => [p.name, p.fingerprint])),
          fingerprint: stats?.fingerprint ?? `unreadable:${sha(bytes)}`,
          facts: facts as unknown as Record<string, unknown>,
        };
      },

      async check({ evidence, best, units, mustNotTouch }) {
        return formaChecks(loop, evidence, best, units, mustNotTouch);
      },

      async revise(r): Promise<ReviseOutcome> {
        hold.say("Revising");
        return hold.refineRun({
          servers: [server],
          formaSkill: true,
          intro: reviseIntro(stem, work),
          message: r.message,
          ...(r.pictures?.length ? { pictures: r.pictures } : {}),
          folder: work,
          wrap: r.wrap,
          onUsage: r.onUsage,
          progress: r.progress,
          signal: r.signal,
        });
      },

      changes: (from, to) => fingerprintChanges(from, to, labelOf),

      // The suite's Forma scene does not outlive the app: after a restart it is empty.
      survived: async () => false,

      async accept(cp, how, signal) {
        const src = path.join(loopDir, cp.dir);
        const kept = cp.files.filter((f) => !f.endsWith(".gallery.glb"));
        if (how === "replace") {
          // Changed in the gallery after the loop began: replacing it would lose that version.
          let was: Record<string, string | null> | null = null;
          try {
            was = JSON.parse(fs.readFileSync(stampFile, "utf8")) as Record<string, string | null>;
          } catch {
            was = null;
          }
          const isNow = galleryStamp();
          if (!was || Object.keys(isNow).some((f) => was![f] !== isNow[f])) {
            throw new Error(`${stem} changed in the gallery after this loop began (or the loop has no record of it), so it is not replaced: use "Save as new" instead.`);
          }
          for (const f of kept) fs.copyFileSync(path.join(src, f), path.join(hold.work, f));
          // Other formats of the model (STL, OBJ...) would show the old shape: written again from the accepted scene.
          const others = fs.readdirSync(hold.work).filter((f) => path.parse(f).name === stem && /\.(stl|obj|3mf|step|svg|gltf)$/i.test(f));
          if (others.length) {
            await rebuild(formaFile(cp), signal, "checkpoint");
            for (const f of others) {
              try {
                await exportTo(path.join(hold.work, f), {}, signal, "checkpoint");
              } catch (e) {
                if (signal.aborted) throw e;
                deps.log?.(`[refine forma] could not write ${f} again: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
          }
          hold.galleryChanged();
          return { target: stem };
        }
        const taken = new Set(hold.models().map((m) => m.stem.toLowerCase()));
        const next = freeStem(hold.work, `${stem}-refined`, (s) => taken.has(s.toLowerCase()));
        const bad = modelNameError(next);
        if (bad) throw new Error(bad);
        for (const f of kept) {
          const to = f.replace(stem, next);
          if (f.endsWith(".forma")) {
            const body = fs
              .readFileSync(path.join(src, f), "utf8")
              .split(/\r?\n/)
              .filter((l) => !l.trimStart().startsWith(NOTE))
              .join("\n")
              .trim();
            const files = kept.filter((k) => !k.endsWith(".forma")).map((k) => k.replace(stem, next));
            const glb = path.join(src, `${stem}.glb`);
            const glbSha = kept.includes(`${stem}.glb`) && fs.existsSync(glb) ? sha256File(glb) : undefined;
            const uvPack = scriptUvPack(fs.readFileSync(path.join(src, f), "utf8"));
            fs.writeFileSync(path.join(hold.work, to), scriptText({ stem: next, files, blocks: [body], unsure: false, partial: false, at: new Date(), ...(glbSha ? { glbSha } : {}), ...(uvPack ? { uvPack } : {}) }));
          } else fs.copyFileSync(path.join(src, f), path.join(hold.work, to));
        }
        // What was asked for the model it came from goes with it (a later loop of the copy starts from it too).
        hold.recordMade(next, stem);
        hold.galleryChanged();
        return { target: next };
      },

      release,
    };
  }

  return {
    kind: "forma",
    rubric: () => RUBRIC,
    subjectWords: (loop) => `a 3D model built with Forma ("${loop.subject.label}"), shown in four fixed views`,
    reviseRules: (loop) => [
      `Forma's scene already holds the model "${stemOf(loop)}": change it there. Never reset the scene or start the model again from nothing.`,
      "A unit is a part, by its name: change only the parts the request lists, and leave every other part exactly as it is (the same shape, size, place and material).",
      "Do not rename parts: the loop follows each part by its name.",
      "Export only into the loop's folder (a bare file name goes there); never write the gallery's files.",
      "Do not use Tripo: this loop works with Forma alone.",
      ...(loop.subject.detail?.size ? [`The model must measure ${loop.subject.detail.size} (width x depth x height).`] : []),
    ],
    builderModel: () => deps.builderModel(),
    replaceWords: (loop) => `the gallery model "${loop.subject.label}"`,
    open,
  };
}

function reviseIntro(stem: string, work: string): string {
  return `You are revising one model in a refinement loop: Forma's scene already holds "${stem}", rebuilt from its script. Make only the change the request asks for, in that scene, with Forma's tools (they are the only ones you have). Every call is checked by the loop; a refused call says why. Files you write go in the loop's folder, ${work} (a bare file name is saved there); the loop saves the model itself after you finish, so you need not export it. When you are done, say in one or two sentences what you changed.`;
}

/** The deterministic checks of a Forma capture (pure: the capture's facts against the subject and the best). */
export function formaChecks(loop: RefineLoop, evidence: Evidence, best: Evidence, units: readonly WorkUnit[], mustNotTouch: readonly string[]): CheckResult[] {
  const f = evidence.facts as unknown as FormaFacts;
  const checks: CheckResult[] = [];
  checks.push({
    id: "glb-parses",
    label: "The model file opens and reads as glTF",
    pass: !f.glbError,
    level: "hard",
    evidence: f.glbError ?? `${f.parts.length} part${f.parts.length === 1 ? "" : "s"}, ${f.triangles.toLocaleString("en-US")} triangles.`,
    ...(f.glbError ? { fix: "Export the scene again; if Forma cannot write it, rebuild the part that breaks it." } : {}),
  });
  if (f.glbError) return [...checks, ...approvedUnchanged(evidence, best, mustNotTouch, units)];
  for (const p of f.parts) {
    const fromForma = p.wt !== undefined;
    const closed = fromForma ? p.wt === "ok" && p.nm === 0 : p.boundary === 0 && p.nonManifold === 0;
    checks.push({
      id: "watertight",
      label: `${p.name} is a closed, manifold solid`,
      unitId: p.name,
      pass: closed,
      level: "hard",
      evidence: fromForma ? `Forma: WT=${p.wt} NM=${p.nm}.` : `${p.boundary} open edges, ${p.nonManifold} non-manifold edges in the file.`,
      expected: "WT=ok NM=0",
      actual: fromForma ? `WT=${p.wt} NM=${p.nm}` : `${p.boundary} open, ${p.nonManifold} non-manifold`,
      ...(closed ? {} : { fix: `Rebuild ${p.name} as one closed solid (no open edges, no faces shared by more than two).` }),
    });
    checks.push({
      id: "degenerate",
      label: `${p.name} has no zero-area triangles`,
      unitId: p.name,
      pass: p.degenerate === 0,
      level: "soft",
      evidence: `${p.degenerate} of ${p.triangles} triangles have no area.`,
      ...(p.degenerate ? { fix: `Rebuild ${p.name} without collapsed faces (a zero-size bevel or a squashed shape makes them).` } : {}),
    });
    const found = f.lint.filter((l) => l.part === p.name && l.level !== "INFO");
    checks.push({
      id: "lint",
      label: `Forma's craftsmanship checks pass for ${p.name}`,
      unitId: p.name,
      pass: found.length === 0,
      level: "soft",
      evidence: found.length ? found.map((l) => l.text).join(" | ").slice(0, 400) : "No findings.",
      ...(found.length ? { fix: [...new Set(found.map((l) => LINT_FIX[l.code] ?? `Fix ${l.code}.`))].join(" ") } : {}),
    });
  }
  const loose = f.lint.filter((l) => !l.part && l.level !== "INFO");
  if (loose.length || f.lintError) {
    checks.push({
      id: "lint",
      label: "Forma's craftsmanship checks pass",
      pass: false,
      level: "soft",
      evidence: f.lintError ? `Lint could not run: ${f.lintError}` : loose.map((l) => l.text).join(" | ").slice(0, 400),
      ...(loose.length ? { fix: [...new Set(loose.map((l) => LINT_FIX[l.code] ?? `Fix ${l.code}.`))].join(" ") } : {}),
    });
  }
  const budgetRaw = Number(loop.subject.detail?.triangles);
  const budget = Number.isFinite(budgetRaw) && budgetRaw > 0 ? Math.round(budgetRaw) : DEFAULT_TRIANGLE_BUDGET;
  checks.push({
    id: "triangle-budget",
    label: `At most ${budget.toLocaleString("en-US")} triangles (what three.js draws without trouble)`,
    pass: f.triangles <= budget,
    level: "hard",
    evidence: `${f.triangles.toLocaleString("en-US")} triangles.`,
    expected: `≤ ${budget.toLocaleString("en-US")}`,
    actual: f.triangles.toLocaleString("en-US"),
    ...(f.triangles <= budget ? {} : { fix: "Use fewer segments on curved parts and drop detail nobody will see (many small rivets, dense fillets)." }),
  });
  const size = targetSizeCheck("target-size", loop.subject.detail, f.size);
  if (size) checks.push(size);
  checks.push({
    id: "textures",
    label: "Every picture and file the model refers to is there",
    pass: f.missing.length === 0,
    level: "hard",
    evidence: f.missing.length ? `Missing: ${f.missing.join(", ")}.` : "Nothing missing.",
    ...(f.missing.length ? { fix: "Export the model with its pictures inside the .glb." } : {}),
  });
  checks.push({
    id: "replay",
    label: "The saved script rebuilds the same model, byte for byte",
    pass: f.replay === "same",
    level: "hard",
    evidence: f.replay === "same" ? "The replay wrote the same .glb." : f.replay === "differs" ? "The replayed script wrote a different .glb." : `The script did not replay: ${f.replayText ?? "unknown error"}`,
    ...(f.replay === "same" ? {} : { fix: "Build the change with plain evaluations (no undo or rollback tricks), so the script holds every step that made the model." }),
  });
  checks.push({
    id: "mograph-import",
    label: "Mograph Suite can import the model",
    pass: !f.importError,
    level: "hard",
    evidence: f.importError ?? "It imports.",
    ...(f.importError ? { fix: "Export it again as a self-contained .glb without compression." } : {}),
  });
  checks.push(...approvedUnchanged(evidence, best, mustNotTouch, units));
  return checks;
}
