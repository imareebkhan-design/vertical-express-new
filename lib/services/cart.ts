import { productImageDeliveryUrl } from "@/lib/catalog/image-delivery";
import "server-only";
import { CATEGORY_TAX_SELECT, categoryTax, type CategoryTaxConfig } from "@/lib/services/tax";
import { db } from "@/lib/db";
import { SERVICEABLE_WHERE } from "@/lib/serviceable-where";
import { isPurchasableStatus } from "@/lib/catalog-visibility";
import { approvedImageWhere, catalogListingWhere } from "@/lib/catalog-policy";
import { ORDERING_CLOSED, orderingOpen } from "@/lib/commerce-mode";
import { validateCommercialReadiness } from "@/lib/services/admin/commercial-readiness";
import { SETTING_KEYS, parseFreeDeliveryThresholdPaise, readSetting } from "@/lib/services/settings";
import { withLiveAccount } from "@/lib/services/account-live";

/**
 * The free-delivery offer for a basket, given the owner's threshold.
 *
 * `thresholdPaise` null means no threshold has been set, so there is no offer:
 * the three fields read 0, 0 and false. They stay numbers because the phone
 * app's cart contract types them as numbers; a threshold of 0 is how "no
 * offer" is said on that contract.
 *
 * Pure, so the rule can be tested without a database.
 */
export function freeDeliveryFor(subtotalPaise: number, thresholdPaise: number | null) {
  if (thresholdPaise === null || thresholdPaise <= 0) {
    return { freeDeliveryThresholdPaise: 0, freeDeliveryRemainingPaise: 0, qualifiesFreeDelivery: false };
  }
  return {
    freeDeliveryThresholdPaise: thresholdPaise,
    freeDeliveryRemainingPaise: Math.max(0, thresholdPaise - subtotalPaise),
    qualifiesFreeDelivery: subtotalPaise >= thresholdPaise && subtotalPaise > 0,
  };
}

/** The owner's free-delivery threshold in paise, or null when none is set. */
export async function readFreeDeliveryThresholdPaise(): Promise<number | null> {
  return parseFreeDeliveryThresholdPaise(await readSetting(SETTING_KEYS.freeDeliveryThresholdPaise));
}

export interface CartLine {
  itemId: string;
  variantId: string;
  productSlug: string;
  /** The product, not the variant. Express eligibility is set per product. */
  productId: string;
  categorySlug: string;
  /** The category's HSN and GST rate; null when none is confirmed (it cannot be ordered). */
  tax?: CategoryTaxConfig | null;
  /** Heavy material — decides which shipment the line travels in. */
  categoryIsBulk: boolean;
  /** `Product.deliverySpeed`: overrides the category when set. Null = use the category. */
  deliverySpeed: "express" | "scheduled" | null;
  title: string;
  variantName: string;
  brandName: string;
  imageUrl: string | null;
  unitLabel: string;
  /** What can be supplied now, and what the line is priced for. Less than `requestedQty` when stock is short. */
  qty: number;
  basePricePaise: number;
  unitPricePaise: number; // tier-adjusted
  appliedTierMinQty: number | null;
  nextTier: { minQty: number; pricePaise: number } | null;
  lineTotalPaise: number;
  inStock: boolean;
  adjusted?: boolean;
  adjustmentReason?: "limited" | "out_of_stock";
  availableStock?: number;
  /**
   * The quantity the customer asked for, as stored. Reading a cart never changes
   * it: a line short of stock is priced for what is available (`qty`) and says
   * so, and only the customer turns the smaller number into their order.
   */
  requestedQty?: number;
}

export interface CartSummary {
  cartId: string | null;
  lines: CartLine[];
  count: number;
  subtotalPaise: number;
  freeDeliveryThresholdPaise: number;
  freeDeliveryRemainingPaise: number;
  qualifiesFreeDelivery: boolean;
}

