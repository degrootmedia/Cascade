/**
 * The refinement loop's Blender backend: the scene open in Blender, refined on a working copy through Blender MCP
 * (3D Suite's own Blender server). At the start the scene is saved as a copy, `c0.blend` in the loop's folder, which
 * is copied to `working.blend`; Blender then loads that copy, so a Ctrl+S during the loop writes only the working copy.
 * Each checkpoint is another copy (`c<N>.blend`); restoring one copies it over `working.blend` and loads it again. The
 * user's own .blend is written only by `accept` ("replace" saves over it; an untitled scene is saved as a new file).
 *
 * The loop holds 3D Suite from `open` to `release` (its bar shows it with Stop) and holds Blender: Chat's and Mograph's
 * Blender tools are refused while it runs (mcp-tools.ts holdBlender). A change made by hand in Blender between passes
 * shows in the fingerprints and stops the loop.
 *
 * Units, found by code: the scene's top-level objects; children, modifiers and constraints go with their object. A
 * unit depends on another when one of its modifiers or constraints names an object of it. The app's own Python
 * (blender-py.ts) measures and fingerprints them; Blender MCP's `look` takes the pictures.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool, ToolRunResult } from "@core";
import { isInside, normalizePath } from "../../../shared/refine/blast.js";
import type { CheckResult, Checkpoint, Evidence, JudgeRubric, RefineLoop, WorkUnit } from "../../../shared/refine/types.js";
import { blenderServers, holdBlender } from "../../mcp-tools.js";
import type { Model3dRefineHold, Model3dRefineHoldRequest } from "../../model3d/session.js";
import type { BackendSession, OwnCalls, RefineBackend, ReviseOutcome } from "../backend.js";
import { checkScript, infoScript, loadScript, readAnswer, reopenScript, saveAsScript, saveCopyScript, type BlenderCheckReport, type BlenderUnitReport } from "./blender-py.js";
import { abortable, approvedUnchanged, failure, fingerprintChanges, freeStem, stopReason, targetSizeCheck, textOf } from "./model3d-common.js";

export interface BlenderRefineDeps {
  /** 3D Suite (model3d/register.ts): held by the loop from `open` to `release`. */
  suite: { refineHold(req: Model3dRefineHoldRequest): Promise<Model3dRefineHold> };
  /** The model 3D Suite's agent runs on (the judge's default), or null with no provider set. */
  builderModel(): string | null;
  /** A production's folder (the loop's folder is `<folder>/refine/<loop id>`), or null when it is gone. */
  productionDir(productionId: string): string | null;
  /** The suite's own Stop (its bar): the loop stops. */
  stopLoop?(loopId: string): void;
  log?(line: string): void;
  /** How long a load of the working copy may take (tests make it short). */
  loadTimeoutMs?: number;
  /** How often a load is asked after (tests make it short). */
  pollMs?: number;
}

/** The fixed views of every capture: one picture of the subject from four sides, material shading, the same size. */
export const BLENDER_VIEWS = ["front", "right", "top", "three_quarter"] as const;
export const BLENDER_LOOK_SIZE = 768;
/** Triangles past which a scene is heavy for the viewport and for an export to three.js, unless the subject says otherwise. */
export const DEFAULT_BLENDER_TRIANGLES = 1_000_000;

export const NO_BLENDER = 'No Blender server is connected to 3D Suite: tick "3D Suite" next to the Blender server in Settings > MCP servers, with Blender open and its add-on connected.';
export const SAFE_MODE =
  "Blender MCP runs in safe mode (BLENDER_MCP_SAFE_MODE), which forbids what a refinement loop needs: loading its working copy and checking the saved copies. Turn safe mode off for the Blender server in Settings > MCP servers to use a loop.";
const HELD = "A refinement loop is working in Blender: its tools are paused until the loop ends. Stop the loop in 3D Suite to use Blender now.";

/**
 * Whether Blender MCP's answer may mean the link to Blender failed: no Python traceback, and one of its connection
 * errors. Only "may": Blender MCP also wraps a script's own error in "Communication error with Blender: ..." when the
 * add-on reports it without a traceback, so the caller asks Blender whether it still answers (`reachable`) before it
 * treats the answer as a lost link.
 */
