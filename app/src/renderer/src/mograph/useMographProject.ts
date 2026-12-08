/**
 * State for the open Mograph video: the spec with its undo history, the
 * transcript, and what main reports (agent progress, render checks, costs,
 * export progress). Edits apply at once and are saved to main shortly after;
 * main refuses an edit made against an older spec and the editor then shows
 * the current one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DisplayItem } from "../../../shared/ipc.js";
import { applyEvent, clearStreaming } from "../../../shared/chat-events.js";
import { cancelEdit as cancelOpenEdit, pushEdit, redo, sealEdit, startHistory, undo, type History } from "../../../shared/mograph/history.js";
import { tryEdit } from "../../../shared/mograph/ops.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import { storyboardChangeRequest, type MographStoryboard } from "../../../shared/mograph/storyboard.js";
import type { GenerationCost, MographAsset, MographExport, MographMeta, MographProjectView, MographVersionMeta } from "../../../shared/mograph/types.js";

export interface CheckState {
  pass: number;
  maxFixPasses: number;
  issues: string[];
}

export interface ExportState {
  phase: "frames" | "encode" | "done" | "error" | "cancelled";
  done?: number;
  total?: number;
  message?: string;
}

const SAVE_DELAY_MS = 350;

/** The video last open in each production. */
const lastVideoKey = (productionId: string): string => `cascade.mograph.project.${productionId}`;

