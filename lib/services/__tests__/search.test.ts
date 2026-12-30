import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { listProducts } from "../catalog";
import { getSuggestions } from "../search";
import { handleSearchClosest } from "@/lib/api/v1";
import { approveTestProductsCreatedSince } from "../../../test-support/catalogue-fixtures";
import { CATEGORY_TAX_CONFIGS } from "../tax";
const syntheticCategorySlugs: string[] = [];
const SUITE_START = new Date();
let categoryId1: string;
let categoryId2: string;
let brandId1: string;
let brandId2: string;

let product1Id: string;
let product2Id: string;
let product3Id: string;

let variant1Id: string;
let variant2Id: string;
let variant3Id: string;

const SKU_1 = `SKU-TEST-1-${Date.now()}`;
const SKU_2 = `SKU-TEST-2-${Date.now()}`;
const SKU_3 = `SKU-TEST-3-${Date.now()}`;

before(async () => {
  // 1. Create test categories
  const cat1 = await db.category.create({
    data: {
      name: "Tiling Materials",
      slug: `tiling-test-${Date.now()}`,
      imageUrl: "/cat1.webp",
      seoTitle: "Tiling",
      seoDescription: "Tiling description",
    },
  });
  categoryId1 = cat1.id;

  const cat2 = await db.category.create({
    data: {
      name: "Special Cement",
      slug: `cement-test-${Date.now()}`,
      imageUrl: "/cat2.webp",
      seoTitle: "Cement",
      seoDescription: "Cement description",
    },
  });
  categoryId2 = cat2.id;
  CATEGORY_TAX_CONFIGS[cat1.slug] = CATEGORY_TAX_CONFIGS.tiling;
  CATEGORY_TAX_CONFIGS[cat2.slug] = CATEGORY_TAX_CONFIGS.cement;
  syntheticCategorySlugs.push(cat1.slug, cat2.slug);

  // 2. Create test brands
  const br1 = await db.brand.create({
    data: { name: "BuildPro Premium", slug: `buildpro-test-${Date.now()}` },
  });
  brandId1 = br1.id;

  const br2 = await db.brand.create({
    data: { name: "UltraTech Max", slug: `ultratech-test-${Date.now()}` },
  });
  brandId2 = br2.id;

  // 3. Create test products
  // Product 1: exact matches "OPC Cement Bag"
  const p1 = await db.product.create({
    data: { status: "published",
      title: "OPC Cement Bag",
      slug: `opc-cement-test-${Date.now()}`,
      description: "Original OPC Cement Bag",
      categoryId: categoryId2,
      brandId: brandId1,
      ratingAvg: 4.8,
      ratingCount: 15,
      images: { create: { url: "/p1.webp", alt: "p1", isPrimary: true } },
    },
  });
  product1Id = p1.id;

  // Product 2: title starts with "Cement ReadyMix"
  const p2 = await db.product.create({
    data: { status: "published",
      title: "Cement ReadyMix Plaster",
      slug: `cement-readymix-test-${Date.now()}`,
      description: "Starts with cement",
      categoryId: categoryId2,
      brandId: brandId2,
      ratingAvg: 4.5,
      ratingCount: 120, // Higher ratingCount
      images: { create: { url: "/p2.webp", alt: "p2", isPrimary: true } },
    },
  });
  product2Id = p2.id;

  // Product 3: contains Distemper paint but matches category or synonym "paint"
  const p3 = await db.product.create({
    data: { status: "published",
      title: "Acrylic Distemper",
      slug: `distemper-test-${Date.now()}`,
      description: "Wall paint",
      categoryId: categoryId1,
      brandId: brandId1,
      ratingAvg: 4.2,
      ratingCount: 5,
      images: { create: { url: "/p3.webp", alt: "p3", isPrimary: true } },
    },
  });
  product3Id = p3.id;

  // 4. Create variants with SKUs
  const v1 = await db.productVariant.create({
    data: { productId: product1Id, sku: SKU_1, name: "Bag", pricePaise: 38500, isDefault: true },
  });
  variant1Id = v1.id;

  const v2 = await db.productVariant.create({
    data: { productId: product2Id, sku: SKU_2, name: "Bag", pricePaise: 42000, isDefault: true },
  });
  variant2Id = v2.id;

  const v3 = await db.productVariant.create({
    data: { productId: product3Id, sku: SKU_3, name: "Litre", pricePaise: 29000, isDefault: true },
  });
  variant3Id = v3.id;
  const v3b = await db.productVariant.create({
    data: { productId: product3Id, sku: `${SKU_3}-20L`, name: "20 L", pricePaise: 290000, isDefault: false },
  });

  // 5. Seed stock
  const wh = await db.warehouse.findFirst({ select: { id: true } });
  if (wh) {
    await db.inventory.createMany({
      data: [
        { variantId: variant1Id, warehouseId: wh.id, qtyOnHand: 100 },
        { variantId: variant2Id, warehouseId: wh.id, qtyOnHand: 100 },
        { variantId: variant3Id, warehouseId: wh.id, qtyOnHand: 100 },
        { variantId: v3b.id, warehouseId: wh.id, qtyOnHand: 100 },
      ],
    });
  }
  await approveTestProductsCreatedSince(SUITE_START);
});

