import "server-only";
import { z } from "zod";
import { generateOrderNumber } from "@/lib/order-number";
import { enqueueOrderConfirmation } from "@/lib/services/order-emails";
import { ORDERING_CLOSED, orderingOpen } from "@/lib/commerce-mode";
import { Prisma } from "@/prisma/generated/client/client";
import { db } from "@/lib/db";
import { SERVICEABLE_WHERE } from "@/lib/serviceable-where";
import { getCartSummary, type CartLine, type CartSummary } from "@/lib/services/cart";
import { assertCheckoutCatalogue } from "@/lib/services/checkout-catalogue";
import { resolveCoupon, redeemCoupon } from "@/lib/services/coupon-eligibility";
import type { CouponRefusal } from "@/lib/coupon-refusal";
import { checkServiceability, lockServiceability } from "@/lib/services/serviceability";
import {
  resolveExpressOption,
  type ExpressOption,
} from "@/lib/services/express-delivery";
import { getPaymentProvider, verifyRazorpaySignature, type PaymentMethodId, type CapturedLookup } from "@/lib/services/payments";
import { computeGst, type GstBreakup } from "@/lib/services/tax";
import { planShipments, createShipmentsForOrder } from "@/lib/services/shipments";
import { recordSystemMovement } from "@/lib/services/inventory-movements";
import { trackEvent, MetricsTracker, captureException, triggerAlert } from "@/lib/observability";
import { SETTING_KEYS, readSetting, parseFlag } from "@/lib/services/settings";
import { assertAccountLive } from "@/lib/services/account-live";

export interface CheckoutTotals {
  subtotalPaise: number;
  deliveryFeePaise: number;
  /**
   * What the 60-minute run would cost and whether it is on offer for this cart
   * and pincode. The service that decides it has existed and been tested since
   * `4b34a90`; nothing asked it until now, so no customer could ever choose it.
   */
  express: ExpressOption;
  /** Whether express was actually applied — and therefore charged. */
  expressChosen: boolean;
  discountPaise: number;
  /**
   * Delivery fee a free-delivery coupon took off (0 when none applied, or when
   * the fee was already 0). Kept apart from `discountPaise`, which is a discount
   * on the goods and therefore changes their GST; waiving delivery does not.
   */
  couponDeliveryWaivedPaise: number;
  /**
   * Why a submitted coupon code was not applied (null when no code was given,
   * or it applied). The totals above are computed without it. The quote says so
   * instead of silently dropping it, and placement refuses on it (E6).
   */
  couponRejection: CouponRefusal | null;
  taxPaise: number;
  gst: GstBreakup;
  totalPaise: number;
  etaMinutes: number | null;
  serviceable: boolean;
  codAllowed: boolean;
  /**
   * GST place of supply: the served city's state when the pincode is served,
   * otherwise the state the caller passed. The address form defaults its state
   * field to Jammu & Kashmir, and a Delhi delivery taxed as intra-J&K would
   * charge CGST + SGST where IGST is due.
   */
  placeOfSupplyState: string | null;
  /**
   * Cart lines the warehouse serving this pincode cannot supply in full, by
   * title. Empty when it can, or when the pincode is not served (that is
   * `serviceable: false`, a different answer). Placement refuses these with
   * OUT_OF_STOCK; the quote says so first, so "Place order" is not offered
   * for an address that cannot be fulfilled (staging, 17 Oct).
   */
  unavailableLines: string[];
  /**
   * The same lines with what the customer needs to decide: how many they asked
   * for and how many this site can have. `unavailableLines` stays for app builds
   * that predate this. While it is not empty the totals describe only what is
   * available, so they are not an amount to pay.
   */
  unavailableItems: UnavailableItem[];
  /**
   * The cart as this address can have it. The cart on its own is priced from the
   * default site's store; a checkout that listed those lines beside this
   * address's total could show a different quantity from the one being bought.
   */
  lines: CartLine[];
}

export interface UnavailableItem {
  itemId: string;
  variantId: string;
  title: string;
  variantName: string;
  unitLabel: string;
  requested: number;
  available: number;
}

/** Lines the pincode's serving warehouse cannot supply in full — the same warehouse and test placement uses. */
async function unavailableAt(pincode: string, cart: CartSummary): Promise<UnavailableItem[]> {
  if (cart.lines.length === 0) return [];
  const served = await db.serviceablePincode.findFirst({ where: { pincode, ...SERVICEABLE_WHERE }, select: { warehouseId: true } });
  if (!served?.warehouseId) return [];
  const stock = await db.inventory.findMany({
    where: { warehouseId: served.warehouseId, variantId: { in: cart.lines.map((l) => l.variantId) } },
    select: { variantId: true, qtyOnHand: true, qtyReserved: true },
  });
  const free = new Map(stock.map((r) => [r.variantId, Math.max(0, r.qtyOnHand - r.qtyReserved)]));
  return cart.lines
    .map((l) => ({
      itemId: l.itemId,
      variantId: l.variantId,
      title: l.title,
      variantName: l.variantName,
      unitLabel: l.unitLabel,
      /* Never more than the cart priced: stock refilled between that read and this
         one cannot make unpriced units payable. A fresh cart prices them. */
      requested: Math.max(l.requestedQty ?? l.qty, l.qty),
      available: l.inStock ? Math.min(l.qty, free.get(l.variantId) ?? 0) : 0,
    }))
    .filter((l) => l.available < l.requested);
}

