/** 3D Assistant (beta) IPC channels. Fragment of ipcContract. */
export const model3dChannels = {
  "model3d:open": { method: "openModel3d", kind: "invoke" },
  "model3d:send": { method: "sendModel3d", kind: "invoke" },
  "model3d:stop": { method: "stopModel3d", kind: "send" },
  "model3d:clear": { method: "clearModel3d", kind: "invoke" },
  "model3d:reveal": { method: "revealModel3dFile", kind: "invoke" },
  "model3d:openFolder": { method: "openModel3dFolder", kind: "invoke" },
} as const;
