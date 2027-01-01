/**
 * A cart as the customer has to read it: what can be supplied, and what cannot
 * be supplied in full. One rule for the desktop and phone carts, so a line that
 * cannot be bought never sits in a shipment with a stepper beside it.
 *
 * A line short of stock is in both: priced for what is available among the
 * shipments, and named in `short` until the customer accepts the smaller number
 * or removes it.
 */
export interface StockedLine {
  itemId: string;
  title: string;
  variantName: string;
  qty: number;
  inStock: boolean;
  requestedQty?: number;
}

export function splitCartByStock<L extends StockedLine>(lines: L[]) {
  return {
    available: lines.filter((l) => l.inStock),
    short: lines
      .map((l) => ({
        itemId: l.itemId,
        title: l.title,
        variantName: l.variantName,
        requested: l.requestedQty ?? l.qty,
        available: l.inStock ? l.qty : 0,
      }))
      .filter((l) => l.available < l.requested),
  };
}

export const CART_SHORTFALL_HEADING = "Some items aren't available in full";
/* The cart judges stock at the default site; another site may be served from
   another store, and checkout asks again for the one chosen. */
export const CART_SHORTFALL_HINT =
  "The subtotal counts only what is available. Checkout checks stock again for the site you choose.";
