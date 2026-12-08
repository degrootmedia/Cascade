/**
 * Work units and their dependencies. A unit is the smallest part of the subject judged and corrected on its own; the
 * backends find them by code (a Forma part, a Blender top-level object, a Mograph shot). The dependencies are real ones
 * read from the subject (parenting, constraints, contact, a cut between shots), never the order a brief lists things.
 */
import type { WorkUnit } from "./types.js";

/** What is wrong with a split, in words; empty when it is usable. */
export function validateUnits(units: readonly WorkUnit[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const u of units) {
    if (!u.id) errors.push(`A unit has no id ("${u.label}").`);
    else if (ids.has(u.id)) errors.push(`Two units are called "${u.id}".`);
    ids.add(u.id);
  }
  for (const u of units) for (const d of u.dependsOn) if (!ids.has(d)) errors.push(`"${u.id}" depends on "${d}", which is not a unit.`);
  for (const u of units) if (u.dependsOn.includes(u.id)) errors.push(`"${u.id}" depends on itself.`);
  if (!errors.length && dependencyLayers(units) === null) errors.push("The units depend on each other in a circle.");
  return errors;
}

/**
 * The units in layers: the first layer depends on nothing, each next one only on the layers before it. Units in one
 * layer can be checked in parallel. Null when the dependencies form a cycle.
 */
export function dependencyLayers(units: readonly WorkUnit[]): string[][] | null {
  const known = new Set(units.map((u) => u.id));
  const left = new Map(units.map((u) => [u.id, new Set(u.dependsOn.filter((d) => known.has(d) && d !== u.id))]));
  const layers: string[][] = [];
  while (left.size) {
    const ready = [...left.entries()].filter(([, deps]) => deps.size === 0).map(([id]) => id);
    if (!ready.length) return null;
    layers.push(ready);
    for (const id of ready) left.delete(id);
    for (const deps of left.values()) for (const id of ready) deps.delete(id);
  }
  return layers;
}

/** Every unit that depends on `id`, directly or through others. */
export function dependentsOf(units: readonly WorkUnit[], id: string): string[] {
  const out = new Set<string>();
  const walk = (of: string): void => {
    for (const u of units) if (u.dependsOn.includes(of) && !out.has(u.id)) {
      out.add(u.id);
      walk(u.id);
    }
  };
  walk(id);
  return [...out];
}

/**
 * Of the failed units, those that can be corrected in this pass: a unit whose dependency failed too waits for the next
 * pass (it consumes that unit's output, which is about to change). Everything ready goes into the one revision request
 * of the pass. Order: as the units are listed.
 */
export function readyToCorrect(units: readonly WorkUnit[], failed: ReadonlySet<string>): { ready: string[]; waiting: string[] } {
  const byId = new Map(units.map((u) => [u.id, u]));
  const ready: string[] = [];
  const waiting: string[] = [];
  for (const u of units) {
    if (!failed.has(u.id)) continue;
    const blocked = u.dependsOn.some((d) => failed.has(d) && byId.has(d));
    (blocked ? waiting : ready).push(u.id);
  }
  // A cycle among the failed units would wait forever: then they all go together.
  if (!ready.length && waiting.length) return { ready: waiting, waiting: [] };
  return { ready, waiting };
}

/** The units a candidate changed, from the fingerprints of the best and the candidate (a unit new or gone counts). */
export function changedUnits(best: Readonly<Record<string, string>>, candidate: Readonly<Record<string, string>>): string[] {
  const ids = new Set([...Object.keys(best), ...Object.keys(candidate)]);
  return [...ids].filter((id) => best[id] !== candidate[id]).sort();
}
