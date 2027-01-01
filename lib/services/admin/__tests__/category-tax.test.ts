import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { catalogListingWhere } from "@/lib/catalog-policy";
import { adminListCategories } from "@/lib/services/admin/categories";
import { CATEGORY_TAX_ACTION, setCategoryTax } from "@/lib/services/admin/category-tax";
import { validateCommercialReadiness } from "@/lib/services/admin/commercial-readiness";
import { currentOffer, recordCommercialReview } from "@/lib/services/admin/commercial-review";
import { sellableReasons } from "@/lib/services/admin/publish-guard";
import { addItem, getCartSummary, getOrCreateCart, resolveWarehouseId } from "@/lib/services/cart";
import { assertCheckoutCatalogue } from "@/lib/services/checkout-catalogue";
import { approveSyntheticProductForSale, createApprovedCatalogueFixture } from "@/test-support/catalogue-fixtures";

/**
 * A category's HSN/GST from the console (P1-14). The promise that matters is
 * ISS-105's: after any tax change, a product is either sellable at the new rate
 * or not listed. Never listed and refused by the cart.
 */
const ACTOR = { id: null, email: "owner@example.test" };
const REASON = "Checked against the supplier price list";
const BY = "Test accountant, letter of 1 Jan";
const cleanups: (() => Promise<void>)[] = [];
after(async () => { for (const c of cleanups.reverse()) await c(); });

/** An approved, listed product in a category of its own taxed at 18%. */
async function shop() {
  const slug = `zz-tax-${randomUUID().slice(0, 8)}`;
  const category = await db.category.create({ data: { slug, name: slug, hsnCode: "8205", gstRateBps: 1800 } });
  const f = await createApprovedCatalogueFixture();
  await db.product.update({ where: { id: f.product.id }, data: { categoryId: category.id } });
  await approveSyntheticProductForSale(f.product.id);
  cleanups.push(async () => {
    await db.inventory.deleteMany({ where: { variantId: f.variant.id } });
    await db.auditLog.deleteMany({ where: { entityId: { in: [category.id, f.product.id] } } });
    await f.cleanup();
    await db.category.delete({ where: { id: category.id } });
  });
  return { slug, category, productId: f.product.id, variant: f.variant };
}
const listed = (id: string) => db.product.count({ where: { AND: [catalogListingWhere(), { id }] } });
const audits = (id: string) => db.auditLog.findMany({ where: { entityId: id, action: CATEGORY_TAX_ACTION }, orderBy: { createdAt: "asc" } });
const review = async (productId: string) =>
  recordCommercialReview({ productId, actor: ACTOR, reason: REASON, seen: (await currentOffer(db, productId))! });

test("a change that withdraws approvals says how many first, and saves nothing until accepted", async () => {
  const s = await shop();
  const r = await setCategoryTax(s.slug, { hsn: "2523", ratePct: 18, confirmedBy: BY }, ACTOR);
  assert.deepEqual(r, { ok: false, code: "WITHDRAWS_REVIEWS", reviews: 1 });
  const row = await db.category.findUniqueOrThrow({ where: { id: s.category.id } });
  assert.equal(row.hsnCode, "8205");
  assert.equal((await audits(s.category.id)).length, 0);
  assert.equal(await listed(s.productId), 1);
});

test("ISS-105: a tax change never leaves a product listed that the cart refuses", async () => {
  const s = await shop();
  assert.equal(await listed(s.productId), 1);
  assert.deepEqual(await setCategoryTax(s.slug, { hsn: "8205", ratePct: 5, confirmedBy: BY }, ACTOR, 1), { ok: true, changed: true, reviewsWithdrawn: 1 });
  assert.equal(await listed(s.productId), 0, "off the shelf in the same moment");
  assert.notDeepEqual(await validateCommercialReadiness(db, s.productId), []);

  // Approving the price again, at the new rate, puts it back on sale.
  assert.equal((await review(s.productId)).ok, true);
  assert.equal(await listed(s.productId), 1);
  assert.deepEqual(await validateCommercialReadiness(db, s.productId), []);
});

test("the cart carries the category's rate, and an order quoted at an old rate is refused", async () => {
  const s = await shop();
  const anon = randomUUID();
  const cart = await getOrCreateCart(null, anon);
  cleanups.push(async () => { await db.cartItem.deleteMany({ where: { cartId: cart!.id } }); await db.cart.delete({ where: { id: cart!.id } }); });
  /* Stock where a guest's cart looks for it, so any refusal is about tax. */
  await db.inventory.upsert({
    where: { variantId_warehouseId: { variantId: s.variant.id, warehouseId: await resolveWarehouseId(null) } },
    update: { qtyOnHand: 10 },
    create: { variantId: s.variant.id, warehouseId: await resolveWarehouseId(null), qtyOnHand: 10 },
  });
  await addItem(null, anon, s.variant.id, 1);
  const [line] = (await getCartSummary(null, anon)).lines;
  assert.deepEqual(line.tax, { hsn: "8205", ratePct: 18 });
  await db.$transaction((tx) => assertCheckoutCatalogue(tx, [line]));

  await setCategoryTax(s.slug, { hsn: "8205", ratePct: 5, confirmedBy: BY }, ACTOR, 1);
  await review(s.productId);
  // The product is sellable again, but this line was quoted at 18%.
  await assert.rejects(db.$transaction((tx) => assertCheckoutCatalogue(tx, [line])), /OUT_OF_STOCK/);
  assert.deepEqual((await getCartSummary(null, anon)).lines[0].tax, { hsn: "8205", ratePct: 5 });
});