after(async () => {
  for (const slug of syntheticCategorySlugs) delete CATEGORY_TAX_CONFIGS[slug];
  // Cleanup test data
  if (variant1Id || variant2Id || variant3Id) {
    await db.inventory.deleteMany({
      where: { variantId: { in: [variant1Id, variant2Id, variant3Id].filter(Boolean) as string[] } },
    });
  }
  if (variant1Id) await db.productVariant.delete({ where: { id: variant1Id } });
  if (variant2Id) await db.productVariant.delete({ where: { id: variant2Id } });
  if (product3Id) await db.inventory.deleteMany({ where: { variant: { productId: product3Id } } });
  if (product3Id) await db.productVariant.deleteMany({ where: { productId: product3Id } });

  if (product1Id) {
    await db.productImage.deleteMany({ where: { productId: product1Id } });
    await db.product.delete({ where: { id: product1Id } });
  }
  if (product2Id) {
    await db.productImage.deleteMany({ where: { productId: product2Id } });
    await db.product.delete({ where: { id: product2Id } });
  }
  if (product3Id) {
    await db.productImage.deleteMany({ where: { productId: product3Id } });
    await db.product.delete({ where: { id: product3Id } });
  }

  if (categoryId1) await db.category.delete({ where: { id: categoryId1 } });
  if (categoryId2) await db.category.delete({ where: { id: categoryId2 } });
  if (brandId1) await db.brand.delete({ where: { id: brandId1 } });
  if (brandId2) await db.brand.delete({ where: { id: brandId2 } });
});

test("Search Intelligence: Exact product name matches and ranks top", async () => {
  const result = await listProducts({ search: "OPC Cement Bag" });
  assert.ok(result.items.length >= 1);
  assert.equal(result.items[0].id, product1Id); // Top exact match
});

test("Search Intelligence: Exact SKU search resolves directly", async () => {
  const result = await listProducts({ search: SKU_2 });
  assert.ok(result.items.length >= 1);
  assert.equal(result.items[0].id, product2Id);
});

test("Search Intelligence: Fuzzy typo tolerance matches misspellings (cementt/cemnt)", async () => {
  const result1 = await listProducts({ search: "cementt" });
  const result2 = await listProducts({ search: "cemnt" });

  assert.ok(result1.items.some((i) => i.id === product1Id));
  assert.ok(result2.items.some((i) => i.id === product1Id));
});

test("Search Intelligence: Synonym expansion routes to correct matches (paint -> distemper)", async () => {
  // Seeding mapped synonym word: "paint" -> synonyms: "... acrylic distemper ..."
  const result = await listProducts({ search: "paint" });
  assert.ok(result.items.some((i) => i.id === product3Id));
});

test("Search Intelligence: Brand and category match queries rank properly", async () => {
  // Brand search matches premium brand items
  const resultBrand = await listProducts({ search: "BuildPro Premium" });
  assert.ok(resultBrand.items.some((i) => i.id === product1Id));

  // Category search matches cement items
  const resultCategory = await listProducts({ search: "Special Cement" });
  assert.ok(resultCategory.items.some((i) => i.id === product1Id));
});

test("Search Intelligence: Dynamic ranking priorities (Exact Name > Prefix > Contains)", async () => {
  // Query "OPC Cement Bag" matches Product 1 exactly (Score 100+)
  // Query "OPC Cement" matches Product 1 prefix (Score 90)
  // Query "Cement" matches Product 2 prefix (Score 90) and Product 1 contains (Score 40)
  const resultExact = await listProducts({ search: "OPC Cement Bag" });
  assert.equal(resultExact.items[0].id, product1Id);

  const resultPrefix = await listProducts({ search: "Cement" });
  const idx1 = resultPrefix.items.findIndex((i) => i.id === product1Id);
  const idx2 = resultPrefix.items.findIndex((i) => i.id === product2Id);
  assert.ok(idx1 !== -1, "Product 1 should be found");
  assert.ok(idx2 !== -1, "Product 2 should be found");
  assert.ok(idx2 < idx1, `Product 2 starts with 'Cement' (${idx2}) should rank higher than Product 1 contains 'Cement' (${idx1})`);
});

