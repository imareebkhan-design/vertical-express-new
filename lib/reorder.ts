/** What reordering actually put in the cart. Names, because "2 items" does not say which. */
export interface ReorderResult {
  /** Lines added. */
  added: number;
  /** Ordered before, not sold now. */
  skipped: string[];
  /** Added at today's price, which differs from the price on that order. */
  repriced: string[];
}

const named = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join("; ")} and ${names.length - 3} more` : names.join("; "));

/** What the customer needs to know before paying, or null when everything is as it was. */
export function reorderNotice({ added, skipped, repriced }: ReorderResult): string | null {
  if (added === 0) return skipped.length ? `Not sold now, so nothing was added: ${named(skipped)}.` : "There was nothing to add from this order.";
  const parts: string[] = [];
  if (skipped.length) parts.push(`Not added, because it is not sold now: ${named(skipped)}.`);
  if (repriced.length) parts.push(`Price changed since that order: ${named(repriced)}.`);
  return parts.length ? parts.join(" ") : null;
}
