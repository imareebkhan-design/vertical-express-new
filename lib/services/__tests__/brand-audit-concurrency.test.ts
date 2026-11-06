import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { db } from "@/lib/db";
import { assignProductBrand, editBrand, setBrandActive } from "@/lib/services/admin/brands";

/**
 * PR #38 review item 1: an audit row's `before` must be the committed state
 * immediately before ITS write, even when another operator writes the same
 * record at the same moment.
 *
 * Each test holds a row lock in a first transaction, starts the audited write
 * (which must wait on that lock), changes the row in the first transaction and
 * commits. A preimage read outside the write transaction records the stale
 * original; a preimage read under the lock records the competing change.
 */

const tag = randomUUID().slice(0, 8);
const actor = { id: randomUUID() };
const brandIds: string[] = [];
/* A disposable draft product. Never a seeded one: a brand change correctly
   revokes the product's identity and commercial approvals (database
   triggers), which would leave a shared seeded product unsellable for every
   later test. */
let product: { id: string; brandId: string };

async function makeBrand(suffix: string) {
  const b = await db.brand.create({
    data: { slug: `zzz-lock-${tag}-${suffix}`, name: `ZZZ Lock ${tag} ${suffix}`, isActive: true },
    select: { id: true, slug: true, name: true },
  });
  brandIds.push(b.id);
  return b;
}

/** Holds FOR UPDATE on one row until `release()`, runs `change` and commits. */
function holdLock(sql: "brands" | "products", id: string, change: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const done = db.$transaction(
    async (tx) => {
      if (sql === "brands") await tx.$queryRaw`SELECT id FROM brands WHERE id = ${id}::uuid FOR UPDATE`;
      else await tx.$queryRaw`SELECT id FROM products WHERE id = ${id}::uuid FOR UPDATE`;
      locked();
      await gate;
      await change(tx);
    },
    { timeout: 20_000, maxWait: 10_000 }
  );
  return { isLocked, release, done };
}

before(async () => {
  const home = await makeBrand("home");
  const category = await db.category.findFirstOrThrow({ select: { id: true } });
  product = await db.product.create({
    data: { status: "draft", title: `ZZZ lock product ${tag}`, slug: `zzz-lock-product-${tag}`, categoryId: category.id, brandId: home.id },
    select: { id: true, brandId: true },
  });
});

after(async () => {
  await db.auditLog.deleteMany({ where: { actorId: actor.id } });
  if (product) await db.product.delete({ where: { id: product.id } });
  await db.brand.deleteMany({ where: { id: { in: brandIds } } });
});

test("a brand edit racing another edit records the competing name as its before-state", async () => {
  const b = await makeBrand("edit");
  const lock = holdLock("brands", b.id, (tx) => tx.brand.update({ where: { id: b.id }, data: { name: `ZZZ Lock ${tag} renamed` } }));
  await lock.isLocked;
  const edit = editBrand(actor, { originalSlug: b.slug, name: `ZZZ Lock ${tag} final`, slug: b.slug, isActive: true });
  await sleep(300); // the edit is now waiting on the lock
  lock.release();
  await lock.done;
  const r = await edit;
  assert.ok(r.ok);

  const rows = await db.auditLog.findMany({ where: { actorId: actor.id, entityId: b.id, action: "brand.edited" } });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].before, { name: `ZZZ Lock ${tag} renamed`, slug: b.slug, isActive: true });
  assert.equal((await db.brand.findUniqueOrThrow({ where: { id: b.id } })).name, `ZZZ Lock ${tag} final`);
});

test("retiring a brand that a concurrent request already retired writes no false audit row", async () => {
  const b = await makeBrand("retire");
  const lock = holdLock("brands", b.id, (tx) => tx.brand.update({ where: { id: b.id }, data: { isActive: false } }));
  await lock.isLocked;
  const retire = setBrandActive(actor, b.slug, false);
  await sleep(300);
  lock.release();
  await lock.done;
  const r = await retire;
  assert.deepEqual(r, { ok: true, value: { changed: false } });
  assert.equal(await db.auditLog.count({ where: { actorId: actor.id, entityId: b.id } }), 0);
});

test("a product brand reassignment racing another records the competing brand as its before-state", async () => {
  const [competing, target] = [await makeBrand("b"), await makeBrand("c")];
  const lock = holdLock("products", product.id, (tx) => tx.product.update({ where: { id: product.id }, data: { brandId: competing.id } }));
  await lock.isLocked;
  const assign = assignProductBrand(actor, product.id, target.id);
  await sleep(300);
  lock.release();
  await lock.done;
  const r = await assign;
  assert.ok(r.ok && r.value.changed);

  const rows = await db.auditLog.findMany({ where: { actorId: actor.id, entityId: product.id, action: "product.brand_assigned" } });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].before, { brandId: competing.id });
  assert.deepEqual(rows[0].after, { brandId: target.id, brandName: target.name });
});

test("edit and retire of a missing brand report NOT_FOUND and write nothing", async () => {
  assert.deepEqual(await editBrand(actor, { originalSlug: `zzz-missing-${tag}`, name: "ZZZ Missing", slug: `zzz-missing-${tag}`, isActive: true }), { ok: false, code: "NOT_FOUND" });
  assert.deepEqual(await setBrandActive(actor, `zzz-missing-${tag}`, false), { ok: false, code: "NOT_FOUND" });
  const before = await db.auditLog.count({ where: { actorId: actor.id } });
  assert.deepEqual(await assignProductBrand(actor, product.id, randomUUID()), { ok: false, code: "BRAND_NOT_FOUND" });
  assert.equal(await db.auditLog.count({ where: { actorId: actor.id } }), before);
});
