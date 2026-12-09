import { useEffect, useState } from "react";
import type { TeamView } from "../../../shared/team-settings.js";

const NO_TEAM: TeamView = { published: null, locked: false, lockedLlm: [], makesHere: false };

type TeamApi = { getTeam?: () => Promise<TeamView>; onTeamChanged?: (cb: () => void) => () => void };
const teamApi = (): TeamApi => (window as { cascade?: TeamApi }).cascade ?? {};

/** What the team has set for everyone, kept live. Null until it has been read;
 *  a preload without the channel (mixed-version bundle, test stub) reads as
 *  "no team settings" at once. */
export function useTeam(): TeamView | null {
  const [team, setTeam] = useState<TeamView | null>(() => (typeof teamApi().getTeam === "function" ? null : NO_TEAM));
  useEffect(() => {
    const api = teamApi();
    if (typeof api.getTeam !== "function") return;
    let live = true;
    const read = () => void api.getTeam!().then((t) => { if (live) setTeam({ ...NO_TEAM, ...t }); }).catch(() => { if (live) setTeam(NO_TEAM); });
    read();
    const off = typeof api.onTeamChanged === "function" ? api.onTeamChanged(read) : undefined;
    return () => { live = false; off?.(); };
  }, []);
  return team;
}
