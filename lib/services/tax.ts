import "server-only";

/**
 * GST — PRODUCTION SPECIFICATION (Phase 15.2).
 *
 * Model: seller is registered in Jammu & Kashmir (Srinagar). Intra-state supply
 * (buyer also in J&K) splits into CGST + SGST; inter-state supply uses IGST.
 * Prices are GST-inclusive. Tax is extracted from the inclusive base.
 */

// Seller's state of registration.
const SELLER_STATE = "Jammu & Kashmir";

export interface CategoryTaxConfig {
  hsn: string;
  ratePct: number;
}

/** The columns a query must select for `categoryTax`. */
export const CATEGORY_TAX_SELECT = { hsnCode: true, gstRateBps: true } as const;

/**
 * A category's HSN and rate, from its row (set at Admin → Categories). Null when
 * nobody has confirmed them: such a category sells nothing (publish-guard.ts,
 * commercial-readiness.ts), and there is no fallback to sell it at.
 */
export function categoryTax(c: { hsnCode: string | null; gstRateBps: number | null } | null | undefined): CategoryTaxConfig | null {
  return c?.hsnCode && c.gstRateBps !== null ? { hsn: c.hsnCode, ratePct: c.gstRateBps / 100 } : null;
}

export interface GstBreakup {
  ratePct: number;      // total GST rate as a percentage, e.g. 18
  hsn: string;
  taxPaise: number;     // total GST
  cgstPaise: number;    // intra-state half (0 for inter-state)
  sgstPaise: number;    // intra-state half (0 for inter-state)
  igstPaise: number;    // inter-state (0 for intra-state)
  intraState: boolean;
}

function isJammuKashmir(state: string | null | undefined): boolean {
  if (!state) return true; // default to seller's own state
  const s = state.toLowerCase().replace(/[^a-z]/g, "");
  return s.includes("jammu") || s.includes("kashmir") || s === "jk";
}

/**
 * Compute GST on an inclusive base (paise).
 * `deliveryState` decides the intra/inter-state split.
 * `tax` is the category's own HSN and rate. Without one, a quote shows 18%/7308;
 * that is display only, because an order for such a line is refused (checkout.ts).
 */
export function computeGst(
  inclusiveBasePaise: number,
  deliveryState?: string | null,
  tax?: CategoryTaxConfig | null
): GstBreakup {
  const ratePct = tax?.ratePct ?? 18;
  const hsn = tax?.hsn ?? "7308";

  // GST extraction: taxableBase = Math.round((inclusive * 100) / (100 + ratePct))
  const taxableBasePaise = Math.round((inclusiveBasePaise * 100) / (100 + ratePct));
  const taxPaise = inclusiveBasePaise - taxableBasePaise;

  const intraState = isJammuKashmir(deliveryState);

  if (intraState) {
    // Split evenly; give the odd paise to CGST so the halves always sum to taxPaise.
    const sgstPaise = Math.floor(taxPaise / 2);
    const cgstPaise = taxPaise - sgstPaise;
    return {
      ratePct,
      hsn,
      taxPaise,
      cgstPaise,
      sgstPaise,
      igstPaise: 0,
      intraState: true,
    };
  }

  return {
    ratePct,
    hsn,
    taxPaise,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: taxPaise,
    intraState: false,
  };
}

export { SELLER_STATE };
