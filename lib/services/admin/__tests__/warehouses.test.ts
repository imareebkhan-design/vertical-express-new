import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { catalogListingWhere } from "@/lib/catalog-policy";
import { bulkSavePincodes, includePincodes, savePincode, setPincodeIncluded } from "@/lib/services/admin/serviceability-write";
import { adminListWarehouses, saveWarehouse, setWarehouseActive, WarehouseClosedError } from "@/lib/services/admin/warehouses";
import { resolveWarehouseId } from "@/lib/services/cart";
import { createApprovedCatalogueFixture } from "@/test-support/catalogue-fixtures";
import { liveTestCityId } from "@/test-support/service-city";

const ACTOR = { id: null, email: "owner@example.test" };
const PINS = ["199941", "199942"];
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of cleanups.reverse()) await c(); });

const place = (name: string) => ({ name, city: "Srinagar", pincode: "190001" });
async function add(name = `ZZ Warehouse ${randomUUID().slice(0, 8)}`) {
  const r = await saveWarehouse(null, place(name), ACTOR);
  assert.ok(r.ok);
  const id = r.value.id;
  cleanups.push(async () => {
    await db.auditLog.deleteMany({ where: { entityId: id } });
    await db.warehouse.delete({ where: { id } });
  });
  return { id, name };
}
const audits = (id: string) => db.auditLog.findMany({ where: { entityId: id, entityType: "Warehouse" }, orderBy: { createdAt: "asc" } });
const active = async (id: string) => (await db.warehouse.findUniqueOrThrow({ where: { id } })).isActive;
const terms = (warehouseId: string) => ({ warehouseId, etaMinutes: 0, deliveryFeePaise: 0, codAllowed: false, area: null });
const clearPins = async () => {
  const rows = await db.serviceablePincode.findMany({ where: { pincode: { in: PINS } }, select: { id: true } });
  await db.auditLog.deleteMany({ where: { entityId: { in: rows.map((r) => r.id) } } });
  await db.serviceablePincode.deleteMany({ where: { pincode: { in: PINS } } });
};

test("adding and renaming are recorded; a name is used once, whatever its capitals", async () => {
  const a = await add();
  const b = await add();
  assert.deepEqual(await saveWarehouse(b.id, place(a.name.toUpperCase()), ACTOR), { ok: false, code: "DUPLICATE_NAME" });
  assert.deepEqual(await saveWarehouse(null, place(` ${a.name} `), ACTOR), { ok: false, code: "DUPLICATE_NAME" });
  assert.deepEqual(await saveWarehouse(randomUUID(), place("ZZ nowhere"), ACTOR), { ok: false, code: "NOT_FOUND" });

  const renamed = `${a.name} East`;
  assert.ok((await saveWarehouse(a.id, { ...place(renamed), pincode: "190002" }, ACTOR)).ok);
  assert.ok((await saveWarehouse(a.id, { ...place(renamed), pincode: "190002" }, ACTOR)).ok);
  const log = await audits(a.id);
  assert.deepEqual(log.map((l) => l.action), ["warehouse.added", "warehouse.updated"], "saving the same again writes nothing");
  assert.deepEqual(log[1].before, place(a.name));
  assert.deepEqual(log[1].after, { ...place(renamed), pincode: "190002", by: ACTOR.email });
});

test("two at once cannot take one name", async () => {
  const name = `ZZ Race ${randomUUID().slice(0, 8)}`;
  const r = await Promise.all([1, 2, 3, 4].map(() => saveWarehouse(null, place(name), ACTOR)));
  const made = r.flatMap((x) => (x.ok ? [x.value.id] : []));
  cleanups.push(async () => {
    await db.auditLog.deleteMany({ where: { entityId: { in: made } } });
    await db.warehouse.deleteMany({ where: { id: { in: made } } });
  });
  assert.equal(made.length, 1);
});

test("it is not switched off while it supplies pincodes, holds stock or is a product's only shelf", async () => {
  const w = await add();
  const city = await liveTestCityId();
  const f = await createApprovedCatalogueFixture();
  cleanups.push(() => f.cleanup(), clearPins);
  const off = () => setWarehouseActive(w.id, false, ACTOR);
  const none = { pincodes: 0, unitsOnHand: 0, openOrders: 0, onlyStockedHere: 0 };

  assert.ok((await includePincodes(city, [PINS[0]], terms(w.id), randomUUID())).ok);
  assert.deepEqual(await off(), { ok: false, code: "IN_USE", use: { ...none, pincodes: 1 } });
  assert.ok((await setPincodeIncluded(PINS[0], false, randomUUID())).ok);

  await db.inventory.deleteMany({ where: { variantId: f.variant.id } });
  await db.inventory.create({ data: { variantId: f.variant.id, warehouseId: w.id, qtyOnHand: 7 } });
  assert.deepEqual(await off(), { ok: false, code: "IN_USE", use: { ...none, unitsOnHand: 7, onlyStockedHere: 1 } });
  const listed = () => db.product.count({ where: { AND: [catalogListingWhere(), { id: f.product.id }] } });
  assert.equal(await listed(), 1);

  // Stock moved elsewhere, with the record left behind at zero.
  const other = await add();
  await db.inventory.updateMany({ where: { variantId: f.variant.id, warehouseId: w.id }, data: { qtyOnHand: 0 } });
  await db.inventory.create({ data: { variantId: f.variant.id, warehouseId: other.id, qtyOnHand: 7 } });
  assert.deepEqual((await adminListWarehouses()).find((x) => x.id === w.id)?.use, none);
  assert.deepEqual(await off(), { ok: true, value: null });
  assert.equal(await listed(), 1, "the product stays in the shop");
  assert.equal((await audits(w.id)).at(-1)?.action, "warehouse.switched_off");

  // Closed: no pincode can be pointed at it, by any route.
  const back = await setPincodeIncluded(PINS[0], true, randomUUID());
  assert.ok(!back.ok && back.message.includes(w.name));
  const inc = await includePincodes(city, [PINS[1]], terms(w.id), randomUUID());
  assert.ok(!inc.ok && inc.reason === "invalid");
  const file = await bulkSavePincodes(
    [{ pincode: PINS[1], warehouseCode: w.name, etaMinutes: 0, deliveryFeePaise: 0, codAllowed: false, isActive: true }], randomUUID(), city
  );
  assert.ok(!file.ok && file.error.includes("switched off"));
  await assert.rejects(savePincode({ pincode: PINS[1], cityId: city, isActive: true, ...terms(w.id) }, randomUUID()), WarehouseClosedError);
  assert.equal(await db.serviceablePincode.count({ where: { pincode: PINS[1] } }), 0);

  assert.ok((await setWarehouseActive(w.id, true, ACTOR)).ok);
  assert.ok((await setPincodeIncluded(PINS[0], true, randomUUID())).ok);
});

