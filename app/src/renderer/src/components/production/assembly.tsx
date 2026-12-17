import { useEffect, useMemo, useRef, useState } from "react";
import type { Production, ProductionAssembly } from "../../../../shared/ipc.js";
import { PROVEN_FINALIZE_RESOLUTIONS, draftCountdown, draftsInExport, resolutionName, type DraftTakeHit } from "../../../../shared/draft.js";
import { cascadeMedia, formatRuntime, ProdLog, type LogLine } from "./animatic.js";
import { HelpTip } from "../common/HelpTip.js";
import { useDraftUi, useUpgradeAllQuote, type DraftUi } from "./draft-ui.js";
import { formatGenerationCost } from "./generation-cost.js";

const RESOLUTIONS = [
  { label: "1080p", width: 1920, height: 1080 },
  { label: "1440p", width: 2560, height: 1440 },
  { label: "2160p (4K)", width: 3840, height: 2160 },
];

function pickResolution(width?: number, height?: number): number {
  const i = RESOLUTIONS.findIndex((r) => r.width === width && r.height === height);
  return i >= 0 ? i : 0;
}

export function AssemblyPanel({
  prod,
  onApply,
  log,
}: {
  prod: Production;
  onApply: (p: Promise<Production>) => void;
  log: LogLine[];
}) {
  const [fps, setFps] = useState(prod.assembly?.fps ?? 24);
  const [resIndex, setResIndex] = useState(pickResolution(prod.assembly?.width, prod.assembly?.height));
  const [busy, setBusy] = useState<"build" | "render" | null>(null);

  useEffect(() => {
    setFps(prod.assembly?.fps ?? 24);
    setResIndex(pickResolution(prod.assembly?.width, prod.assembly?.height));
  }, [prod.assembly?.fps, prod.assembly?.width, prod.assembly?.height]);

  const cfg = (): Partial<Pick<ProductionAssembly, "fps" | "width" | "height">> => ({
    fps,
    width: RESOLUTIONS[resIndex].width,
    height: RESOLUTIONS[resIndex].height,
  });

  const runBuild = () => {
    setBusy("build");
    onApply(
      window.cascade
        .assemblyBuild(prod.meta.id, cfg())
        .finally(() => setBusy(null))
    );
  };

  const runRender = () => {
    setBusy("render");
    onApply(window.cascade.assemblyRender(prod.meta.id).finally(() => setBusy(null)));
  };

  // Clips in this export that are 480p drafts. An export with any of them
  // asks first: upgrade them, export anyway, or cancel. Nothing is ever
  // drawn into the exported picture.
  const draftUi = useDraftUi();
  const drafts = useMemo(() => (draftUi ? draftsInExport(prod, draftUi.index) : []), [prod, draftUi]);
  const [asking, setAsking] = useState<"build" | "render" | null>(null);
  const upgradingCount = drafts.filter((d) => draftUi?.running.get(d.item.path)?.mode === "finalize").length;
  const go = (what: "build" | "render"): void => {
    if (drafts.length) setAsking(what);
    else if (what === "build") runBuild();
    else runRender();
  };
  const build = () => go("build");
  const render = () => go("render");

  const asm = prod.assembly;
  const renderPath = asm?.renderPath;
  const exportDir = asm?.exportDir ?? `${prod.assets.outDir}/${prod.assets.assemblyDir}`;
  // The player holds the first layout column from the start: before a render
  // exists a blank slate occupies the exact slot/size (stored render dims,
  // else the selected resolution), so the card never shifts when it lands.
  const frameStyle = {
    aspectRatio: `${asm?.width ?? RESOLUTIONS[resIndex].width} / ${asm?.height ?? RESOLUTIONS[resIndex].height}`,
  };

  return (
    <section className="prod-panel prod-assembly">
      <h3>Assembly<HelpTip text="Build the export package — media, CMX3600 EDL, After Effects rebuild script, and manifest — then render the final MP4 from the timed animatic." label="Assembly" /></h3>

      <div className="prod-assembly-layout">
        {renderPath ? (
          <video className="prod-assembly-render" style={frameStyle} src={cascadeMedia(prod.meta.id, renderPath)} controls />
        ) : (
          <div className="prod-assembly-render prod-assembly-placeholder" style={frameStyle} aria-hidden="true" />
        )}

        <section className="prod-assembly-card">
          <div className="prod-assembly-config">
            <div className="prod-assembly-config-fields">
              <label className="prod-openart-label">FPS
                <select className="prod-openart-select" value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                  {[24, 25, 30].map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              </label>
              <label className="prod-openart-label">Resolution
                <select className="prod-openart-select" value={resIndex} onChange={(e) => setResIndex(Number(e.target.value))}>
                  {RESOLUTIONS.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
                </select>
              </label>
            </div>
            <div className="prod-assembly-config-actions">
              <button className="prod-btn primary" onClick={build} disabled={busy !== null}>
                {busy === "build" ? "Building…" : "Build package"}
              </button>
              <button
                className="prod-btn primary"
                onClick={render}
                disabled={busy !== null || !asm?.assembledAt}
                title={asm?.assembledAt ? undefined : "Build the package first"}
              >
                {busy === "render" ? "Rendering…" : "Render MP4"}
              </button>
              <button className="prod-btn" onClick={() => void window.cascade.assemblyOpenFolder(prod.meta.id)}>
                Open export folder
              </button>
            </div>
          </div>

          <div className="prod-assembly-status">
            {drafts.length > 0 && (
              <p className="hint prod-assembly-drafts" data-export-drafts={drafts.length}>
                {upgradingCount > 0
                  ? `Upgrading ${upgradingCount} draft${upgradingCount === 1 ? "" : "s"}… Export again when ${upgradingCount === 1 ? "it is" : "they are"} done.`
                  : `${drafts.length} clip${drafts.length === 1 ? "" : "s"} in this export ${drafts.length === 1 ? "is a 480p draft" : "are 480p drafts"}.`}{" "}
                <button className="prod-btn inline" onClick={() => setAsking("build")}>Review</button>
              </p>
            )}
            {asm?.assembledAt && (
              <p className="hint">
                Package built {new Date(asm.assembledAt).toLocaleString()} · runtime ≈{" "}
                {formatRuntime(asm.totalSec ?? 0)} · {exportDir}
              </p>
            )}
            {asm?.skippedShots && asm.skippedShots.length > 0 && (
              <p className="hint">Blank slot (no frame/clip): {asm.skippedShots.join(", ")}</p>
            )}
            {asm?.renderedAt && (
              <p className="hint">
                Rendered {new Date(asm.renderedAt).toLocaleString()} —{" "}
                <button className="prod-btn inline" onClick={() => void window.cascade.assemblyOpenFolder(prod.meta.id)}>
                  {renderPath ?? "render.mp4"}
                </button>
              </p>
            )}
          </div>
        </section>
      </div>

      {log.length > 0 && <ProdLog lines={log} />}
      {asking && draftUi && drafts.length > 0 && (
        <ExportDraftsDialog
          ui={draftUi}
          drafts={drafts}
          action={asking === "build" ? "Build package" : "Render MP4"}
          onCancel={() => setAsking(null)}
          onExportAnyway={() => {
            const what = asking;
            setAsking(null);
            if (what === "build") runBuild();
            else runRender();
          }}
        />
      )}
    </section>
  );
}

/** The resolution "Upgrade all" finalizes at: the first one a draft has been
 *  proven to finalize at. Each draft's own live quote still decides whether
 *  it is offered. */
const UPGRADE_ALL_RESOLUTION = PROVEN_FINALIZE_RESOLUTIONS[0];

/**
 * Before an export that carries 480p drafts: which they are, which can still
 * be upgraded and which cannot, and three ways on. "Upgrade all" sends one
 * upgrade per draft at the price the provider quotes for each right now; it
 * does not start the export (the finals take the drafts' places as they
 * land, and the export is asked for again).
 */
function ExportDraftsDialog({ ui, drafts, action, onCancel, onExportAnyway }: {
  ui: DraftUi;
  drafts: DraftTakeHit[];
  action: string;
  onCancel: () => void;
  onExportAnyway: () => void;
}) {
  const open = drafts.filter((d) => !draftCountdown(d.draft.expiresAt, ui.now).expired);
  const ended = drafts.filter((d) => draftCountdown(d.draft.expiresAt, ui.now).expired);
  // Not asked again for a draft whose upgrade is already running.
  const idle = open.filter((d) => !ui.running.has(d.item.path));
  const quote = useUpgradeAllQuote(idle.map((d) => d.item.path), UPGRADE_ALL_RESOLUTION);
  const sent = useRef(false);
  const upgradeAll = (): void => {
    if (sent.current || quote.checking || !quote.ready.length) return;
    sent.current = true;
    for (const r of quote.ready) void ui.run({ rel: r.rel, resolution: UPGRADE_ALL_RESOLUTION, mode: "finalize" });
    onCancel();
  };
  const whyNot = new Map(quote.cannot.map((c) => [c.rel, c.why]));
  const name = resolutionName(UPGRADE_ALL_RESOLUTION);
  const running = open.length - idle.length;
  return (
    <div className="prod-edit-overlay" onClick={onCancel}>
      <div className="prod-edit-panel prod-export-drafts" role="dialog" aria-label="This export has 480p drafts" onClick={(e) => e.stopPropagation()}>
        <div className="prod-edit-head">
          <span className="prod-edit-title">This export has 480p drafts</span>
        </div>
        <p className="prod-vision-text">
          {drafts.length} clip{drafts.length === 1 ? "" : "s"} in this export {drafts.length === 1 ? "is a 480p draft" : "are 480p drafts"}. Drafts export at 480p, exactly as they are.
        </p>
        {open.length > 0 && (
          <>
            <div className="draft-panel-section">Can be upgraded ({open.length})</div>
            <ul className="prod-export-drafts-list" data-export-open>
              {open.map((d) => {
                const job = ui.running.get(d.item.path);
                const why = whyNot.get(d.item.path);
                return (
                  <li key={d.item.path}>
                    <span>{d.where}</span>
                    <span className="prod-export-drafts-note">
                      {job ? `Upgrading to ${resolutionName(job.resolution)}…` : why ? why : draftCountdown(d.draft.expiresAt, ui.now).label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {ended.length > 0 && (
          <>
            <div className="draft-panel-section">Upgrade expired ({ended.length})</div>
            <ul className="prod-export-drafts-list" data-export-expired>
              {ended.map((d) => (
                <li key={d.item.path}>
                  <span>{d.where}</span>
                  <span className="prod-export-drafts-note">Only a new take can raise the resolution</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="prod-vision-actions">
          <button className="prod-btn" onClick={onCancel}>Cancel</button>
          <button className="prod-btn" onClick={onExportAnyway}>Export anyway</button>
          <button
            className="prod-btn primary"
            data-upgrade-all
            disabled={quote.checking || quote.ready.length === 0}
            title={quote.ready.length && quote.ready.length < idle.length ? `${idle.length - quote.ready.length} of them cannot be upgraded right now (see the list).` : `After they are upgraded, choose ${action} again.`}
            onClick={upgradeAll}
          >
            {idle.length === 0
              ? running > 0 ? "Upgrades are running…" : "Nothing left to upgrade"
              : quote.checking ? "Checking cost…"
              : quote.ready.length === 0 ? "No upgrade available"
              : `Upgrade ${quote.ready.length === idle.length ? "all" : quote.ready.length} to ${name} · ${formatGenerationCost(quote.total)} credits`}
          </button>
        </div>
      </div>
    </div>
  );
}