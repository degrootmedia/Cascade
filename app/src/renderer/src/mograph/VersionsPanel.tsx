/**
 * Versions: every spec the assistant writes is kept, and the artist's edits
 * are saved as a version before the assistant (or a revert) replaces them.
 * From here a version can be shown beside the current video, or brought back.
 */
import { useState } from "react";
import { askName } from "../components/NamePromptDialog.js";
import { describeChanges } from "../../../shared/mograph/diff.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import type { MographVersion, MographVersionMeta } from "../../../shared/mograph/types.js";
import type { MographController } from "./useMographProject.js";

const BY: Record<MographVersionMeta["source"], string> = { agent: "the assistant", artist: "you", revert: "going back" };
const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
const clean = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));

interface Props {
  ctl: MographController;
  spec: MographSpec;
  /** The version shown beside the current video, if any. */
  compare: MographVersion | null;
  onCompare(v: MographVersion | null): void;
}

export function VersionsPanel({ ctl, spec, compare, onCompare }: Props) {
  const id = ctl.meta?.id;
  const [error, setError] = useState<string | null>(null);
  if (!id) return null;
  const newestFirst = [...ctl.versions].reverse();
  const changes = compare ? describeChanges(compare.spec, spec) : [];

  const save = async (): Promise<void> => {
    const label = await askName({ title: "Save a version", initial: "Checkpoint", confirmLabel: "Save", validate: (v) => (v.trim() ? null : "Enter a name.") });
    if (!label) return;
    setError(null);
    try {
      await ctl.flush();
      ctl.setVersions(await window.cascade.saveMographVersion(id, label.trim()));
    } catch (e) {
      setError(clean(e));
    }
  };
  const show = async (meta: MographVersionMeta): Promise<void> => {
    setError(null);
    if (compare?.id === meta.id) return onCompare(null);
    try {
      const v = await window.cascade.getMographVersion(id, meta.id);
      if (v) onCompare(v);
      else setError("That version no longer exists.");
    } catch (e) {
      setError(clean(e));
    }
  };
  const goBack = async (meta: MographVersionMeta): Promise<void> => {
    setError(null);
    try {
      // What is on screen now is written first, so the store keeps it as a version before replacing it.
      await ctl.flush();
      await window.cascade.revertMograph(id, meta.id);
      onCompare(null);
    } catch (e) {
      setError(clean(e));
    }
  };

  return (
    <div className="mg-export mg-versions" data-testid="mograph-versions">
      <section>
        <h4>Versions</h4>
        <p className="mg-dim">Each version the assistant writes is kept. Your own edits are saved as a version before the assistant changes them, and before you go back to an older one. The newest 40 versions are kept.</p>
        <div className="mg-panel-head">
          <button className="mg-btn" onClick={() => void save()} disabled={ctl.busy} data-testid="mograph-version-save">
            Save a version now
          </button>
          {compare && (
            <button className="mg-btn" onClick={() => onCompare(null)} data-testid="mograph-compare-close">
              Stop comparing
            </button>
          )}
        </div>
        {error && <p className="mg-error">{error}</p>}
      </section>
      {compare && (
        <section data-testid="mograph-compare-summary">
          <h4>From “{compare.label}” to the current video</h4>
          {changes.length === 0 ? (
            <p className="mg-dim">Nothing differs: this version is the current video.</p>
          ) : (
            <ul className="mg-changes">
              {changes.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section>
        {newestFirst.length === 0 && <p className="mg-dim">No versions yet. Ask the assistant for a video, or save one yourself.</p>}
        <ul className="mg-version-list">
          {newestFirst.map((v) => (
            <li key={v.id} className={compare?.id === v.id ? "active" : ""} data-source={v.source}>
              <span className="mg-version-label" title={v.label}>
                {v.label}
              </span>
              <span className="mg-dim">
                by {BY[v.source]} · {when(v.at)}
              </span>
              <span className="mg-version-actions">
                <button className="mg-btn" onClick={() => void show(v)} aria-pressed={compare?.id === v.id} title="Show this version beside the current video">
                  {compare?.id === v.id ? "Comparing" : "Compare"}
                </button>
                <button className="mg-btn" onClick={() => void goBack(v)} disabled={ctl.busy} title="Make this version the current video. The current one is kept as a version.">
                  Go back to this
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
