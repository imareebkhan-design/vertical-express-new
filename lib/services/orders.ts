import "server-only";
import { PAYMENT_WINDOW_MINUTES } from "@/lib/payment-window";
import { db } from "@/lib/db";
import { isCancellable } from "@/lib/order-flow";
import { IN_WAREHOUSE, LEFT_WAREHOUSE } from "@/lib/shipment-flow";
import { releaseCouponRedemption } from "@/lib/services/coupon-eligibility";
import type { Prisma } from "@/prisma/generated/client/client";
import { lookupCaptureRecord, settleCapturedPayment } from "@/lib/services/checkout";
import { getPaymentProvider, PaymentConfigError, type CapturedLookup } from "@/lib/services/payments";
import { captureException, triggerAlert } from "@/lib/observability";
import { ORDERING_CLOSED, orderingOpen } from "@/lib/commerce-mode";
import { catalogListingWhere } from "@/lib/catalog-policy";
import { validateCommercialReadiness } from "@/lib/services/admin/commercial-readiness";
import { ORDER_FILTERS, type OrderFilter } from "@/lib/order-filters";
import { tierPrice } from "@/lib/tier-price";
import { lineLabel } from "@/lib/variant-label";
import type { ReorderResult } from "@/lib/reorder";
import { recordSystemMovement, recordUnresolvedRestock } from "@/lib/services/inventory-movements";

export type { CapturedLookup };

export interface OrderAddressSnapshot {
  label: string;
  name: string;
  phone: string;
  /**
   * Where to send updates about *this order*. Optional, and not an identity.
   *
   * The market signs in by phone, and a phone sign-in carries no email — so
   * the confirmation used to return early and the customer most likely to
   * order was the one who heard nothing back. Checkout (web and app) now offers
   * a field; `lib/services/order-emails.ts` reads it first.
   *
   * It lives on the order rather than on `User` for two reasons. `User.email`
   * is `@unique`, so writing a typed address there can collide with somebody
   * else's account; and an unverified address attached to an identity is
   * exactly the hazard `getAdminUser`'s `email_verified` check exists to stop.
   * "Where to send this receipt" is a different claim from "who this is", and
   * only the first one is being made here.
   */
  email?: string | null;
  line1: string;
  line2: string | null;
  landmark: string | null;
  /** What the driver needs at the gate. Snapshotted with the order. */
  accessNote?: string | null;
  /** The customer's confirmed delivery pin, when they dropped one. */
  latitude?: number | null;
  longitude?: number | null;
  city: string;
  state: string;
  pincode: string;
}

const orderInclude = {
  /* The product slug rides along so a past order can link back to the product
     and "Order again" can open it — the item row itself only snapshots text. */
  items: { include: { variant: { select: { product: { select: { slug: true } } } } } },
  statusEvents: { orderBy: { createdAt: "asc" } },
  payments: { orderBy: { createdAt: "desc" }, take: 1 },
} satisfies Prisma.OrderInclude;

export type OrderWithDetails = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

export async function getOrderByNo(userId: string, orderNo: string): Promise<OrderWithDetails | null> {
  return db.order.findFirst({
    where: { orderNo, userId },
    include: orderInclude,
  });
}

/**
 * Recover an order from the idempotency key the client sent when placing it.
 *
 * Read-only, and scoped to the caller: the key alone identifies nothing, the
 * pair (customer, key) does — the same pair the unique constraint protects. A
 * key belonging to somebody else's order is indistinguishable from no order.
 * This exists so a client that lost the response to `placeOrder` can learn
 * whether the order was created without submitting a second one.
 */
export async function getOrderByIdempotencyKey(userId: string, idempotencyKey: string): Promise<OrderWithDetails | null> {
  return db.order.findFirst({
    where: { idempotencyKey, userId },
    include: orderInclude,
  });
}