/** Compute totals for a cart against a delivery pincode and optional coupon code. */
export async function computeTotals(
  cart: CartSummary,
  pincode: string,
  deliveryState?: string | null,
  couponCode?: string | null,
  /**
   * Who is buying. Optional because a signed-out preview has no identity, but
   * the per-customer coupon rules — perUserLimit, firstNOrders — cannot be
   * checked without it, so placement always passes it.
   */
  userId?: string | null,
  /**
   * Whether the customer asked for the 60-minute run.
   *
   * Requested, not granted. The option is re-resolved here rather than trusted
   * from the client for the same reason the price is: a browser must not be
   * able to name what it pays. Asking for express when it is not on offer
   * quietly gets standard, at the standard price.
   */
  wantsExpress = false
): Promise<CheckoutTotals> {
  const svc = await checkServiceability(pincode);
  const supplyState = svc.state ?? deliveryState ?? null;
  const qualifiesFree = cart.qualifiesFreeDelivery;
  let deliveryFeePaise = qualifiesFree ? 0 : svc.deliveryFeePaise ?? 0;
  let discountPaise = 0;
  let couponDeliveryWaivedPaise = 0;
  let couponRejection: CouponRefusal | null = null;

  /* `cart.subtotalPaise` counts only what is in stock, so everything derived line
     by line must too: an unavailable line's GST used to be added to a subtotal
     that did not contain the line, and to take a share of the discount. */
  const pricedLines = cart.lines.filter((l) => l.inStock);
  const unavailableItems = await unavailableAt(pincode, cart);

  const express = await resolveExpressOption(
    pricedLines.map((l) => ({
      variantId: l.variantId,
      productId: l.productId,
      categoryIsBulk: l.categoryIsBulk,
      deliverySpeed: l.deliverySpeed,
    })),
    pincode
  );

  /* Charged on top, and NOT waived by the free-delivery threshold.
   *
   * That threshold is the owner's setting (`delivery.free_threshold_paise`,
   * absent until they enter a figure — ISS-030) and it zeroes the *standard*
   * fee only. Express is a paid upgrade the customer asked for; nothing the
   * owner has said suggests that clearing the threshold makes a sixty-minute
   * delivery free, and inventing that would give away the one delivery service
   * that costs real money to run. Flagged rather than assumed either way. */
  const expressChosen = wantsExpress && express.available && express.feePaise !== null;
  if (expressChosen) deliveryFeePaise += express.feePaise!;

  if (couponCode?.trim()) {
    /* Eligibility moved into resolveCoupon so that usageLimit, perUserLimit
       and firstNOrders are actually enforced. They had been on the model and
       on the console screen since the beginning and checked nowhere, which made
       "one per customer" a decoration. */
    const decision = await resolveCoupon({
      code: couponCode,
      subtotalPaise: cart.subtotalPaise,
      userId: userId ?? null,
    });
    const coupon = decision.ok ? decision.coupon : null;
    if (!decision.ok) couponRejection = decision.reason;

    if (coupon) {
      if (coupon.type === "flat") {
        /* Never more than the goods: every line clamps at zero below, so a
           larger figure was never taken off — yet it was recorded on the order
           and the redemption and shown as "a coupon saving of ₹X". */
        discountPaise = Math.min(coupon.value, cart.subtotalPaise);
      } else if (coupon.type === "percent") {
        const rawDiscount = Math.round((cart.subtotalPaise * coupon.value) / 100);
        discountPaise = coupon.maxDiscountPaise
          ? Math.min(rawDiscount, coupon.maxDiscountPaise)
          : rawDiscount;
      } else if (coupon.type === "free_delivery") {
        /* Recorded, so placement can spend the coupon. It used to waive the fee
           and leave no trace: no couponCode on the order, no redemption — so its
           usage and per-customer limits never bound anything (E6). */
        couponDeliveryWaivedPaise = deliveryFeePaise;
        deliveryFeePaise = 0;
      }
    }
  }

  // Calculate line-level inclusive totals and extract GST per line
  let remainingDiscount = discountPaise;
  let totalTaxableValuePaise = 0;
  let totalTaxPaise = 0;
  let totalCgstPaise = 0;
  let totalSgstPaise = 0;
  let totalIgstPaise = 0;

  const linesCount = pricedLines.length;
  pricedLines.forEach((line, idx) => {
    const lineSubtotal = line.lineTotalPaise;
    let lineDiscount = 0;
    if (cart.subtotalPaise > 0) {
      if (idx === linesCount - 1) {
        lineDiscount = remainingDiscount;
      } else {
        lineDiscount = Math.round((lineSubtotal * discountPaise) / cart.subtotalPaise);
        remainingDiscount -= lineDiscount;
      }
    }
    const lineInclusiveTotal = Math.max(0, lineSubtotal - lineDiscount);
    const lineGst = computeGst(lineInclusiveTotal, supplyState, line.tax);

    totalTaxPaise += lineGst.taxPaise;
    totalCgstPaise += lineGst.cgstPaise;
    totalSgstPaise += lineGst.sgstPaise;
    totalIgstPaise += lineGst.igstPaise;
    totalTaxableValuePaise += (lineInclusiveTotal - lineGst.taxPaise);
  });

  const totalPaise = Math.max(0, totalTaxableValuePaise + totalTaxPaise + deliveryFeePaise);

  return {
    subtotalPaise: totalTaxableValuePaise, // exclusive subtotal
    deliveryFeePaise,
    express,
    expressChosen,
    discountPaise, // total discount
    couponDeliveryWaivedPaise,
    couponRejection,
    taxPaise: totalTaxPaise,
    gst: {
      ratePct: totalTaxableValuePaise > 0 ? Math.round((totalTaxPaise * 100) / totalTaxableValuePaise) : 18,
      hsn: linesCount === 1 ? (pricedLines[0]?.tax?.hsn ?? "7308") : "MULTIPLE",
      taxPaise: totalTaxPaise,
      cgstPaise: totalCgstPaise,
      sgstPaise: totalSgstPaise,
      igstPaise: totalIgstPaise,
      intraState: totalIgstPaise === 0,
    },
    totalPaise,
    etaMinutes: svc.etaMinutes,
    serviceable: svc.serviceable,
    placeOfSupplyState: supplyState,
    unavailableLines: unavailableItems.map((l) => l.title),
    unavailableItems,
    lines: cart.lines,
    /*
       Two gates, and both must open.

       The pincode gate has always been here: some areas we will not send cash
       to. The second is new — cash on delivery is switched off at the business
       level until the owner turns it on in the console, because collecting cash
       needs drivers, a float, a handover record and a reconciliation process,
       and none of those exist yet (see the COD cash ops screen).

       Defaulting to off is the safe direction. An unconfigured system that
       offers to take cash has promised something nobody can fulfil at the gate.
    */
    codAllowed: svc.codAllowed && parseFlag(await readSetting(SETTING_KEYS.codEnabled)),
  };
}

