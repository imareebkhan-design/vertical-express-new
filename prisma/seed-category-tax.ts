/**
 * HSN and GST for the SEEDED categories of a local or test database only.
 * The shop's real values are in `categories.hsn_code` / `gst_rate_bps`, set at
 * Admin → Categories. Nothing in the application reads this file; it repeats
 * the backfill in migration 20261230120000_category_tax, which a fresh database
 * runs before it has any categories.
 */
export const SEED_CATEGORY_TAX: Record<string, { hsn: string; ratePct: number }> = {
  cement: { hsn: "2523", ratePct: 28 },
  tiling: { hsn: "3214", ratePct: 18 },
  painting: { hsn: "3208", ratePct: 18 },
  waterproofing: { hsn: "3214", ratePct: 18 },
  fevicol: { hsn: "3506", ratePct: 18 },
  "wires-mcb-distribution-boards": { hsn: "8544", ratePct: 18 },
  "switches-sockets": { hsn: "8536", ratePct: 18 },
  "conduits-gi-boxes": { hsn: "8538", ratePct: 18 },
  lighting: { hsn: "9405", ratePct: 18 },
  "ceiling-fans-exhaust": { hsn: "8414", ratePct: 18 },
  "home-appliances-power-backup": { hsn: "8504", ratePct: 18 },
  "cpvc-pipes-overhead-tanks": { hsn: "3917", ratePct: 18 },
  "sanitary-bath-fittings": { hsn: "6910", ratePct: 18 },
  "kitchen-sinks-faucets": { hsn: "7324", ratePct: 18 },
  "hinges-channels-handles": { hsn: "8302", ratePct: 18 },
  "kitchen-systems-accessories": { hsn: "7323", ratePct: 18 },
  "wardrobe-bed-fittings": { hsn: "8302", ratePct: 18 },
  "door-locks-hardware": { hsn: "8301", ratePct: 18 },
  "general-hardware-tools": { hsn: "8205", ratePct: 18 },
};