export function linkLost(text: string): boolean {
  const t = text.trimStart().replace(/^ERROR:\s*/, "").replace(/^Error executing code:\s*/, "");
  if (/Traceback \(most recent call last\)/.test(t)) return false;
  return /^(Could not connect to Blender|Connection to Blender lost|Communication error with Blender|Not connected to Blender|Blender didn't answer within|Invalid response from Blender)/.test(t);
}

/** The script `reachable` runs: it only prints. */
const PING = 'print("cascade-ping")';
/** A file's size and time, to tell whether it changed (null: no such file). */
const stampOf = (file: string): { size: number; mtimeMs: number } | null => {
  if (!file) return null;
  try {
    const st = fs.statSync(file);
    return { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  } catch {
    return null;
  }
};
const safeMode = (text: string): boolean => /^(ERROR:\s*)?Rejected by safe mode\b/.test(text.trimStart());
const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0].slice(0, 300);
const samePath = (a: string, b: string): boolean => !!a && !!b && normalizePath(a) === normalizePath(b);
const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(stopReason(signal));
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(stopReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** What the loop keeps of the scene it started from (`<loop>/blender.json`). */
interface BlenderMeta {
  /** The user's own .blend ("" for an untitled scene). */
  original: string;
  scene: string;
  /** Blender had unsaved changes at the start (they are in c0.blend, not in the user's file). */
  dirty: boolean;
  /** The last load of the working copy the loop asked for. */
  token?: string;
  /** The user's own .blend as it was when the loop began (size and time): Accept never saves over a later version. */
  originalStamp?: { size: number; mtimeMs: number } | null;
  /** The latest captures' unit fingerprints, by their whole fingerprint (to say what a change by hand changed). */
  prints?: Record<string, Record<string, string>>;
}

/** What a capture records for the checks (saved in the loop's document: kept small). */
export interface BlenderFacts {
  filepath: string;
  units: Array<Omit<BlenderUnitReport, "fingerprint" | "dependsOn">>;
  objects: number;
  missingImages: string[];
  missingLibraries: string[];
  unitSystem: string;
  scaleLength: number;
  lengthUnit: string;
  reopenMissing: string[];
  reopenError?: string;
}

/**
 * The top-level objects as units. Dependencies come from the modifiers and constraints that name another unit's
 * object; one that would close a circle (two objects naming each other) is left out, so the order is always defined.
 */
export function blenderUnits(report: BlenderCheckReport): WorkUnit[] {
  const ids = new Set(report.units.map((u) => u.id));
  const edges: Array<[string, string, string]> = [];
  for (const u of report.units) for (const [to, why] of Object.entries(u.dependsOn)) if (ids.has(to) && to !== u.id) edges.push([u.id, to, why]);
  edges.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const adj = new Map<string, Set<string>>();
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const n = stack.pop()!;
      if (n === to) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...(adj.get(n) ?? []));
    }
    return false;
  };
  const why = new Map<string, Record<string, string>>();
  for (const [from, to, w] of edges) {
    if (reaches(to, from)) continue;
    adj.set(from, (adj.get(from) ?? new Set()).add(to));
    why.set(from, { ...(why.get(from) ?? {}), [to]: w });
  }
  return report.units.map((u) => {
    const deps = why.get(u.id) ?? {};
    const dependsOn = Object.keys(deps);
    return { id: u.id, label: u.id, kind: "object" as const, dependsOn, ...(dependsOn.length ? { why: deps } : {}) };
  });
}