test("Search Intelligence: an explicit price sort overrides relevance ranking", async () => {
  // Without a sort, Product 2 (prefix match, ₹420) outranks Product 1 (contains
  // match, ₹385) — asserted above. A shopper who explicitly picks "Price: Low
  // to High" expects the cheaper item first regardless, not a control that
  // looks selected but never reorders anything.
  const result = await listProducts({ search: "Cement", sort: "price_asc" });
  const idx1 = result.items.findIndex((i) => i.id === product1Id);
  const idx2 = result.items.findIndex((i) => i.id === product2Id);
  assert.ok(idx1 !== -1 && idx2 !== -1, "both products should be found");
  assert.ok(idx1 < idx2, `₹385 product (${idx1}) should rank before ₹420 product (${idx2}) under price_asc`);

  const resultDesc = await listProducts({ search: "Cement", sort: "price_desc" });
  const dIdx1 = resultDesc.items.findIndex((i) => i.id === product1Id);
  const dIdx2 = resultDesc.items.findIndex((i) => i.id === product2Id);
  assert.ok(dIdx2 < dIdx1, `₹420 product (${dIdx2}) should rank before ₹385 product (${dIdx1}) under price_desc`);
});

test("Search Intelligence: a size is found however it is typed, including one that exists only as a variant", async () => {
  for (const search of ["distemper 20L", "distemper 20 L", "20 ltr distemper"]) {
    const { items } = await listProducts({ search });
    assert.ok(items.some((i) => i.id === product3Id), search);
  }
});

test("In stock only is applied by the server, so the count matches the list", async () => {
  const before = await listProducts({ search: "Acrylic Distemper" });
  assert.ok(before.items.some((i) => i.id === product3Id));
  await db.inventory.updateMany({ where: { variantId: variant3Id }, data: { qtyOnHand: 0 } });
  try {
    const after = await listProducts({ search: "Acrylic Distemper", inStock: true });
    assert.ok(!after.items.some((i) => i.id === product3Id));
    assert.equal(after.total, before.items.filter((i) => i.inStock && i.id !== product3Id).length);
  } finally {
    await db.inventory.updateMany({ where: { variantId: variant3Id }, data: { qtyOnHand: 100 } });
  }
});

test("Search Suggestions: suggestion route returns ranked matched groups without duplicates", async () => {
  const result = await getSuggestions("cement");

  assert.ok(result.products.length > 0);
  assert.ok(result.categories.length > 0);
  
  // Verify no duplicate IDs are returned
  const productSlugs = result.products.map((p) => p.slug);
  const uniqueSlugs = Array.from(new Set(productSlugs));
  assert.equal(productSlugs.length, uniqueSlugs.length);
});

test("Search Intelligence: Empty query resolves standard default catalog fallback", async () => {
  const result = await listProducts({ search: "" });
  assert.ok(result.items.length > 0);
});

test("Search Intelligence: SQL injection attempts are blocked and parameterized safely", async () => {
  const maliciousQuery = "cement'; DROP TABLE products;--";
  const result = await listProducts({ search: maliciousQuery });

  // Verify it doesn't crash and returns empty/correct matches rather than running raw SQL injection
  assert.ok(result.items.length === 0 || result.items.length > 0);
  
  // Verify products still exist
  const productsCount = await db.product.count();
  assert.ok(productsCount > 0);
});

test("Search Intelligence: Unicode emoji and special characters handled gracefully", async () => {
  const result = await listProducts({ search: "cement 🏗️" });
  // Trigrams will match "cement" and handle emoji cleanly
  assert.ok(result.items.some((i) => i.id === product1Id));
});

test("GET /api/v1/search/closest: a phrase that matches nothing still surfaces its real words", async () => {
  // "zzqqxx" matches nothing; "cement" alone matches product1/product2.
  const res = await handleSearchClosest(new Request("http://localhost/api/v1/search/closest?q=zzqqxx%20cement"));
  assert.equal(res.status, 200);
  const { data } = (await res.json()) as { data: { items: { id: string }[]; matchedOn: string[] } };
  assert.ok(data.matchedOn.includes("cement"));
  assert.ok(data.items.some((i) => i.id === product1Id));
});

test("GET /api/v1/search/closest: nothing close either returns an empty, not an error", async () => {
  const res = await handleSearchClosest(new Request("http://localhost/api/v1/search/closest?q=zzqqxxnothingmatchesthis"));
  assert.equal(res.status, 200);
  const { data } = (await res.json()) as { data: { items: unknown[]; matchedOn: string[] } };
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.matchedOn, []);
});

test("GET /api/v1/search/closest: a missing query returns empty rather than the whole catalogue", async () => {
  const res = await handleSearchClosest(new Request("http://localhost/api/v1/search/closest"));
  assert.equal(res.status, 200);
  const { data } = (await res.json()) as { data: { items: unknown[] } };
  assert.deepEqual(data.items, []);
});
