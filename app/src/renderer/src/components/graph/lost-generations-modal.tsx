/**
 * Find lost generations: the provider's own recent jobs that this project has
 * no take of, to add to a node of the open shot. The way back to a job lost
 * before Cascade kept a generation log, a job whose send got no answer, and a
 * job made on the provider's website.
 *
 * Nothing is generated here. Main reads the list (`production:lostGenerations`)
 * and, for a picked job, tracks it and lands its result on the chosen node as
 * any late result lands (`production:addLostGeneration`), recording its cost
 * in Expenses once, since it was never counted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  LostGeneration,
  LostGenerationsProvider,
  LostGenerationsResult,
  PendingImageTarget,
  PendingVideoTarget,
} from "../../../../shared/ipc.js";
import { generationTimeLabel, rowActionReason } from "../production/generation-rows.js";

/** A node of the open shot a found job can be added to. */
export interface LostTarget {
  /** Unique among the shot's targets. */
  key: string;
  /** The node's title on the canvas ("Image generation", "Video generation #2"). */
  label: string;
  media: "image" | "video";
  target: PendingImageTarget | PendingVideoTarget;
}

/** The nodes of a shot's canvas that take a found picture or clip: the image
 *  node and each edit node; each video node (the first one when the shot has
 *  none yet: adding a clip puts it there). */
export function lostTargetsFor(nodes: {
  editNodeIds: readonly string[];
  videoNodeIds: readonly string[];
  editLabel: (nodeId: string) => string;
  videoLabel: (nodeId: string) => string;
}): LostTarget[] {
  const videoIds = nodes.videoNodeIds.length ? nodes.videoNodeIds : ["vid0"];
  return [
    { key: "imagegen", label: "Image generation", media: "image", target: { kind: "imagegen" } },
    ...nodes.editNodeIds.map((id): LostTarget => ({
      key: `editgen:${id}`, label: `Edit image ${nodes.editLabel(id)}`.trim(), media: "image", target: { kind: "editgen", nodeId: id },
    })),
    ...videoIds.map((id): LostTarget => ({
      key: `video:${id}`, label: `Video generation${nodes.videoLabel(id)}`, media: "video", target: { kind: "videoNode", nodeId: id },
    })),
  ];
}

/** The small print under a job: its model, its settings, when it was made. */
export function lostJobMeta(job: LostGeneration, now: number = Date.now()): string {
  return [
    job.modelName ?? job.model.replace(/^[a-z-]+:/, ""),
    job.resolution,
    job.media === "video" && job.durationSec ? `${job.durationSec} s` : undefined,
    generationTimeLabel(job.createdAt, now),
  ].filter(Boolean).join(" · ");
}

/** A job's preview, fetched through main once the tile is on screen. */
function LostThumb({ prodId, job }: { prodId: string; job: LostGeneration }) {
  const [src, setSrc] = useState<string | null>(null);
  const hasThumb = !!job.thumbUrl;
  useEffect(() => {
    if (!hasThumb || typeof window.cascade.lostGenerationThumb !== "function") return;
    let live = true;
    void window.cascade.lostGenerationThumb(prodId, job.jobId)
      .then((got) => { if (live) setSrc(got); })
      .catch(() => {});
    return () => { live = false; };
  }, [prodId, job.jobId, hasThumb]);
  return src
    ? <img src={src} alt="" draggable={false} />
    : <span className="prod-lost-thumb-none">{job.status === "rendering" ? "Still rendering" : job.media === "image" ? "Picture" : "Video"}</span>;
}

