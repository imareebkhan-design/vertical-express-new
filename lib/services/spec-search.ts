import "server-only";
import type { Prisma } from "@/prisma/generated/client/client";
import { db } from "@/lib/db";
import { matchesSpec } from "@/lib/spec-terms";

/**
 * The listable products for a search, and which of them match the query part by
 * part across title, brand, category and variant names. The SQL match works on
 * the phrase as typed, so "16A" never found "16 A" and a size that exists only
 * as a variant was not searchable. This adds matches; it removes none.
 */
export async function specSearch(query: string, where: Prisma.ProductWhereInput) {
  const rows = await db.product.findMany({
    where,
    select: {
      id: true, title: true, status: true,
      brand: { select: { name: true } },
      category: { select: { name: true } },
      variants: { where: { isActive: true }, select: { name: true } },
    },
  });
  return {
    eligible: rows.map((p) => p.id),
    matched: rows
      .filter((p) => matchesSpec(query, [
        p.title, p.brand.name, p.category.name,
        /* A catalog-only product exposes no variant (lib/services/catalog.ts toItem). */
        ...(p.status === "published" ? p.variants.map((v) => v.name) : []),
      ].join(" , ")))
      .map((p) => p.id),
  };
}