export async function listOrders(userId: string, page = 1, perPage = 10, filter: OrderFilter = "all") {
  const { statuses } = ORDER_FILTERS[filter];
  const where: Prisma.OrderWhereInput = { userId, ...(statuses ? { status: { in: [...statuses] } } : {}) };
  const [orders, total] = await Promise.all([
    db.order.findMany({
      where,
      orderBy: { placedAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
      include: {
        items: { include: { variant: { select: { product: { select: { slug: true } } } } } },
        payments: { take: 1, orderBy: { createdAt: "desc" } },
        /* How the order travels — a list row must not state one arrival for
           an order that also has a truck shipment. */
        shipments: { select: { sequence: true, speedClass: true, status: true }, orderBy: { sequence: "asc" } },
      },
    }),
    db.order.count({ where }),
  ]);
  return { orders, total, page, perPage };
}

/**
 * Put goods that never left the warehouse back on its shelf, with the ledger
 * row that says so.
 *
 * Never guesses a location and never invents a stock row. Checkout refuses an
 * order it cannot tie to a warehouse, and nothing in the app deletes an
 * inventory row, so reaching either case below means an order from before
 * warehouses or a change made outside the app. Crediting the wrong shelf
 * overstates it and lets it be oversold; crediting none understates it, which a
 * recount fixes and no customer pays for. So the count is left alone, no
 * movement is written (one would claim a release that did not happen), an
 * `inventory.restock_unresolved` audit row is written in the same transaction
 * (the console lists it: a cancelled order is never cancelled again, so nothing
 * would retry it), and an alert names the order for a person to settle. The cancel itself proceeds —
 * refusing it would hold a customer's order hostage to a stock record.
 *
 * Before 16 Oct 2026 a missing warehouse fell back to the variant's first
 * inventory row (ISS-004 territory) — an arbitrary warehouse.
 */
async function restock(
  tx: Prisma.TransactionClient,
  variantId: string,
  qty: number,
  warehouseId: string | null | undefined,
  ledger: { orderId: string; note: string }
) {
  if (qty <= 0) return;
  if (!warehouseId) {
    await recordUnresolvedRestock(tx, { orderId: ledger.orderId, variantId, warehouseId: null, qty, cause: "no_warehouse" });
    triggerAlert("restock_needs_location", "Cancelled goods were not restocked: the order has no warehouse", {
      variantId,
      qty,
      orderId: ledger.orderId,
    });
    return;
  }
  const applied = await tx.inventory.updateMany({
    where: { variantId, warehouseId },
    data: { qtyOnHand: { increment: qty } },
  });
  if (applied.count === 0) {
    await recordUnresolvedRestock(tx, { orderId: ledger.orderId, variantId, warehouseId, qty, cause: "no_inventory_row" });
    triggerAlert("restock_no_inventory_row", "Cancelled goods were not restocked: no stock record at the order's warehouse", {
      variantId,
      warehouseId,
      qty,
      orderId: ledger.orderId,
    });
    return;
  }
  await recordSystemMovement(tx, {
    variantId,
    warehouseId,
    qtyDelta: qty,
    reason: "released",
    orderId: ledger.orderId,
    note: ledger.note,
  });
}

/**
 * Release/restock what an order still holds, scoped to its warehouse.
 *
 * Only goods still in the warehouse come back (ISS-090). Quantities in a
 * shipment that is no longer `pending`/`packed` are skipped: a cancelled
 * shipment already returned its own goods (`releaseShipmentInventory`), and
 * one out for delivery or delivered is not on the shelf. An order line with
 * no shipment (orders from before the split) is released whole.
 *
 * Callers hold the order row lock (the compare-and-set on `orders.status`),
 * and `advanceShipment` takes the same lock, so no shipment changes state
 * between this read and the order commit.
 */
export async function releaseOrderInventory(
  tx: Prisma.TransactionClient,
  orderId: string,
  warehouseId?: string | null
) {
  const items = await tx.orderItem.findMany({
    where: { orderId },
    include: {
      shipmentItems: { where: { shipment: { status: { notIn: [...IN_WAREHOUSE] } } }, select: { qty: true } },
    },
  });
  for (const item of items) {
    const notOnShelf = item.shipmentItems.reduce((n, s) => n + s.qty, 0);
    await restock(tx, item.variantId, item.qty - notOnShelf, warehouseId, { orderId, note: "Order cancelled" });
  }
}

/**
 * Whether any of this order's goods have left the warehouse. An order is
 * cancellable only before dispatch (`ORDER_FLOW`: "cancelling after dispatch
 * is a driver problem, not a button"), but `Order.status` does not follow its
 * shipments, so a `confirmed` order can have one on the road. Call inside the
 * cancel transaction, after the order row is locked.
 */
export async function hasDispatchedShipment(tx: Prisma.TransactionClient, orderId: string): Promise<boolean> {
  const n = await tx.shipment.count({ where: { orderId, status: { in: [...LEFT_WAREHOUSE] } } });
  return n > 0;
}

/**
 * Restock one shipment's goods — only what that shipment carries, not the
 * whole order's. Cancelling the express half of a mixed order released the
 * cement too (ISS-090).
 */
export async function releaseShipmentInventory(
  tx: Prisma.TransactionClient,
  shipmentId: string,
  warehouseId?: string | null
) {
  const items = await tx.shipmentItem.findMany({
    where: { shipmentId },
    select: { qty: true, orderItem: { select: { variantId: true, orderId: true } } },
  });
  for (const item of items) {
    await restock(tx, item.orderItem.variantId, item.qty, warehouseId, {
      orderId: item.orderItem.orderId,
      note: "Shipment cancelled",
    });
  }
}

/**
 * A cancelled order's shipments that have not left are cancelled with it.
 *
 * Until ISS-090 no order-cancel path touched shipments, so a cancelled order
 * kept its `pending` shipment: it stayed on the dispatch board as work to pack,
 * the app called it "Being prepared", and cancelling that shipment by hand
 * later released the order's stock a second time. Stock is released once, by
 * the order cancel (call this after `releaseOrderInventory`, which skips goods
 * of shipments already cancelled); this only moves the shipment rows.
 *
 * Only `pending` and `packed`: an order can be cancelled only before dispatch
 * (`ORDER_FLOW`), and a shipment on the road is a driver's problem, not a row
 * to rewrite.
 */
export async function cancelOpenShipments(tx: Prisma.TransactionClient, orderId: string): Promise<number> {
  const { count } = await tx.shipment.updateMany({
    where: { orderId, status: { in: [...IN_WAREHOUSE] } },
    data: { status: "cancelled" },
  });
  return count;
}

/**
 * Whether money is recorded or held against this order.
 *
 * Conservative on purpose: any `captured` or `authorized` payment row counts,
 * whatever the order's payment method says and whichever attempt it was (an
 * earlier success is not undone by a newer failed retry). An online order also
 * reaches `confirmed` only through a captured payment (`settleCapturedPayment`).
 * A cash-on-delivery order is unpaid before dispatch — unless a payment row
 * says otherwise, in which case the label loses.
 */
function hasFunds(order: { status: string; paymentMethod: string; payments: { status: string }[] }): boolean {
  if (order.payments.some((p) => p.status === "captured" || p.status === "authorized")) return true;
  return order.paymentMethod !== "cod" && order.status === "confirmed";
}

/**
 * Customer cancellation, while still pre-fulfilment; releases stock.
 *
 * Refuses an order paid online (`PAID_NOT_CANCELLABLE`). Cancelling one would
 * restock it and keep the money: nothing refunds — the refund path is
 * unreachable by design until the owner sets a refund policy
 * (lib/order-flow.ts, ISS-025). Unpaid orders stay cancellable.
 */
export async function cancelOrder(
  userId: string,
  orderNo: string,
  reason: string,
  deps: { findCaptured?: (gatewayOrderId: string) => Promise<CapturedLookup | null> } = {}
) {
  const order = await db.order.findFirst({
    where: { orderNo, userId },
    include: { items: true, payments: { select: { status: true } } },
  });
  if (!order) throw new Error("NOT_FOUND");
  /* Was its own list of statuses, which happened to agree with ORDER_FLOW and
     was free to drift from it. Derived from the machine now — see
     lib/order-flow.ts. */
  if (!isCancellable(order.status)) {
    throw new Error("NOT_CANCELLABLE");
  }
  if (hasFunds(order)) {
    throw new Error("PAID_NOT_CANCELLABLE");
  }

  /* E5: "awaiting payment" here may only mean the confirmation never reached
     us (browser closed, network dropped, webhook late). For an order with a
     Razorpay order, ask Razorpay before cancelling — after the ownership check
     above, outside any transaction. Cancel only on a definite "nothing
     captured"; anything uncertain refuses with guidance, never "unpaid".
     COD and gateway-less orders have no Razorpay order and are not asked.

     This narrows the lost-callback gap; it cannot close it. A capture that
     lands at Razorpay after this lookup (a payment completing in another tab,
     a bank's late authorization) still meets a cancelled order. That capture
     is recorded by the webhook as a late payment on the refund worklist with a
     `late_payment_captured` alert (`settleCapturedPayment`) — if the webhook
     arrives. Nothing refunds automatically. */
  let unpaid: UnpaidGatewayCheck | undefined;
  if (order.status === "pending_payment") {
    const check = await reconcileWithAttemptSnapshot(order, { context: "cancel", findCaptured: deps.findCaptured });
    if (check.status === "settled" || check.status === "late") throw new Error("PAID_NOT_CANCELLABLE");
    if (check.status === "authorized") throw new Error("PAYMENT_IN_PROGRESS");
    if (check.status !== "not_captured") throw new Error("PAYMENT_STATUS_UNKNOWN");
    unpaid = check;
  }

  await db.$transaction(async (tx) => {
    // The status guard orders cancellation against settlement. A signed attempt
    // can leave the order pending, so validate it under the payment lock too.
    const moved = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: "cancelled", cancelledReason: reason },
    });
    if (moved.count !== 1) throw new Error("NOT_CANCELLABLE");
    if (unpaid) await lockCheckedPaymentAttempts(tx, order.id, unpaid);
    /* Goods on the road are not cancelled from an app; the throw rolls the
       status change back. */
    if (await hasDispatchedShipment(tx, order.id)) throw new Error("NOT_CANCELLABLE");
    await tx.orderStatusEvent.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: "cancelled", note: reason, actorUserId: userId },
    });
    // Restock to the specific warehouse where stock was reserved.
    await releaseOrderInventory(tx, order.id, order.warehouseId);
    await releaseCouponRedemption(tx, order.id);
    await cancelOpenShipments(tx, order.id);
  });
}

