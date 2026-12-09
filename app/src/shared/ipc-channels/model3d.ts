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
  /** The "Set up Forma" button: Cascade fetches Forma, adds it to the MCP list and ticks it for 3D Suite. */
  "model3d:setupForma": { method: "setupForma", kind: "invoke" },
  /** Forma or Tripo (the toggle in the tab's header). */
  "model3d:setMode": { method: "setModel3dMode", kind: "invoke" },
  /** The "Sign in to Tripo" button: opens the browser on Tripo's sign-in page. */
  "model3d:tripoSignIn": { method: "signInTripo", kind: "invoke" },
  "model3d:tripoCancelSignIn": { method: "cancelTripoSignIn", kind: "send" },
  "model3d:tripoSignOut": { method: "signOutTripo", kind: "invoke" },
  /** Put a model of the gallery into a Mograph video's assets. */
  "model3d:toMograph": { method: "addModel3dToMograph", kind: "invoke" },
  /** A production's gallery as it is on disk now (the window came back: a model may have been exported over from Blender). */
  "model3d:models": { method: "listModel3dModels", kind: "invoke" },
  /** Whether a gallery model can be textured: its UVs, its script, a change made outside Cascade. */
  "model3d:texturing": { method: "model3dTexturing", kind: "invoke" },
  /** The panel's "Add UVs": Forma unwraps a model rebuilt from its script (free, local). */
  "model3d:addUvs": { method: "addModel3dUvs", kind: "invoke" },
  /** A model's picture, drawn again by the page from its model file (it showed the model from before an edit). */
  "model3d:savePreview": { method: "saveModel3dPreview", kind: "invoke" },
  /** What was asked for a gallery model (the chat's messages, their pictures): a refinement loop's brief starts from it. */
  "model3d:asked": { method: "model3dAsked", kind: "invoke" },
} as const;
