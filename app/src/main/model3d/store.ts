/**
 * One production's 3D Suite on disk. The conversation is in app data, like the production's own document; every file
 * the 3D tools make is in the production's folder:
 *
 *   <userData>/model3d/<productionId>.json   the conversation (the transcript as shown, the model's history with
 *                                            pictures stripped), costs, and who made each model (Forma or Tripo) and
 *                                            where it was asked for (the 3D Suite, a Mograph video)
 *   <production>/3d/                         every file the 3D tools write: the models and their previews (the gallery)
 *   <production>/3d/pictures/                pictures the user or a Mograph video gave, saved for the Tripo tools
 *   <userData>/model3d/<productionId>/       pictures the tools return, saved for the chat (core's MCP handling
 *                                            writes them in cascade-images/), kept out of the production's folder
 *
 * "New chat" empties the conversation and leaves the files. Main is the only writer, so the document is kept in memory
 * and written whole (temp file, then rename) after each change. The 3D Assistant's files of before (session.json,
 * gallery.json, work/ in <userData>/model3d) are left as they were and not listed.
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

/** The document: the conversation, and the gallery's records by model name. */
interface Model3dDoc extends Model3dSession {
  gallery: Record<string, Model3dMade>;
}

/** Where one production's 3D Suite keeps things. */
export interface Model3dPlaces {
  /** The document (app data). */
  doc: string;
  /** The gallery: `<production>/3d`. */
  work: string;
  /** Core's pictures for the chat (app data). */
  scratch: string;
}

const MAX_COSTS = 100;
const KNOWN = new Set<string>(MODEL3D_EXTENSIONS);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function createModel3dStore(places: Model3dPlaces) {
  const { doc: file, work, scratch } = places;
  let doc: Model3dDoc | null = null;

  function read(): Model3dDoc {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Model3dDoc>;
      return {
        display: Array.isArray(raw.display) ? raw.display : [],
        history: Array.isArray(raw.history) ? raw.history : [],
        costs: Array.isArray(raw.costs) ? raw.costs : [],
        gallery: isRecord(raw.gallery) ? (raw.gallery as Record<string, Model3dMade>) : {},
      };
    } catch {
      return { display: [], history: [], costs: [], gallery: {} };
    }
  }
  const current = (): Model3dDoc => (doc ??= read());
  function write(next: Model3dDoc): void {
    doc = next;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next));
    replaceFile(tmp, file);
  }

  return {
    /** Where core saves the pictures a tool returns (`cascade-images/` in it): app data, not the gallery. */
    scratch,
    /** The pictures saved for the Tripo tools: `<production>/3d/pictures`. */
    pictures: path.join(work, "pictures"),
    /** The gallery's folder, created on first use. */
    workDir(): string {
      fs.mkdirSync(work, { recursive: true });
      return work;
    },
    load(): Model3dSession {
      return current();
    },
    /** The conversation as it is now (the gallery's records are kept as they are). */
    save(next: Model3dSession): void {
      write({ display: next.display, history: next.history, costs: next.costs, gallery: current().gallery });
    },
    addCost(s: Model3dSession, cost: Model3dCost): void {
      s.costs = [...s.costs, cost].slice(-MAX_COSTS);
    },
    /** The gallery folder's files of the types the gallery shows (not its sub-folders). */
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
    /** Who made each model and where it was asked for, by name. */
    records(): Record<string, Model3dMade> {
      return current().gallery;
    },
    /** Note who made `stem` (a model saved again gets a new record). A failed write is logged by the caller, not fatal. */
    record(stem: string, made: Omit<Model3dMade, "at">): void {
      const now = current();
      write({ ...now, gallery: { ...now.gallery, [stem]: { ...made, at: new Date().toISOString() } } });
    },
    /** A file of the gallery by its bare name, or null (no paths, nothing outside). */
    fileInWork(name: string): string | null {
      if (typeof name !== "string" || !name || name !== path.basename(name) || name === "." || name === "..") return null;
      const abs = path.join(work, name);
      return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
    },
  };
}

export type Model3dStore = ReturnType<typeof createModel3dStore>;
