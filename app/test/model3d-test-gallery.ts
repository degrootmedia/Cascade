/**
 * One production's 3D gallery for the 3D Suite tests (store.ts, session.ts). The layout keeps the tests' paths of
 * before: the gallery in `<root>/work`, core's pictures in `<root>`, the chat beside them in `<root>/chat.json`.
 */
import * as path from "node:path";
import type { Model3dGallery } from "../src/main/model3d/session.js";
import { createModel3dStore, type Model3dStore } from "../src/main/model3d/store.js";
import { TEST_PRODUCTION } from "./mograph-test-production.js";

/** The production the tests' 3D requests are for (the Mograph tests' production too). */
export const P = TEST_PRODUCTION;

export const storeAt = (root: string): Model3dStore => createModel3dStore({ doc: path.join(root, "chat.json"), work: path.join(root, "work"), scratch: root });

/** The session's `gallery`: every production is this one store (named "Test film"). */
export const galleryOf =
  (store: Model3dStore) =>
  (productionId: string): Model3dGallery => ({ productionId, name: "Test film", store });
