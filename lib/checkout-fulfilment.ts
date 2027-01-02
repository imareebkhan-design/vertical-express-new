/**
 * Whether the warehouse serving the chosen address can supply the cart, as the
 * quote reports it (`unavailableLines`). Shared by the desktop and mobile-web
 * checkouts so both refuse the same thing in the same words.
 *
 * Null while there is no quote, or the pincode is not served (that has its own
 * "not serviceable" message), or every line is in stock.
 */
export function unavailableMessage(
  totals: { serviceable: boolean; unavailableLines: string[] } | null | undefined,
  pincode: string | null | undefined
): string | null {
  if (!totals || !totals.serviceable || totals.unavailableLines.length === 0) return null;
  return `${totals.unavailableLines.join(", ")} isn't in stock for delivery to ${pincode ?? "this address"}. Choose another address.`;
}

/** One short line, in the customer's terms: what this address can have of what they asked for. */
export function shortfallText(
  item: { title: string; variantName: string; requested: number; available: number },
  pincode: string | null | undefined
): string {
  const where = pincode ?? "this address";
  return item.available > 0
    ? `${item.title} (${item.variantName}): ${item.available} available for ${where}, you asked for ${item.requested}.`
    : `${item.title} (${item.variantName}) isn't in stock for delivery to ${where}.`;
}

/** Says exactly what pressing it does to the order. */
export function acceptShortfallLabel(items: readonly { available: number }[]): string {
  if (items.every((i) => i.available === 0)) return items.length === 1 ? "Remove this item" : "Remove these items";
  if (items.every((i) => i.available > 0)) return "Order the available quantity";
  return "Order what's available, remove the rest";
}

/**
 * The cart's own note on a line that is short or out. The cart prices only what
 * is available, so without this the smaller number looks like the customer's own.
 */
export function cartStockNote(line: {
  qty: number;
  requestedQty?: number;
  availableStock?: number;
  adjustmentReason?: "limited" | "out_of_stock";
}): string | null {
  if (line.adjustmentReason === "out_of_stock") return "Out of stock right now. Not included in the total.";
  if (line.adjustmentReason === "limited" && line.requestedQty !== undefined && line.requestedQty > line.qty) {
    return `Only ${line.availableStock ?? line.qty} in stock. You asked for ${line.requestedQty}.`;
  }
  return null;
}