/**
 * Copy a past order's items back into the active cart, and say what did not
 * come across: an item no longer sold used to be dropped without a word.
 */
export async function reorder(userId: string, orderNo: string): Promise<ReorderResult> {
  /* Fills a cart, like the cart's own add (lib/services/cart.ts): nothing new
     goes in one while COMMERCE_MODE=catalogue. */
  if (!orderingOpen()) throw new Error(ORDERING_CLOSED);
  const order = await db.order.findFirst({ where: { orderNo, userId }, include: { items: true } });
  if (!order) throw new Error("NOT_FOUND");

  const cart = await db.cart.upsert({ where: { userId }, update: {}, create: { userId } });
  const result: ReorderResult = { added: 0, skipped: [], repriced: [] };
  for (const item of order.items) {
    /* The same test as the cart's own add: what cannot be added there does not
       come in through an old order either. */
    const variant = await db.productVariant.findFirst({
      where: { id: item.variantId, isActive: true, product: { status: "published", AND: [catalogListingWhere()] } },
      select: { productId: true, pricePaise: true, bulkTiers: true },
    });
    if (!variant || (await validateCommercialReadiness(db, variant.productId)).length) {
      result.skipped.push(lineLabel(item));
      continue;
    }
    const line = await db.cartItem.upsert({
      where: { cartId_variantId: { cartId: cart.id, variantId: item.variantId } },
      update: { qty: { increment: item.qty } },
      create: { cartId: cart.id, variantId: item.variantId, qty: item.qty },
    });
    result.added++;
    if (tierPrice(variant.pricePaise, variant.bulkTiers, line.qty).unitPaise !== item.unitPricePaise) result.repriced.push(lineLabel(item));
  }
  return result;
}

