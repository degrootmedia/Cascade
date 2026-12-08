/**
 * The script of the scene in a Forma server, kept by 3D Suite so that every model it writes has its source beside
 * it (`valve.glb` -> `valve.forma`) and can be rebuilt and changed later: after "New chat", after a restart, or in
 * Forma's own CLI (`forma-3d eval --scene valve.forma`).
 *
 * Forma keeps no script, only the scene, so the suite records the evaluations that built it. The rules mirror Forma's
 * state stack, as probed on forma-3d 0.4.5 (2026-12-06):
 *   - a successful eval pushes the previous state and adds its code;
 *   - a failed eval changes nothing: Forma rolls back all of it, every line (its error starts "ERR: line N:");
 *   - an eval whose export failed after it ran (a file that could not be written) did change the scene;
 *   - undo pops one state, also back through a rollback;
 *   - checkpoint saves the state without pushing; rollback pushes, then restores that checkpoint;
 *   - reset empties the scene, the stack and the checkpoints.
 * A call whose effect cannot be told from its answer marks the script "unsure"; the saved file then says so.
 *
 * Replaying the saved text in one eval (or in Forma's CLI) gives the same model: probed byte for byte on forma-3d 0.4.5,
 * a scene built in three evals, a failed eval and an undo exported the same .glb as its script in one CLI run.
 */
import { UV_PACK_VERSION } from "./uv-pack.js";

interface State {
  readonly blocks: readonly string[];
  readonly unsure: boolean;
}

const EMPTY: State = { blocks: [], unsure: false };

/**
 * The app's own lines in a saved script start with this (a Forma comment). A script that is read back and evaluated
 * again loses them, so the next file does not hold the old header inside it.
 */
export const NOTE = "#:";
const withoutNotes = (code: string): string =>
  code
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(NOTE))
    .join("\n")
    .trim();

/** Errors after which Forma has rolled the evaluation back entirely (nothing of it is in the scene). */
const NOT_APPLIED = /^(?:ERROR:\s*)?ERR:\s*(?:line \d+:|missing 'code')/;

export interface SceneScript {
  /** The evaluations that built the scene as it is now, oldest first. */
  blocks(): readonly string[];
  /** True when some call's effect could not be told from its answer. */
  unsure(): boolean;
  /** An eval call and its answer (`ok`: not an error result; `text`: the answer's text). */
  evaluated(code: string, ok: boolean, text: string): void;
  /** A tx call (`checkpoint`, `rollback`, `undo`, `reset`) and whether it succeeded. */
  transacted(action: string, tag: string, ok: boolean): void;
  /** The server restarted (its scene is empty) or the script cannot be trusted any more. */
  forget(): void;
}

export function createSceneScript(): SceneScript {
  let now: State = EMPTY;
  let undo: State[] = [];
  let checkpoints = new Map<string, State>();
  const push = (next: State): void => {
    undo.push(now);
    now = next;
  };
  const clear = (): void => {
    now = EMPTY;
    undo = [];
    checkpoints = new Map();
  };
  return {
    blocks: () => now.blocks,
    unsure: () => now.unsure,
    evaluated(raw, ok, text) {
      const code = withoutNotes(raw);
      const blocks = code ? [...now.blocks, code] : now.blocks;
      if (ok) return push({ blocks, unsure: now.unsure });
      if (NOT_APPLIED.test(text.trim())) return;
      // Forma evaluates before it exports: an error of another kind (a file it could not write) comes after the
      // scene changed. Kept, but the saved script says it may differ.
      push({ blocks, unsure: true });
    },
    transacted(action, tag, ok) {
      if (!ok) return;
      if (action === "reset") clear();
      else if (action === "undo") now = undo.pop() ?? EMPTY;
      else if (action === "checkpoint") checkpoints.set(tag, now);
      else if (action === "rollback") {
        // A checkpoint the app did not see being made (it cannot be, but Forma said yes): the scene is unknown.
        const saved = checkpoints.get(tag);
        push(saved ?? { ...now, unsure: true });
      }
    },
    forget: clear,
  };
}

/**
 * The text of `<stem>.forma`: the app's notes (`#:` lines), then each evaluation in order. `files`: the model's files
 * the call wrote; `partial`: they were written without `scene: true`, so they hold one part, not the whole scene.
 * `glbSha`: the sha256 of the `<stem>.glb` written with it (2026-12-08): a .glb that no longer matches was changed
 * outside Cascade (glbAgainstScript in texturing.ts). `uvPack`: Cascade packed the parts' UVs together after Forma wrote
 * the .glb (uv-pack.ts); every rebuild in Cascade does the same, so the script still gives that .glb byte for byte.
 */
export function scriptText(o: { stem: string; files: readonly string[]; blocks: readonly string[]; unsure: boolean; partial: boolean; at: Date; glbSha?: string; uvPack?: boolean }): string {
  const when = o.at.toISOString().slice(0, 16).replace("T", " ");
  const head = [
    `${NOTE} ${o.stem}: the Forma-Pipe script of ${o.files.join(", ")}, saved by Cascade's 3D Suite (${when} UTC).`,
    `${NOTE} Rebuild: forma-3d eval --scene --out ${o.stem}.glb ${o.stem}.forma${o.uvPack ? ", then Cascade's UV pack" : ""}`,
    ...(o.uvPack ? [`${NOTE} After Forma writes ${o.stem}.glb, Cascade packs the UVs of parts that share a material together, one square per material (UV pack ${UV_PACK_VERSION}): Forma's unwrap gives each part the whole square.`] : []),
    ...(o.glbSha ? [`${NOTE} Written with ${o.stem}.glb (sha256 ${o.glbSha}): a ${o.stem}.glb that no longer matches was changed outside Cascade.`] : []),
    `${NOTE} The evaluations that built the scene, in order: a later one may change or delete a part of an earlier one.`,
    ...(o.partial ? [`${NOTE} Note: the model was written without scene: true, so it holds one part only (the one named, or else the one changed last); this script builds the whole scene.`] : []),
    ...(o.unsure ? [`${NOTE} Note: a call failed in a way the app could not follow; check that this rebuilds the model.`] : []),
  ];
  const body = o.blocks.map((b, i) => `${NOTE} --- evaluation ${i + 1} of ${o.blocks.length} ---\n${b}`);
  return `${head.join("\n")}\n\n${body.join("\n\n")}\n`;
}

/** The sha256 of the .glb a saved script was written with (its `Written with` note), or null (a script saved before 2026-12-08). */
export function scriptGlbSha(text: string): string | null {
  return new RegExp(`^${NOTE} Written with .+?\\.glb \\(sha256 ([0-9a-f]{64})\\)`, "m").exec(text)?.[1] ?? null;
}

/** Whether a saved script says Cascade packed its .glb's UVs after Forma wrote it (its `UV pack` note, of any version). */
export function scriptUvPack(text: string): boolean {
  return new RegExp(`^${NOTE} After Forma writes .+?, Cascade packs (every part's UVs|the UVs of parts that share a material) together`, "m").test(text);
}

/** The tools that mark a server as Forma (or one that speaks its language): its scene's script is kept. */
export const FORMA_TOOLS = ["eval", "inspect", "tx", "export"] as const;

/** The servers (tool prefixes, `forma` of `forma__eval`) among these MCP tools that have all of Forma's tools. */
export function formaServers(tools: Record<string, unknown>): string[] {
  const prefixes = new Set(Object.keys(tools).flatMap((name) => (name.includes("__") ? [name.slice(0, name.indexOf("__"))] : [])));
  return [...prefixes].filter((server) => FORMA_TOOLS.every((t) => `${server}__${t}` in tools));
}
