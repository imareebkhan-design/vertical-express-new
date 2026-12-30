import "server-only";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/services/audit";
import { categoryTax } from "@/lib/services/tax";

/**
 * Setting a category's HSN and GST rate from the console (P1-14, ISS-105).
 *
 * Every commercial review records the tax it was approved at, and the cart and
 * checkout refuse a product whose review disagrees with its category. So a
 * change of tax withdraws those reviews in the same transaction: the products
 * leave the shop until each is reviewed again, instead of staying listed with
 * an Add to cart that is refused. The operator is told how many first.
 *
 * Placed orders are untouched: each line keeps the rate it was sold at.
 */
export const CATEGORY_TAX_ACTION = "catalogue.category_tax_set";
export const HSN_PATTERN = /^\d{4}(?:\d{2}){0,2}$/;
export const MAX_GST_PCT = 40;

export interface CategoryTaxInput {
  hsn: string;
  ratePct: number;
  /** Who confirmed it and how, in the operator's words. Kept in the audit log. */
  confirmedBy: string;
}

export type SetCategoryTaxResult =
  | { ok: true; changed: boolean; reviewsWithdrawn: number }
  | { ok: false; code: "NOT_FOUND" | "INVALID" }
  /** The change withdraws reviews; ask again with `acceptWithdrawals` at least this. */
  | { ok: false; code: "WITHDRAWS_REVIEWS"; reviews: number };

export async function setCategoryTax(
  slug: string,
  input: CategoryTaxInput,
  actor: { id?: string | null; email: string },
  acceptWithdrawals = 0
): Promise<SetCategoryTaxResult> {
  const hsn = input.hsn.trim();
  const confirmedBy = input.confirmedBy.trim();
  const rateBps = Math.round(input.ratePct * 100);
  /* Two decimals at most: a rate that would be rounded is refused, not changed. */
  if (!HSN_PATTERN.test(hsn) || !confirmedBy || !(input.ratePct >= 0 && input.ratePct <= MAX_GST_PCT) || rateBps / 100 !== input.ratePct) {
    return { ok: false, code: "INVALID" };
  }

  return db.$transaction(async (tx) => {
    /* Recording a review takes FOR SHARE on this row (commercial-review.ts), so
       a review at the old tax is either committed before this and withdrawn
       below, or waits and is made at the new one. */
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM categories WHERE slug = ${slug} FOR UPDATE`;
    if (!locked) return { ok: false, code: "NOT_FOUND" } as const;
    const before = categoryTax(await tx.category.findUniqueOrThrow({ where: { id: locked.id }, select: { hsnCode: true, gstRateBps: true } }));
    const changed = before?.hsn !== hsn || before.ratePct !== input.ratePct;

    let reviewsWithdrawn = 0;
    if (changed) {
      await tx.category.update({ where: { id: locked.id }, data: { hsnCode: hsn, gstRateBps: rateBps } });
      const [{ n: reviews }] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM products WHERE category_id = ${locked.id}::uuid AND commercial_review IS NOT NULL`;
      if (reviews > acceptWithdrawals) throw new WithdrawsReviews(reviews);
      reviewsWithdrawn = await tx.$executeRaw`
        UPDATE products SET commercial_review = NULL, updated_at = now()
        WHERE category_id = ${locked.id}::uuid AND commercial_review IS NOT NULL`;
    }
    /* Written even when the values are the same: that is somebody confirming them. */
    await recordAudit(tx, {
      actorType: "admin",
      actorId: actor.id ?? null,
      action: CATEGORY_TAX_ACTION,
      entityType: "category",
      entityId: locked.id,
      before: { slug, hsn: before?.hsn ?? null, ratePct: before?.ratePct ?? null },
      after: { slug, hsn, ratePct: input.ratePct, confirmedBy, reviewsWithdrawn, by: actor.email },
    });
    return { ok: true, changed, reviewsWithdrawn } as const;
  }).catch((e: unknown) => {
    if (e instanceof WithdrawsReviews) return { ok: false, code: "WITHDRAWS_REVIEWS", reviews: e.reviews } as const;
    throw e;
  });
}

/** Thrown to roll the change back when the operator has not accepted its cost. */
class WithdrawsReviews extends Error {
  constructor(readonly reviews: number) {
    super("WITHDRAWS_REVIEWS");
  }
}

/** Who last confirmed each category's tax, by category id. Absent: copied from the old code table, confirmed by nobody here. */
export async function categoryTaxConfirmations(): Promise<Map<string, { by: string; at: Date }>> {
  const rows = await db.auditLog.findMany({
    where: { action: CATEGORY_TAX_ACTION, entityType: "category" },
    distinct: ["entityId"],
    orderBy: { createdAt: "desc" },
    select: { entityId: true, createdAt: true, after: true },
  });
  return new Map(rows.map((r) => [r.entityId, { by: String((r.after as { confirmedBy?: unknown } | null)?.confirmedBy ?? ""), at: r.createdAt }]));
}