export type GatewayCheck = "settled" | "late" | "not_captured" | "authorized" | "unknown" | "unconfigured";

type CheckedPayment = { id: string; callbackPaymentIds: string[] };
export type UnpaidGatewayCheck = { status: "not_captured"; payments: CheckedPayment[] };
type GatewayCheckResult = UnpaidGatewayCheck | { status: Exclude<GatewayCheck, "not_captured"> };
type GatewayCheckOptions = {
  context: "expiry" | "retry" | "cancel" | "admin_cancel" | "admin_check" | "status" | "sweep";
  findCaptured?: (gatewayOrderId: string, callbackPaymentIds: string[]) => Promise<CapturedLookup | null>;
};

/** Call after winning the order status update, before releasing stock or coupon use.
 * PostgreSQL returns the latest committed row after a lock wait. A callback
 * appending an ID to that row then waits until this transaction finishes.
 * Settlement and refunds also acquire the order lock before the payment lock.
 */
export async function lockCheckedPaymentAttempts(tx: Prisma.TransactionClient, orderId: string, check: UnpaidGatewayCheck) {
  const current = await tx.$queryRaw<CheckedPayment[]>`
    SELECT id, callback_payment_ids AS "callbackPaymentIds" FROM payments
    WHERE order_id = ${orderId}::uuid AND gateway = 'razorpay'
      AND gateway_order_id IS NOT NULL AND status <> 'captured'
    ORDER BY id FOR UPDATE`;
  const checked = new Map(check.payments.map((p) => [p.id, p.callbackPaymentIds]));
  if (current.length !== checked.size) throw new Error("PAYMENT_STATUS_UNKNOWN");
  for (const payment of current) {
    const ids = checked.get(payment.id);
    if (!ids || ids.length !== payment.callbackPaymentIds.length ||
        ids.some((id, index) => id !== payment.callbackPaymentIds[index])) {
      throw new Error("PAYMENT_STATUS_UNKNOWN");
    }
  }
}

