/** Cascade's own updates. Fragment of ipcContract. */
export const updateChannels = {
  "update:getReady": { method: "getReadyUpdate", kind: "invoke" },
  "update:restart": { method: "restartToUpdate", kind: "invoke" },
} as const;
