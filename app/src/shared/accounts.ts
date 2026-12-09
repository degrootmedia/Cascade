/**
 * Accounts (Settings → Models & Providers → Accounts): every outside account the app signs in to for generation, and
 * how. One vendor can have several sign-ins, each stored apart (so each can be on a different account): Higgsfield's
 * CLI, OpenArt's MCP server and its CLI, Tripo's own connection for 3D Suite.
 *
 * Only sign-ins Cascade itself generates through are here. Higgsfield's hosted MCP server is not one of them (its
 * media transport was removed; Chat makes its pictures through the selected provider, `main/chat-images.ts`): a person
 * who wants its raw tools in Chat adds it under MCP Servers like any other server, and signs in there.
 *
 * A vendor is added here. A sign-in is one of three kinds, and each kind has one adapter in `main/accounts.ts`:
 *   - `cli`: a local binary that signs in through the browser (`<bin> <login…>`) and out (`<bin> <logout…>`);
 *   - `mcp`: a URL server of the MCP list, signed in by OAuth (found by its host, whatever the user named it);
 *   - `app`: a connection the app owns itself (Tripo, for 3D Suite).
 * A new `mcp` sign-in is one entry below and nothing else. A new `cli` sign-in is one entry below plus how main finds
 * its binary and reads its account (`cliAccounts` in main/index.ts, keyed by the entry's id).
 */
import type { MediaProviderId } from "./ipc/media.js";

export type AccountKind = "cli" | "mcp" | "app";

export interface AccountSignInSpec {
  /** Stable id, also the IPC argument: `<vendor>-<kind>`. */
  id: string;
  kind: AccountKind;
  /** What the sign-in is for, as its line reads: "Media generation", "Media generation and Chat", "3D Suite". */
  purpose: string;
  /** How it connects, after the purpose: "CLI", "MCP". */
  via: string;
  /** The media vendor id this sign-in generates through, when it does (its jobs and credits). */
  mediaProvider?: MediaProviderId;
  /** `cli`: the arguments that sign in (waits for the browser) and out. */
  cli?: { name: string; login: string[]; logout: string[]; install: string };
  /** `mcp`: the server's URL (its host finds the entry), the name it gets when added, and a read-only tool that
   *  names the signed-in account, when the server has one. */
  mcp?: { url: string; name: string; accountTool?: string };
  /**
   * Whether "Switch account" asks the vendor's sign-in page to ask who you are (`prompt=login`) even when the browser
   * is still signed in to the vendor's website. Only for sign-ins whose authorization page the app opens itself (MCP,
   * app); a CLI opens its own.
   */
  promptLogin?: boolean;
}

export interface AccountVendor {
  id: string;
  label: string;
  /** The vendor's website: where to sign out of the browser's session before switching accounts. */
  website: string;
  signIns: AccountSignInSpec[];
}

export const ACCOUNT_VENDORS: readonly AccountVendor[] = [
  {
    id: "higgsfield",
    label: "Higgsfield",
    website: "https://higgsfield.ai",
    signIns: [
      {
        id: "higgsfield-cli",
        kind: "cli",
        purpose: "Media generation",
        via: "CLI",
        mediaProvider: "higgsfield-cli",
        cli: { name: "higgsfield", login: ["auth", "login"], logout: ["auth", "logout"], install: "npm i -g @higgsfield/cli" },
      },
    ],
  },
  {
    id: "openart",
    label: "OpenArt",
    website: "https://openart.ai",
    signIns: [
      {
        id: "openart-mcp",
        kind: "mcp",
        purpose: "Media generation and Chat",
        via: "MCP",
        mediaProvider: "openart",
        // The OpenArt provider calls its server by this name (`providers/openart.ts`, SERVER).
        mcp: { url: "https://mcp.openart.ai/mcp", name: "openart", accountTool: "openart_account_get" },
        promptLogin: true,
      },
      {
        id: "openart-cli",
        kind: "cli",
        purpose: "Media generation",
        via: "CLI",
        mediaProvider: "openart-cli",
        cli: { name: "openart", login: ["login"], logout: ["logout"], install: "https://github.com/OpenArt-AI/cli" },
      },
    ],
  },
  {
    id: "tripo",
    label: "Tripo",
    website: "https://studio.tripo3d.ai",
    signIns: [{ id: "tripo-app", kind: "app", purpose: "3D Suite", via: "Tripo Studio", promptLogin: true }],
  },
];

export function accountSignIns(): AccountSignInSpec[] {
  return ACCOUNT_VENDORS.flatMap((v) => v.signIns);
}

export function findAccountSignIn(id: unknown): { vendor: AccountVendor; spec: AccountSignInSpec } | null {
  for (const vendor of ACCOUNT_VENDORS) {
    const spec = vendor.signIns.find((s) => s.id === id);
    if (spec) return { vendor, spec };
  }
  return null;
}

