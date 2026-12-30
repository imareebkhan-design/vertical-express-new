import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomInt } from "node:crypto";
import { db } from "@/lib/db";
import { getCartSummary, updateItemQty } from "../cart";
import { computeTotals, placeOrder } from "../checkout";
import { getPaymentProvider } from "../payments";
import { handleUpdateCartItem } from "@/lib/api/v1";
import { createApprovedCatalogueFixture } from "@/test-support/catalogue-fixtures";
import { liveTestCityId } from "@/test-support/service-city";

/**
 * Two sites served by two warehouses, one basket.
 *
 * The cart page reads stock at the customer's default site; checkout delivers to
 * the site they pick. These pin what must hold between the two: reading a cart
 * never changes what was asked for, the quote and the order use the delivery
 * site's stock, and a line that cannot be supplied in full stops the order
 * before a payment is opened.
 */
async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const [one, two] = [await createApprovedCatalogueFixture(), await createApprovedCatalogueFixture()];
  const a = await db.warehouse.create({ data: { name: `Site A ${randomUUID()}`, city: "Srinagar", pincode: "190001" } });
  const b = await db.warehouse.create({ data: { name: `Site B ${randomUUID()}`, city: "Srinagar", pincode: "190001" } });
  const cityId = await liveTestCityId();
  const base = randomInt(910000, 980000);
  const pinA = String(base), pinB = String(base + 1);
  await db.serviceablePincode.createMany({ data: [
    { pincode: pinA, warehouseId: a.id, cityId, etaMinutes: 60, codAllowed: true, isActive: true },
    { pincode: pinB, warehouseId: b.id, cityId, etaMinutes: 60, codAllowed: true, isActive: true },
  ] });
  const userId = randomUUID();
  await db.user.create({ data: { id: userId } });
  const site = (pincode: string, isDefault: boolean) => db.address.create({ data: {
    userId, name: "Two sites", phone: "9876543210", line1: "Site", city: "Srinagar", state: "Jammu & Kashmir", pincode, isDefault,
  } });
  const siteA = await site(pinA, true), siteB = await site(pinB, false);
  const variantIds = [one.variant.id, two.variant.id];
  t.after(async () => {
    await db.stockMovement.deleteMany({ where: { variantId: { in: variantIds } } });
    await db.order.deleteMany({ where: { userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.serviceablePincode.deleteMany({ where: { pincode: { in: [pinA, pinB] } } });
    await db.inventory.deleteMany({ where: { warehouseId: { in: [a.id, b.id] } } });
    await one.cleanup();
    await two.cleanup();
    await db.warehouse.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  });
  const stock = (warehouseId: string, variantId: string, qtyOnHand: number) => db.inventory.upsert({
    where: { variantId_warehouseId: { variantId, warehouseId } }, update: { qtyOnHand }, create: { variantId, warehouseId, qtyOnHand },
  });
  const cart = await db.cart.create({ data: { userId } });
  const put = (variantId: string, qty: number) => db.cartItem.create({ data: { cartId: cart.id, variantId, qty } });
  const stored = async () => Object.fromEntries(
    (await db.cartItem.findMany({ where: { cartId: cart.id } })).map((i) => [i.variantId, i.qty]));
  return { one, two, a, b, pinA, pinB, siteA, siteB, userId, stock, put, stored };
}

test("reading a cart never changes the quantity the customer asked for", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const v = w.one.variant.id;
  await w.put(v, 10);

  await w.stock(w.a.id, v, 0);
  const out = (await getCartSummary(w.userId, null)).lines[0];
  assert.equal(out.inStock, false);
  assert.equal(out.requestedQty, 10);
  assert.deepEqual(await w.stored(), { [v]: 10 }, "a temporary stock-out is not a quantity change");

  await w.stock(w.a.id, v, 4);
  const short = (await getCartSummary(w.userId, null)).lines[0];
  assert.deepEqual([short.qty, short.requestedQty, short.adjustmentReason], [4, 10, "limited"]);
  assert.deepEqual(await w.stored(), { [v]: 10 });

  await w.stock(w.a.id, v, 50);
  const back = (await getCartSummary(w.userId, null)).lines[0];
  assert.deepEqual([back.qty, back.adjusted, back.inStock], [10, false, true], "restocked: the full order is still there");
});

test("out at the default site, stocked at the delivery site: quoted and ordered in full", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const [v1, v2] = [w.one.variant.id, w.two.variant.id];
  await w.stock(w.a.id, v1, 0);
  await w.stock(w.b.id, v1, 10);
  await w.stock(w.a.id, v2, 10);
  await w.stock(w.b.id, v2, 10);
  await w.put(v1, 5);
  await w.put(v2, 2);
  await getCartSummary(w.userId, null); // the cart page was opened first

  const cart = await getCartSummary(w.userId, null, { pincode: w.pinB });
  const goods = 5 * w.one.variant.pricePaise + 2 * w.two.variant.pricePaise;
  assert.equal(cart.subtotalPaise, goods);
  const quote = await computeTotals(cart, w.pinB, null, null, w.userId);
  assert.deepEqual(quote.unavailableLines, []);
  assert.equal(quote.subtotalPaise + quote.taxPaise, goods, "GST is taken out of the same goods the subtotal counts");
  assert.equal(quote.totalPaise, goods + quote.deliveryFeePaise);

  const placed = await placeOrder({ userId: w.userId, addressId: w.siteB.id, paymentMethod: "dummy", expectedTotalPaise: quote.totalPaise });
  const order = await db.order.findUniqueOrThrow({ where: { orderNo: placed.orderNo }, include: { items: true } });
  assert.deepEqual(new Map(order.items.map((i) => [i.variantId, i.qty])), new Map([[v1, 5], [v2, 2]]));
  assert.equal(order.totalPaise, quote.totalPaise);
});