export interface UpdateCartQtyResult {
  summary: CartSummary;
  adjustment?: {
    status: "limited" | "out_of_stock";
    available: number;
    requested: number;
    message: string;
  };
}

const EMPTY: CartSummary = {
  cartId: null,
  lines: [],
  count: 0,
  subtotalPaise: 0,
  ...freeDeliveryFor(0, null),
};

/**
 * The summary for somebody with no cart row yet. It still carries the owner's
 * threshold, so "no cart" and "an empty cart" describe the same offer.
 */
async function emptySummary(): Promise<CartSummary> {
  return { ...EMPTY, ...freeDeliveryFor(0, await readFreeDeliveryThresholdPaise()) };
}

/**
 * Resolve active warehouse scoped to user address pincode or fallback.
 * `pincode` is the delivery site when one has been chosen (checkout); the
 * default address answers when it has not, or when that pincode is not served.
 */
export async function resolveWarehouseId(userId: string | null, pincode?: string | null): Promise<string> {
  if (pincode) {
    const served = await db.serviceablePincode.findFirst({
      where: { pincode, ...SERVICEABLE_WHERE },
      select: { warehouseId: true },
    });
    if (served?.warehouseId) return served.warehouseId;
  }
  if (userId) {
    const addr = await db.address.findFirst({
      where: { userId, deletedAt: null },
      orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
      select: { pincode: true },
    });
    if (addr) {
      const sp = await db.serviceablePincode.findFirst({
        where: { pincode: addr.pincode, ...SERVICEABLE_WHERE },
        select: { warehouseId: true },
      });
      if (sp) return sp.warehouseId;
    }
  }

  // Fallback to the first open warehouse. One that is switched off holds no stock to show.
  const fallback = await db.warehouse.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!fallback) throw new Error("No warehouses configured in system");
  return fallback.id;
}

/** Resolve unit price for a quantity against the bulk-tier ladder. */
function tierPrice(
  basePaise: number,
  tiers: { minQty: number; pricePaise: number }[],
  qty: number
): { unitPaise: number; appliedMinQty: number | null; next: { minQty: number; pricePaise: number } | null } {
  const sorted = [...tiers].sort((a, b) => a.minQty - b.minQty);
  const applied = [...sorted].reverse().find((t) => qty >= t.minQty) ?? null;
  const next = sorted.find((t) => qty < t.minQty) ?? null;
  return {
    unitPaise: applied?.pricePaise ?? basePaise,
    appliedMinQty: applied?.minQty ?? null,
    next,
  };
}

/** Find (or create) the cart for a user or guest anon id. */
export async function getOrCreateCart(userId: string | null, anonId: string | null) {
  if (userId) {
    /* Under the account lock, so a cart is never re-created on a deleted account. */
    return withLiveAccount(db, userId, (tx) => tx.cart.upsert({ where: { userId }, update: {}, create: { userId } }));
  }
  if (anonId) {
    return db.cart.upsert({ where: { anonId }, update: {}, create: { anonId } });
  }
  return null;
}

async function findCart(userId: string | null, anonId: string | null) {
  if (userId) return db.cart.findUnique({ where: { userId } });
  if (anonId) return db.cart.findUnique({ where: { anonId } });
  return null;
}

/**
 * Full cart summary with live tier pricing, totals, and free-delivery meter.
 *
 * Read only. It used to write the stock-limited quantity back to the cart, so
 * opening the cart while an item was out turned "10 bags" into 1 for good, even
 * after a restock and even when the site being delivered to had all ten.
 *
 * Checkout passes the delivery `pincode` so stock, prices and coupons are worked
 * out for the site the order goes to, not for the default address.
 */
