/**
 * Where loops and learned constraints are kept: one JSON document per loop (userData/refine-loops/<id>.json, written
 * after every step, so a reload or a restart finds it as it was), and the learned constraints in one file
 * (userData/refine-constraints.json). The loops' files (checkpoints, pictures) are in the production's folder.
 */
import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeLimits, emptyUsage } from "../../shared/refine/limits.js";
import type { LearnedConstraint, RefineLoop } from "../../shared/refine/types.js";
import { replaceFile } from "../replace-file.js";
import { createStore } from "../store.js";

export interface RefineStore {
  list(productionId?: string): RefineLoop[];
  load(id: string): RefineLoop | null;
  save(loop: RefineLoop): void;
  newId(): string;
  constraints(): LearnedConstraint[];
  saveConstraints(list: LearnedConstraint[]): void;
}

/** The newest trajectory entries a loop keeps; older ones are counted in `trajectoryDropped`. */
export const TRAJECTORY_KEEP = 2000;

/** A loop as read from disk, with anything missing filled in (a file from an older build, or edited by hand). */
export function decodeLoop(raw: RefineLoop): RefineLoop {
  return {
    ...raw,
    limits: normalizeLimits(raw.limits),
    usage: { ...emptyUsage(), ...(raw.usage ?? {}) },
    units: raw.units ?? [],
    attempts: raw.attempts ?? {},
    rollbacks: raw.rollbacks ?? {},
    candidates: raw.candidates ?? [],
    constraints: raw.constraints ?? [],
    trajectory: raw.trajectory ?? [],
    paidCalls: raw.paidCalls ?? [],
    suggestions: raw.suggestions ?? [],
  };
}

export function createRefineStore(): RefineStore {
  const loops = createStore<RefineLoop>({
    dirName: "refine-loops",
    idOf: (l) => l.id,
    sortKey: (l) => l.updatedAt,
    decode: decodeLoop,
  });
  const constraintsPath = (): string => path.join(app.getPath("userData"), "refine-constraints.json");
  return {
    list: (productionId) => loops.list().filter((l) => !productionId || l.productionId === productionId),
    load: (id) => loops.load(id),
    save: (loop) => loops.save(loop),
    newId: () => loops.newId(),
    constraints() {
      try {
        const list = JSON.parse(fs.readFileSync(constraintsPath(), "utf8")) as unknown;
        return Array.isArray(list) ? (list as LearnedConstraint[]) : [];
      } catch {
        return [];
      }
    },
    saveConstraints(list) {
      const file = constraintsPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
      replaceFile(tmp, file);
    },
  };
}