test("short or missing at the delivery site: named with what is available, and refused before a payment is opened", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const [v1, v2] = [w.one.variant.id, w.two.variant.id];
  await w.stock(w.a.id, v1, 20);
  await w.stock(w.b.id, v1, 4);
  await w.stock(w.a.id, v2, 20);
  await w.stock(w.b.id, v2, 0);
  await w.put(v1, 10);
  await w.put(v2, 1);

  const quote = await computeTotals(await getCartSummary(w.userId, null, { pincode: w.pinB }), w.pinB, null, null, w.userId);
  // Both rows may share a creation timestamp. Match the quoted quantities
  // to the variant, independent of the database's order for tied rows.
  assert.equal(quote.unavailableItems.length, 2);
  const byVariant = new Map(quote.unavailableItems.map(item => [item.variantId, item]));
  for (const [variant, requested, available] of [[w.one.variant, 10, 4], [w.two.variant, 1, 0]] as const) {
    const item = byVariant.get(variant.id);
    assert.ok(item);
    assert.equal(item.variantName, variant.name);
    assert.equal(item.requested, requested);
    assert.equal(item.available, available);
  }

  const gateway = t.mock.method(getPaymentProvider("dummy"), "createOrder");
  await assert.rejects(
    placeOrder({ userId: w.userId, addressId: w.siteB.id, paymentMethod: "dummy", expectedTotalPaise: quote.totalPaise }), /OUT_OF_STOCK/);
  assert.equal(gateway.mock.callCount(), 0, "no gateway order for a basket that cannot be supplied");
  assert.equal(await db.order.count({ where: { userId: w.userId } }), 0);
  assert.deepEqual(await w.stored(), { [v1]: 10, [v2]: 1 }, "the basket is kept as asked");
});

test("a line out of stock everywhere adds nothing to the quote, its GST or its discount", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const [v1, v2] = [w.one.variant.id, w.two.variant.id];
  const coupon = await db.coupon.create({ data: { code: `S${randomUUID().slice(0, 8).toUpperCase()}`, type: "flat", value: 100 } });
  t.after(async () => { await db.coupon.delete({ where: { id: coupon.id } }); });
  await w.stock(w.a.id, v1, 10);
  await w.stock(w.a.id, v2, 0);
  await w.put(v1, 2);
  await w.put(v2, 3);
  const cart = await getCartSummary(w.userId, null, { pincode: w.pinA });
  const quote = await computeTotals(cart, w.pinA, null, coupon.code, w.userId);
  const goods = 2 * w.one.variant.pricePaise;
  assert.equal(cart.subtotalPaise, goods);
  assert.equal(quote.discountPaise, 100);
  assert.equal(quote.subtotalPaise + quote.taxPaise, goods - 100);
  assert.deepEqual(quote.unavailableLines, [w.two.product.title]);
});