test("setting the first tax unblocks selling; until then the publish gate names it", async () => {
  const slug = `zz-tax-new-${randomUUID().slice(0, 8)}`;
  const c = await db.category.create({ data: { slug, name: slug } });
  const f = await createApprovedCatalogueFixture();
  cleanups.push(async () => {
    await db.auditLog.deleteMany({ where: { entityId: c.id } });
    await f.cleanup();
    await db.category.delete({ where: { id: c.id } });
  });
  await db.product.update({ where: { id: f.product.id }, data: { categoryId: c.id } });
  const missing = `No confirmed HSN/GST for category ${slug}`;
  assert.ok((await sellableReasons(db, f.product.id)).includes(missing));
  assert.deepEqual(await setCategoryTax(slug, { hsn: "440890", ratePct: 0, confirmedBy: BY }, ACTOR), { ok: true, changed: true, reviewsWithdrawn: 0 });
  assert.ok(!(await sellableReasons(db, f.product.id)).includes(missing), "0% is a rate");
});

test("confirming the same values records who, and withdraws nothing", async () => {
  const s = await shop();
  const row = async () => (await adminListCategories()).find((c) => c.slug === s.slug);
  assert.equal((await row())?.taxConfirmed, null, "copied values are nobody's confirmation");
  assert.deepEqual(await setCategoryTax(s.slug, { hsn: "8205", ratePct: 18, confirmedBy: BY }, ACTOR), { ok: true, changed: false, reviewsWithdrawn: 0 });
  assert.equal(await listed(s.productId), 1);
  assert.equal((await row())?.taxConfirmed?.by, BY);
  const [a] = await audits(s.category.id);
  assert.deepEqual(a.before, { slug: s.slug, hsn: "8205", ratePct: 18 });
  assert.deepEqual(a.after, { slug: s.slug, hsn: "8205", ratePct: 18, confirmedBy: BY, reviewsWithdrawn: 0, by: ACTOR.email });
});

test("the page names the latest confirmation, per category", async () => {
  const [one, two] = [await shop(), await shop()];
  await setCategoryTax(one.slug, { hsn: "8205", ratePct: 18, confirmedBy: "First" }, ACTOR);
  await setCategoryTax(two.slug, { hsn: "8205", ratePct: 18, confirmedBy: "Other category" }, ACTOR);
  await setCategoryTax(one.slug, { hsn: "8205", ratePct: 18, confirmedBy: "Second" }, ACTOR);
  const by = Object.fromEntries((await adminListCategories()).map((c) => [c.slug, c.taxConfirmed?.by]));
  assert.equal(by[one.slug], "Second");
  assert.equal(by[two.slug], "Other category");
});

test("bad values are refused before anything is read or written", async () => {
  const s = await shop();
  const good = { hsn: "8205", ratePct: 5, confirmedBy: BY };
  for (const bad of [{ hsn: "820" }, { hsn: "82051" }, { hsn: "82 05" }, { ratePct: -1 }, { ratePct: 40.5 }, { ratePct: 5.125 }, { ratePct: NaN }, { confirmedBy: "  " }]) {
    assert.deepEqual(await setCategoryTax(s.slug, { ...good, ...bad }, ACTOR, 9), { ok: false, code: "INVALID" }, JSON.stringify(bad));
  }
  assert.deepEqual(await setCategoryTax("zz-no-such", good, ACTOR), { ok: false, code: "NOT_FOUND" });
  assert.equal((await audits(s.category.id)).length, 0);
});

test("a review racing a tax change ends listed and sellable, or not listed; never in between", async () => {
  const s = await shop();
  let rate = 18;
  for (let i = 0; i < 12; i++) {
    rate = rate === 18 ? 5 : 18;
    const seen = (await currentOffer(db, s.productId))!;
    await Promise.all([
      setCategoryTax(s.slug, { hsn: "8205", ratePct: rate, confirmedBy: BY }, ACTOR, 1),
      recordCommercialReview({ productId: s.productId, actor: ACTOR, reason: REASON, seen }),
    ]);
    const on = await listed(s.productId);
    const problems = await validateCommercialReadiness(db, s.productId);
    assert.equal(on === 1, problems.length === 0, `round ${i}: listed=${on}, problems=${problems.join("; ")}`);
  }
});