export interface PlaceOrderResult {
  orderNo: string;
  /** The order's status when this call returned. On an idempotent replay it is the
   *  stored order's *current* status, which may have moved on since the first call. */
  status: string;
  requiresPaymentConfirmation: boolean;
  gatewayOrderId?: string | null;
  amountPaise?: number;
  /** When the order was placed — the payment window runs from here (lib/payment-window.ts). */
  placedAt?: Date;
  /** True when this is an idempotent replay of an existing order (no new order was created). */
  replayed?: boolean;
}

/* What an idempotent replay needs to hand back. */
const REPLAY_SELECT = {
  orderNo: true,
  status: true,
  totalPaise: true,
  placedAt: true,
  payments: { orderBy: { createdAt: "desc" }, take: 1, select: { gatewayOrderId: true, amountPaise: true } },
} satisfies Prisma.OrderSelect;

/**
 * The same answer the first call gave, for an order found by its idempotency
 * key. An order still awaiting payment carries its Razorpay order again:
 * without it the client read the replay as a COD/test order and went to the
 * confirmation page for an order nobody had paid for (closure-loop review).
 * `retryOrderPayment` hands back the same thing.
 */
function replayResult(existing: Prisma.OrderGetPayload<{ select: typeof REPLAY_SELECT }>): PlaceOrderResult {
  const awaiting = existing.status === "pending_payment";
  const payment = existing.payments[0];
  return {
    orderNo: existing.orderNo,
    status: existing.status,
    requiresPaymentConfirmation: awaiting,
    placedAt: existing.placedAt,
    replayed: true,
    ...(awaiting && payment?.gatewayOrderId
      ? { gatewayOrderId: payment.gatewayOrderId, amountPaise: payment.amountPaise ?? existing.totalPaise }
      : {}),
  };
}

/**
 * Create an order from the user's cart. Validates stock, snapshots prices,
 * reserves/decrements inventory, records payment, clears the cart — all in a
 * transaction. Guest checkout is not allowed (auth enforced by caller).
 */
