/**
 * Where the team's settings come from (see shared/team-settings.ts for what
 * they are). The file sits beside Cascade's updates, so this looks in the same
 * place the updater does: at start and every few hours.
 *
 * The last good copy is kept in Cascade's own folder and is what a start
 * without a connection uses. A file that cannot be fetched or read changes
 * nothing, and neither does one older than the copy already here.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseTeamSettings, TEAM_FILE, TEAM_MAKER_FILE, TEAM_MAX_BYTES, type TeamSettings } from "../shared/team-settings.js";
import { LOOK_EVERY_MS } from "./updater.js";

const FETCH_TIMEOUT_MS = 10_000;

export interface TeamStore {
  /** The team's settings in force; null when the team has published none. */
  current(): TeamSettings | null;
  /** This computer makes the team's settings (Publisher marked it), so none of them apply here. */
  makesHere(): boolean;
  /** Look now. Resolves true when something changed (`onChange` has then been called). */
  refresh(): Promise<boolean>;
}

/** Where this build looks for updates, and so for the team's settings: the
 *  address Publisher wrote into `app-update.yml`. Null in a dev run. */
export function teamAddress(resourcesPath: string): string | null {
  try {
    const yml = fs.readFileSync(path.join(resourcesPath, "app-update.yml"), "utf8");
    const url = /^url:\s*['"]?(\S+?)['"]?\s*$/m.exec(yml)?.[1];
    return url && /^https:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** The part of `fetch` this uses (Electron's `net.fetch` in the app). */
type Fetch = (url: string, init: { cache: "no-store"; headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** The text at `url`, or null when it is not there or is too large to be a team file. */
export async function fetchTeamText(url: string, fetcher: Fetch): Promise<string | null> {
  const res = await fetcher(url, { cache: "no-store", headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok || Number(res.headers.get("content-length") ?? 0) > TEAM_MAX_BYTES) return null;
  const text = await res.text();
  return text.length > TEAM_MAX_BYTES ? null : text;
}

function readCopy(file: string): TeamSettings | null {
  try {
    return parseTeamSettings(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Written beside and then renamed, so a crash never leaves half a file. */
function writeCopy(file: string, team: TeamSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(team), "utf8");
  fs.renameSync(`${file}.new`, file);
}

export function startTeamSettings(deps: {
  /** Cascade's own folder (userData). */
  dir: string;
  /** Where the team's file is published; null = nowhere to look. */
  address: string | null;
  fetchText: (url: string) => Promise<string | null>;
  onChange: (team: TeamSettings | null, makesHere: boolean) => void;
}): TeamStore {
  const copy = path.join(deps.dir, TEAM_FILE);
  const maker = path.join(deps.dir, TEAM_MAKER_FILE);
  let team = readCopy(copy);
  let here = fs.existsSync(maker);
  let looking: Promise<boolean> | null = null;

  async function look(): Promise<boolean> {
    let next = team;
    if (deps.address) {
      // Being offline is ordinary: the copy here stays in force.
      const text = await deps.fetchText(`${deps.address.replace(/\/+$/, "")}/${TEAM_FILE}`).catch(() => null);
      const found = text === null ? null : parseTeamSettings(text);
      if (found && (!team || Date.parse(found.published) >= Date.parse(team.published))) next = found;
    }
    const nowHere = fs.existsSync(maker);
    if (nowHere === here && JSON.stringify(next) === JSON.stringify(team)) return false;
    if (next && next !== team) {
      try {
        writeCopy(copy, next);
      } catch {
        // In force for this run all the same; the next start fetches it again.
      }
    }
    team = next;
    here = nowHere;
    deps.onChange(team, here);
    return true;
  }

  const refresh = () => (looking ??= look().finally(() => (looking = null)));
  setInterval(() => void refresh().catch(() => {}), LOOK_EVERY_MS).unref?.();
  return { current: () => team, makesHere: () => here, refresh };
}
