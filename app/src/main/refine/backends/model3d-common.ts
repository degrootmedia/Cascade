/**
 * What the two 3D Suite backends of a refinement loop share (forma.ts, blender.ts): the typed failures the controller
 * routes by, a call that a Stop ends at once, the target size of a subject, and the checks that an approved unit kept
 * its fingerprint.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ToolRunResult } from "@core";
import type { CheckResult, Evidence, WorkUnit } from "../../../shared/refine/types.js";

export const textOf = (out: string | ToolRunResult): string => (typeof out === "string" ? out : out.text);

/** An error of the loop's machinery, typed for the controller (never told apart by its words). */
export function failure(kind: "link" | "renderer" | "checkpoint", message: string): Error {
  return Object.assign(new Error(message), { refineFailure: kind });
}

/** The signal's reason as an error (a Stop, a cap). */
export const stopReason = (signal: AbortSignal): Error => (signal.reason instanceof Error ? signal.reason : new Error("Stopped."));

/**
 * `p`, or the Stop when it comes first: a tool call under way (a slow Blender script) cannot be taken back, but the
 * loop does not wait for it. Its late answer is dropped.
 */
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(stopReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(stopReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

/** Metres per unit of a target size. */
const UNITS: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, '"': 0.0254, ft: 0.3048 };

/**
 * A target size in the subject's details ("0.45 x 0.40 x 0.50 m", "45 × 40 × 50 cm", "450x400x500mm"): width, depth,
 * height in metres, or null when it is not one.
 */
export function parseTargetSize(raw: string | undefined): [number, number, number] | null {
  if (!raw) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:x|×|\*|by)\s*(\d+(?:\.\d+)?)\s*(?:x|×|\*|by)\s*(\d+(?:\.\d+)?)\s*(m|cm|mm|in|"|ft)?\s*$/i.exec(raw.replace(/,/g, "."));
  if (!m) return null;
  const k = UNITS[(m[4] ?? "m").toLowerCase()] ?? 1;
  const v: [number, number, number] = [Number(m[1]) * k, Number(m[2]) * k, Number(m[3]) * k];
  return v.every((x) => Number.isFinite(x) && x > 0) ? v : null;
}

/** A tolerance in the subject's details ("5%", "0.05"): a fraction; 5% when absent or unreadable. */
export function parseTolerance(raw: string | undefined): number {
  if (!raw) return 0.05;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(%)?\s*$/.exec(raw.replace(/,/g, "."));
  if (!m) return 0.05;
  const v = Number(m[1]) / (m[2] || Number(m[1]) >= 1 ? 100 : 1);
  return v > 0 && v < 1 ? v : 0.05;
}

const fmt = (v: readonly number[]): string => v.map((x) => `${Math.round(x * 1000) / 1000}`).join(" x ");

/**
 * The target size check (hard) when the subject has one (`detail.size`, `detail.tolerance`): `actual` is width x
 * depth x height in metres. Null without a target. A target that cannot be read fails, so it is fixed in the setup.
 */
export function targetSizeCheck(id: string, detail: Record<string, string> | undefined, actual: readonly [number, number, number] | null): CheckResult | null {
  const raw = detail?.size;
  if (!raw) return null;
  const label = "The model has the target size (width x depth x height)";
  const want = parseTargetSize(raw);
  if (!want) return { id, label, pass: false, level: "hard", evidence: `The target size "${raw}" cannot be read.`, expected: 'like "0.45 x 0.40 x 0.50 m"', actual: raw, fix: "Correct the target size in the loop's setup." };
  const tol = parseTolerance(detail?.tolerance);
  if (!actual) return { id, label, pass: false, level: "hard", evidence: "The model has no geometry to measure.", expected: `${fmt(want)} m`, actual: "nothing" };
  const off = actual.map((a, i) => Math.abs(a - want[i]) / want[i]);
  const pass = off.every((o) => o <= tol);
  const axes = ["width", "depth", "height"];
  const wrong = off.flatMap((o, i) => (o > tol ? [`${axes[i]} ${Math.round(actual[i] * 1000) / 1000} m instead of ${Math.round(want[i] * 1000) / 1000} m`] : []));
  return {
    id,
    label,
    pass,
    level: "hard",
    evidence: pass ? `${fmt(actual)} m, within ${Math.round(tol * 100)}% of the target.` : `Off by more than ${Math.round(tol * 100)}%: ${wrong.join(", ")}.`,
    expected: `${fmt(want)} m (±${Math.round(tol * 100)}%)`,
    actual: `${fmt(actual)} m`,
    ...(pass ? {} : { fix: `Scale or rebuild the model so it measures ${fmt(want)} m (width x depth x height), keeping its proportions where the brief allows.` }),
  };
}

/** One hard check per unit the correction had to leave alone: its fingerprint is still the best's. */
export function approvedUnchanged(evidence: Evidence, best: Evidence, mustNotTouch: readonly string[], units: readonly WorkUnit[]): CheckResult[] {
  return mustNotTouch.flatMap((id) => {
    if (id === "*") return [];
    const label = units.find((u) => u.id === id)?.label ?? id;
    const before = best.fingerprints[id];
    if (before === undefined) return [];
    const now = evidence.fingerprints[id];
    const pass = now === before;
    return [
      {
        id: "approved-unchanged",
        label: `${label} was approved and stays as it was`,
        unitId: id,
        pass,
        level: "hard" as const,
        evidence: pass ? "Unchanged." : now === undefined ? `${label} is gone.` : `${label} changed although it had passed.`,
        ...(pass ? {} : { expected: "unchanged", actual: now === undefined ? "removed" : "changed", fix: `Leave ${label} exactly as it was; change only the units this correction names.` }),
      },
    ];
  });
}

/** The units whose fingerprints differ between two captures, in words ("lid changed", "handle added"). */
export function fingerprintChanges(from: Evidence, to: Evidence, labelOf: (id: string) => string): string[] {
  const out: string[] = [];
  for (const [id, print] of Object.entries(to.fingerprints)) {
    if (!(id in from.fingerprints)) out.push(`${labelOf(id)} added`);
    else if (from.fingerprints[id] !== print) out.push(`${labelOf(id)} changed`);
  }
  for (const id of Object.keys(from.fingerprints)) if (!(id in to.fingerprints)) out.push(`${labelOf(id)} removed`);
  return out;
}

/** `<dir>/<stem>.<ext>` is free for every extension given (no file of the gallery has the name yet): the first free stem. */
export function freeStem(dir: string, base: string, taken: (stem: string) => boolean = () => false): string {
  const used = (stem: string): boolean => {
    if (taken(stem)) return true;
    try {
      return fs.readdirSync(dir).some((f) => path.parse(f).name.toLowerCase() === stem.toLowerCase() || f.toLowerCase().startsWith(`${stem.toLowerCase()}-views.`));
    } catch {
      return false;
    }
  };
  if (!used(base)) return base;
  for (let i = 2; ; i++) if (!used(`${base}-${i}`)) return `${base}-${i}`;
}