export async function getCartSummary(
  userId: string | null,
  anonId: string | null,
  delivery: { pincode?: string | null } = {}
): Promise<CartSummary> {
  const cart = await findCart(userId, anonId);
  if (!cart) return emptySummary();

  const items = await db.cartItem.findMany({
    where: { cartId: cart.id, variant: { isActive: true, product: { status: "published", AND: [catalogListingWhere()] } } },
    orderBy: { createdAt: "asc" },
    include: {
      variant: {
        include: {
          bulkTiers: true,
          inventory: true,
          product: {
            include: {
              brand: { select: { name: true } },
              images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
              category: { select: { slug: true, isBulk: true, ...CATEGORY_TAX_SELECT } },
            },
          },
        },
      },
    },
  });

  const warehouseId = await resolveWarehouseId(userId, delivery.pincode);

  const lines: CartLine[] = [];
  const readiness = new Map<string, boolean>();
  for (const item of items) {
    const v = item.variant;
    /* A line whose product is not for sale (catalog-only, draft, archived) is
       left out. Checkout builds the order from this summary, so this is what
       keeps such a line from ever being ordered or priced. */
    if (!isPurchasableStatus(v.product.status)) continue;
    if (!readiness.has(v.productId)) readiness.set(v.productId, (await validateCommercialReadiness(db, v.productId)).length === 0);
    if (!readiness.get(v.productId)) continue;

    // Look up warehouse-scoped inventory
    const inv = v.inventory.find((i) => i.warehouseId === warehouseId);
    const available = inv ? Math.max(0, inv.qtyOnHand - inv.qtyReserved) : 0;

    let lineQty = item.qty;
    let adjusted = false;
    let adjustmentReason: CartLine["adjustmentReason"] = undefined;

    if (available === 0) {
      adjusted = true;
      adjustmentReason = "out_of_stock";
    } else if (item.qty > available) {
      lineQty = available;
      adjusted = true;
      adjustmentReason = "limited";
    }

    const { unitPaise, appliedMinQty, next } = tierPrice(
      v.pricePaise,
      v.bulkTiers.map((t) => ({ minQty: t.minQty, pricePaise: t.pricePaise })),
      lineQty
    );

    lines.push({
      itemId: item.id,
      variantId: v.id,
      productSlug: v.product.slug,
      productId: v.product.id,
      categorySlug: v.product.category.slug,
      tax: categoryTax(v.product.category),
      categoryIsBulk: v.product.category.isBulk,
      deliverySpeed: v.product.deliverySpeed,
      title: v.product.title,
      variantName: v.name,
      brandName: v.product.brand.name,
      imageUrl: productImageDeliveryUrl(v.product.images[0]),
      unitLabel: v.product.unitLabel,
      qty: lineQty,
      basePricePaise: v.pricePaise,
      unitPricePaise: unitPaise,
      appliedTierMinQty: appliedMinQty,
      nextTier: next,
      lineTotalPaise: unitPaise * lineQty,
      inStock: available > 0,
      adjusted,
      adjustmentReason,
      availableStock: available,
      requestedQty: item.qty,
    });
  }

  const subtotalPaise = lines.reduce((sum, l) => sum + (l.inStock ? l.lineTotalPaise : 0), 0);
  const count = lines.reduce((sum, l) => sum + (l.inStock ? l.qty : 0), 0);

  return {
    cartId: cart.id,
    lines,
    count,
    subtotalPaise,
    ...freeDeliveryFor(subtotalPaise, await readFreeDeliveryThresholdPaise()),
  };
}

