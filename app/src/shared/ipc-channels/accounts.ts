/** Settings → Models & Providers → Accounts IPC channels. Fragment of ipcContract. */
export const accountChannels = {
  /** The sign-in lines as known now; `true` reads every one again (each line arrives by `onAccountsChanged`). */
  "accounts:list": { method: "listAccounts", kind: "invoke" },
  /** Sign in through the browser (or switch account); resolves with the lines once the sign-in ended. */
  "accounts:signIn": { method: "signInAccount", kind: "invoke" },
  "accounts:cancelSignIn": { method: "cancelAccountSignIn", kind: "send" },
  "accounts:signOut": { method: "signOutAccount", kind: "invoke" },
  /** Choose the billing workspace of an account that has to have one (one the line offered). */
  "accounts:setWorkspace": { method: "setAccountWorkspace", kind: "invoke" },
} as const;
