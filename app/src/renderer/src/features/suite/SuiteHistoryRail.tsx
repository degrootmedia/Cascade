/**
 * Suite history rail: the generations and edits, grouped (suite-history.ts): an
 * image made fresh heads a group and the images made from it since sit under it,
 * one level in, newest first; the group with the newest image is on top. A group
 * folds away from its head. Selecting an entry loads it into the canvas + prompt
 * panel for replay; deleting removes it (and its files, main-side). A right-click
 * offers what the canvas toolbar does, for that image (ResultActions).
 *
 * Thumbnails stream over `cascade-media://…?thumb=1` and `loading="lazy"`, so
 * a long history never decodes full-res images into renderer memory.
 */
import { useMemo, useState } from "react";
import type { SuiteEntry } from "./suite-types.js";
import { suiteHistoryGroups } from "./suite-history.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { GenerationMenu, useGenerationMenu } from "../../components/generation-menu.js";
import { resultMenuItems, type ResultActionSpec } from "../../components/production/ResultActions.js";
import { ExampleText, tagOf } from "../../components/production/reference-examples.js";

export function SuiteHistoryRail({
  prodId,
  entries,
  selectedId,
  busy,
  onSelect,
  onDelete,
  actionsFor,
  exampleRef,
}: {
  prodId: string;
  entries: SuiteEntry[];
  selectedId: string | null;
  busy?: boolean;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  /** What can be done with an image, for its right-click. */
  actionsFor?: (entry: SuiteEntry) => ResultActionSpec;
  /** One of the production's references, named in the empty History ("like Logo"). */
  exampleRef?: string;
}) {
  const genMenu = useGenerationMenu();
  const groups = useMemo(() => suiteHistoryGroups(entries), [entries]);
  const menuEntry = genMenu.menu ? entries.find((e) => e.outputPath === genMenu.menu?.rel) : undefined;
  const menuActions = menuEntry && actionsFor ? actionsFor(menuEntry) : null;
  /** Groups folded away (by their head's id). */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (id: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (entry: SuiteEntry, variation: boolean, count = 0) => {
    const selected = entry.id === selectedId;
    const isFolded = folded.has(entry.id);
    return (
      <div key={entry.id} className={"suite-rail-row" + (variation ? " variation" : "") + (selected ? " selected" : "")} data-entry={entry.id}>
        <button
          className="suite-rail-thumb"
          onClick={() => onSelect(entry.id)}
          onContextMenu={(e) => {
            if (!entry.error && entry.outputPath) genMenu.open(e, entry.outputPath, { src: cascadeMedia(prodId, entry.outputPath), media: "image" });
          }}
          title={`${entry.kind === "edit" ? "Edit" : entry.kind === "upscale" ? "Upscale" : "Generate"} · ${entry.model || "auto"} · ${entry.resolution}`}
        >
          {entry.pending ? (
            <span className="suite-spinner" aria-label="Still rendering" />
          ) : entry.error ? (
            <span className="suite-rail-err" aria-hidden="true">!</span>
          ) : (
            <img src={`${cascadeMedia(prodId, entry.outputPath)}?thumb=1`} alt="" loading="lazy" decoding="async" />
          )}
        </button>
        <button className="suite-rail-label" onClick={() => onSelect(entry.id)}>
          <span className="suite-rail-kind">{entry.kind === "edit" ? "Edit" : entry.kind === "upscale" ? "Upscale" : "Generate"}</span>
          <span className="suite-rail-prompt">{entry.prompt || (entry.kind === "upscale" ? "Upscaled image" : "(no prompt)")}</span>
          <span className="suite-rail-meta">{entry.model || "auto"} · {entry.resolution}</span>
        </button>
        <div className="suite-rail-actions">
          {count > 0 && (
            <button
              className="suite-rail-fold"
              aria-expanded={!isFolded}
              title={isFolded ? `Show the ${count} made from this one` : `Fold away the ${count} made from this one`}
              onClick={() => fold(entry.id)}
            >
              {isFolded ? "▸" : "▾"} {count}
            </button>
          )}
          <button className="suite-rail-btn danger" title="Delete this image" aria-label="Delete this image" onClick={() => onDelete(entry.id)}>✕</button>
        </div>
      </div>
    );
  };

  return (
    <aside className="suite-rail" aria-label="Generation history">
      <div className="suite-rail-head">
        <span>History</span>
        <span className="hint">{entries.length}</span>
      </div>
      {busy && (
        <div className="suite-rail-row suite-rail-inflight" aria-live="polite">
          <span className="suite-spinner" aria-hidden="true" /> Generating…
        </div>
      )}
      {entries.length === 0 && !busy && (
        <p className="hint suite-rail-empty">
          No images yet: describe one and press Generate.
          {exampleRef && (
            <>
              {" "}Type @ to use a reference, like <ExampleText text={tagOf(exampleRef)} />.
            </>
          )}
        </p>
      )}
      <div className="suite-rail-list">
        {groups.map((g) => (
          <div key={g.root.id} className="suite-rail-group">
            {row(g.root, false, g.variations.length)}
            {!folded.has(g.root.id) && g.variations.map((v) => row(v, true))}
          </div>
        ))}
      </div>
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        extra={menuActions ? resultMenuItems(menuActions, genMenu.close) : undefined}
        hideFolder={!!menuActions?.folder}
      />
    </aside>
  );
}
