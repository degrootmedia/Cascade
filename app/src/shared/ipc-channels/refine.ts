/** Refinement loops (3D Suite's Forma and Blender, Mograph Suite) IPC channels. Fragment of ipcContract. */
export const refineChannels = {
  "refine:list": { method: "listRefineLoops", kind: "invoke" },
  "refine:get": { method: "getRefineLoop", kind: "invoke" },
  /** What a loop would cost at its limits, which judge it gets, before Start. */
  "refine:estimate": { method: "estimateRefineLoop", kind: "invoke" },
  "refine:start": { method: "startRefineLoop", kind: "invoke" },
  "refine:stop": { method: "stopRefineLoop", kind: "invoke" },
  "refine:approvePass": { method: "approveRefinePass", kind: "invoke" },
  "refine:resolveHeld": { method: "resolveRefineHeld", kind: "invoke" },
  "refine:resume": { method: "resumeRefineLoop", kind: "invoke" },
  "refine:restore": { method: "restoreRefineCandidate", kind: "invoke" },
  "refine:accept": { method: "acceptRefineCandidate", kind: "invoke" },
  "refine:continue": { method: "continueRefineLoop", kind: "invoke" },
  "refine:constraints": { method: "listRefineConstraints", kind: "invoke" },
  "refine:saveSuggestion": { method: "saveRefineSuggestion", kind: "invoke" },
  "refine:dismissSuggestion": { method: "dismissRefineSuggestion", kind: "invoke" },
  "refine:updateConstraint": { method: "updateRefineConstraint", kind: "invoke" },
  "refine:deleteConstraint": { method: "deleteRefineConstraint", kind: "invoke" },
  "refine:setConstraintScope": { method: "setRefineConstraintScope", kind: "invoke" },
} as const;
