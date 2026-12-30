/** Many variants are named only for the unit they are sold in; that is not a size or a colour. */
const UNIT_WORDS = new Set(["bag", "box", "coil", "each", "kit", "length", "litre", "metre", "pack", "pair", "piece", "roll", "set", "sheet", "tin", "unit"]);

interface Variant {
  title: string;
  variantName?: string | null;
}

/**
 * The variant, when it says something the title does not: "White", "25 kg".
 * Null for "bag" under "Cement, 50 kg Bag". One rule for every screen, so the
 * item a customer chose is the item named in the cart, at checkout and on the
 * order — these screens showed the title alone, and two sizes of one product
 * read as the same line twice.
 */
export function variantDetail({ title, variantName }: Variant): string | null {
  const name = variantName?.trim();
  if (!name || UNIT_WORDS.has(name.toLowerCase())) return null;
  return title.toLowerCase().includes(name.toLowerCase()) ? null : name;
}

/** "Emulsion paint, 20 L" — the item in one line, for lists and for assistive technology. */
export const lineLabel = (l: Variant): string => {
  const detail = variantDetail(l);
  return detail ? `${l.title}, ${detail}` : l.title;
};
