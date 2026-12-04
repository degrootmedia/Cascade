/** Which rows of the timeline are closed, remembered per video on this computer. It is not part of the video. */
import { useEffect, useState } from "react";

const storageKey = (projectId: string): string => `cascade.mograph.closed.${projectId}`;

function read(projectId: string): ReadonlySet<string> {
  try {
    const keys: unknown = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? "[]");
    return new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

export const forgetClosedRows = (projectId: string): void => localStorage.removeItem(storageKey(projectId));

export function useClosedRows(projectId: string): { closed: ReadonlySet<string>; setClosed(keys: string[], closed: boolean): void } {
  const [closed, set] = useState(() => read(projectId));
  useEffect(() => set(read(projectId)), [projectId]);
  return {
    closed,
    setClosed(keys, close) {
      const next = new Set(closed);
      for (const k of keys) if (close) next.add(k); else next.delete(k);
      set(next);
      localStorage.setItem(storageKey(projectId), JSON.stringify([...next]));
    },
  };
}