test("stock restored between cart pricing and the quote requires a fresh full-price basket", async (t) => {
  const w = await world(t);
  const id = w.one.variant.id;
  await w.put(id, 10);
  for (const available of [0, 4]) {
    await w.stock(w.a.id, id, available);
    const snapshot = await getCartSummary(w.userId, null, { pincode: w.pinA });
    await w.stock(w.a.id, id, 10);
    const stale = await computeTotals(snapshot, w.pinA, null, null, w.userId);
    assert.equal(stale.unavailableItems.length, 1, "an incomplete price cannot become payable after replenishment");
    assert.equal(stale.unavailableItems[0].available, available);
    const fresh = await computeTotals(await getCartSummary(w.userId, null, { pincode: w.pinA }), w.pinA, null, null, w.userId);
    assert.deepEqual(fresh.unavailableItems, []);
    assert.equal(fresh.subtotalPaise + fresh.taxPaise, 10 * w.one.variant.pricePaise);
  }
});

test("accepting what the delivery site has stores that number, whatever the default site holds, and it can then be ordered", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const v = w.one.variant.id;
  await w.stock(w.a.id, v, 2); // default site: fewer than the delivery site
  await w.stock(w.b.id, v, 4);
  await w.put(v, 10);

  const cart = await getCartSummary(w.userId, null, { pincode: w.pinB });
  const short = await computeTotals(cart, w.pinB, null, null, w.userId);
  assert.deepEqual(short.unavailableItems.map((i) => [i.requested, i.available]), [[10, 4]]);

  await updateItemQty(w.userId, null, short.unavailableItems[0].itemId, 4, { pincode: w.pinB });
  assert.deepEqual(await w.stored(), { [v]: 4 }, "not cut to the 2 at the default site");

  const quote = await computeTotals(await getCartSummary(w.userId, null, { pincode: w.pinB }), w.pinB, null, null, w.userId);
  assert.deepEqual(quote.unavailableItems, []);
  const placed = await placeOrder({ userId: w.userId, addressId: w.siteB.id, paymentMethod: "dummy", expectedTotalPaise: quote.totalPaise });
  const order = await db.order.findUniqueOrThrow({ where: { orderNo: placed.orderNo }, include: { items: true } });
  assert.deepEqual(order.items.map((i) => i.qty), [4]);
});

test("the app's cart API judges the accepted quantity at the delivery pincode it is sent, and refuses a malformed one", { timeout: 30000 }, async (t) => {
  const w = await world(t);
  const v = w.one.variant.id;
  await w.stock(w.a.id, v, 2);
  await w.stock(w.b.id, v, 4);
  await w.put(v, 10);
  const firebaseUid = `uid-${randomUUID()}`;
  await db.user.update({ where: { id: w.userId }, data: { firebaseUid } });
  const itemId = (await getCartSummary(w.userId, null)).lines[0].itemId;
  const patch = (body: unknown) => handleUpdateCartItem(
    new Request("http://localhost/x", { method: "PATCH", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: JSON.stringify(body) }),
    itemId,
    { verify: async () => ({ uid: firebaseUid }) as never },
  );
  assert.equal((await patch({ qty: 4, pincode: "12" })).status, 400);
  assert.deepEqual(await w.stored(), { [v]: 10 });
  assert.equal((await patch({ qty: 4, pincode: w.pinB })).status, 200);
  assert.deepEqual(await w.stored(), { [v]: 4 });
  assert.equal((await patch({ qty: 4 })).status, 200);
  assert.deepEqual(await w.stored(), { [v]: 2 }, "without a pincode, the default site decides, as before");
});