/**
 * Ask Razorpay whether a pending order was in fact paid, and settle it if so.
 *
 * Used where our own record says "not paid yet" but a lost browser callback or
 * a late webhook may mean otherwise: the payment-window expiry (ISS-074) and a
 * customer's "Complete payment" (E5). One implementation, so the two cannot
 * disagree about what the gateway said.
 *
 *   captured at the order's amount -> settled via `settleCapturedPayment`
 *                                      ("settled", or "late" if the order died
 *                                      meanwhile — recorded for refund there)
 *   captured at another amount     -> alert, "unknown" (never settled)
 *   authorized, capture pending    -> "authorized" (money held: neither paid nor unpaid)
 *   lookup failed / timed out      -> alert, "unknown"
 *   nothing captured               -> "not_captured"
 *   no gateway in this process     -> alert, "unconfigured" — a Razorpay order
 *                                     exists but cannot be asked about. Expiry and
 *                                     cancel leave the order alone; retry offers
 *                                     checkout as before (which itself needs the gateway)
 *
 * Only Razorpay payment rows are asked about: a row from another gateway (the
 * dummy's instantly-settled `dummy_…` orders, COD) has no Razorpay order.
 *
 * The gateway call is made outside any transaction; settlement is its own
 * short compare-and-set transaction, safe against a racing callback/webhook.
 */
export async function reconcileWithGateway(
  order: { id: string; orderNo: string },
  opts: GatewayCheckOptions
): Promise<GatewayCheck> {
  return (await reconcileWithAttemptSnapshot(order, opts)).status;
}

export async function reconcileWithAttemptSnapshot(
  order: { id: string; orderNo: string },
  opts: GatewayCheckOptions
): Promise<GatewayCheckResult> {
  let unconfigured = false;
  const findCaptured =
    opts.findCaptured ?? ((gw, callbackPaymentIds) => getPaymentProvider("razorpay").findCapturedPayment(gw, { callbackPaymentIds }));
  const gatewayPayments = await db.payment.findMany({
    where: { orderId: order.id, gateway: "razorpay", gatewayOrderId: { not: null }, status: { not: "captured" } },
    select: { id: true, gatewayOrderId: true, amountPaise: true, callbackPaymentIds: true },
  });
  for (const p of gatewayPayments) {
    let found: CapturedLookup | null;
    try {
      found = await findCaptured(p.gatewayOrderId!, p.callbackPaymentIds);
    } catch (e) {
      if (e instanceof PaymentConfigError) {
        /* This process cannot ask Razorpay: the order may be paid, and we
           cannot tell. Not left to the startup guard (assertPaymentConfig) —
           the service holds the invariant itself. The alert carries the
           configuration error, which names settings, never their values. */
        if (!unconfigured) {
          triggerAlert(
            `${opts.context}_gateway_unconfigured`,
            "Razorpay is not configured in this process, so a pending Razorpay order could not be checked; left as it is. Set the Razorpay keys for this environment.",
            { orderNo: order.orderNo, configError: e.message }
          );
        }
        unconfigured = true;
        continue;
      }
      captureException(e, { orderNo: order.orderNo, stage: `${opts.context}_gateway_lookup` });
      triggerAlert(
        `${opts.context}_gateway_lookup_failed`,
        "Could not ask the gateway whether a pending order was paid; left pending",
        { orderNo: order.orderNo }
      );
      return { status: "unknown" };
    }
    if (!found) {
      // A callback can arrive during the network round trip. The lookup did not account for that ID.
      const unchanged = await db.payment.count({
        where: { id: p.id, callbackPaymentIds: { equals: p.callbackPaymentIds } },
      });
      if (!unchanged) return { status: "unknown" };
      continue;
    }
    if (found.status === "authorized") return { status: "authorized" };
    if (found.status !== "captured" || !found.gatewayPaymentId) return { status: "unknown" };
    if (found.amountPaise !== p.amountPaise) {
      triggerAlert(
        `${opts.context}_capture_amount_mismatch`,
        "Gateway reports a capture of a different amount; order left pending",
        { orderNo: order.orderNo, expected: p.amountPaise, received: found.amountPaise }
      );
      return { status: "unknown" };
    }
    const outcome = await settleCapturedPayment({
      paymentId: p.id,
      orderId: order.id,
      orderNo: order.orderNo,
      amountPaise: p.amountPaise,
      gatewayPaymentId: found.gatewayPaymentId,
      raw: lookupCaptureRecord(p.gatewayOrderId!, found.gatewayPaymentId, found.amountPaise),
      source: `${opts.context}_check`,
      note: {
        expiry: "Payment captured at Razorpay before the payment window closed (found by the expiry check)",
        retry: "Payment captured at Razorpay; confirmed when the customer returned to pay (found by the gateway check)",
        cancel: "Payment captured at Razorpay; confirmed when the customer asked to cancel, so the order was not cancelled (found by the gateway check)",
        admin_cancel: "Payment captured at Razorpay; confirmed when an admin went to cancel the order, so it was not cancelled (found by the gateway check)",
        admin_check: "Payment captured at Razorpay; confirmed when an admin pressed Check payment (found by the gateway check)",
        status: "Payment captured at Razorpay; confirmed when the customer checked the payment status (found by the gateway check)",
        sweep: "Payment captured at Razorpay after this order was cancelled (found by the scheduled check of cancelled orders)",
      }[opts.context],
    });
    return { status: outcome === "late_recorded" || outcome === "late_already_recorded" ? "late" : "settled" };
  }
  return unconfigured ? { status: "unconfigured" } : { status: "not_captured", payments: gatewayPayments };
}

