/**
 * State for the open Mograph project: the spec with its undo history, the
 * transcript, and what main reports (agent progress, render checks, costs,
 * export progress). Edits apply at once and are saved to main shortly after;
 * main refuses an edit made against an older spec and the editor then shows
 * the current one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DisplayItem } from "../../../shared/ipc.js";
import { applyEvent, clearStreaming } from "../../../shared/chat-events.js";
import { pushEdit, redo, sealEdit, startHistory, undo, type History } from "../../../shared/mograph/history.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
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

export function useMographProject() {
  const [list, setList] = useState<MographMeta[]>([]);
  const [meta, setMeta] = useState<Pick<MographProjectView, "id" | "title" | "assetBase"> | null>(null);
  const [history, setHistory] = useState<History<MographSpec> | null>(null);
  const [display, setDisplay] = useState<DisplayItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<CheckState | null>(null);
  const [costs, setCosts] = useState<GenerationCost[]>([]);
  const [versions, setVersions] = useState<MographVersionMeta[]>([]);
  const [assets, setAssets] = useState<MographAsset[]>([]);
  const [exports, setExports] = useState<MographExport[]>([]);
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const idRef = useRef<string | null>(null);
  const specRef = useRef<MographSpec | null>(null);
  const revRef = useRef(0);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const adopt = useCallback((spec: MographSpec, rev: number) => {
    specRef.current = spec;
    revRef.current = rev;
    dirtyRef.current = false;
    setHistory(startHistory(spec));
  }, []);

  const flush = useCallback(async (): Promise<void> => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (savingRef.current || !dirtyRef.current) return;
    const id = idRef.current;
    const spec = specRef.current;
    if (!id || !spec) return;
    savingRef.current = true;
    dirtyRef.current = false;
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
      savingRef.current = false;
      if (dirtyRef.current && idRef.current === id) void flush();
    }
  }, [adopt]);

  const applyView = useCallback(
    (p: MographProjectView) => {
      idRef.current = p.id;
      setMeta({ id: p.id, title: p.title, assetBase: p.assetBase });
      adopt(p.spec, p.rev);
      setDisplay(clearStreaming(p.display));
      setCosts(p.costs);
      setVersions(p.versions);
      setAssets(p.assets);
      setExports(p.exports);
      setCheck(null);
      setExportState(null);
      setNotice(null);
      try {
        localStorage.setItem("cascade.mograph.project", p.id);
      } catch {
        /* storage unavailable */
      }
    },
    [adopt]
  );

  const open = useCallback(
    async (id: string): Promise<void> => {
      await flush();
      const p = await window.cascade.openMograph(id);
      if (p) {
        setBusy(false);
        applyView(p);
      }
    },
    [applyView, flush]
  );

  const create = useCallback(
    async (title?: string): Promise<void> => {
      await flush();
      const p = await window.cascade.createMograph(title);
      setBusy(false);
      applyView(p);
      setList(await window.cascade.listMographs());
    },
    [applyView, flush]
  );

  // First load: the last project that was open, or the newest, or a fresh one.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const metas = await window.cascade.listMographs();
      if (!alive) return;
      setList(metas);
      let wanted: string | null = null;
      try {
        wanted = localStorage.getItem("cascade.mograph.project");
      } catch {
        wanted = null;
      }
      const pick = metas.find((m) => m.id === wanted) ?? metas[0];
      const p = pick ? await window.cascade.openMograph(pick.id) : await window.cascade.createMograph("My first video");
      if (!alive) return;
      if (p) applyView(p);
      if (!pick) setList(await window.cascade.listMographs());
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [applyView]);

  useEffect(() => {
    const off = window.cascade.onMographEvent(({ projectId, event }) => {
      if (projectId !== idRef.current) return;
      switch (event.type) {
        case "agent":
          setDisplay((prev) => applyEvent(prev, event.event));
          break;
        case "busy":
          setBusy(event.busy);
          if (event.busy) setCheck(null);
          else void window.cascade.listMographs().then(setList);
          break;
        case "spec":
          adopt(event.spec, event.rev);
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
        case "export":
          setExportState({ phase: event.phase, done: event.done, total: event.total, message: event.message });
          if (event.phase === "done" && event.export) setExports((prev) => [...prev, event.export!]);
          break;
      }
    });
    return off;
  }, [adopt]);

  // Leaving the page with an edit not yet written: write it.
  useEffect(() => {
    const onHide = (): void => void flush();
    window.addEventListener("beforeunload", onHide);
    return () => window.removeEventListener("beforeunload", onHide);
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
      setHistory((h) => (h ? commit(pushEdit(h, fn(h.present), key)) : h));
      setNotice(null);
    },
    [commit]
  );
  const seal = useCallback(() => {
    setHistory((h) => (h ? sealEdit(h) : h));
    void flush();
  }, [flush]);
  const doUndo = useCallback(() => setHistory((h) => (h ? commit(undo(h)) : h)), [commit]);
  const doRedo = useCallback(() => setHistory((h) => (h ? commit(redo(h)) : h)), [commit]);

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
    exports,
    exportState,
    setExportState,
    notice,
    setNotice,
    open,
    create,
    edit,
    seal,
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
