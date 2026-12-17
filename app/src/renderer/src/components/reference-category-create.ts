/**
 * The `onCreateCategory` every save-reference popup passes (see
 * `askReferenceSave`): main adds the category — or finds the one already
 * carrying the name — and saves it before answering, so the reference being
 * saved can go straight into it. `onProduction` receives the production as
 * it now stands, for a caller that renders its own copy; every window also
 * hears `production:changed`.
 */
import type { Production } from "../../../shared/ipc.js";
import type { CreatedReferenceCategory } from "./NamePromptDialog.js";

export function referenceCategoryCreator(productionId: string, onProduction?: (next: Production) => void): (name: string) => Promise<CreatedReferenceCategory> {
  return async (name) => {
    const res = await window.cascade.createReferenceCategory(productionId, name);
    onProduction?.(res.production);
    return { id: res.category.id, name: res.category.name, existed: res.existed };
  };
}
