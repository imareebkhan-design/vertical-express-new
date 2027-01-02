import "server-only";
import type { Prisma } from "@/prisma/generated/client/client";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/services/audit";

/**
 * Warehouses from the console (P1-15): add, rename, switch off and on.
 *
 * A warehouse is where stock is counted and where a pincode is delivered from,
 * so switching one off is refused while anything still depends on it. Checkout
 * picks the warehouse from the pincode without looking at this flag, so a
 * closed warehouse that kept its pincodes would go on taking orders.
 *
 * There is no delete: stock movements and past orders point here, and the
 * schema would take the stock and its history with it.
 */
export type WarehouseActor = { id?: string | null; email: string };
export interface WarehouseInput { name: string; city: string; pincode: string }

/** What still depends on a warehouse. All zero means it can be switched off. */
export interface WarehouseUse {
  /** Delivery pincodes supplied from here. */
  pincodes: number;
  unitsOnHand: number;
  /** Orders not finished, and finished ones with goods from here still to deliver or bring back. */
  openOrders: number;
  /** Products on sale or in the catalogue with no stock record at another open warehouse. */
  onlyStockedHere: number;
}

export type WarehouseResult<T = null> =
  | { ok: true; value: T }
  | { ok: false; code: "NOT_FOUND" | "DUPLICATE_NAME" | "LAST_ACTIVE" }
  | { ok: false; code: "IN_USE"; use: WarehouseUse };

/** Thrown when a pincode is to be delivered from a warehouse that is switched off. */
export class WarehouseClosedError extends Error {
  constructor(name: string | null) {
    super(name ? `${name} is switched off. Pick an active warehouse, or switch it on first.` : "Pick a warehouse");
    this.name = "WarehouseClosedError";
  }
}

/** Hold an active warehouse open until this transaction ends. */
export async function requireOpenWarehouse(tx: Prisma.TransactionClient, id: string): Promise<void> {
  const [w] = await tx.$queryRaw<{ name: string; is_active: boolean }[]>`
    SELECT name, is_active FROM warehouses WHERE id = ${id}::uuid FOR SHARE`;
  if (!w?.is_active) throw new WarehouseClosedError(w?.name ?? null);
}

async function useOf(tx: Prisma.TransactionClient, id: string): Promise<WarehouseUse> {
  const [pincodes, units, openOrders, onlyStockedHere] = await Promise.all([
    tx.serviceablePincode.count({ where: { warehouseId: id, isActive: true } }),
    tx.inventory.aggregate({ where: { warehouseId: id }, _sum: { qtyOnHand: true } }),
    tx.order.count({
      where: {
        OR: [
          {
            status: { notIn: ["delivered", "cancelled", "refund_initiated", "refunded"] },
            OR: [{ warehouseId: id }, { shipments: { some: { warehouseId: id } } }],
          },
          /* The order's own status can read finished while one of its shipments is not. */
          { shipments: { some: { warehouseId: id, status: { in: ["pending", "packed", "out_for_delivery"] } } } },
        ],
      },
    }),
    /* Listings hide a product when an active pack has no record at an active
       warehouse, even a zero one (lib/catalog-policy.ts). */
    tx.product.count({
      where: {
        status: { in: ["published", "catalog_only"] },
        variants: {
          some: {
            isActive: true,
            inventory: { some: { warehouseId: id }, none: { warehouseId: { not: id }, warehouse: { isActive: true } } },
          },
        },
      },
    }),
  ]);
  return { pincodes, unitsOnHand: units._sum.qtyOnHand ?? 0, openOrders, onlyStockedHere };
}

export async function adminListWarehouses() {
  const rows = await db.warehouse.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    select: { id: true, name: true, city: true, pincode: true, isActive: true },
  });
  return Promise.all(rows.map(async (w) => ({ ...w, use: await useOf(db, w.id) })));
}

/** Serialises every change here, so two at once cannot take one name or close the last two warehouses. */
const lockWarehouses = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('warehouses'))`;

/** Add a warehouse (no id), or change the name and place of one. */
export async function saveWarehouse(
  id: string | null,
  input: WarehouseInput,
  actor: WarehouseActor
): Promise<WarehouseResult<{ id: string; created: boolean }>> {
  const data = { name: input.name.trim(), city: input.city.trim(), pincode: input.pincode.trim() };
  return db.$transaction(async (tx) => {
    await lockWarehouses(tx);
    const before = id ? await tx.warehouse.findUnique({ where: { id }, select: { name: true, city: true, pincode: true } }) : null;
    if (id && !before) return { ok: false, code: "NOT_FOUND" } as const;
    /* Price, stock and pincode files name a warehouse, so two may not share one. */
    const clash = await tx.warehouse.findFirst({
      where: { name: { equals: data.name, mode: "insensitive" }, ...(id ? { NOT: { id } } : {}) },
      select: { id: true },
    });
    if (clash) return { ok: false, code: "DUPLICATE_NAME" } as const;
    if (before && before.name === data.name && before.city === data.city && before.pincode === data.pincode) {
      return { ok: true, value: { id: id!, created: false } } as const;
    }
    const row = id ? await tx.warehouse.update({ where: { id }, data }) : await tx.warehouse.create({ data });
    await recordAudit(tx, {
      actorType: "admin",
      actorId: actor.id ?? null,
      action: id ? "warehouse.updated" : "warehouse.added",
      entityType: "Warehouse",
      entityId: row.id,
      before,
      after: { ...data, by: actor.email },
    });
    return { ok: true, value: { id: row.id, created: !id } } as const;
  });
}

export async function setWarehouseActive(id: string, isActive: boolean, actor: WarehouseActor): Promise<WarehouseResult> {
  return db.$transaction(async (tx) => {
    await lockWarehouses(tx);
    /* Against requireOpenWarehouse: a pincode being moved here is seen below, or waits and is refused. */
    await tx.$queryRaw`SELECT id FROM warehouses WHERE id = ${id}::uuid FOR UPDATE`;
    const w = await tx.warehouse.findUnique({ where: { id }, select: { name: true, isActive: true } });
    if (!w) return { ok: false, code: "NOT_FOUND" } as const;
    if (w.isActive === isActive) return { ok: true, value: null } as const;
    if (!isActive) {
      if ((await tx.warehouse.count({ where: { isActive: true } })) === 1) return { ok: false, code: "LAST_ACTIVE" } as const;
      const use = await useOf(tx, id);
      if (Object.values(use).some((n) => n !== 0)) return { ok: false, code: "IN_USE", use } as const;
    }
    await tx.warehouse.update({ where: { id }, data: { isActive } });
    await recordAudit(tx, {
      actorType: "admin",
      actorId: actor.id ?? null,
      action: isActive ? "warehouse.switched_on" : "warehouse.switched_off",
      entityType: "Warehouse",
      entityId: id,
      before: { name: w.name, isActive: w.isActive },
      after: { name: w.name, isActive, by: actor.email },
    });
    return { ok: true, value: null } as const;
  });
}