export async function placeOrder(params: {
  userId: string;
  addressId: string;
  paymentMethod: PaymentMethodId;
  notes?: string;
  idempotencyKey?: string;
  /**
   * The coupon the customer applied at checkout. Previously this never reached
   * here: the UI showed a discounted total from validateCoupon and then placed
   * the order without it, so the customer saw one price and was charged
   * another. The code is re-validated server-side below — the client is never
   * trusted for a discount. (ISS-011)
   */
  couponCode?: string | null;
  /**
   * Where to send this order's confirmation, when the account has no email.
   *
   * Trimmed and shape-checked by the caller. Stored on the order's address
   * snapshot, never on the user — see OrderAddressSnapshot for why.
   */
  contactEmail?: string | null;
  /**
   * Whether the customer chose the 60-minute run at checkout.
   *
   * Same treatment as the coupon directly above, and for the same reason: the
   * UI showing an express price and the order being placed without it would
   * charge one thing and display another. `computeTotals` re-resolves whether
   * express is genuinely on offer, so asking for it when it is not quietly
   * gets standard at the standard price.
   */
  wantsExpress?: boolean;
  /**
   * The total the customer was shown when they pressed "place order" (E8).
   *
   * The server prices the cart it holds, and a cart is shared by every tab and
   * window: a quantity changed in another window, a guest basket merged at
   * sign-in, a line clamped to stock — any of these after the quote, and the
   * order used to be placed (for COD, confirmed) at a figure this page never
   * showed. When given and different from the recomputed total, placement stops
   * before any gateway order, stock or coupon write; the page re-reads the cart
   * and re-quotes. Optional: callers that do not send it keep their behaviour.
   */
  expectedTotalPaise?: number;
}): Promise<PlaceOrderResult> {
  /* COMMERCE_MODE=catalogue: no order from any surface (lib/commerce-mode.ts). */
  if (!orderingOpen()) throw new Error(ORDERING_CLOSED);
  const metric = new MetricsTracker("checkout-service");
  const { userId, addressId, paymentMethod, notes, idempotencyKey, couponCode, contactEmail, wantsExpress, expectedTotalPaise } =
    params;

  trackEvent("checkout_started", { paymentMethod });

  if (idempotencyKey) {
    const existing = await db.order.findFirst({
      where: { idempotencyKey, userId },
      select: REPLAY_SELECT,
    });
    if (existing) {
      metric.end("place_order_idempotent_duplicate");
      return replayResult(existing);
    }
  }

  const address = await db.address.findFirst({
    where: { id: addressId, userId, deletedAt: null },
  });
  if (!address) {
    metric.end("place_order_address_not_found");
    throw new Error("ADDRESS_NOT_FOUND");
  }

  const cart = await getCartSummary(userId, null, { pincode: address.pincode });
  if (cart.lines.length === 0) {
    metric.end("place_order_cart_empty");
    throw new Error("CART_EMPTY");
  }

  const totals = await computeTotals(
    cart,
    address.pincode,
    address.state,
    couponCode,
    userId,
    wantsExpress
  );
  if (!totals.serviceable) {
    metric.end("place_order_pincode_unserviceable");
    throw new Error("PINCODE_UNSERVICEABLE");
  }
  if (paymentMethod === "cod" && !totals.codAllowed) {
    metric.end("place_order_cod_unavailable");
    throw new Error("COD_UNAVAILABLE");
  }

  /* Something in the basket cannot be supplied in full at this site. The summary
     prices the smaller quantity, so without this the order would be placed for
     fewer than the customer asked for (or fail after a gateway order existed).
     First, because it also changes the total and the coupon: it is the reason. */
  if (totals.unavailableItems.length > 0) {
    metric.end("place_order_out_of_stock");
    throw new Error(`OUT_OF_STOCK:${totals.unavailableLines.join(", ")}`);
  }

  /* E6: a coupon the customer applied no longer qualifies (expired, switched
     off, claimed out, or the basket changed). It used to be dropped here and the
     order placed at the higher total — a price the customer had not seen. Stop
     instead, before any gateway order, stock or coupon write; the client
     re-quotes without it and the customer decides. A replay of an order already
     created never reaches this line (the idempotency check above returns it). */
  if (couponCode?.trim() && totals.couponRejection) {
    metric.end("place_order_coupon_not_applicable", { reason: totals.couponRejection });
    throw new Error(`COUPON_NOT_APPLICABLE:${totals.couponRejection}`);
  }

  /* E8: the cart (or its price) moved since the page's quote. After the coupon
     check, so a dropped coupon keeps its own, more specific message. */
  if (expectedTotalPaise !== undefined && expectedTotalPaise !== totals.totalPaise) {
    metric.end("place_order_total_changed");
    throw new Error("TOTAL_CHANGED");
  }

  const warehouse = await db.serviceablePincode.findFirst({
    where: { pincode: address.pincode, ...SERVICEABLE_WHERE },
    select: { warehouseId: true },
  });

  // The warehouse must resolve before we touch the gateway. Creating a gateway
  // order we already know cannot be fulfilled leaves an avoidable orphan behind.
  if (!warehouse?.warehouseId) {
    metric.end("place_order_pincode_unserviceable");
    throw new Error("PINCODE_UNSERVICEABLE");
  }
  const warehouseId = warehouse.warehouseId;

  const provider = getPaymentProvider(paymentMethod);
  const isCod = paymentMethod === "cod";
  /* A coupon is spent only when it changed what is charged — a goods discount,
     or a delivery fee it waived. One that took nothing off costs nothing. */
  const couponTookEffect = totals.discountPaise > 0 || totals.couponDeliveryWaivedPaise > 0;

  // ISS-003 — the gateway call happens BEFORE the transaction opens. For Razorpay
  // this is an outbound HTTPS request; running it inside `db.$transaction` held a
  // pooled connection and an open transaction across arbitrary network latency,
  // which exhausts the pool under concurrent checkout and takes down the whole
  // application rather than just checkout.
  //
  // If the transaction below then fails, the gateway order is orphaned — which is
  // harmless: it is never captured and expires on the gateway's side. A held
  // connection is not harmless.
  /* The order number is chosen before the gateway order so Razorpay's `receipt`
     carries it (it used to be the literal "pending" on every order, so the
     dashboard could not be searched by order number). */
  const orderNo = generateOrderNumber();
  const payResult = await provider.createOrder({
    orderId: orderNo,
    amountPaise: totals.totalPaise,
  });
  const gatewayOrderId = payResult.gatewayOrderId;

  let order;
  try {
    order = await db.$transaction(async (tx) => {
      /* First, so an account deletion running now either sees this order (and
         refuses) or has already happened (and this throws ACCOUNT_DELETED). */
      await assertAccountLive(tx, userId);
      await lockServiceability(tx, address.pincode, warehouseId);
      await assertCheckoutCatalogue(tx, cart.lines);
      // Prepare line items with full financial snapshots
      let remainingDiscount = totals.discountPaise;
      const orderItemsData = cart.lines.map((l, idx) => {
        const lineSubtotal = l.lineTotalPaise;
        let lineDiscount = 0;
        if (cart.subtotalPaise > 0) {
          if (idx === cart.lines.length - 1) {
            lineDiscount = remainingDiscount;
          } else {
            lineDiscount = Math.round((lineSubtotal * totals.discountPaise) / cart.subtotalPaise);
            remainingDiscount -= lineDiscount;
          }
        }
        const lineInclusiveTotal = Math.max(0, lineSubtotal - lineDiscount);
        /* An order records a confirmed rate or is not placed. */
        if (!l.tax) throw new Error(`OUT_OF_STOCK:${l.title}`);
        const lineGst = computeGst(lineInclusiveTotal, totals.placeOfSupplyState ?? address.state, l.tax);
        const taxableValuePaise = lineInclusiveTotal - lineGst.taxPaise;

        return {
          variantId: l.variantId,
          title: l.title,
          variantName: l.variantName,
          imageUrl: l.imageUrl,
          unitPricePaise: l.unitPricePaise,
          appliedTierMinQty: l.appliedTierMinQty,
          qty: l.qty,
          lineTotalPaise: lineSubtotal,
          subtotalPaise: lineSubtotal,
          discountPaise: lineDiscount,
          taxableValuePaise,
          cgstPaise: lineGst.cgstPaise,
          sgstPaise: lineGst.sgstPaise,
          igstPaise: lineGst.igstPaise,
          gstRate: new Prisma.Decimal(lineGst.ratePct),
          hsnCode: lineGst.hsn,
          totalPaise: lineInclusiveTotal,
        };
      });

      const created = await tx.order.create({
        // The created line ids are needed to attach shipment items below.
        include: { items: { select: { id: true, variantId: true } } },
        data: {
          orderNo,
          idempotencyKey: idempotencyKey ?? null,
          userId,
          address: {
            label: address.label,
            name: address.name,
            phone: address.phone,
            /* Only when one was given. An absent key reads exactly as it did
               before for the accounts that carry an email of their own. */
            ...(contactEmail ? { email: contactEmail } : {}),
            line1: address.line1,
            line2: address.line2,
            landmark: address.landmark,
            accessNote: address.accessNote,
            latitude: address.latitude,
            longitude: address.longitude,
            placeId: address.placeId,
            /* Google's pincode for the pin; differing from `pincode` is a mismatch for ops. */
            pinPincode: address.pinPincode,
            city: address.city,
            state: address.state,
            pincode: address.pincode,
          },
          status: isCod || payResult.settled ? "confirmed" : "pending_payment",
          paymentMethod: (paymentMethod === "razorpay-test" || paymentMethod === "razorpay-live") ? "razorpay" : paymentMethod,
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          // Record which coupon produced the discount. The column existed but was
          // never written, so a discounted order carried no trace of why. (ISS-011)
          couponCode: couponTookEffect ? couponCode?.trim().toUpperCase() ?? null : null,
          /* E7: what the customer chose, as the server granted it. */
          expressFeePaise: totals.expressChosen ? totals.express.feePaise : null,
          taxPaise: totals.taxPaise,
          deliveryFeePaise: totals.deliveryFeePaise,
          totalPaise: totals.totalPaise,
          etaMinutes: totals.etaMinutes,
          warehouseId,
          notes: notes || null,
          items: {
            create: orderItemsData,
          },
          payments: {
            create: {
              gateway: (paymentMethod === "razorpay-test" || paymentMethod === "razorpay-live") ? "razorpay" : paymentMethod,
              gatewayOrderId: payResult.gatewayOrderId,
              gatewayPaymentId: payResult.gatewayPaymentId,
              amountPaise: totals.totalPaise,
              status: isCod ? "created" : payResult.settled ? "captured" : "created",
              signatureVerified: payResult.settled,
            },
          },
          statusEvents: {
            create: {
              toStatus: isCod || payResult.settled ? "confirmed" : "pending_payment",
              note: "Order placed",
              actorUserId: userId,
            },
          },
        },
      });

      /* An order confirmed at placement (COD, or the dummy gateway) queues its
         confirmation here, in the order's own transaction (audit F2). */
      if (created.status === "confirmed") await enqueueOrderConfirmation(tx, created.id);

      /* Spend the coupon inside the same transaction as the order.
       *
       * resolveCoupon() decided this coupon was usable, but that check and this
       * write are separate statements — two orders in the same instant both
       * passed it. This is where the limit is actually taken, atomically, and
       * where losing the race means the order does not get the discount rather
       * than the shop giving away one more than it agreed to (ISS-066).
       *
       * A refusal fails the order rather than silently repricing it. The
       * customer was shown a total including this discount; charging them a
       * different one because a counter moved is worse than telling them the
       * code ran out. */
      if (couponTookEffect && couponCode) {
        const spent = await tx.coupon.findFirst({
          where: { code: couponCode.trim().toUpperCase() },
          select: { id: true },
        });
        if (spent) {
          const redemption = await redeemCoupon(tx, {
            couponId: spent.id,
            userId,
            orderId: created.id,
            /* What it took off: goods discount, or the delivery fee it waived. */
            discountPaise: totals.discountPaise + totals.couponDeliveryWaivedPaise,
          });
          if (!redemption.ok) throw new Error(`COUPON_UNAVAILABLE:${redemption.reason}`);
        }
      }

      // Atomic, race-free stock decrement
      for (const line of cart.lines) {
        const sold = await tx.$executeRaw`
          UPDATE inventory SET qty_on_hand = qty_on_hand - ${line.qty}
          WHERE variant_id = ${line.variantId}::uuid AND warehouse_id = ${warehouseId}::uuid
            AND qty_on_hand - qty_reserved >= ${line.qty}
        `;
        if (sold === 0) throw new Error(`OUT_OF_STOCK:${line.title}`);
        await recordSystemMovement(tx, {
          variantId: line.variantId,
          warehouseId,
          qtyDelta: -line.qty,
          reason: "sold",
          orderId: created.id,
          note: created.orderNo,
        });
      }

      // Split the order into physically separate deliveries.
      //
      // Inside the transaction on purpose: an order must never exist without its
      // shipments, or the dispatch board would have nothing to work and the
      // customer would have been shown a split that was not recorded.
      //
      // A cart holds one row per variant, so variantId identifies a line uniquely.
      const orderItemIdByRef: Record<string, string> = {};
      for (const item of created.items) orderItemIdByRef[item.variantId] = item.id;

      await createShipmentsForOrder(tx, {
        orderId: created.id,
        warehouseId,
        orderItemIdByRef,
        planned: planShipments(
          cart.lines.map((l) => ({
            ref: l.variantId,
            qty: l.qty,
            categoryIsBulk: l.categoryIsBulk,
            deliverySpeed: l.deliverySpeed,
            onExpressRun: totals.expressChosen && totals.express.eligibleVariantIds.includes(l.variantId),
          }))
        ),
      });

      // Clear the cart
      const dbCart = await tx.cart.findUnique({ where: { userId } });
      if (dbCart) await tx.cartItem.deleteMany({ where: { cartId: dbCart.id } });

      return created;
    });
    
    trackEvent("order_created", { orderNo: order.orderNo, totalPaise: totals.totalPaise });
    metric.end("place_order_success", { orderNo: order.orderNo });
  } catch (e) {
    captureException(e, { userId, paymentMethod });
    metric.end("place_order_failed");
    if (
      idempotencyKey &&
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      const existing = await db.order.findFirst({
        where: { idempotencyKey, userId },
        select: REPLAY_SELECT,
      });
      if (existing) {
        return replayResult(existing);
      }
    }
    throw e;
  }

  return {
    orderNo: order.orderNo,
    status: order.status,
    requiresPaymentConfirmation: order.status === "pending_payment",
    gatewayOrderId,
    amountPaise: totals.totalPaise,
    placedAt: order.placedAt,
  };
}

