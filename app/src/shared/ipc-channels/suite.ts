/** Image Generation & Editing Suite IPC channels. Fragment of ipcContract. */
export const suiteChannels = {
  "suite:loadSession": { method: "loadSuiteSession", kind: "invoke" },
  "suite:saveSession": { method: "saveSuiteSession", kind: "invoke" },
  "suite:deleteEntry": { method: "deleteSuiteEntry", kind: "invoke" },
  "suite:exportEntry": { method: "exportSuiteEntry", kind: "invoke" },
  "suite:useAsFrame": { method: "useSuiteEntryAsFrame", kind: "invoke" },
  "suite:generate": { method: "generateSuiteImage", kind: "invoke" },
  "suite:recheckEntry": { method: "recheckSuiteEntry", kind: "invoke" },
  /** main → renderer: a production's History changed (a job was accepted, landed, failed, or was deleted). */
  "suite:changed": { method: "onSuiteChanged", kind: "send" },
} as const;
