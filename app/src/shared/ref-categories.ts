/**
 * Reference category naming rules shared by the save-reference popup (inline
 * validation, "that one already exists") and main (the authoritative
 * find-or-create). Two categories are the same when their names match after
 * trimming, whatever the letter case.
 */

/** Longest category name the popup accepts (and main stores). */
export const REFERENCE_CATEGORY_NAME_MAX = 80;

/** The stored form of a typed category name: surrounding whitespace removed. */
export function cleanReferenceCategoryName(raw: string): string {
  return raw.trim();
}

/** Why a typed category name can't be used, or null when it's fine. */
export function referenceCategoryNameError(raw: string): string | null {
  const name = cleanReferenceCategoryName(raw);
  if (!name) return "Type a name for the new category.";
  if (name.length > REFERENCE_CATEGORY_NAME_MAX) return `Category names can be at most ${REFERENCE_CATEGORY_NAME_MAX} characters.`;
  return null;
}

/** The category already carrying this name (trimmed, any letter case). */
export function findReferenceCategoryByName<T extends { name: string }>(categories: readonly T[], raw: string): T | undefined {
  const wanted = cleanReferenceCategoryName(raw).toLowerCase();
  if (!wanted) return undefined;
  return categories.find((c) => c.name.trim().toLowerCase() === wanted);
}