/** How many stale orders one expiry run takes (ISS-078). */
export const EXPIRY_BATCH_SIZE = 20;
/**
 * How long a claim holds. An order the expiry examined less than this long ago
 * is not claimed again — by this run's successor or by an overlapping run — so
 * two workers do not ask Razorpay about the same order at once, and a worker
 * that died mid-order hands the order back when the lease lapses. Meant to
 * outlast one order's examination: an order has one unsettled Razorpay payment
 * row (created at placement; a second capture is recorded already captured), so
 * one lookup (10 s timeout) plus short transactions. An examination that
 * outlasted it could be repeated by another worker — a second lookup, never a
 * second cancel or release (the cancel is a compare-and-set). Shorter than the
 * 5-minute cron interval, so a blocked order is re-checked on every run that
 * has room for it.
 */
export const EXPIRY_CLAIM_LEASE_MS = 2 * 60 * 1000;
/** A run stops claiming new orders after this long; the rest wait for the next run. */
export const EXPIRY_RUN_BUDGET_MS = 120 * 1000;

/**
 * Automatically cancels stale `pending_payment` orders older than maxAgeMinutes
 * (default 15 mins) and releases their reserved inventory back to qtyOnHand.
 *
 * QUEUE PROGRESS (ISS-078). Some stale orders must stay pending — Razorpay
 * holds an authorized payment, the lookup failed, the amount mismatched, or the
 * gateway is not configured here. Reading "the first 20 stale orders" with no
 * order and no memory let 20 such orders be re-read on every run while every
 * order behind them — including unpaid ones that should release their stock and
 * coupon use — was never reached.
 *
 * Each run now:
 *   1. selects at most EXPIRY_BATCH_SIZE stale pending orders not examined in
 *      the last EXPIRY_CLAIM_LEASE_MS, never-examined first, then the
 *      least-recently examined, then the oldest (`expiryCheckedAt` NULLS FIRST,
 *      `placedAt`, `id`) — one indexed, bounded query;
 *   2. claims each order just before working on it, by a conditional update
 *      that sets `expiryCheckedAt = now` only if nobody claimed it within the
 *      lease (so overlapping runs do not repeat each other's lookups while a
 *      claim holds; a run that loses a claim skips that order);
 *   3. asks the gateway and then cancels or leaves it exactly as before.
 * An order left pending has just had `expiryCheckedAt` set, so it moves behind
 * every order examined less recently.
 *
 * What this establishes (lib/services/__tests__/expiry-queue-progress.test.ts):
 *   - Per run: at most EXPIRY_BATCH_SIZE orders; no new claim once
 *     EXPIRY_RUN_BUDGET_MS has passed (measured from before the selection), so
 *     a run lasts about the budget plus one order's examination (one lookup,
 *     10 s timeout, and its transactions, which have no timeout of their own).
 *   - Progress: a run examines the first order it selected unless an
 *     overlapping run holds that order's claim — even when the budget then
 *     stops it (only a selection query that alone outlasts the budget examines
 *     nothing). An order a run did not reach carries no claim and keeps its
 *     place; the next run starts from it.
 *   - Order: never-examined orders oldest first, then the least recently
 *     claimed. A never-examined order is therefore reached once the
 *     never-examined stale orders placed before it have been examined — orders
 *     that become stale later queue behind it. Blocked orders are re-examined
 *     after their lease, in turn; nothing is cancelled on missing information.
 * The number of RUNS that takes is not fixed. With N claimable orders and none
 * arriving, ceil(N / EXPIRY_BATCH_SIZE) runs suffice only when each run
 * examines a full batch. Fewer per run when:
 *   - the budget runs out — a slow or failing gateway (by arithmetic, not
 *     test: if every lookup hits the 10 s timeout, about a dozen orders fit in
 *     one run; the test shows one per run when each order is slow enough);
 *   - runs overlap — they share the queue: no order is looked up twice while its
 *     claim holds, but together they may examine no more than one run would
 *     (an order with no Razorpay payment is not claimed; both may reach it, and
 *     the compare-and-set cancels it once);
 *   - a worker dies after claiming — the order is not examined, is claimable
 *     again after EXPIRY_CLAIM_LEASE_MS, and its claim counts as an examination:
 *     it goes behind every order examined less recently (it loses its place;
 *     its stock and coupon use are untouched until it is examined);
 *   - new orders become stale — never examined, they go ahead of every order
 *     already examined and left pending (not ahead of an older never-examined one).
 * And runs happen only as often as the scheduler calls the cron route.
 * Stock and coupon use are released exactly once whatever overlaps; a cancel
 * that throws still moves the order to the back (unless that update fails too).
 */
