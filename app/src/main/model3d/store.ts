/**
 * The 3D Assistant's files on disk, all under one folder (`<userData>/model3d/`):
 *
 *   session.json      the conversation: the transcript as shown, the model's history (pictures stripped), costs
 *   work/             every file the 3D tools write: the models and their previews (the gallery)
 *   gallery.json      who made each model (Forma or Tripo) and where it was asked for (the 3D tab, a Mograph project)
 *   cascade-images/   pictures the tools return, saved for the chat (core's MCP handling writes them here)
 *
 * One conversation at a time; "New chat" empties it and leaves the files. Main is the only writer, so the document
 * is kept in memory and written whole (temp file, then rename) after each change.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { DisplayItem } from "../../shared/ipc.js";
import { MODEL3D_EXTENSIONS, groupModels, type Model3dCost, type Model3dFile, type Model3dMade, type Model3dModel } from "../../shared/model3d.js";
import { replaceFile } from "../replace-file.js";

export interface Model3dSession {
  display: DisplayItem[];
  /** The model's message history (pictures stripped). */
  history: unknown[];
  costs: Model3dCost[];
}

const MAX_COSTS = 100;
const KNOWN = new Set<string>(MODEL3D_EXTENSIONS);

export function createModel3dStore(root: string) {
  const file = path.join(root, "session.json");
  const work = path.join(root, "work");
  let doc: Model3dSession | null = null;

  function read(): Model3dSession {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Model3dSession>;
      return { display: Array.isArray(raw.display) ? raw.display : [], history: Array.isArray(raw.history) ? raw.history : [], costs: Array.isArray(raw.costs) ? raw.costs : [] };
    } catch {
      return { display: [], history: [], costs: [] };
    }
  }

  return {
    root,
    /** The working folder, created on first use. */
    workDir(): string {
      fs.mkdirSync(work, { recursive: true });
      return work;
    },
    load(): Model3dSession {
      return (doc ??= read());
    },
    save(next: Model3dSession): void {
      doc = next;
      fs.mkdirSync(root, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next));
      replaceFile(tmp, file);
    },
    addCost(s: Model3dSession, cost: Model3dCost): void {
      s.costs = [...s.costs, cost].slice(-MAX_COSTS);
    },
    /** The working folder's files of the types the gallery shows (not its sub-folders). */
    files(): Model3dFile[] {
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(work, { withFileTypes: true });
      } catch {
        return [];
      }
      const out: Model3dFile[] = [];
      for (const d of names) {
        if (!d.isFile()) continue;
        const ext = path.extname(d.name).slice(1).toLowerCase();
        if (!KNOWN.has(ext)) continue;
        try {
          const st = fs.statSync(path.join(work, d.name));
          out.push({ name: d.name, ext, bytes: st.size, mtimeMs: st.mtimeMs });
        } catch {
          /* removed meanwhile */
        }
      }
      return out;
    },
    models(): Model3dModel[] {
      return groupModels(this.files(), this.records());
    },
    /** Who made each model and where it was asked for (gallery.json), by name. */
    records(): Record<string, Model3dMade> {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(root, "gallery.json"), "utf8")) as unknown;
        return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Model3dMade>) : {};
      } catch {
        return {};
      }
    },
    /** Note who made `stem` (a model saved again gets a new record). A failed write is logged by the caller, not fatal. */
    record(stem: string, made: Omit<Model3dMade, "at">): void {
      fs.mkdirSync(root, { recursive: true });
      const target = path.join(root, "gallery.json");
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...this.records(), [stem]: { ...made, at: new Date().toISOString() } }, null, 1));
      replaceFile(tmp, target);
    },
    /** A file of the working folder by its bare name, or null (no paths, nothing outside). */
    fileInWork(name: string): string | null {
      if (typeof name !== "string" || !name || name !== path.basename(name) || name === "." || name === "..") return null;
      const abs = path.join(work, name);
      return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
    },
  };
}

export type Model3dStore = ReturnType<typeof createModel3dStore>;
