/** Cascade's own version and updates. Fragment of ipcContract. */
export const updateChannels = {
  "app:getVersion": { method: "getAppVersion", kind: "invoke" },
  "update:getReady": { method: "getReadyUpdate", kind: "invoke" },
  "update:restart": { method: "restartToUpdate", kind: "invoke" },
} as const;