export async function cleanupExpiredPendingOrders(
  maxAgeMinutes = PAYMENT_WINDOW_MINUTES,
  deps: {
    /** Injected in tests; defaults to asking the active Razorpay gateway. */
    findCaptured?: (gatewayOrderId: string) => Promise<CapturedLookup | null>;
    /** Injected in tests to move time; defaults to the wall clock (ms). */
    now?: () => number;
    /** Injected in tests; defaults to EXPIRY_RUN_BUDGET_MS. */
    runBudgetMs?: number;
  } = {}
): Promise<number> {
  const now = deps.now ?? (() => Date.now());
  const runBudgetMs = deps.runBudgetMs ?? EXPIRY_RUN_BUDGET_MS;
  const startedAt = now();
  const cutoff = new Date(startedAt - maxAgeMinutes * 60 * 1000);
  const findCaptured = deps.findCaptured;

  const claimable = (at: number) => ({
    status: "pending_payment" as const,
    placedAt: { lte: cutoff },
    OR: [{ expiryCheckedAt: null }, { expiryCheckedAt: { lt: new Date(at - EXPIRY_CLAIM_LEASE_MS) } }],
  });

  const staleOrders = await db.order.findMany({
    where: claimable(startedAt),
    orderBy: [{ expiryCheckedAt: { sort: "asc", nulls: "first" } }, { placedAt: "asc" }, { id: "asc" }],
    include: {
      items: true,
      /* The Razorpay payments `reconcileWithGateway` would ask about. None means
         there is nothing to ask: the order can only cancel, never block. */
      payments: {
        where: { gateway: "razorpay", gatewayOrderId: { not: null }, status: { not: "captured" } },
        select: { id: true },
      },
    },
    take: EXPIRY_BATCH_SIZE,
  });

  let cancelledCount = 0;

  for (const order of staleOrders) {
    const at = now();
    /* Out of time: stop before claiming — an unclaimed order waits for the next
       run at the front of the queue, not behind a lease. */
    if (at - startedAt > runBudgetMs) break;
    /* Claim it, or leave it to whoever did — needed only where a gateway lookup
       follows (the external, slow, possibly-blocking step). The same statement
       is the round-robin step: examined now, it goes to the back of the queue.
       An order with nothing to ask about goes straight to the compare-and-set
       cancel below, exactly as before; two runs racing it still cancel it once. */
    if (order.payments.length > 0) {
      const claimed = await db.order.updateMany({
        where: { id: order.id, ...claimable(at) },
        data: { expiryCheckedAt: new Date(at) },
      });
      if (claimed.count !== 1) continue;
    }

    /* ISS-074: ask the gateway before cancelling. A capture whose browser
       callback was lost and whose webhook is late exists only at Razorpay;
       cancelling on the local status alone cancelled paid orders. Never cancel
       on missing information ("unknown" waits for the next run), nor while the
       bank holds an authorized payment ("authorized" waits for its capture or
       its release), nor when this process cannot ask Razorpay at all
       ("unconfigured": alerted, left pending — the same rule as a customer's
       cancel). Only a definite "nothing captured" — or an order with no
       Razorpay order to ask about — expires. */
    const found = await reconcileWithAttemptSnapshot(order, { context: "expiry", findCaptured });
    if (found.status !== "not_captured") continue;

    try {
      await db.$transaction(async (tx) => {
        const updated = await tx.order.updateMany({
          where: { id: order.id, status: "pending_payment" },
          data: { status: "cancelled", cancelledReason: "Payment window expired (15 min)" },
        });

        if (updated.count > 0) {
          await lockCheckedPaymentAttempts(tx, order.id, found);
          /* An unpaid order's shipment cannot be dispatched (`advanceShipment`
             refuses), so this holds only for rows from before that guard. The
             throw rolls back; the catch below rotates the order. */
          if (await hasDispatchedShipment(tx, order.id)) throw new Error("SHIPMENT_DISPATCHED");
          await tx.orderStatusEvent.create({
            data: {
              orderId: order.id,
              fromStatus: "pending_payment",
              toStatus: "cancelled",
              note: "Stale pending_payment auto-cancelled after 15 minutes",
            },
          });

          await releaseOrderInventory(tx, order.id, order.warehouseId);
          await releaseCouponRedemption(tx, order.id);
          await cancelOpenShipments(tx, order.id);
          cancelledCount++;
        }
      });
    } catch {
      /* Continue cleanup loop if single order fails — and rotate it, so an order
         whose cancel keeps failing cannot hold a place at the front every run. */
      await db.order
        .updateMany({ where: { id: order.id, status: "pending_payment" }, data: { expiryCheckedAt: new Date(at) } })
        .catch(() => {});
    }
  }

  return cancelledCount;
}