/** Only authenticated gateway lookups and signed capture webhooks write these records. */
const storedCapture = z.union([
  z.object({ verifiedCapture: z.object({ orderId: z.string(), paymentId: z.string(), amount: z.number(), currency: z.literal("INR") }) })
    .transform(({ verifiedCapture }) => verifiedCapture),
  z.object({
    event: z.enum(["payment.captured", "order.paid"]),
    payload: z.object({ payment: z.object({ entity: z.object({
      id: z.string(), order_id: z.string(), amount: z.number(), currency: z.literal("INR"), status: z.literal("captured").optional(),
    }) }) }),
  }).transform(({ payload: { payment: { entity } } }) => ({ orderId: entity.order_id, paymentId: entity.id, amount: entity.amount })),
]);

export function lookupCaptureRecord(orderId: string, paymentId: string, amount: number) {
  return { verifiedCapture: { orderId, paymentId, amount, currency: "INR" } };
}

export type CallbackCaptureLookup = (orderId: string, paymentId: string) => Promise<CapturedLookup | null>;

/** Checkout's signature authenticates the two IDs. Only the gateway can establish capture. */
export async function confirmOnlinePayment(params: {
  userId: string;
  orderNo: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  signature: string;
}, findCaptured: CallbackCaptureLookup = (orderId, paymentId) => getPaymentProvider("razorpay").findCapturedPayment(orderId, { paymentId })
): Promise<{ ok: boolean; reason?: "late_payment" | "checking" }> {
  const { userId, orderNo, razorpayOrderId, razorpayPaymentId, signature } = params;

  if (!verifyRazorpaySignature({ razorpayOrderId, razorpayPaymentId, signature })) {
    return { ok: false };
  }

  const payment = await db.payment.findFirst({
    where: { gateway: "razorpay", gatewayOrderId: razorpayOrderId, order: { orderNo, userId } },
    select: { id: true, orderId: true, amountPaise: true },
  });
  if (!payment) return { ok: false };

  // This UPDATE takes the payment row lock shared with unpaid cancellation.
  // It commits the signed attempt before the provider call starts.
  await db.payment.updateMany({
    where: {
      id: payment.id, status: { in: ["created", "authorized", "failed"] },
      NOT: { callbackPaymentIds: { has: razorpayPaymentId } },
    },
    data: { callbackPaymentIds: { push: razorpayPaymentId } },
  });

  let capture: CapturedLookup | null = null;
  try {
    capture = await findCaptured(razorpayOrderId, razorpayPaymentId);
  } catch (e) {
    captureException(e, { orderNo, stage: "callback_gateway_lookup" });
  }
  if (capture?.status !== "captured" ||
      capture.gatewayPaymentId !== razorpayPaymentId ||
      capture.amountPaise !== payment.amountPaise) {
    // A webhook or reconciliation may have committed while the lookup was in flight.
    const known = await db.payment.findFirst({
      where: {
        orderId: payment.orderId, gatewayPaymentId: razorpayPaymentId, amountPaise: payment.amountPaise,
        signatureVerified: true, status: { in: ["captured", "refunded"] },
      },
      select: { raw: true, order: { select: { status: true } } },
    });
    const proof = storedCapture.safeParse(known?.raw);
    if (known && known.order.status !== "pending_payment" && proof.success && proof.data.orderId === razorpayOrderId &&
        proof.data.paymentId === razorpayPaymentId && proof.data.amount === payment.amountPaise) {
      return isDeadOrder(known.order.status) ? { ok: false, reason: "late_payment" } : { ok: true };
    }
    return { ok: false, reason: "checking" };
  }

  const outcome = await settleCapturedPayment({
    paymentId: payment.id,
    orderId: payment.orderId,
    orderNo,
    amountPaise: payment.amountPaise,
    gatewayPaymentId: razorpayPaymentId,
    raw: lookupCaptureRecord(razorpayOrderId, razorpayPaymentId, capture.amountPaise),
    source: "client",
  });
  // Captured funds on a closed order remain on the existing refund worklist.
  if (outcome === "late_recorded" || outcome === "late_already_recorded") {
    return { ok: false, reason: "late_payment" };
  }
  return { ok: true };
}

