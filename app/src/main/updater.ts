/**
 * Cascade updates itself. It looks for a newer version at start and every few
 * hours, downloads it in the background, and installs it when the user clicks
 * "Restart to update" - or by itself the next time Cascade is closed.
 *
 * Where to look is written into the app when a release is built
 * (`resources/app-update.yml`); without that file - a dev run, or a build made
 * by hand - there is nothing to look for and no button.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** How often Cascade looks for a newer version, and for the team's settings beside it. */
export const LOOK_EVERY_MS = 4 * 60 * 60 * 1000;

/** The part of electron-updater's `autoUpdater` this uses. */
export interface UpdateFeed {
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  /** The download starts by itself when there is something newer. */
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface Updater {
  /** The version that is downloaded and waiting for a restart, if any. */
  ready(): string | null;
  /** Restart into the new version. `false`, and nothing happens, while there is work a restart would kill. */
  restart(): boolean;
}

/** Whether this build was released with a place to look for updates. */
export function canUpdate(packaged: boolean, resourcesPath: string): boolean {
  return packaged && fs.existsSync(path.join(resourcesPath, "app-update.yml"));
}

/** Requests that are neither a chat nor a job on the ledger, but that a restart
 *  would lose all the same. Most of them are paid. */
export const LOST_BY_RESTART: ReadonlySet<string> = new Set([
  "production:ingest",
  "production:refineStyle",
  "production:refineCharacterDescription",
  "production:generateStyles",
  "production:styleFromImage",
  "production:generateMagicBible",
  "production:describeReference",
  "mograph:export",
  "mograph:voiceover",
]);

/** Keeps track of which of those are under way. */
export function trackRequests() {
  let underway = 0;
  return {
    any: () => underway > 0,
    async run<T>(channel: string, work: () => Promise<T>): Promise<T> {
      if (!LOST_BY_RESTART.has(channel)) return work();
      underway++;
      try {
        return await work();
      } finally {
        underway--;
      }
    },
  };
}

export function startUpdater(
  feed: UpdateFeed | null,
  deps: { isBusy: () => boolean; onReady: (version: string) => void },
): Updater {
  let ready: string | null = null;
  if (feed) {
    feed.on("update-downloaded", ({ version }) => {
      ready = version;
      deps.onReady(version);
    });
    // Being offline is ordinary: electron-updater logs it, and it looks again later.
    const look = () => void feed.checkForUpdates().then((found) => found?.downloadPromise).catch(() => {});
    look();
    setInterval(look, LOOK_EVERY_MS).unref?.();
  }
  return {
    ready: () => ready,
    restart() {
      if (!feed || !ready || deps.isBusy()) return false;
      feed.quitAndInstall(true, true);
      return true;
    },
  };
}