/** A cancelled order is asked about for this long after it was placed. */
export const LATE_CAPTURE_WINDOW_MS = 6 * 60 * 60 * 1000;
/** ...and not more often than this. */
export const LATE_CAPTURE_RECHECK_MS = 30 * 60 * 1000;
/** How many cancelled orders one run asks Razorpay about. */
export const LATE_CAPTURE_BATCH_SIZE = 10;

/**
 * Ask Razorpay about recently cancelled orders, in case one was paid afterwards.
 *
 * Every cancel of a pending online order asks the gateway first, so an order is
 * cancelled only on a definite "nothing captured". But the Razorpay order stays
 * payable: a customer with the payment sheet still open can pay after the
 * cancel. Until 13 Nov 2026 that money was recorded only if Razorpay's webhook
 * arrived — and a webhook lost to an outage, a wrong URL or an exhausted retry
 * left a capture nobody here knew about, on an order that would never ship.
 *
 * This is the second witness. It finds cancelled orders placed within
 * LATE_CAPTURE_WINDOW_MS that still have an unsettled Razorpay payment row, and
 * runs the one shared lookup (`reconcileWithGateway`). A capture is recorded by
 * `settleCapturedPayment` exactly as a late webhook would record it: the
 * payment becomes captured, the order stays cancelled, the alert fires and the
 * payment is on the refund-required list. Nothing is refunded here and no
 * order is revived.
 *
 * Bounded like the expiry: at most LATE_CAPTURE_BATCH_SIZE lookups a run,
 * least-recently-asked first, each order at most once per
 * LATE_CAPTURE_RECHECK_MS (claimed through `expiryCheckedAt`, which the expiry
 * no longer reads once an order has left pending_payment). The run stops at the
 * first lookup that fails or cannot be made, so a gateway outage costs one
 * alert a run, not ten.
 *
 * Not covered: a payment made more than LATE_CAPTURE_WINDOW_MS after placement
 * is still found only by its webhook.
 */
export async function sweepCancelledOrdersForLateCaptures(
  deps: {
    findCaptured?: (gatewayOrderId: string) => Promise<CapturedLookup | null>;
    now?: () => number;
  } = {}
): Promise<{ checked: number; lateCaptures: number }> {
  const at = (deps.now ?? (() => Date.now()))();
  const due = {
    status: "cancelled" as const,
    placedAt: { gte: new Date(at - LATE_CAPTURE_WINDOW_MS) },
    OR: [{ expiryCheckedAt: null }, { expiryCheckedAt: { lt: new Date(at - LATE_CAPTURE_RECHECK_MS) } }],
  };
  const orders = await db.order.findMany({
    where: {
      ...due,
      payments: { some: { gateway: "razorpay", gatewayOrderId: { not: null }, status: { in: ["created", "failed"] } } },
    },
    orderBy: [{ expiryCheckedAt: { sort: "asc", nulls: "first" } }, { placedAt: "asc" }, { id: "asc" }],
    select: { id: true, orderNo: true },
    take: LATE_CAPTURE_BATCH_SIZE,
  });

  let checked = 0;
  let lateCaptures = 0;
  for (const order of orders) {
    const claimed = await db.order.updateMany({ where: { id: order.id, ...due }, data: { expiryCheckedAt: new Date(at) } });
    if (claimed.count !== 1) continue;
    const found = await reconcileWithGateway(order, { context: "sweep", findCaptured: deps.findCaptured });
    checked++;
    if (found === "late") lateCaptures++;
    if (found === "unknown" || found === "unconfigured") break;
  }
  return { checked, lateCaptures };
}