/** Order states a payment can no longer confirm. */
export const DEAD_ORDER_STATES = ["cancelled", "refund_initiated", "refunded"] as const;
export function isDeadOrder(status: string): boolean {
  return (DEAD_ORDER_STATES as readonly string[]).includes(status);
}

/* What the customer is told when their payment lands on an expired order —
   kept import-free in lib/payment-window.ts so the order page can say it too. */
export { LATE_PAYMENT_MESSAGE } from "@/lib/payment-window";

export type SettleOutcome =
  | "confirmed"
  | "already_confirmed"
  | "late_recorded"
  | "late_already_recorded"
  | "duplicate_recorded";

/**
 * Apply a *verified* Razorpay capture to a payment and its order — the single
 * place both the client callback and the webhook go through, so the two cannot
 * disagree about what a capture means.
 *
 * The caller has verified capture, gateway identifiers, amount and currency
 * using the gateway API or a signed capture event. This function owns state.
 *
 *   order pending_payment  -> confirmed, payment captured        ("confirmed")
 *   order already confirmed+ -> payment marked captured if it was
 *                               not yet; nothing else moves      ("already_confirmed")
 *   order cancelled/refund*  -> payment marked captured, order NOT
 *                               resurrected, an explicit event and
 *                               an alert are raised              ("late_recorded")
 *   the same late capture again                                  ("late_already_recorded")
 *
 * Every transition is a compare-and-set in one transaction, so a callback, a
 * webhook and a retry racing each other produce exactly one status event.
 * Money that arrived is never dropped: the payment row says `captured` even
 * when the order cannot be fulfilled. That pair (payment captured, order
 * cancelled) IS the refund-required state; see `listCapturedPaymentsOnDeadOrders`.
 *
 * No refund is initiated or claimed here. Refunding is the owner's policy
 * (ISS-025) and needs Razorpay account decisions.
 */