/** A billing workspace the signed-in account can choose (Higgsfield's CLI asks for one on some accounts). */
export interface AccountWorkspace {
  id: string;
  name: string | null;
  plan: string | null;
  credits: number | null;
}

/** Why a sign-in cannot be used yet, and the fix the line offers. */
export type AccountFix = "install-cli" | "add-mcp" | "enable-mcp" | "fix-mcp";

export type AccountState =
  /** Not checked yet (the first read is under way). */
  | { state: "checking" }
  /** Cannot sign in here yet: the CLI is not installed, or the MCP server is not in the list (or is turned off). */
  | { state: "unavailable"; reason: string; fix?: AccountFix; note?: string }
  | { state: "signed-out"; note?: string }
  /** A browser sign-in is under way. `url`: the sign-in page, to open again if the browser did not. */
  | { state: "signing-in"; url?: string; switching?: boolean }
  /**
   * `account`, `plan` and `credits` when the vendor says. `note`: signed in, but something is off (cannot connect).
   * `workspaces`: the account belongs to a workspace and none is chosen, so it cannot generate until one is; these
   * are the ones it can choose (none listed: the CLI command says how).
   */
  | { state: "signed-in"; account?: string; plan?: string; credits?: number; note?: string; workspaces?: AccountWorkspace[] }
  /** The check itself failed (the sign-in may still be there). */
  | { state: "error"; message: string };

export interface AccountRow {
  id: string;
  kind: AccountKind;
  vendorId: string;
  vendorLabel: string;
  website: string;
  purpose: string;
  via: string;
  status: AccountState;
  /** Jobs started on this account that have not finished (running, or interrupted and waiting to be fetched). */
  openJobs: number;
  /** The MCP server's name in the list, when it is there. */
  serverName?: string;
  /** What "Switch account" does about the browser's own session (see `promptLogin`). */
  promptLogin: boolean;
  /** `cli`: how to install the CLI (a command or a link). */
  install?: string;
}

/**
 * Who is signed in, out of a vendor's account reply (`openart_account_get`, `account --json`, `account status --json`):
 * the email (or else a user name), the plan, the credit balance. The vendors nest these under `data`, `account`,
 * `user` or `subscription`; only those are searched. Fields that are not there stay out.
 */
export function accountFromJson(obj: unknown): { account?: string; plan?: string; credits?: number } {
  const out: { account?: string; plan?: string; credits?: number } = {};
  const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);
  const visit = (o: Record<string, unknown>, depth: number): void => {
    out.account ??= str(o.email) ?? str(o.username) ?? str(o.user_name) ?? str(o.name);
    out.plan ??= str(o.subscription_plan_type) ?? str(o.plan_name) ?? str(o.plan) ?? str(o.tier);
    if (out.credits === undefined) {
      for (const key of ["credits", "available_credits", "balance", "remaining_credits"]) {
        const n = o[key];
        if (typeof n === "number" && Number.isFinite(n)) {
          out.credits = n;
          break;
        }
      }
    }
    if (depth >= 2) return;
    for (const key of ["data", "account", "user", "profile", "subscription"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) visit(v as Record<string, unknown>, depth + 1);
    }
  };
  if (obj && typeof obj === "object" && !Array.isArray(obj)) visit(obj as Record<string, unknown>, 0);
  return out;
}

/** The host of a server URL, lowercased, or null when it is not a URL. */
export function urlHost(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The entry of the MCP list that is this vendor's server: the first whose URL has the vendor's host, whatever the
 * user named it. Null when there is none.
 */
export function findMcpEntry(
  servers: Record<string, { url?: string; disabled?: boolean } | undefined>,
  url: string
): { name: string; disabled: boolean } | null {
  const host = urlHost(url);
  for (const [name, s] of Object.entries(servers)) {
    if (s && host && urlHost(s.url) === host) return { name, disabled: !!s.disabled };
  }
  return null;
}

/**
 * The Accounts sign-in this entry of the MCP list belongs to, or null: the server is the user's own, and MCP Servers
 * signs it in itself.
 */
export function accountOfMcpServer(servers: Record<string, { url?: string; disabled?: boolean } | undefined>, name: string): AccountSignInSpec | null {
  return accountSignIns().find((s) => s.mcp && findMcpEntry(servers, s.mcp.url)?.name === name) ?? null;
}

/** The first `http(s)` link in a line a CLI printed (its sign-in page), or null. */
export function linkInText(text: string): string | null {
  const m = /https?:\/\/[^\s"'<>`]+/.exec(text);
  return m ? m[0].replace(/[.,;:)\]]+$/, "") : null;
}