/** The open video of one production's Mograph Suite (the suite mounts again for another production). */
export function useMographProject(productionId: string) {
  const [list, setList] = useState<MographMeta[]>([]);
  const [meta, setMeta] = useState<Pick<MographProjectView, "id" | "title" | "assetBase"> | null>(null);
  const [history, setHistory] = useState<History<MographSpec> | null>(null);
  const [display, setDisplay] = useState<DisplayItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<CheckState | null>(null);
  const [costs, setCosts] = useState<GenerationCost[]>([]);
  const [versions, setVersions] = useState<MographVersionMeta[]>([]);
  const [assets, setAssets] = useState<MographAsset[]>([]);
  /** The video file being converted for this project right now. */
  const [importing, setImporting] = useState<string | null>(null);
  /** What a long tool of the running request is doing ("3D Suite · Tripo: text to model job running"). */
  const [progress, setProgress] = useState<string | null>(null);
  const [exports, setExports] = useState<MographExport[]>([]);
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** The shot list the user approves before the assistant writes the video (null: none yet). */
  const [storyboard, setStoryboard] = useState<MographStoryboard | null>(null);
  /** The assistant may write nothing until a storyboard is approved (a new video). */
  const [storyboardNeeded, setStoryboardNeeded] = useState(false);
  /** "Use production brand" for this video. */
  const [useBrand, setUseBrandState] = useState(true);

  const idRef = useRef<string | null>(null);
  const specRef = useRef<MographSpec | null>(null);
  const revRef = useRef(0);
  const dirtyRef = useRef(false);
  /** The save in flight, if any. */
  const savingRef = useRef<Promise<void> | null>(null);
  const timerRef = useRef<number | null>(null);

  const adopt = useCallback((spec: MographSpec, rev: number) => {
    specRef.current = spec;
    revRef.current = rev;
    dirtyRef.current = false;
    setHistory(startHistory(spec));
  }, []);

  /** Counts the assistant's requests: all it writes for one request (its fix passes too) is one undo step. */
  const requestRef = useRef(0);
  /** Counts the requests that have ended (see approveStoryboard). */
  const endedRef = useRef(0);
  /** The transcript as last drawn. */
  const displayRef = useRef(display);
  displayRef.current = display;
  /** The assistant's spec, as an undo step: Ctrl+Z puts back what was there before its request. */
  const takeAgentSpec = useCallback((spec: MographSpec, rev: number) => {
    specRef.current = spec;
    revRef.current = rev;
    dirtyRef.current = false;
    const key = `agent:${requestRef.current}`;
    setHistory((h) => (h ? pushEdit(h.openKey === key ? h : sealEdit(h), spec, key) : startHistory(spec)));
  }, []);

  const flush = useCallback(async (): Promise<void> => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // A barrier: when this resolves, every edit made before the call is written
    // (or refused). A caller that switches project, sends a message, reverts or
    // exports right after can rely on main having the latest spec.
    for (;;) {
      if (savingRef.current) {
        await savingRef.current;
        continue;
      }
      const id = idRef.current;
      const spec = specRef.current;
      if (!dirtyRef.current || !id || !spec) return;
      dirtyRef.current = false;
      const save = (async (): Promise<void> => {
        try {
          const r = await window.cascade.saveMographSpec(id, revRef.current, spec);
          if (idRef.current !== id) return;
          if (r.ok) revRef.current = r.rev;
          else {
            adopt(r.spec, r.rev);
            setNotice(r.error);
          }
        } catch (e) {
          if (idRef.current === id) setNotice(`Your edit could not be saved: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          savingRef.current = null;
        }
      })();
      savingRef.current = save;
      await save;
    }
  }, [adopt]);

  const applyView = useCallback(
    (p: MographProjectView) => {
      idRef.current = p.id;
      setMeta({ id: p.id, title: p.title, assetBase: p.assetBase });
      adopt(p.spec, p.rev);
      // A project reopened while the assistant is still working on it stays read-only, with Stop showing.
      setBusy(p.busy);
      setDisplay(clearStreaming(p.display));
      setCosts(p.costs);
      setVersions(p.versions);
      setAssets(p.assets);
      setImporting(null);
      setProgress(p.progress ?? null);
      setExports(p.exports);
      setStoryboard(p.storyboard);
      setStoryboardNeeded(p.storyboardNeeded);
      setUseBrandState(p.useBrand);
      setCheck(null);
      setExportState(null);
      setNotice(null);
      try {
        localStorage.setItem(lastVideoKey(productionId), p.id);
      } catch {
        /* storage unavailable */
      }
    },
    [adopt, productionId]
  );

  const open = useCallback(
    async (id: string): Promise<void> => {
      await flush();
      const p = await window.cascade.openMograph(id);
      if (p) applyView(p);
    },
    [applyView, flush]
  );

  /** A new video, named by the person, opened. */
  const create = useCallback(
    async (title: string): Promise<void> => {
      await flush();
      const p = await window.cascade.createMograph(productionId, title);
      applyView(p);
      setList(await window.cascade.listMographs(productionId));
    },
    [applyView, flush, productionId]
  );

  /** Turn "Use production brand" on or off for the open video: the next message tells the assistant. */
  const setUseBrand = useCallback(async (on: boolean): Promise<void> => {
    const id = idRef.current;
    if (!id) return;
    setUseBrandState(on);
    try {
      const now = await window.cascade.setMographUseBrand(id, on);
      if (idRef.current === id) setUseBrandState(now);
    } catch (e) {
      if (idRef.current !== id) return;
      setUseBrandState(!on);
      setNotice(`The brand setting could not be saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  /** No video open (the production's last one was deleted): the suite shows its start card. */
  const close = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    idRef.current = null;
    specRef.current = null;
    dirtyRef.current = false;
    setMeta(null);
    setHistory(null);
    setBusy(false);
    setDisplay([]);
    setCosts([]);
    setVersions([]);
    setAssets([]);
    setImporting(null);
    setProgress(null);
    setExports([]);
    setStoryboard(null);
    setStoryboardNeeded(false);
    setUseBrandState(true);
    setCheck(null);
    setExportState(null);
    setNotice(null);
    try {
      localStorage.removeItem(lastVideoKey(productionId));
    } catch {
      /* storage unavailable */
    }
  }, [productionId]);

  // First load: the last video that was open, or the newest. A production with none opens none: the person names
  // the first one (no "My first video" appears on its own).
  useEffect(() => {
    let alive = true;
    void (async () => {
      const metas = await window.cascade.listMographs(productionId);
      if (!alive) return;
      setList(metas);
      let wanted: string | null = null;
      try {
        wanted = localStorage.getItem(lastVideoKey(productionId));
      } catch {
        wanted = null;
      }
      const pick = metas.find((m) => m.id === wanted) ?? metas[0];
      const p = pick ? await window.cascade.openMograph(pick.id) : null;
      if (!alive) return;
      if (p) applyView(p);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [applyView, productionId]);

  useEffect(() => {
    const off = window.cascade.onMographEvent(({ projectId, event }) => {
      if (projectId !== idRef.current) return;
      switch (event.type) {
        case "agent":
          setDisplay((prev) => applyEvent(prev, event.event));
          break;
        case "busy":
          setBusy(event.busy);
          if (event.busy) {
            requestRef.current++;
            setCheck(null);
          } else {
            endedRef.current++;
            setProgress(null);
            setHistory((h) => (h ? sealEdit(h) : h));
            void window.cascade.listMographs(productionId).then(setList);
          }
          break;
        case "storyboard":
          setStoryboard(event.storyboard);
          setStoryboardNeeded(event.storyboardNeeded);
          break;
        case "spec":
          // What the assistant wrote can be undone; a version gone back to, a rename or a voiceover starts a new history.
          if (event.source === "agent") takeAgentSpec(event.spec, event.rev);
          else adopt(event.spec, event.rev);
          setVersions(event.versions);
          if (event.spec.meta.title) setMeta((m) => (m ? { ...m, title: event.spec.meta.title } : m));
          break;
        case "check":
          setCheck({ pass: event.pass, maxFixPasses: event.maxFixPasses, issues: event.issues });
          break;
        case "cost":
          setCosts((prev) => [...prev, event.cost]);
          setDisplay((prev) => clearStreaming(prev));
          void window.cascade.openMograph(projectId).then((p) => {
            if (p && idRef.current === projectId) setDisplay(clearStreaming(p.display));
          });
          break;
        case "assets":
          setAssets(event.assets);
          break;
        case "importing":
          setImporting(event.name);
          break;
        case "progress":
          setProgress(event.text);
          break;
        case "export":
          setExportState({ phase: event.phase, done: event.done, total: event.total, message: event.message });
          if (event.phase === "done" && event.export) setExports((prev) => [...prev, event.export!]);
          break;
      }
    });
    return off;
  }, [adopt, takeAgentSpec, productionId]);

  // Leaving the page, or the suite going away (popped out into a window of its own, put back, another production),
  // with an edit not yet written: write it.
  useEffect(() => {
    const onHide = (): void => void flush();
    window.addEventListener("beforeunload", onHide);
    return () => {
      window.removeEventListener("beforeunload", onHide);
      void flush();
    };
  }, [flush]);

  const commit = useCallback(
    (next: History<MographSpec>) => {
      if (next.present !== specRef.current) {
        specRef.current = next.present;
        dirtyRef.current = true;
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
      }
      return next;
    },
    [flush]
  );

  /** Apply an edit. Edits sharing a `key` (one drag) undo as one step. */
  const edit = useCallback(
    (fn: (spec: MographSpec) => MographSpec, key: string | null = null) => {
      setNotice(null);
      setHistory((h) => {
        if (!h) return h;
        // An edit that would make the video invalid is not applied. (The store
        // would refuse it too, and a refused save resets the editor and its undo history.)
        const r = tryEdit(h.present, fn);
        if (r.error) {
          const reason = r.error;
          queueMicrotask(() => setNotice(`That change was not applied: ${reason}`));
          return h;
        }
        return commit(pushEdit(h, r.spec, key));
      });
    },
    [commit]
  );
  const seal = useCallback(() => {
    setHistory((h) => (h ? sealEdit(h) : h));
    void flush();
  }, [flush]);
  /**
   * Take back the edit still open under `key` (typing cancelled with Escape), leaving no undo step. If what `restore`
   * puts back is still not there (the spec was replaced while typing), it goes back as a step of its own. Saved like any edit.
   */
  const cancelEdit = useCallback(
    (key: string, restore: (spec: MographSpec) => MographSpec) => {
      // (Words the video cannot take are never put back: the spec stays as it is.)
      setHistory((h) => (h ? commit(cancelOpenEdit(h, key, (spec) => tryEdit(spec, restore).spec)) : h));
      void flush();
    },
    [commit, flush]
  );
  // Like any edit, they clear the notice: it told of the edit just taken back (or of the state before it).
  const doUndo = useCallback(() => {
    setNotice(null);
    setHistory((h) => (h ? commit(undo(h)) : h));
  }, [commit]);
  const doRedo = useCallback(() => {
    setNotice(null);
    setHistory((h) => (h ? commit(redo(h)) : h));
  }, [commit]);

  const send = useCallback(
    async (text: string): Promise<void> => {
      const id = idRef.current;
      if (!id) return;
      await flush();
      setDisplay((prev) => [...clearStreaming(prev), { kind: "user", text }]);
      setBusy(true);
      try {
        await window.cascade.sendMograph(id, text);
      } catch (e) {
        setBusy(false);
        setDisplay((prev) => [...prev, { kind: "notice", text: e instanceof Error ? e.message : String(e) }]);
      }
    },
    [flush]
  );

  /**
   * Approve revision `rev` of the storyboard. Main starts the build with a message of its own, shown here as the
   * user's. A hand edit made just before is saved first, so the assistant builds on it. A refusal is thrown.
   */
  const approveStoryboard = useCallback(
    async (rev: number): Promise<void> => {
      const id = idRef.current;
      if (!id) return;
      await flush();
      // What the assistant says before the answer arrives goes after the message.
      const at = displayRef.current.length;
      const ended = endedRef.current;
      const r = await window.cascade.approveMographStoryboard(id, rev);
      if (idRef.current !== id) return;
      setStoryboard(r.storyboard);
      setStoryboardNeeded(false);
      // A request already over (one that called no model sends no cost, which would reload it): the transcript main
      // saved has the message in it, and how the request ended.
      if (endedRef.current !== ended) {
        const p = await window.cascade.openMograph(id);
        if (p && idRef.current === id) setDisplay(clearStreaming(p.display));
        return;
      }
      setDisplay((prev) => {
        const i = Math.min(at, prev.length);
        return [...prev.slice(0, i), { kind: "user", text: r.sent }, ...prev.slice(i)];
      });
      setBusy(true);
    },
    [flush]
  );
  /** Save revision `rev`'s shots in a new order (every shot once): one new revision. A refusal is thrown. */
  const reorderStoryboard = useCallback(async (rev: number, order: string[]): Promise<void> => {
    const id = idRef.current;
    if (!id) return;
    const b = await window.cascade.reorderMographStoryboard(id, rev, order);
    if (idRef.current === id) setStoryboard(b);
  }, []);
  /** Drop the change waiting for approval: the approved storyboard is the current one again. A refusal is thrown. */
  const discardStoryboardChange = useCallback(async (): Promise<void> => {
    const id = idRef.current;
    if (!id) return;
    const b = await window.cascade.discardMographStoryboardChange(id);
    if (idRef.current === id) setStoryboard(b);
  }, []);
  /** Ask the assistant for a new revision, in the user's words (sent like a chat message). */
  const requestStoryboardChanges = useCallback((text: string): Promise<void> => send(storyboardChangeRequest(text)), [send]);

  return {
    loading,
    list,
    setList,
    meta,
    setMeta,
    spec: history?.present ?? null,
    canUndo: !!history && history.past.length > 0,
    canRedo: !!history && history.future.length > 0,
    display,
    busy,
    check,
    costs,
    versions,
    setVersions,
    assets,
    setAssets,
    importing,
    progress,
    exports,
    setExports,
    exportState,
    setExportState,
    notice,
    setNotice,
    storyboard,
    storyboardNeeded,
    approveStoryboard,
    reorderStoryboard,
    discardStoryboardChange,
    requestStoryboardChanges,
    open,
    create,
    close,
    useBrand,
    setUseBrand,
    edit,
    seal,
    cancelEdit,
    undo: doUndo,
    redo: doRedo,
    send,
    flush,
    applyView,
    stop: () => {
      if (idRef.current) window.cascade.stopMograph(idRef.current);
    },
  };
}

export type MographController = ReturnType<typeof useMographProject>;
