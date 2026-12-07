/**
 * One production for the Mograph tests: Mograph Suite's videos belong to a production and keep their files in its
 * folder (store.ts), so a test that makes videos gives the store a production first.
 */
import * as path from "node:path";
import * as store from "../src/main/mograph/store.js";

export const TEST_PRODUCTION = "mt0001-testfilm";

/** Point the store at one production, "Test film", whose folder is `<dataDir>/Test film`. Returns its id. */
export function useTestProduction(dataDir: string): string {
  store.setProductions((id) => (id === TEST_PRODUCTION ? { name: "Test film", folder: path.join(dataDir, "Test film") } : null));
  return TEST_PRODUCTION;
}