const RUBRIC: JudgeRubric = {
  categories: [
    { id: "brief", label: "Matches the brief", weight: 3, about: "Is it what the brief asks for, with each thing the brief lists?" },
    { id: "form", label: "Form and proportions", weight: 2, about: "Silhouette and proportions read as the real thing; objects are the right size relative to each other." },
    { id: "construction", label: "Construction and topology", weight: 2, about: "Objects meet cleanly, nothing floats or passes through another, no stray or broken geometry, shading without artefacts." },
    { id: "finish", label: "Materials and finish", weight: 1.5, about: "Materials suit each object and read clearly; detail where it matters; nothing left grey by mistake." },
  ],
  rules: [
    "The picture shows the scene from four fixed sides (front, right, top, three-quarter) in Blender's material preview, the same size for every candidate: compare like with like.",
    "Name the object (unit) each defect is in, by its name; a defect about the whole scene names none.",
    "Judge the model and its materials, not the viewport's lighting.",
  ],
};

function reviseIntro(server: string, working: string, work: string): string {
  return `You are revising a Blender scene in a refinement loop. Blender has the loop's working copy open (${working}); change the scene there with the tools of ${server} (they are the only ones you have). Every call is checked by the loop; a refused call says why, and some ask the user first. Look at the scene before and after a change (look, get_scene_info). Never open, save or revert a file: the loop saves its own copies. A file a tool writes goes in ${work}. When you are done, say in one or two sentences what you changed.`;
}