export function LostGenerationsModal({ prodId, shotLabel, targets, onAdd, onClose }: {
  prodId: string;
  /** "Shot 0100": where a picked job goes. */
  shotLabel: string;
  targets: readonly LostTarget[];
  /** Add `job` to `target`. Resolves once main has tracked it (and landed it
   *  when it was finished); rejects with the reason. */
  onAdd: (job: LostGeneration, target: LostTarget) => Promise<void>;
  onClose: () => void;
}) {
  const [result, setResult] = useState<LostGenerationsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [targetKey, setTargetKey] = useState<string>("");
  const [adding, setAdding] = useState(false);
  /** Jobs added in this visit (left out of the list), and what was said of the last. */
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const lookup = useRef(0);

  const look = useCallback(() => {
    const mine = ++lookup.current;
    setLoading(true);
    setProblem(null);
    void window.cascade.lostGenerations(prodId)
      .then((r) => { if (lookup.current === mine) setResult(r); })
      .catch((e) => { if (lookup.current === mine) setProblem(rowActionReason(e)); })
      .finally(() => { if (lookup.current === mine) setLoading(false); });
  }, [prodId]);
  useEffect(() => { look(); return () => { lookup.current++; }; }, [look]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const providers = useMemo((): LostGenerationsProvider[] => (result?.providers ?? []).map((p) => ({
    ...p,
    jobs: p.jobs.filter((j) => !added.has(j.jobId)),
    rendering: p.rendering.filter((j) => !added.has(j.jobId)),
  })), [result, added]);
  const picked = useMemo(
    () => providers.flatMap((p) => [...p.jobs, ...p.rendering]).find((j) => j.jobId === pickedId) ?? null,
    [providers, pickedId],
  );
  const fitting = useMemo(() => targets.filter((t) => t.media === picked?.media), [targets, picked?.media]);
  const target = fitting.find((t) => t.key === targetKey) ?? fitting[0] ?? null;

  const add = async (): Promise<void> => {
    if (!picked || !target || adding) return;
    setAdding(true);
    setProblem(null);
    setNotice(null);
    try {
      await onAdd(picked, target);
      setAdded((prev) => new Set(prev).add(picked.jobId));
      setPickedId(null);
      setNotice(picked.status === "rendering"
        ? `It is still rendering. Cascade tracks it now and brings it into ${target.label} when it is done.`
        : `Added to ${target.label} of ${shotLabel}.`);
    } catch (e) {
      setProblem(rowActionReason(e));
    } finally {
      setAdding(false);
    }
  };

  const tile = (job: LostGeneration) => (
    <button
      key={job.jobId}
      className={"prod-lost-tile" + (job.jobId === pickedId ? " sel" : "")}
      data-job-id={job.jobId}
      aria-pressed={job.jobId === pickedId}
      title={job.prompt || (job.media === "image" ? "A picture with no prompt" : "A video with no prompt")}
      onClick={() => { setPickedId(job.jobId); setNotice(null); setProblem(null); }}
    >
      <span className="prod-lost-thumb"><LostThumb prodId={prodId} job={job} /></span>
      <span className="prod-lost-kind">{job.media === "image" ? "Picture" : "Video"}</span>
      <span className="prod-lost-prompt">{job.prompt.replace(/\s+/g, " ").trim() || "No prompt"}</span>
      <span className="prod-lost-meta">{lostJobMeta(job)}</span>
      {job.row && (
        <span className="prod-lost-meta">
          {job.row.state === "stopped" ? "You stopped tracking this one earlier." : "An earlier check ended this one as failed."}
        </span>
      )}
    </button>
  );

  const count = providers.reduce((n, p) => n + p.jobs.length + p.rendering.length, 0);
  return createPortal(
    <div className="prod-graph-history-overlay" onMouseDown={onClose}>
      <div className="prod-graph-history prod-lost" role="dialog" aria-label="Find lost generations" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <div className="prod-graph-history-head">
          <span className="prod-graph-history-title">Find lost generations</span>
          <span className="prod-graph-history-count">{loading ? "Asking the providers…" : `${count} not in this project`}</span>
          <button className="prod-btn" disabled={loading} onClick={look} title="Read the providers' lists again">Look again</button>
          <button className="prod-graph-history-close" title="Close" onClick={onClose}>×</button>
        </div>
        <div className="prod-lost-about">
          Recent generations at your providers that this project has no take of. Pick one and add it to a node of {shotLabel}.
          Nothing is generated. Adding one records its cost in Expenses, because it was never counted.
        </div>
        <div className="prod-lost-body">
          {!loading && providers.length === 0 && !problem && (
            <div className="prod-graph-history-empty">No provider is connected.</div>
          )}
          {providers.map((p) => (
            <section key={p.provider} className="prod-lost-provider" data-provider={p.provider}>
              <h4>{p.name}</h4>
              {p.unavailable && <div className="prod-lost-unavailable">{p.unavailable}</div>}
              {!p.unavailable && p.jobs.length === 0 && p.rendering.length === 0 && (
                <div className="prod-lost-none">Every recent generation at {p.name} is in this project already.</div>
              )}
              {p.jobs.length > 0 && <div className="prod-lost-grid">{p.jobs.map(tile)}</div>}
              {p.rendering.length > 0 && (
                <>
                  <div className="prod-lost-sub">Still rendering at {p.name}, not tracked by this project</div>
                  <div className="prod-lost-grid">{p.rendering.map(tile)}</div>
                </>
              )}
            </section>
          ))}
        </div>
        {problem && <div className="prod-lost-problem" role="alert">{problem}</div>}
        {notice && <div className="prod-lost-notice" role="status">{notice}</div>}
        <div className="prod-graph-history-foot prod-lost-foot">
          {picked ? (
            <>
              <label className="prod-lost-target">
                Add to
                <select value={target?.key ?? ""} disabled={adding || fitting.length < 2} onChange={(e) => setTargetKey(e.target.value)}>
                  {fitting.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
              </label>
              <button
                className="prod-btn prod-lost-add"
                disabled={adding || !target}
                onClick={() => { void add(); }}
                title={picked.status === "rendering"
                  ? "Track this generation. It lands on the node when the provider has finished it."
                  : "Download the result and add it to the node's takes. It is selected only when the node has nothing newer."}
              >
                {adding ? "Adding…" : picked.status === "rendering" ? "Track it" : "Add to node"}
              </button>
            </>
          ) : (
            <span className="prod-lost-hint">{count > 0 ? "Pick a generation to add it." : ""}</span>
          )}
          <button className="prod-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
