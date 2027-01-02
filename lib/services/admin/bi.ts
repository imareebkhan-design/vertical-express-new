import "server-only";
import { db } from "@/lib/db";
import { Prisma, PaymentMethod, OrderStatus } from "@/prisma/generated/client/client";
import { SETTING_KEYS, parseMinutes, readSettings } from "@/lib/services/settings";
import { orderNeedsTruck } from "@/lib/speed";
import { addDays, istDateKey } from "@/lib/ist";
import { PAID_ORDER_WHERE, isPaidOrder } from "@/lib/services/admin/paid-orders";
import { DELETED_CUSTOMER_LABEL, isDeletedAccount } from "@/lib/auth/deletion-marker";

/** ISO week label, e.g. "W31". The artboard's x-axis. */
function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  /* Thursday of this week decides the year's week number (ISO 8601). */
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const jan1 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `W${String(Math.ceil(((t.getTime() - jan1.getTime()) / 86400000 + 1) / 7)).padStart(2, "0")}`;
}

export interface BiFilters {
  startDate?: Date;
  endDate?: Date;
  warehouseId?: string;
  brandId?: string;
  categoryId?: string;
  paymentMethod?: string;
  customerType?: "new" | "returning";
  orderStatus?: string;
  couponCode?: string;
  productId?: string;
}

export interface BiDashboardData {
  filters: {
    warehouses: { id: string; name: string }[];
    brands: { id: string; name: string }[];
    categories: { id: string; slug: string }[];
    products: { id: string; title: string }[];
  };
  sales: {
    grossSalesPaise: number;
    netSalesPaise: number;
    discountsPaise: number;
    gstPaise: number;
    shippingPaise: number;
    /** Net sales per paid order. */
    aovPaise: number;
    /** Every order placed in the period, whatever became of it. */
    ordersCount: number;
    /** The orders the money figures are summed over; see paid-orders.ts. */
    paidOrdersCount: number;
    growthPct: number;
    /** Refund rows the gateway processed in the period, from `payment_refunds`. */
    refundsPaise: number;
    cashbackIssuedPaise: number;
    dailySales: { label: string; gross: number; net: number }[];
  };
  orders: {
    pending: number;
    confirmed: number;
    packed: number;
    outForDelivery: number;
    delivered: number;
    cancelled: number;
    failedPayments: number;
    avgProcessingMinutes: number;
    avgDeliveryMinutes: number;
    cancelledReasons: { label: string; value: number }[];
  };
  products: {
    topSelling: { title: string; qty: number; revenuePaise: number }[];
    worstSelling: { title: string; qty: number; revenuePaise: number }[];
    topCategories: { label: string; value: number }[];
    topBrands: { label: string; value: number }[];
    highestRevenue: { title: string; revenuePaise: number }[];
    mostReturned: { title: string; qty: number }[];
    recentlyAdded: { title: string; createdAt: Date }[];
    neverSold: { title: string; sku: string }[];
  };
  inventory: {
    /**
     * Null, always, until a cost basis exists — ISS-062.
     *
     * This was `qtyOnHand * pricePaise`, the SELLING price, which overstates
     * stock by the entire margin. It is labelled "Current Stock Value" on the
     * dashboard, which is exactly the figure somebody quotes to a bank, an
     * accountant or an insurer in good faith. /admin/inventory already says
     * stock value is a sentence rather than a number; this said otherwise, two
     * screens apart.
     */
    totalValuePaise: number | null;
    outOfStockCount: number;
    lowStockCount: number;
    deadStockCount: number;
    /**
     * Null: `Warehouse` has no capacity column. The denominator was
     * `warehouseCount * 10000` — an invented ten thousand units per warehouse,
     * producing a percentage that looks measured and is not.
     */
    utilizationPct: number | null;
    /**
     * Null: turnover is cost of goods sold over average inventory at cost. The
     * comment beside the old code said exactly that while the code divided net
     * sales by inventory at selling price — neither input was the right one.
     */
    turnoverRate: number | null;
    aging: { label: string; value: number }[]; // [0-30 days, 31-90 days, 90+ days]
    fastMoving: { title: string; qtyOnHand: number; soldQty: number }[];
    slowMoving: { title: string; qtyOnHand: number; soldQty: number }[];
  };
  customers: {
    newCount: number;
    returningCount: number;
    repeatPurchaseRate: number;
    ltvAvgPaise: number;
    topCustomers: { name: string; email: string; ordersCount: number; totalSpentPaise: number }[];
    walletUsagePaise: number;
    couponUsageCount: number;
    growth: { label: string; count: number }[];
  };
  marketing: {
    coupons: { code: string; count: number; discountPaise: number }[];
    /** Null: nothing records a checkout start, so this cannot be computed. */
    conversionRate: number | null;
    checkoutDropoffCount: number | null;
    /** Items currently sitting in carts. Not abandonment — some are in use. */
    cartAbandonmentCount: number;
    topSearches: { term: string; count: number }[];
    noResultSearches: { term: string; count: number }[];
  };
  finance: {
    revenuePaise: number;
    taxesPaise: number;
    walletLiabilityPaise: number;
    refundsPaise: number;
    /** Captured in the period less refunds processed in it. Both from the ledger. */
    cashFlowPaise: number;
    /**
     * Null: what Razorpay settles is the capture less its fee and tax on the
     * fee, and neither is recorded here. This was `netSales * 0.98`, a two per
     * cent fee nobody agreed with Razorpay, shown as a settlement figure.
     */
    gatewaySettlementPaise: number | null;
    outstandingPaise: number;
  };
  operations: {
    warehousePerf: { name: string; count: number; valuePaise: number }[];
    /**
     * Orders per week split by how they travel. The artboard's third chart —
     * the one that shows the heavy share rising as winter lead times start.
     *
     * There is no `seasonal` series because no seasonal rule is stored or
     * applied anywhere (see Serviceability). A band drawn for it would be a
     * band for a rule that is not in force.
     */
    ordersBySpeed: { week: string; express: number; heavy: number }[];
    avgFulfillmentMinutes: number;
    /**
     * Null when the SLA cannot be computed — either nobody has set the target
     * (Settings → Operations), or no order in the period reached that stage.
     * Never a number that means "we do not know".
     */
    packingSlaPct: number | null;
    deliverySlaPct: number | null;
    /** The targets these were measured against, for the screen to show. */
    packSlaMinutes: number | null;
    deliverySlaMinutes: number | null;
    hourlyActivity: { day: string; hour: number; value: number }[];
  };
}

