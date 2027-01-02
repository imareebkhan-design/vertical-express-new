/**
 * The brands a product's Brand select offers (issue #103).
 *
 * New assignments go to active brands only: an inactive brand is retired, and
 * assigning a product to it would hide the product from the storefront by a
 * side door. But the product's *own* brand may have been hidden after it was
 * assigned, and a select whose value is missing from its options shows the
 * first option instead — the screen then claims a brand the product does not
 * have. So the current brand is always offered, first and marked hidden when
 * it is; no other hidden brand is.
 */
export type BrandOption = { id: string; name: string };

export function brandOptionsFor(
  activeBrands: BrandOption[],
  current: { id: string; name: string; isActive: boolean }
): BrandOption[] {
  if (activeBrands.some((b) => b.id === current.id)) return activeBrands;
  return [{ id: current.id, name: current.isActive ? current.name : `${current.name} (hidden)` }, ...activeBrands];
}
