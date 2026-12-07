/** 3D Suite (beta) IPC channels. Fragment of ipcContract. */
export const model3dChannels = {
  "model3d:open": { method: "openModel3d", kind: "invoke" },
  "model3d:send": { method: "sendModel3d", kind: "invoke" },
  "model3d:stop": { method: "stopModel3d", kind: "send" },
  "model3d:clear": { method: "clearModel3d", kind: "invoke" },
  "model3d:reveal": { method: "revealModel3dFile", kind: "invoke" },
  "model3d:openFolder": { method: "openModel3dFolder", kind: "invoke" },
  "model3d:rename": { method: "renameModel3d", kind: "invoke" },
  "model3d:delete": { method: "deleteModel3d", kind: "invoke" },
  "model3d:saveAsReference": { method: "saveModel3dAsReference", kind: "invoke" },
  /** Forma or Tripo (the toggle in the tab's header). */
  "model3d:setMode": { method: "setModel3dMode", kind: "invoke" },
  /** The "Sign in to Tripo" button: opens the browser on Tripo's sign-in page. */
  "model3d:tripoSignIn": { method: "signInTripo", kind: "invoke" },
  "model3d:tripoCancelSignIn": { method: "cancelTripoSignIn", kind: "send" },
  "model3d:tripoSignOut": { method: "signOutTripo", kind: "invoke" },
  /** Put a model of the gallery into a Mograph video's assets. */
  "model3d:toMograph": { method: "addModel3dToMograph", kind: "invoke" },
} as const;