export async function getBiData(filters: BiFilters): Promise<BiDashboardData> {
  const now = new Date();
  
  // 1. Resolve date boundaries (defaults to past 30 days)
  const endDate = filters.endDate || new Date();
  const startDate = filters.startDate || new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const durationMs = endDate.getTime() - startDate.getTime();
  const prevStartDate = new Date(startDate.getTime() - durationMs);
  const prevEndDate = new Date(startDate.getTime() - 1);

  // 2. Fetch dimension filters, and the targets performance is measured against
  const [warehouses, brands, categories, products, settings] = await Promise.all([
    db.warehouse.findMany({ select: { id: true, name: true } }),
    db.brand.findMany({ select: { id: true, name: true } }),
    db.category.findMany({ select: { id: true, slug: true } }),
    db.product.findMany({ select: { id: true, title: true }, take: 100 }),
    readSettings(),
  ]);

  // 3. Build main order query where condition
  const orderWhere: Prisma.OrderWhereInput = {
    placedAt: { gte: startDate, lte: endDate },
  };

  if (filters.warehouseId) {
    orderWhere.warehouseId = filters.warehouseId;
  }
  if (filters.paymentMethod) {
    orderWhere.paymentMethod = filters.paymentMethod as PaymentMethod;
  }
  if (filters.orderStatus) {
    orderWhere.status = filters.orderStatus as OrderStatus;
  }
  if (filters.couponCode) {
    orderWhere.couponCode = { equals: filters.couponCode, mode: "insensitive" };
  }
  if (filters.productId || filters.brandId || filters.categoryId) {
    orderWhere.items = {
      some: {
        variant: {
          ...(filters.productId ? { productId: filters.productId } : {}),
          product: {
            ...(filters.brandId ? { brandId: filters.brandId } : {}),
            ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
          },
        },
      },
    };
  }

  // Apply the same customer scope to orders, comparison periods and ledger
  // aggregates. Filtering only the loaded sales rows left cash flow unfiltered.
  if (filters.customerType) {
    const returning = await db.order.groupBy({
      by: ["userId"],
      having: { userId: { _count: { gt: 1 } } },
    });
    const ids = returning.map((o) => o.userId);
    orderWhere.userId = filters.customerType === "new" ? { notIn: ids } : { in: ids };
  }

  // 4. Query matching orders
  const orders = await db.order.findMany({
    where: orderWhere,
    include: {
      items: {
        include: {
          variant: {
            include: {
              product: {
                include: {
                  brand: true,
                  category: true,
                },
              },
            },
          },
        },
      },
      user: {
        include: {
          orders: { select: { id: true } },
        },
      },
      statusEvents: true,
      payments: true,
    },
    orderBy: { placedAt: "asc" },
  });

  // Apply customer type filtering if requested
  let filteredOrders = orders;
  if (filters.customerType) {
    filteredOrders = orders.filter((o) => {
      const isNew = o.user.orders.length <= 1;
      return filters.customerType === "new" ? isNew : !isNew;
    });
  }

  /**
   * The orders money is summed over (RPT-02).
   *
   * Every sales figure below used to run over all orders in the period, so a
   * cancelled order and an order nobody paid for were in gross sales, GST and
   * delivery income. They now run over paid orders only, by the rule Today
   * uses. `filteredOrders` is still what the status counts, timings and
   * activity charts read: those describe orders placed, not money.
   */
  const paidOrders = filteredOrders.filter((o) =>
    isPaidOrder({ status: o.status, payments: o.payments.filter((p) => p.status === "captured") })
  );

  const paidOrderIds = new Set(paidOrders.map((o) => o.id));

  // 5. Query previous period orders for revenue growth comparison
  const prevOrderWhere: Prisma.OrderWhereInput = {
    ...orderWhere,
    placedAt: { gte: prevStartDate, lte: prevEndDate },
    AND: [PAID_ORDER_WHERE],
  };
  const prevPeriodOrders = await db.order.findMany({
    where: prevOrderWhere,
    select: { totalPaise: true },
  });
  const prevPeriodNet = prevPeriodOrders.reduce((sum, o) => sum + o.totalPaise, 0);

  // 6. Compute Sales & Finance details
  let grossSales = 0;
  let discounts = 0;
  let gstCollected = 0;
  let shippingRevenue = 0;
  let netSales = 0;
  const orderCount = filteredOrders.length;

  const dailyMap = new Map<string, { gross: number; net: number }>();

  /* One row per IST calendar day, so a sale at 1 AM in Srinagar is on that
     day's row and not the previous one. */
  const lastDay = istDateKey(endDate);
  for (let key = istDateKey(startDate); key <= lastDay; key = addDays(key, 1)) {
    dailyMap.set(key, { gross: 0, net: 0 });
  }

  for (const o of paidOrders) {
    const oGross = o.items.reduce((sum, item) => sum + (item.lineTotalPaise ?? 0), 0);

    grossSales += oGross;
    discounts += o.discountPaise;
    gstCollected += o.taxPaise;
    shippingRevenue += o.deliveryFeePaise;
    /* What the customer was charged, as stored on the order. Not re-derived
       from the parts: the order total is the figure the payment was taken for. */
    netSales += o.totalPaise;

    const dayKey = istDateKey(o.placedAt);
    const dayData = dailyMap.get(dayKey) || { gross: 0, net: 0 };
    dayData.gross += oGross;
    dayData.net += o.totalPaise;
    dailyMap.set(dayKey, dayData);
  }

  const growthPct = prevPeriodNet > 0 ? Math.round(((netSales - prevPeriodNet) / prevPeriodNet) * 100) : 0;

  /**
   * Money in and money back, from the payment and refund rows themselves.
   *
   * Refunds were read from the order status `refunded` / `refund_initiated`,
   * which nothing sets, so the figure was always zero (PAY-14). A refund is a
   * `payment_refunds` row the gateway has processed. A payment whose status is
   * now `refunded` was still money in when it was captured. Both are dated by
   * the row's creation, the same basis as the Payments ledger export, and both
   * honour the order filters above.
   */
  const { placedAt: _placedAt, ...orderScope } = orderWhere;
  void _placedAt;
  const ledgerRange = { gte: startDate, lte: endDate };
  const [capturedIn, refundedOut] = await Promise.all([
    db.payment.aggregate({
      where: { status: { in: ["captured", "refunded"] }, createdAt: ledgerRange, order: orderScope },
      _sum: { amountPaise: true },
    }),
    db.paymentRefund.aggregate({
      where: { status: "processed", createdAt: ledgerRange, order: orderScope },
      _sum: { amountPaise: true },
    }),
  ]);
  const capturedPaise = capturedIn._sum.amountPaise ?? 0;
  const refunds = refundedOut._sum.amountPaise ?? 0;
  
  // Cashback Issued during the range
  const cashbackTx = await db.walletTransaction.aggregate({
    where: {
      type: "cashback_credit",
      createdAt: { gte: startDate, lte: endDate },
    },
    _sum: { amountPaise: true },
  });
  const cashbackIssued = cashbackTx._sum.amountPaise ?? 0;

  // Wallet Liability
  const walletAgg = await db.wallet.aggregate({
    _sum: { balancePaise: true },
  });
  const walletLiability = walletAgg._sum.balancePaise ?? 0;

  const dailySales = Array.from(dailyMap.entries()).map(([label, val]) => ({
    label,
    gross: val.gross,
    net: val.net,
  }));

  // 7. Orders statuses
  let pending = 0, confirmed = 0, packed = 0, outForDelivery = 0, delivered = 0, cancelled = 0;
  let totalFulfillMin = 0, fulfillCount = 0;
  let totalDeliveryMin = 0, deliveryCount = 0;
  const cancelledReasonMap = new Map<string, number>();

  for (const o of filteredOrders) {
    if (o.status === "pending_payment") pending++;
    else if (o.status === "confirmed") confirmed++;
    else if (o.status === "packed") packed++;
    else if (o.status === "out_for_delivery") outForDelivery++;
    else if (o.status === "delivered") delivered++;
    else if (o.status === "cancelled") {
      cancelled++;
      const reason = o.cancelledReason || "Unspecified";
      cancelledReasonMap.set(reason, (cancelledReasonMap.get(reason) || 0) + 1);
    }

    const packedEv = o.statusEvents.find((e) => e.toStatus === "packed");
    const deliveredEv = o.statusEvents.find((e) => e.toStatus === "delivered");

    if (packedEv) {
      totalFulfillMin += (packedEv.createdAt.getTime() - o.placedAt.getTime()) / (1000 * 60);
      fulfillCount++;
    }
    if (packedEv && deliveredEv) {
      totalDeliveryMin += (deliveredEv.createdAt.getTime() - packedEv.createdAt.getTime()) / (1000 * 60);
      deliveryCount++;
    }
  }

  const failedPayments = await db.payment.count({
    where: {
      status: "failed",
      createdAt: { gte: startDate, lte: endDate },
    },
  });

  const cancelledReasons = Array.from(cancelledReasonMap.entries()).map(([label, value]) => ({
    label,
    value,
  }));

  // 8. Products analysis
  const prodSalesMap = new Map<string, { qty: number; rev: number; returns: number }>();
  const catSalesMap = new Map<string, number>();
  const brandSalesMap = new Map<string, number>();

  /* Sold means paid for: an item on a cancelled or unpaid order was not sold. */
  for (const o of paidOrders) {
    for (const item of o.items) {
      const title = item.title;
      const data = prodSalesMap.get(title) || { qty: 0, rev: 0, returns: 0 };
      data.qty += item.qty;
      data.rev += item.totalPaise ?? 0;
      prodSalesMap.set(title, data);

      const cat = item.variant.product.category.slug;
      catSalesMap.set(cat, (catSalesMap.get(cat) || 0) + (item.totalPaise ?? 0));

      const brand = item.variant.product.brand.name;
      brandSalesMap.set(brand, (brandSalesMap.get(brand) || 0) + (item.totalPaise ?? 0));
    }
  }

  const prodList = Array.from(prodSalesMap.entries()).map(([title, val]) => ({
    title,
    qty: val.qty,
    revenuePaise: val.rev,
    returns: val.returns,
  }));

  const topSelling = [...prodList].sort((a, b) => b.qty - a.qty).slice(0, 5);
  const worstSelling = [...prodList].filter(p => p.qty > 0).sort((a, b) => a.qty - b.qty).slice(0, 5);
  const highestRevenue = [...prodList].sort((a, b) => b.revenuePaise - a.revenuePaise).slice(0, 5);
  const mostReturned = [...prodList].filter(p => p.returns > 0).sort((a, b) => b.returns - a.returns).map(p => ({ title: p.title, qty: p.returns })).slice(0, 5);

  const topCategories = Array.from(catSalesMap.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 5);
  const topBrands = Array.from(brandSalesMap.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 5);

  const recentlyAddedRaw = await db.product.findMany({
    where: { status: "published" },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { title: true, createdAt: true },
  });
  const recentlyAdded = recentlyAddedRaw.map(p => ({ title: p.title, createdAt: p.createdAt }));

  // Never Sold Products
  const soldProductIds = new Set<string>();
  for (const o of paidOrders) {
    for (const item of o.items) {
      soldProductIds.add(item.variant.productId);
    }
  }
  const neverSoldRaw = await db.product.findMany({
    where: {
      status: "published",
      id: { notIn: Array.from(soldProductIds) },
    },
    select: { title: true, slug: true },
    take: 10,
  });
  const neverSold = neverSoldRaw.map(p => ({ title: p.title, sku: p.slug }));

  // 9. Inventory Details
  const variants = await db.productVariant.findMany({
    include: {
      inventory: true,
      product: {
        select: { title: true, createdAt: true },
      },
    },
  });

  /* No cost price exists anywhere in the schema (ISS-062), so stock cannot be
     valued. Kept as a running total of nothing rather than deleted, because the
     aging and movement figures below are computed in the same pass and are
     real. */
  let outOfStockCount = 0;
  let lowStockCount = 0;
  let age0_30 = 0, age31_90 = 0, age91_plus = 0;

  const invList = variants.map((v) => {
    const qty = v.inventory.reduce((sum, i) => sum + i.qtyOnHand, 0);

    if (qty === 0) outOfStockCount++;
    else if (qty <= 10) lowStockCount++;

    const daysOld = (now.getTime() - v.product.createdAt.getTime()) / (1000 * 60 * 60 * 24);
    if (daysOld <= 30) age0_30 += qty;
    else if (daysOld <= 90) age31_90 += qty;
    else age91_plus += qty;

    const sold = prodSalesMap.get(v.product.title)?.qty || 0;

    return {
      title: v.product.title,
      qtyOnHand: qty,
      soldQty: sold,
    };
  });

  const deadStockCount = invList.filter(i => i.qtyOnHand > 0 && i.soldQty === 0).length;
  
  /* Utilisation needs a capacity to divide by, and `Warehouse` has no capacity
     column. It was `warehouseCount * 10000` — a number nobody set, dressed as a
     measurement. Null until the warehouse carries its real capacity. */
  const utilizationPct = null;

  /* Turnover is cost of goods sold over average inventory at cost. Both inputs
     need a cost price, so it is not computable either (ISS-062). It was
     `netSales / (qty * sellingPrice)`, which is neither term of that ratio. */
  const turnoverRate = null;

  const aging = [
    { label: "0-30 Days", value: age0_30 },
    { label: "31-90 Days", value: age31_90 },
    { label: "90+ Days", value: age91_plus },
  ];

  const fastMoving = [...invList].sort((a, b) => b.soldQty - a.soldQty).slice(0, 5);
  const slowMoving = [...invList].filter(i => i.soldQty > 0).sort((a, b) => a.soldQty - b.soldQty).slice(0, 5);

  // 10. Customer Growth & Retention
  const totalCustomers = await db.user.count({ where: { role: "customer" } });
  
  /* Spend and repeat purchase are about paid orders. */
  const customerOrdersAgg = paidOrders.reduce((map, o) => {
    const deleted = isDeletedAccount(o.user.firebaseUid);
    const data = map.get(o.userId) || {
      count: 0,
      spent: 0,
      email: deleted ? "—" : o.user.email || "unknown",
      name: deleted ? DELETED_CUSTOMER_LABEL : o.user.phone || "User",
    };
    data.count++;
    data.spent += o.totalPaise;
    map.set(o.userId, data);
    return map;
  }, new Map<string, { count: number; spent: number; email: string; name: string }>());

  const repeatCustomersCount = Array.from(customerOrdersAgg.values()).filter((c) => c.count > 1).length;
  const repeatPurchaseRate = customerOrdersAgg.size > 0 ? Math.round((repeatCustomersCount / customerOrdersAgg.size) * 100) : 0;

  const topCustomers = Array.from(customerOrdersAgg.entries()).map(([, val]) => ({
    name: val.name,
    email: val.email,
    ordersCount: val.count,
    totalSpentPaise: val.spent,
  })).sort((a, b) => b.totalSpentPaise - a.totalSpentPaise).slice(0, 5);

  // Calculate Customer Growth (cumulative monthly signups)
  const users = await db.user.findMany({
    where: { role: "customer" },
    select: { createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const growthMap = new Map<string, number>();
  let cumCount = 0;
  for (const u of users) {
    const key = u.createdAt.toISOString().substring(0, 7); // YYYY-MM
    cumCount++;
    growthMap.set(key, cumCount);
  }

  const customerGrowth = Array.from(growthMap.entries()).map(([label, count]) => ({
    label,
    count,
  }));

  // 11. Marketing performance
  const couponMap = new Map<string, { count: number; discount: number }>();
  let couponUsageCount = 0;
  /* Paid orders only, like the money above: a coupon on a cancelled or unpaid
     order discounted nothing, and its amount was counted as marketing spend. */
  for (const o of paidOrders) {
    if (o.couponCode) {
      couponUsageCount++;
      const data = couponMap.get(o.couponCode) || { count: 0, discount: 0 };
      data.count++;
      data.discount += o.discountPaise;
      couponMap.set(o.couponCode, data);
    }
  }

  const couponsList = Array.from(couponMap.entries()).map(([code, val]) => ({
    code,
    count: val.count,
    discountPaise: val.discount,
  })).sort((a, b) => b.count - a.count);

  /**
   * Checkout funnel and search demand — ISS-065.
   *
   * These were invented. `checkoutDropoffCount` was `orderCount * 0.15`, so
   * the conversion rate on the Marketing tab was always about 87% no matter
   * what happened, computed from a constant somebody typed. The nine search
   * terms below it were a hardcoded list: "solar tiles, 18" read as demand for
   * a product we do not stock, and a purchasing decision made on it would have
   * been made on nothing.
   *
   * There is no analytics event for a checkout start and no search log, so
   * neither can be computed. Null and empty, and the screen says why.
   *
   * Cart items are real, and are the one honest figure here — but they are
   * every item in every cart, including carts somebody is filling right now.
   * Not abandonment.
   */
  const checkoutDropoffCount = null;
  const cartAbandonmentCount = await db.cartItem.count();
  const conversionRate = null;
  const topSearches: { term: string; count: number }[] = [];
  const noResultSearches: { term: string; count: number }[] = [];

  // 12. Operations Performance
  const warehousePerfMap = new Map<string, { count: number; value: number }>();
  for (const o of filteredOrders) {
    if (o.warehouseId) {
      const name = warehouses.find(w => w.id === o.warehouseId)?.name || "Default Warehouse";
      const data = warehousePerfMap.get(name) || { count: 0, value: 0 };
      data.count++;
      /* Orders handled is every order; value is the paid ones. */
      if (paidOrderIds.has(o.id)) data.value += o.totalPaise;
      warehousePerfMap.set(name, data);
    }
  }

  const warehousePerf = Array.from(warehousePerfMap.entries()).map(([name, val]) => ({
    name,
    count: val.count,
    valuePaise: val.value,
  }));

  /**
   * On-time performance, measured against targets the owner sets.
   *
   * These were `120` and `240` — two minute-counts written into this file that
   * nobody agreed to, reported on the console as compliance percentages. A
   * dispatcher reading "89% on time" was reading performance against a number
   * an engineer invented (ISS-064). Worse, an empty period returned 100: zero
   * deliveries is not perfect delivery, and that is the reading a quiet week
   * would have produced.
   *
   * Unset now means not computable. The screen says so.
   */
  const packingSlaLimit = parseMinutes(settings[SETTING_KEYS.packSlaMinutes]);
  const deliverySlaLimit = parseMinutes(settings[SETTING_KEYS.deliverySlaMinutes]);

  let packingSlaCount = 0;
  let deliverySlaCount = 0;

  for (const o of filteredOrders) {
    const events = o.statusEvents;
    const packedEv = events.find(e => e.toStatus === "packed");
    const deliveredEv = events.find(e => e.toStatus === "delivered");

    if (packedEv && packingSlaLimit !== null) {
      const elapsed = (packedEv.createdAt.getTime() - o.placedAt.getTime()) / (1000 * 60);
      if (elapsed <= packingSlaLimit) packingSlaCount++;
    }
    if (packedEv && deliveredEv && deliverySlaLimit !== null) {
      const elapsed = (deliveredEv.createdAt.getTime() - packedEv.createdAt.getTime()) / (1000 * 60);
      if (elapsed <= deliverySlaLimit) deliverySlaCount++;
    }
  }

  /**
   * How each order travelled, by week.
   *
   * An order that mixes a bag of cement with a box of screws goes on the
   * truck, so a mixed order counts as heavy: the vehicle is decided by the
   * heaviest thing in it, not by the majority of lines. Counting it as express
   * would understate the truck load, which is the number this chart exists to
   * show rising.
   */
  const speedByWeek = new Map<string, { express: number; heavy: number }>();
  for (const o of filteredOrders) {
    const heavy = orderNeedsTruck(
      o.items.map((i) => ({
        isBulk: i.variant.product.category.isBulk,
        override: i.variant.product.deliverySpeed,
      }))
    );
    const week = isoWeek(o.placedAt);
    const row = speedByWeek.get(week) ?? { express: 0, heavy: 0 };
    if (heavy) row.heavy++;
    else row.express++;
    speedByWeek.set(week, row);
  }
  const ordersBySpeed = [...speedByWeek.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, v]) => ({ week, ...v }));

  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const hours = [9, 12, 15, 18, 21];
  const hourlyActivity: { day: string; hour: number; value: number }[] = [];

  for (const day of days) {
    for (const hr of hours) {
      hourlyActivity.push({ day, hour: hr, value: 0 });
    }
  }

  for (const o of filteredOrders) {
    const dayIndex = (o.placedAt.getDay() + 6) % 7;
    const day = days[dayIndex] || "Mon";
    const hr = o.placedAt.getHours();
    const matchedHour = hours.reduce((prev, curr) =>
      Math.abs(curr - hr) < Math.abs(prev - hr) ? curr : prev
    );
    const cell = hourlyActivity.find((c) => c.day === day && c.hour === matchedHour);
    if (cell) cell.value++;
  }

  const packingSlaPct =
    packingSlaLimit !== null && fulfillCount > 0
      ? Math.round((packingSlaCount / fulfillCount) * 100)
      : null;
  const deliverySlaPct =
    deliverySlaLimit !== null && deliveryCount > 0
      ? Math.round((deliverySlaCount / deliveryCount) * 100)
      : null;

  // 13. Finance Cash Flows
  /* Kept under its old name for the screen: the total of paid orders. It was
     every non-COD order's total, paid or not, labelled as wallet value; the
     wallet cannot be spent at checkout. */
  const walletUsagePaise = netSales;
  const outstandingPaise = filteredOrders.filter(o => o.status === "pending_payment").reduce((sum, o) => sum + o.totalPaise, 0);

  return {
    filters: {
      warehouses,
      brands,
      categories,
      products,
    },
    sales: {
      grossSalesPaise: grossSales,
      netSalesPaise: netSales,
      discountsPaise: discounts,
      gstPaise: gstCollected,
      shippingPaise: shippingRevenue,
      aovPaise: paidOrders.length > 0 ? Math.round(netSales / paidOrders.length) : 0,
      ordersCount: orderCount,
      paidOrdersCount: paidOrders.length,
      growthPct,
      refundsPaise: refunds,
      cashbackIssuedPaise: cashbackIssued,
      dailySales,
    },
    orders: {
      pending,
      confirmed,
      packed,
      outForDelivery,
      delivered,
      cancelled,
      failedPayments,
      avgProcessingMinutes: fulfillCount > 0 ? Math.round(totalFulfillMin / fulfillCount) : 0,
      avgDeliveryMinutes: deliveryCount > 0 ? Math.round(totalDeliveryMin / deliveryCount) : 0,
      cancelledReasons,
    },
    products: {
      topSelling,
      worstSelling,
      topCategories,
      topBrands,
      highestRevenue,
      mostReturned,
      recentlyAdded,
      neverSold,
    },
    inventory: {
      totalValuePaise: null,
      outOfStockCount,
      lowStockCount,
      deadStockCount,
      utilizationPct,
      turnoverRate,
      aging,
      fastMoving,
      slowMoving,
    },
    customers: {
      newCount: filteredOrders.filter(o => o.user.orders.length <= 1).length,
      returningCount: filteredOrders.filter(o => o.user.orders.length > 1).length,
      repeatPurchaseRate,
      ltvAvgPaise: totalCustomers > 0 ? Math.round(netSales / totalCustomers) : 0,
      topCustomers,
      walletUsagePaise: walletUsagePaise,
      couponUsageCount,
      growth: customerGrowth,
    },
    marketing: {
      coupons: couponsList,
      conversionRate,
      checkoutDropoffCount,
      cartAbandonmentCount,
      topSearches,
      noResultSearches,
    },
    finance: {
      revenuePaise: netSales,
      taxesPaise: gstCollected,
      walletLiabilityPaise: walletLiability,
      refundsPaise: refunds,
      cashFlowPaise: capturedPaise - refunds,
      gatewaySettlementPaise: null,
      outstandingPaise,
    },
    operations: {
      warehousePerf,
      ordersBySpeed,
      avgFulfillmentMinutes: fulfillCount > 0 ? Math.round(totalFulfillMin / fulfillCount) : 0,
      packingSlaPct,
      deliverySlaPct,
      packSlaMinutes: packingSlaLimit,
      deliverySlaMinutes: deliverySlaLimit,
      hourlyActivity,
    },
  };
}