export async function settleCapturedPayment(params: {
  paymentId: string;
  orderId: string;
  orderNo: string;
  amountPaise: number;
  gatewayPaymentId: string | null;
  eventId?: string | null;
  raw?: Prisma.InputJsonValue;
  /** "*_check": found by asking the gateway — at the payment-window expiry
      (ISS-074), when the customer returns to pay, asks to cancel (E5), or checks the payment status. */
  source: "client" | "webhook" | "expiry_check" | "retry_check" | "cancel_check" | "admin_cancel_check" | "admin_check_check" | "status_check" | "sweep_check";
  note?: string;
}): Promise<SettleOutcome> {
  const { paymentId, orderId, orderNo, amountPaise, gatewayPaymentId, eventId, raw, source, note } = params;

  const captured = {
    status: "captured" as const,
    ...(gatewayPaymentId ? { gatewayPaymentId } : {}),
    ...(eventId ? { gatewayEventId: eventId } : {}),
    signatureVerified: true,
    ...(raw !== undefined ? { raw } : {}),
  };

  const outcome = await db.$transaction(async (tx): Promise<SettleOutcome> => {
    /* Lock the order (NO KEY UPDATE still lets a refund row's foreign-key check
       on it through), then the payment, in that order — the same order as the
       refund writers — so a capture replay and a refund completing cannot
       interleave. A refund is final: the capture evidence that preceded it,
       replayed by the client or redelivered by Razorpay under a new event id,
       must not put the payment back to `captured` (audit F1). A *different*
       capture falls through and is recorded below. */
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    const prior = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { status: true, gatewayPaymentId: true } });
    if (prior.status === "refunded" && (!gatewayPaymentId || prior.gatewayPaymentId === gatewayPaymentId)) {
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      return isDeadOrder(order.status) ? "late_already_recorded" : "already_confirmed";
    }
    const moved = await tx.order.updateMany({
      where: { id: orderId, status: "pending_payment" },
      data: { status: "confirmed" },
    });
    if (moved.count === 1) {
      await tx.payment.updateMany({ where: { id: paymentId }, data: captured });
      await tx.orderStatusEvent.create({
        data: {
          orderId,
          fromStatus: "pending_payment",
          toStatus: "confirmed",
          note: note ?? (source === "webhook" ? "Razorpay webhook: payment captured" : "Payment verified"),
        },
      });
      /* The one pending→confirmed transition, whichever of callback, webhook or
         gateway check gets here first; the queue row is unique per order. */
      await enqueueOrderConfirmation(tx, orderId);
      return "confirmed";
    }

    const current = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    /* First writer wins: a payment already `captured` keeps its payment id;
       a `refunded` one stays refunded. */
    const first = await tx.payment.updateMany({
      where: { id: paymentId, status: { notIn: ["captured", "refunded"] } },
      data: captured,
    });

    /* A *different* capture for a payment that is already captured: Razorpay
       took a second payment against the same Razorpay order (two checkout
       windows, or a retry while the first callback was lost). Answering
       "already confirmed" dropped that money without a trace (E5). It gets its
       own captured row — the ledger then holds both — and one timeline event.
       The order row is locked so concurrent reports of it record it once. */
    if (first.count === 0 && gatewayPaymentId) {
      const existing = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { gateway: true, gatewayPaymentId: true },
      });
      if (existing.gatewayPaymentId && existing.gatewayPaymentId !== gatewayPaymentId) {
        /* Already recorded, and possibly refunded since: the same money, not new money. */
        const known = await tx.payment.findFirst({
          where: { orderId, gatewayPaymentId, status: { in: ["captured", "refunded"] } },
          select: { id: true },
        });
        if (known) return isDeadOrder(current.status) ? "late_already_recorded" : "already_confirmed";
        await tx.payment.create({
          data: {
            orderId,
            gateway: existing.gateway,
            amountPaise,
            ...captured,
            ...(raw === undefined ? { raw: { source, secondCaptureOf: existing.gatewayPaymentId } } : {}),
          },
        });
        await tx.orderStatusEvent.create({
          data: {
            orderId,
            fromStatus: current.status,
            toStatus: current.status,
            note: `A second payment (${gatewayPaymentId}) was received for this order, which had already been paid (${existing.gatewayPaymentId}). Under review for refund.`,
          },
        });
        return isDeadOrder(current.status) ? "late_recorded" : "duplicate_recorded";
      }
    }

    if (isDeadOrder(current.status)) {
      if (first.count === 0) return "late_already_recorded";
      await tx.orderStatusEvent.create({
        data: {
          orderId,
          fromStatus: current.status,
          toStatus: current.status,
          note: "Payment received after this order expired. Under review for refund.",
        },
      });
      return "late_recorded";
    }
    return "already_confirmed";
  });

  if (outcome === "confirmed") {
    trackEvent("payment_success", { orderNo, gatewayPaymentId, source });
  } else if (outcome === "late_recorded") {
    /* Loud on purpose. This is a customer's money against an order we cancelled. */
    triggerAlert(
      "late_payment_captured",
      "Payment captured for an order that was already cancelled — refund/reconciliation required",
      { orderNo, gatewayPaymentId, amountPaise, source }
    );
    trackEvent("late_payment_captured", { orderNo, amountPaise, source });
  } else if (outcome === "duplicate_recorded") {
    triggerAlert(
      "duplicate_payment_captured",
      "A second payment was captured for an order that was already paid — refund required",
      { orderNo, gatewayPaymentId, amountPaise, source }
    );
    trackEvent("duplicate_payment_captured", { orderNo, amountPaise, source });
  }
  return outcome;
}