export async function addItem(
  userId: string | null,
  anonId: string | null,
  variantId: string,
  qty: number
) {
  /* COMMERCE_MODE=catalogue: nothing can be checked out, so nothing new goes
     in a cart. The web hides the controls; this answers a cached page or an
     older app that still shows them. Before the cart is created, so a refused
     guest gets no cart row. Classified by lib/cart-errors.ts. */
  if (!orderingOpen()) throw new Error(ORDERING_CLOSED);
  const cart = await getOrCreateCart(userId, anonId);
  if (!cart) throw new Error("No cart context");

  // Guard: variant must exist and be active.
  const variant = await db.productVariant.findFirst({
    where: { id: variantId, isActive: true, product: { status: "published", AND: [catalogListingWhere()] } },
    select: { id: true, productId: true, product: { select: { status: true } } },
  });
  if (!variant) throw new Error("Variant not found");
  /* Only a published product is for sale. Catalog-only products are shown
     without a price, and drafts not at all; neither may enter a cart, however
     the variant id was obtained (lib/catalog-visibility.ts). Classified as
     NOT_FOUND by lib/cart-errors.ts on the web and /api/v1 alike. */
  if (!isPurchasableStatus(variant.product.status)) throw new Error("Product not for sale");
  if ((await validateCommercialReadiness(db, variant.productId)).length) throw new Error("Product not for sale");

  const warehouseId = await resolveWarehouseId(userId);
  const inv = await db.inventory.findUnique({
    where: { variantId_warehouseId: { variantId, warehouseId } },
  });
  const available = inv ? Math.max(0, inv.qtyOnHand - inv.qtyReserved) : 0;

  const existing = await db.cartItem.findFirst({
    where: { cartId: cart.id, variantId },
    select: { qty: true },
  });
  const currentQty = existing?.qty ?? 0;
  const requestedQty = currentQty + qty;

  if (available === 0) {
    throw new Error("OUT_OF_STOCK:This item is currently unavailable.");
  }

  if (requestedQty > available) {
    throw new Error(`ONLY_X_LEFT:Only ${available} items are available. Requested: ${requestedQty}`);
  }

  await db.cartItem.upsert({
    where: { cartId_variantId: { cartId: cart.id, variantId } },
    update: { qty: { increment: qty } },
    create: { cartId: cart.id, variantId, qty },
  });
}

export async function updateItemQty(
  userId: string | null,
  anonId: string | null,
  itemId: string,
  qty: number,
  delivery: { pincode?: string | null } = {}
): Promise<UpdateCartQtyResult> {
  const cart = await findCart(userId, anonId);
  if (!cart) return { summary: await emptySummary() };

  const item = await db.cartItem.findFirst({
    where: { id: itemId, cartId: cart.id },
  });
  if (!item) return { summary: await getCartSummary(userId, anonId) };

  if (qty <= 0) {
    await db.cartItem.delete({ where: { id: itemId } });
    return { summary: await getCartSummary(userId, anonId) };
  }

  /* At checkout the quantity is limited by the site being delivered to. Against
     the default site, "4 available, order 4" could be stored as fewer. */
  const warehouseId = await resolveWarehouseId(userId, delivery.pincode);
  const inv = await db.inventory.findUnique({
    where: { variantId_warehouseId: { variantId: item.variantId, warehouseId } },
  });
  const available = inv ? Math.max(0, inv.qtyOnHand - inv.qtyReserved) : 0;

  let adjustment: UpdateCartQtyResult["adjustment"] = undefined;

  if (available === 0) {
    /* Kept as asked. The line is not priced or ordered while it is out, and the
       number is still theirs when it is back. */
    await db.cartItem.update({ where: { id: itemId }, data: { qty } });
    adjustment = {
      status: "out_of_stock",
      available: 0,
      requested: qty,
      message: "This item is currently unavailable.",
    };
  } else if (qty > available) {
    await db.cartItem.update({ where: { id: itemId }, data: { qty: available } });
    adjustment = {
      status: "limited",
      available,
      requested: qty,
      message: `Only ${available} items are available.`,
    };
  } else {
    await db.cartItem.update({ where: { id: itemId }, data: { qty } });
  }

  return {
    summary: await getCartSummary(userId, anonId),
    adjustment,
  };
}

export async function removeItem(userId: string | null, anonId: string | null, itemId: string) {
  const cart = await findCart(userId, anonId);
  if (!cart) return;
  await db.cartItem.deleteMany({ where: { id: itemId, cartId: cart.id } });
}
