/** The team's settings (shared/team-settings.ts). Fragment of ipcContract. */
export const teamChannels = {
  "team:get": { method: "getTeam", kind: "invoke" },
} as const;