test("a pincode moved to a warehouse as it closes never ends on a closed one", async () => {
  const w = await add();
  const city = await liveTestCityId();
  cleanups.push(clearPins);
  for (let i = 0; i < 12; i++) {
    await clearPins();
    await setWarehouseActive(w.id, true, ACTOR);
    await Promise.all([
      setWarehouseActive(w.id, false, ACTOR),
      savePincode({ pincode: PINS[0], cityId: city, isActive: true, ...terms(w.id) }, randomUUID()).catch((e) => assert.ok(e instanceof WarehouseClosedError)),
    ]);
    const served = await db.serviceablePincode.count({ where: { warehouseId: w.id, isActive: true } });
    assert.ok(!(served > 0 && !(await active(w.id))), `round ${i}`);
  }
});

test("a shipment still out holds its warehouse open, whatever the order says", async () => {
  const w = await add();
  const user = await db.user.create({ data: { id: randomUUID(), email: `zz-${randomUUID()}@example.test` } });
  const order = await db.order.create({
    data: {
      orderNo: `ZZW${randomUUID().slice(0, 8)}`, userId: user.id, address: {}, paymentMethod: "cod", subtotalPaise: 100, totalPaise: 100,
      status: "delivered", shipments: { create: { sequence: 1, speedClass: "scheduled", status: "out_for_delivery", warehouseId: w.id } },
    },
  });
  cleanups.push(async () => { await db.order.delete({ where: { id: order.id } }); await db.user.delete({ where: { id: user.id } }); });

  for (const status of ["delivered", "cancelled"] as const) {
    await db.order.update({ where: { id: order.id }, data: { status } });
    const r = await setWarehouseActive(w.id, false, ACTOR);
    assert.ok(!r.ok && r.code === "IN_USE" && r.use.openOrders === 1, status);
  }
  await db.shipment.updateMany({ where: { orderId: order.id }, data: { status: "delivered" } });
  assert.ok((await setWarehouseActive(w.id, false, ACTOR)).ok);
});

test("pincodes included as their warehouse closes are refused, never an unexplained failure", async () => {
  const w = await add();
  const city = await liveTestCityId();
  cleanups.push(clearPins);
  for (let i = 0; i < 12; i++) {
    await clearPins();
    await setWarehouseActive(w.id, true, ACTOR);
    const [, included] = await Promise.all([
      setWarehouseActive(w.id, false, ACTOR),
      includePincodes(city, PINS, terms(w.id), randomUUID()),
    ]);
    const served = await db.serviceablePincode.count({ where: { warehouseId: w.id, isActive: true } });
    assert.equal(served, included.ok ? PINS.length : 0, `round ${i}: all or none`);
    assert.equal(await active(w.id), included.ok, `round ${i}`);
  }
});

test("a shopper with no delivery address is shown the stock of an open warehouse", async () => {
  const w = await add();
  await db.warehouse.update({ where: { id: w.id }, data: { createdAt: new Date("2000-01-01") } });
  assert.equal(await resolveWarehouseId(null), w.id, "the oldest open one");
  assert.ok((await setWarehouseActive(w.id, false, ACTOR)).ok);
  const next = await resolveWarehouseId(null);
  assert.notEqual(next, w.id);
  assert.equal(await active(next), true);
});

test("the last active warehouse stays on", async () => {
  const w = await add();
  const others = await db.warehouse.findMany({ where: { isActive: true, NOT: { id: w.id } }, select: { id: true } });
  const ids = others.map((o) => o.id);
  await db.warehouse.updateMany({ where: { id: { in: ids } }, data: { isActive: false } });
  try {
    assert.deepEqual(await setWarehouseActive(w.id, false, ACTOR), { ok: false, code: "LAST_ACTIVE" });
  } finally {
    await db.warehouse.updateMany({ where: { id: { in: ids } }, data: { isActive: true } });
  }
});
