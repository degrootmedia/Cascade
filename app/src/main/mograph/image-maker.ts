/**
 * Images for a Mograph video, made by whichever art generator is active in
 * Cascade (OpenArt or Higgsfield). The maker itself is shared with Chat
 * (`../image-maker.ts`); here it is given the video's own drawer: the images
 * become assets, and the receipts of images still being made are kept in the
 * project, so none that was paid for is lost.
 */
import { createImageMaker as createMaker, type ArtHost, type ImageDrawer } from "../image-maker.js";
import { imageExtFor } from "../suite.js";
import * as store from "./store.js";

export type { ArtHost, ImageJob } from "../image-maker.js";

/** A video's pictures: its assets, and the receipts in its project. In the expenses of the video's production. */
const drawer: ImageDrawer = {
  label: "mograph",
  place: "the assets",
  production: store.productionFor,
  jobs: (projectId) => store.loadProject(projectId).imageJobs,
  setJobs: (projectId, jobs) => {
    const p = store.loadProject(projectId);
    p.imageJobs = jobs;
    store.saveProject(p);
  },
  save: (projectId, name, image, prompt) => {
    store.loadProject(projectId); // deleted meanwhile: fail here, instead of making its folder again
    return store.writeAsset(projectId, `${name}.${imageExtFor(image)}`, image, { prompt });
  },
  referenceFile: store.assetAbs,
};

export function createImageMaker(art: ArtHost, on: { landed(projectId: string): void; log(line: string): void }, retryMs?: number) {
  return createMaker(drawer, art, on, retryMs);
}
