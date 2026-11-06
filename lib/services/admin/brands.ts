import "server-only";
import { Prisma } from "@/prisma/generated/client/client";
import { db } from "@/lib/db";
import { recordAudit, type DbClient } from "@/lib/services/audit";

/**
 * Brand writes and their audit rows (ISS-015).
 *
 * WHY THE PREIMAGE IS READ UNDER A LOCK. The audit row's `before` is a claim
 * about what the record said immediately before this change. Reading it
 * outside the write transaction made that claim false whenever two operators
 * edited the same brand (or reassigned the same product) close together: both
 * read the original, both wrote, and the second row's `before` described a
 * value that had already been overwritten. Each function below locks the row
 * it changes (`SELECT … FOR UPDATE`) inside the transaction that writes it, so
 * a concurrent writer waits, and the preimage it then reads is the committed
 * result of the write ahead of it.
 */

export interface BrandActor {
  id: string;
}

interface LockedBrand {
  id: string;
  slug: string;
  name: string;
  isActive: boolean;
}

async function lockBrandBySlug(tx: DbClient, slug: string): Promise<LockedBrand | null> {
  const rows = await tx.$queryRaw<LockedBrand[]>`
    SELECT id::text AS id, slug, name, is_active AS "isActive"
    FROM brands WHERE slug = ${slug} FOR UPDATE`;
  return rows[0] ?? null;
}

export type BrandWriteResult<T = null> =
  | { ok: true; value: T }
  | { ok: false; code: "NOT_FOUND" | "CONFLICT" };

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function createBrand(
  actor: BrandActor,
  input: { name: string; slug: string; isActive: boolean }
): Promise<BrandWriteResult> {
  try {
    await db.$transaction(async (tx) => {
      const created = await tx.brand.create({ data: input, select: { id: true } });
      await recordAudit(tx, {
        actorType: "admin",
        actorId: actor.id,
        action: "brand.created",
        entityType: "brand",
        entityId: created.id,
        after: { ...input },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, code: "CONFLICT" };
    throw error;
  }
  return { ok: true, value: null };
}

/** Edit the brand currently at `originalSlug`. Returns the locked preimage for logging. */
export async function editBrand(
  actor: BrandActor,
  input: { originalSlug: string; name: string; slug: string; isActive: boolean }
): Promise<BrandWriteResult<{ before: LockedBrand }>> {
  const { originalSlug, name, slug, isActive } = input;
  try {
    const before = await db.$transaction(async (tx) => {
      const existing = await lockBrandBySlug(tx, originalSlug);
      if (!existing) return null;
      await tx.brand.update({ where: { id: existing.id }, data: { name, slug, isActive } });
      await recordAudit(tx, {
        actorType: "admin",
        actorId: actor.id,
        action: "brand.edited",
        entityType: "brand",
        entityId: existing.id,
        before: { name: existing.name, slug: existing.slug, isActive: existing.isActive },
        after: { name, slug, isActive },
      });
      return existing;
    });
    if (!before) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, value: { before } };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, code: "CONFLICT" };
    throw error;
  }
}

/** Retire or restore. A request that changes nothing writes nothing, decided under the lock. */
export async function setBrandActive(
  actor: BrandActor,
  slug: string,
  isActive: boolean
): Promise<BrandWriteResult<{ changed: boolean }>> {
  const outcome = await db.$transaction(async (tx) => {
    const existing = await lockBrandBySlug(tx, slug);
    if (!existing) return null;
    if (existing.isActive === isActive) return { changed: false };
    await tx.brand.update({ where: { id: existing.id }, data: { isActive } });
    await recordAudit(tx, {
      actorType: "admin",
      actorId: actor.id,
      action: isActive ? "brand.restored" : "brand.retired",
      entityType: "brand",
      entityId: existing.id,
      before: { isActive: existing.isActive },
      after: { isActive },
    });
    return { changed: true };
  });
  return outcome ? { ok: true, value: outcome } : { ok: false, code: "NOT_FOUND" };
}

export type AssignResult =
  | { ok: true; value: { changed: boolean; fromBrandId: string; brandName: string } }
  | { ok: false; code: "PRODUCT_NOT_FOUND" | "BRAND_NOT_FOUND" };

/**
 * Reassign a product's brand. The product row is locked for the preimage; the
 * target brand is read FOR SHARE so its name in the audit row cannot be
 * renamed underneath this write.
 */
export async function assignProductBrand(
  actor: BrandActor,
  productId: string,
  brandId: string
): Promise<AssignResult> {
  return db.$transaction(async (tx): Promise<AssignResult> => {
    const products = await tx.$queryRaw<{ brandId: string }[]>`
      SELECT brand_id::text AS "brandId" FROM products WHERE id = ${productId}::uuid FOR UPDATE`;
    const product = products[0];
    if (!product) return { ok: false, code: "PRODUCT_NOT_FOUND" };
    const brands = await tx.$queryRaw<{ name: string }[]>`
      SELECT name FROM brands WHERE id = ${brandId}::uuid FOR SHARE`;
    const brand = brands[0];
    if (!brand) return { ok: false, code: "BRAND_NOT_FOUND" };
    if (product.brandId === brandId) {
      return { ok: true, value: { changed: false, fromBrandId: product.brandId, brandName: brand.name } };
    }
    await tx.product.update({ where: { id: productId }, data: { brandId } });
    await recordAudit(tx, {
      actorType: "admin",
      actorId: actor.id,
      action: "product.brand_assigned",
      entityType: "product",
      entityId: productId,
      before: { brandId: product.brandId },
      after: { brandId, brandName: brand.name },
    });
    return { ok: true, value: { changed: true, fromBrandId: product.brandId, brandName: brand.name } };
  });
}