/**
 * The other half of the refund worklist: second captures on orders that are
 * still live (a dead order's captures are all in
 * `listCapturedPaymentsOnDeadOrders`). For each order with more than one
 * captured payment, every capture after the first. Read-only.
 */
export async function listDuplicateCaptures() {
  const groups = await db.payment.groupBy({
    by: ["orderId"],
    where: { status: "captured", order: { status: { notIn: [...DEAD_ORDER_STATES] } } },
    _count: { _all: true },
    having: { orderId: { _count: { gt: 1 } } },
  });
  if (groups.length === 0) return [];
  const captured = await db.payment.findMany({
    where: { status: "captured", orderId: { in: groups.map((g) => g.orderId) } },
    select: {
      id: true,
      orderId: true,
      gatewayOrderId: true,
      gatewayPaymentId: true,
      amountPaise: true,
      createdAt: true,
      updatedAt: true,
      order: { select: { orderNo: true, status: true, userId: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const seen = new Set<string>();
  return captured
    .filter((p) => (seen.has(p.orderId) ? true : (seen.add(p.orderId), false)))
    .map((p) => ({
      id: p.id,
      gatewayOrderId: p.gatewayOrderId,
      gatewayPaymentId: p.gatewayPaymentId,
      amountPaise: p.amountPaise,
      updatedAt: p.updatedAt,
      order: p.order,
    }));
}

/**
 * The refund-required set: money captured, order dead. Read-only; the operator's
 * worklist until a refund workflow exists.
 */
export async function listCapturedPaymentsOnDeadOrders() {
  return db.payment.findMany({
    where: { status: "captured", order: { status: { in: [...DEAD_ORDER_STATES] } } },
    select: {
      id: true,
      gatewayOrderId: true,
      gatewayPaymentId: true,
      amountPaise: true,
      updatedAt: true,
      order: { select: { orderNo: true, status: true, userId: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
}
