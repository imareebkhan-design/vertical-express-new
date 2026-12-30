export interface PriceTier {
  minQty: number;
  pricePaise: number;
}

/**
 * The unit price for a quantity against the bulk ladder. The cart charges by
 * it and both product pages show it, from this one function: the phone page
 * had its own sum without the ladder and quoted more than the cart charged.
 */
export function tierPrice(
  basePaise: number,
  tiers: PriceTier[],
  qty: number
): { unitPaise: number; appliedMinQty: number | null; next: PriceTier | null } {
  const sorted = [...tiers].sort((a, b) => a.minQty - b.minQty);
  const applied = sorted.filter((t) => qty >= t.minQty).at(-1);
  const next = sorted.find((t) => qty < t.minQty) ?? null;
  return { unitPaise: applied?.pricePaise ?? basePaise, appliedMinQty: applied?.minQty ?? null, next };
}