export function createBlenderRefineBackend(deps: BlenderRefineDeps): RefineBackend {
  const metaOf = (dir: string): BlenderMeta | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, "blender.json"), "utf8")) as BlenderMeta;
    } catch {
      return null;
    }
  };
  const loopFolder = (loop: RefineLoop): string | null => {
    const dir = deps.productionDir(loop.productionId);
    return dir ? path.join(dir, "refine", loop.id) : null;
  };

  async function open(loop: RefineLoop, loopDir: string, count?: OwnCalls): Promise<BackendSession> {
    const hold = await deps.suite.refineHold({
      productionId: loop.productionId,
      from: `Refinement loop · ${loop.subject.label}`,
      onStop: () => deps.stopLoop?.(loop.id),
      scene: false,
    });
    let released = false;
    let held = false;
    const release = (): void => {
      if (released) return;
      released = true;
      if (held) holdBlender(null);
      hold.release();
    };
    try {
      const servers = blenderServers(hold.tools());
      const server = servers.includes(loop.subject.id) ? loop.subject.id : servers[0];
      if (!server) throw new Error(NO_BLENDER);
      holdBlender(HELD);
      held = true;
      const s = session(loop, loopDir, hold, server, release, count);
      // Blender reachable, and not in safe mode (the loop's own scripts need what safe mode forbids).
      await s.probe(AbortSignal.timeout(60_000));
      return s;
    } catch (e) {
      release();
      throw e;
    }
  }

  function session(loop: RefineLoop, loopDir: string, hold: Model3dRefineHold, server: string, release: () => void, count?: OwnCalls): BackendSession & { probe(signal: AbortSignal): Promise<void> } {
    const working = path.join(loopDir, "working.blend");
    const work = path.join(loopDir, "work");
    const labelOf = (id: string): string => loop.units.find((u) => u.id === id)?.label ?? id;
    const writeMeta = (m: BlenderMeta): void => {
      fs.mkdirSync(loopDir, { recursive: true });
      fs.writeFileSync(path.join(loopDir, "blender.json"), JSON.stringify(m, null, 2));
    };

    const tool = (op: string): AgentTool => {
      const t = hold.tools()[`${server}__${op}`];
      if (!t) throw failure("link", `Blender MCP (${server}) is not running in 3D Suite any more.`);
      return t;
    };

    /**
     * Whether Blender answers at all: a script that only prints. A call that may have lost the link (`linkLost`) is a
     * lost link only when this fails too; otherwise it was the script's own error.
     */
    async function reachable(signal: AbortSignal, counted = true): Promise<boolean> {
      if (counted) count?.toolCall();
      fs.mkdirSync(work, { recursive: true });
      try {
        const text = textOf(await abortable(tool("execute_blender_code").run({ code: PING }, work), signal));
        return /^Code executed successfully/.test(text.trimStart());
      } catch (e) {
        if (signal.aborted) throw e;
        return false;
      }
    }

    /**
     * Run one of the app's scripts; its answer line, parsed. A lost link is "link"; a script error is the loop's `kind`.
     * Each call counts toward the loop's tool-call cap, except the polls while Blender loads a file (`uncounted`).
     */
    async function run<T>(code: string, signal: AbortSignal, kind: "renderer" | "checkpoint", uncounted = false): Promise<T> {
      signal.throwIfAborted();
      const t = tool("execute_blender_code");
      fs.mkdirSync(work, { recursive: true });
      if (!uncounted) count?.toolCall();
      let text: string;
      try {
        text = textOf(await abortable(t.run({ code }, work), signal));
      } catch (e) {
        if (signal.aborted) throw e;
        throw failure("link", `Blender MCP failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (safeMode(text)) throw new Error(SAFE_MODE);
      if (linkLost(text) && !(await reachable(signal, !uncounted))) throw failure("link", `Blender is not reachable: ${firstLine(text)}`);
      const answer = /^Code executed successfully/.test(text.trimStart()) ? readAnswer<T>(text) : null;
      if (!answer) throw failure(kind, `Blender could not run the loop's script: ${firstLine(text)}`);
      return answer;
    }

    type Info = { filepath: string; dirty: boolean; scene: string; loaded: string | null; error: string | null };
    const info = (signal: AbortSignal, kind: "renderer" | "checkpoint", uncounted = false): Promise<Info> => run<Info>(infoScript(), signal, kind, uncounted);

    /** Blender loads the working copy (scheduled, then confirmed: the load's token and the open file). */
    async function loadWorking(signal: AbortSignal): Promise<void> {
      const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const meta = metaOf(loopDir);
      if (meta) writeMeta({ ...meta, token });
      await run(loadScript(working, token), signal, "checkpoint");
      const deadline = Date.now() + (deps.loadTimeoutMs ?? 120_000);
      let last = "";
      while (Date.now() < deadline) {
        await sleep(deps.pollMs ?? 400, signal);
        let i: Info;
        try {
          // Waiting for the load: counted once, with the call that asked for it.
          i = await info(signal, "checkpoint", true);
        } catch (e) {
          if (signal.aborted) throw e;
          // Blender is busy loading: its add-on answers again once the file is in.
          if ((e as { refineFailure?: string }).refineFailure === "link") {
            last = e instanceof Error ? e.message : String(e);
            continue;
          }
          throw e;
        }
        if (i.error && i.error.startsWith(token)) throw failure("checkpoint", `Blender could not load the loop's working copy: ${i.error.slice(token.length + 2)}`);
        if (i.loaded === token && samePath(i.filepath, working)) return;
      }
      throw failure("link", `Blender did not load the loop's working copy in time${last ? ` (${last})` : ""}.`);
    }

    async function putOnWorking(file: string, signal: AbortSignal): Promise<void> {
      if (!fs.existsSync(file)) throw failure("checkpoint", `${path.basename(file)} is not in the loop's folder.`);
      fs.copyFileSync(file, working);
      await loadWorking(signal);
    }

    const cpFile = (cp: Checkpoint): string => path.join(loopDir, cp.dir, cp.files[0]);

    const report = (signal: AbortSignal, kind: "renderer" | "checkpoint"): Promise<BlenderCheckReport> => run<BlenderCheckReport>(checkScript(), signal, kind);

    /** Blender's `look` of the subject from the fixed sides, saved as `<id>/views.png`. */
    async function look(id: string, signal: AbortSignal): Promise<string> {
      const dir = path.join(loopDir, id);
      const shots = path.join(dir, "look");
      fs.rmSync(shots, { recursive: true, force: true });
      fs.mkdirSync(shots, { recursive: true });
      let text: string;
      count?.toolCall();
      try {
        text = textOf(await abortable(tool("look").run({ mode: "angles", views: [...BLENDER_VIEWS], shading: "material", max_size: BLENDER_LOOK_SIZE }, shots), signal));
      } catch (e) {
        if (signal.aborted) throw e;
        throw failure("link", `Blender MCP failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (linkLost(text) && !(await reachable(signal))) throw failure("link", `Blender is not reachable: ${firstLine(text)}`);
      const m = /Image saved to cascade-images\/(\S+?) in the working folder/.exec(text);
      if (!m || /^ERROR:/.test(text.trimStart())) throw failure("renderer", `Blender gave no picture of the scene: ${firstLine(text)}`);
      const name = `views${path.extname(m[1]) || ".png"}`;
      fs.renameSync(path.join(shots, "cascade-images", m[1]), path.join(dir, name));
      fs.rmSync(shots, { recursive: true, force: true });
      return `${id}/${name}`;
    }

    return {
      async probe(signal) {
        try {
          await info(signal, "checkpoint");
        } catch (e) {
          if ((e as { refineFailure?: string }).refineFailure === "link") throw failure("link", `Blender is not reachable: open Blender and connect its Blender MCP add-on. (${e instanceof Error ? e.message : String(e)})`);
          throw e;
        }
      },

      async begin({ from, signal }) {
        fs.mkdirSync(loopDir, { recursive: true });
        const c0 = path.join(loopDir, "c0.blend");
        let meta = metaOf(loopDir);
        if (from) {
          fs.copyFileSync(path.join(from.dir, from.checkpoint.dir, from.checkpoint.files[0]), c0);
          const old = metaOf(from.dir);
          const original = old?.original ?? "";
          meta = { original, scene: old?.scene ?? "", dirty: false, originalStamp: stampOf(original) };
          writeMeta(meta);
        } else if (!meta || !fs.existsSync(c0)) {
          hold.say("Saving the starting point");
          const i = await info(signal, "checkpoint");
          let original = i.filepath;
          // Blender has another loop's working copy open: the user's own file is that loop's.
          if (original && path.basename(original).toLowerCase() === "working.blend") {
            const other = metaOf(path.dirname(original));
            if (other) original = other.original;
          }
          await run(saveCopyScript(c0), signal, "checkpoint");
          if (!fs.existsSync(c0)) throw failure("checkpoint", "Blender said it saved the starting point, but c0.blend is not in the loop's folder.");
          meta = { original, scene: i.scene, dirty: i.dirty, originalStamp: stampOf(original) };
          writeMeta(meta);
        }
        hold.say("Opening the working copy");
        await putOnWorking(c0, signal);
        return { dir: ".", files: ["c0.blend"], ...(meta.dirty ? { note: "Blender had unsaved changes at the start: they are in c0.blend, not in your own file." } : {}) };
      },

      async attach({ current, signal }) {
        if (!current) return;
        // Blender still has the working copy open: it is left as it is (a change by hand shows before the next pass).
        const i = await info(signal, "checkpoint");
        if (!samePath(i.filepath, working)) await putOnWorking(cpFile(current), signal);
      },

      async units(signal) {
        return blenderUnits(await report(signal, "renderer"));
      },

      async checkpoint(id, signal) {
        hold.say(`Saving ${id}`);
        const file = path.join(loopDir, `${id}.blend`);
        await run(saveCopyScript(file), signal, "checkpoint");
        if (!fs.existsSync(file)) throw failure("checkpoint", `Blender said it saved ${id}, but ${id}.blend is not in the loop's folder.`);
        return { dir: ".", files: [`${id}.blend`] };
      },

      async restore(cp, signal) {
        hold.say(`Putting back ${cp.files[0].replace(/\.blend$/, "")}`);
        await putOnWorking(cpFile(cp), signal);
      },

      async capture(id, signal) {
        hold.say(`Looking at ${id}`);
        const r = await report(signal, "renderer");
        const picture = await look(id, signal);
        const file = path.join(loopDir, `${id}.blend`);
        let reopenMissing: string[] = [];
        let reopenError: string | undefined;
        try {
          const saved = await run<{ objects: string[] }>(reopenScript(file), signal, "renderer");
          const names = new Set(saved.objects);
          reopenMissing = r.objects.filter((n) => !names.has(n));
        } catch (e) {
          if (signal.aborted || (e as { refineFailure?: string }).refineFailure === "link") throw e;
          reopenError = e instanceof Error ? e.message : String(e);
        }
        const prints = Object.fromEntries(r.units.map((u) => [u.id, u.fingerprint]));
        const meta = metaOf(loopDir);
        if (meta) writeMeta({ ...meta, prints: Object.fromEntries([...Object.entries(meta.prints ?? {}).filter(([k]) => k !== r.fingerprint).slice(-19), [r.fingerprint, prints]]) });
        const facts: BlenderFacts = {
          filepath: r.filepath,
          units: r.units.map(({ fingerprint: _f, dependsOn: _d, ...rest }) => rest),
          objects: r.objects.length,
          missingImages: r.missingImages,
          missingLibraries: r.missingLibraries,
          unitSystem: r.unitSystem,
          scaleLength: r.scaleLength,
          lengthUnit: r.lengthUnit,
          reopenMissing,
          ...(reopenError ? { reopenError: reopenError.slice(0, 300) } : {}),
        };
        return { pictures: [{ file: picture, label: "front, right, top and three-quarter" }], fingerprints: prints, fingerprint: r.fingerprint, facts: facts as unknown as Record<string, unknown> };
      },

      async check({ evidence, best, units, mustNotTouch }) {
        return blenderChecks(loop, evidence, best, units, mustNotTouch);
      },

      async revise(r): Promise<ReviseOutcome> {
        hold.say("Revising");
        return hold.refineRun({
          servers: [server],
          formaSkill: false,
          intro: reviseIntro(server, working, work),
          message: r.message,
          ...(r.pictures?.length ? { pictures: r.pictures } : {}),
          folder: work,
          // A lost link is the loop's failure (two in a row stop it), not an answer for the agent to read and retry.
          inner: (_name, t) => ({
            ...t,
            run: async (args, ws): Promise<string | ToolRunResult> => {
              let out: string | ToolRunResult;
              try {
                out = await t.run(args, ws);
              } catch (e) {
                throw failure("link", `Blender MCP failed: ${e instanceof Error ? e.message : String(e)}`);
              }
              const text = textOf(out);
              // A script's own error goes back to the reviser to read; only a Blender that no longer answers is a lost link.
              if (linkLost(text) && !(await reachable(r.signal))) throw failure("link", `Blender is not reachable: ${firstLine(text)}`);
              return out;
            },
          }),
          wrap: r.wrap,
          onUsage: r.onUsage,
          progress: r.progress,
          signal: r.signal,
        });
      },

      changes: (from, to) => fingerprintChanges(from, to, labelOf),

      async survived(signal) {
        const meta = metaOf(loopDir);
        const i = await info(signal, "checkpoint");
        return samePath(i.filepath, working) && !!meta?.token && i.loaded === meta.token;
      },

      async outsideChange(fingerprint, signal) {
        const i = await info(signal, "renderer");
        if (!samePath(i.filepath, working)) return `Blender has ${i.filepath ? path.basename(i.filepath) : "an unsaved scene"} open instead of the loop's working copy`;
        const r = await report(signal, "renderer");
        if (r.fingerprint === fingerprint) return null;
        const before = metaOf(loopDir)?.prints?.[fingerprint];
        if (!before) return "the scene's fingerprint changed";
        const now = Object.fromEntries(r.units.map((u) => [u.id, u.fingerprint]));
        const words = fingerprintChanges({ pictures: [], fingerprints: before, fingerprint }, { pictures: [], fingerprints: now, fingerprint: r.fingerprint }, labelOf);
        return words.length ? words.join(", ") : "the scene's settings changed";
      },

      async accept(cp, how, signal) {
        const meta = metaOf(loopDir);
        // Exactly the checkpoint, whatever Blender has open now.
        hold.say("Opening the accepted candidate");
        await putOnWorking(cpFile(cp), signal);
        const original = meta?.original ?? "";
        if (how === "replace" && original && !isInside(original, loopDir)) {
          // Saved since the loop began (by you, or another loop's Accept): saving over it would lose that version.
          const was = meta?.originalStamp;
          const isNow = stampOf(original);
          if (was !== undefined && (was?.size !== isNow?.size || was?.mtimeMs !== isNow?.mtimeMs)) {
            throw new Error(`${path.basename(original)} changed after this loop began, so it is not saved over: use "Save as new" instead.`);
          }
          await run(saveAsScript(original), signal, "checkpoint");
          return { target: original };
        }
        const dir = original && !isInside(original, loopDir) ? path.dirname(original) : hold.work;
        const base = `${(original ? path.basename(original, path.extname(original)) : (meta?.scene ?? "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase()) || "scene"}-refined`;
        fs.mkdirSync(dir, { recursive: true });
        const target = path.join(dir, `${freeStem(dir, base)}.blend`);
        await run(saveAsScript(target), signal, "checkpoint");
        if (!original) hold.galleryChanged();
        return { target };
      },

      release,
    };
  }

  return {
    kind: "blender",
    rubric: () => RUBRIC,
    subjectWords: (loop) => `a Blender scene ("${loop.subject.label}"), shown from four fixed sides in Blender's material preview`,
    reviseRules: (loop) => [
      "Blender has the loop's working copy open: change the scene there. Never open, save, revert or reload a file; the loop keeps its own copies.",
      "A unit is a top-level object, by its name, with its children, modifiers and constraints: change only the objects the request lists, and leave every other object exactly as it is (place, shape, modifiers, materials).",
      "Do not rename objects: the loop follows each by its name.",
      "Deleting objects or applying modifiers asks the user first: prefer changes that keep them.",
      "Do not start paid generations unless the request says the user allowed them.",
      ...(loop.subject.detail?.size ? [`The subject must measure ${loop.subject.detail.size} (width x depth x height).`] : []),
    ],
    builderModel: () => deps.builderModel(),
    replaceWords(loop) {
      const dir = loopFolder(loop);
      const original = dir ? metaOf(dir)?.original : undefined;
      return original ? `your Blender file ${original}` : "the untitled Blender scene (it has no file yet, so it is saved as a new one)";
    },
    open,
  };
}

/** The deterministic checks of a Blender capture (pure: the capture's facts against the subject and the best). */
export function blenderChecks(loop: RefineLoop, evidence: Evidence, best: Evidence, units: readonly WorkUnit[], mustNotTouch: readonly string[]): CheckResult[] {
  const f = evidence.facts as unknown as BlenderFacts;
  const checks: CheckResult[] = [];
  checks.push({
    id: "blender-reopens",
    label: "The saved copy reopens with every object",
    pass: !f.reopenError && f.reopenMissing.length === 0,
    level: "hard",
    evidence: f.reopenError ? `It could not be read back: ${f.reopenError}` : f.reopenMissing.length ? `Missing when read back: ${f.reopenMissing.join(", ")}.` : `All ${f.objects} objects are in it.`,
    ...(f.reopenError || f.reopenMissing.length ? { fix: "Keep every object in the file's data (not only in a scene that is not saved)." } : {}),
  });
  checks.push({
    id: "blender-missing-images",
    label: "Every image the scene uses is there",
    pass: f.missingImages.length === 0,
    level: "hard",
    evidence: f.missingImages.length ? `Missing: ${f.missingImages.join(", ")}.` : "Nothing missing.",
    ...(f.missingImages.length ? { fix: "Point the image nodes at files that exist, or pack the images into the file." } : {}),
  });
  checks.push({
    id: "blender-missing-libraries",
    label: "Every linked library is there",
    pass: f.missingLibraries.length === 0,
    level: "hard",
    evidence: f.missingLibraries.length ? `Missing: ${f.missingLibraries.join(", ")}.` : "Nothing missing.",
    ...(f.missingLibraries.length ? { fix: "Relink the missing libraries, or make the linked data local." } : {}),
  });
  for (const u of f.units) {
    checks.push({
      id: "blender-constraints",
      label: `${u.id}'s constraints are valid`,
      unitId: u.id,
      pass: u.invalidConstraints.length === 0,
      level: "hard",
      evidence: u.invalidConstraints.length ? `Invalid: ${u.invalidConstraints.join(", ")}.` : "Valid.",
      ...(u.invalidConstraints.length ? { fix: `Give each constraint of ${u.id} a target that exists, or remove it.` } : {}),
    });
    if (u.invalidModifiers.length) {
      checks.push({ id: "blender-modifiers", label: `${u.id}'s modifiers have what they need`, unitId: u.id, pass: false, level: "soft", evidence: `Without their object: ${u.invalidModifiers.join(", ")}.`, fix: `Give each of ${u.id}'s modifiers its object, or remove the modifier.` });
    }
    if (!u.bounds) continue;
    const soft = (id: string, label: string, pass: boolean, evidence: string, fix: string): void => {
      checks.push({ id, label, unitId: u.id, pass, level: "soft", evidence, ...(pass ? {} : { fix }) });
    };
    soft("blender-non-manifold", `${u.id} has no edges shared by more than two faces`, u.nonManifold === 0, `${u.nonManifold} non-manifold edges (${u.boundary} open edges).`, `Fix ${u.id}'s geometry where more than two faces meet at one edge.`);
    soft("blender-loose", `${u.id} has no loose vertices or edges`, u.looseVerts + u.looseEdges === 0, `${u.looseVerts} loose vertices, ${u.looseEdges} loose edges.`, `Delete ${u.id}'s loose vertices and edges (they belong to no face).`);
    soft("blender-degenerate", `${u.id} has no zero-area faces`, u.degenerate === 0, `${u.degenerate} faces with no area.`, `Dissolve or merge ${u.id}'s zero-area faces.`);
    soft("blender-scale-applied", `${u.id}'s scale is applied`, u.scaleApplied, u.scaleApplied ? "Scale 1." : "Its objects are scaled (modifiers and bevels then come out uneven).", `Apply the scale of ${u.id}'s objects.`);
    soft("blender-negative-scale", `${u.id} is not mirrored by a negative scale`, !u.negativeScale, u.negativeScale ? "A negative scale (its normals face inward)." : "No negative scale.", `Replace ${u.id}'s negative scale with a mirror, and apply the scale.`);
    soft("blender-origin", `${u.id}'s origin is at its geometry`, u.originOff <= 1, `The origin is ${u.originOff} times the object's size away from it.`, `Set ${u.id}'s origin to its geometry (or its base).`);
    soft("blender-materials", `${u.id} has no empty material slots`, u.emptySlots === 0, `${u.emptySlots} empty material slots.`, `Give ${u.id}'s empty material slots a material, or remove them.`);
  }
  checks.push({
    id: "blender-units",
    label: "The scene's unit scale is 1 (sizes read as real sizes)",
    pass: Math.abs(f.scaleLength - 1) < 1e-6,
    level: "soft",
    evidence: `${f.unitSystem.toLowerCase()} units, unit scale ${f.scaleLength}.`,
    ...(Math.abs(f.scaleLength - 1) < 1e-6 ? {} : { fix: "Set the scene's unit scale to 1.0, scaling the objects so their real size stays." }),
  });
  const total = f.units.reduce((n, u) => n + u.triangles, 0);
  const raw = Number(loop.subject.detail?.triangles);
  const budget = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : DEFAULT_BLENDER_TRIANGLES;
  checks.push({
    id: "blender-triangles",
    label: `At most ${budget.toLocaleString("en-US")} triangles`,
    pass: total <= budget,
    level: "soft",
    evidence: `${total.toLocaleString("en-US")} triangles after modifiers.`,
    ...(total <= budget ? {} : { fix: "Lower subdivision levels and remove detail nobody will see." }),
  });
  const boxes = f.units.flatMap((u) => (u.bounds ? [u.bounds] : []));
  const size: [number, number, number] | null = boxes.length
    ? ([0, 1, 2].map((k) => (Math.max(...boxes.map((b) => b[1][k])) - Math.min(...boxes.map((b) => b[0][k]))) * (f.scaleLength || 1)) as [number, number, number])
    : null;
  const target = targetSizeCheck("blender-target-size", loop.subject.detail, size);
  if (target) checks.push(target);
  checks.push(...approvedUnchanged(evidence, best, mustNotTouch, units));
  return checks;
}
