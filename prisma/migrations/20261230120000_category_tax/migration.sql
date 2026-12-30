-- HSN and GST per category, set from the console (30 Dec 2026, handover plan P1-14).
-- They lived in code (lib/services/tax.ts), so correcting a rate needed a deploy
-- and left the products' commercial reviews behind (ISS-105).
-- Additive: two nullable columns. The backfill copies the values the code held,
-- unchanged: it confirms nothing. The cement rate is still the CA's to answer (ISS-086).
-- Apply BEFORE the release that reads these columns: that release refuses to sell
-- a category with no values here. Earlier releases ignore them.
ALTER TABLE "categories" ADD COLUMN "hsn_code" TEXT, ADD COLUMN "gst_rate_bps" INTEGER;

UPDATE "categories" c SET "hsn_code" = t.hsn, "gst_rate_bps" = t.bps
FROM (VALUES
  ('cement', '2523', 2800),
  ('tiling', '3214', 1800),
  ('painting', '3208', 1800),
  ('waterproofing', '3214', 1800),
  ('fevicol', '3506', 1800),
  ('wires-mcb-distribution-boards', '8544', 1800),
  ('switches-sockets', '8536', 1800),
  ('conduits-gi-boxes', '8538', 1800),
  ('lighting', '9405', 1800),
  ('ceiling-fans-exhaust', '8414', 1800),
  ('home-appliances-power-backup', '8504', 1800),
  ('cpvc-pipes-overhead-tanks', '3917', 1800),
  ('sanitary-bath-fittings', '6910', 1800),
  ('kitchen-sinks-faucets', '7324', 1800),
  ('hinges-channels-handles', '8302', 1800),
  ('kitchen-systems-accessories', '7323', 1800),
  ('wardrobe-bed-fittings', '8302', 1800),
  ('door-locks-hardware', '8301', 1800),
  ('general-hardware-tools', '8205', 1800)
) AS t(slug, hsn, bps)
WHERE c."slug" = t.slug;

-- Both or neither; a 4, 6 or 8 digit HSN; a rate from 0% to 40%.
ALTER TABLE "categories" ADD CONSTRAINT "categories_tax_complete" CHECK (
  ("hsn_code" IS NULL AND "gst_rate_bps" IS NULL)
  OR ("hsn_code" IS NOT NULL AND "gst_rate_bps" IS NOT NULL
      AND "hsn_code" ~ '^[0-9]{4}([0-9]{2}){0,2}$' AND "gst_rate_bps" BETWEEN 0 AND 4000)
);
