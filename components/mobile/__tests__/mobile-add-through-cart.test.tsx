import test, { afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";
import type { ProductDetail, CatalogItem } from "@/lib/services/catalog";

/**
 * P0-11b, "add-to-cart lost on fast navigation". The mobile product page and
 * the mobile product card called the `addToCart` server action directly and
 * then read the cart again. The cart provider never knew about that write: no
 * count change, the add's own answer thrown away, failures silent, and the line
 * shown only after a second, queued read came back. Leave the page in that
 * window and the cart looked as if nothing had been added.
 *
 * Every add must go through the provider's `addItem`. A direct call to the
 * server action fails this test.
 */

let lines: Array<{ itemId: string; variantId: string; qty: number }> = [];
const added: Array<{ variantId: string; qty: number }> = [];
mock.module("@/hooks/use-cart", {
  namedExports: {
    useCart: () => ({
      summary: { cartId: null, lines, count: lines.length },
      addItem: async (variantId: string, qty: number) => { added.push({ variantId, qty }); return true; },
      updateItem: async () => {},
      removeItem: async () => {},
      refresh: async () => {},
      wishlistIds: new Set<string>(),
      setWishlisted() {},
    }),
  },
});
mock.module("@/actions/cart", { namedExports: { addToCart: async () => { throw new Error("Unexpected direct cart write"); } } });
mock.module("@/actions/wishlist", { namedExports: { toggleWishlist: async () => ({ ok: true, data: { added: true } }) } });
mock.module("@/actions/product-enquiry", {
  namedExports: { submitProductEnquiryAction: async () => ({ ok: true, data: { enquiryNo: "ENQ-20261101-ABCDEF12" } }) },
});
mock.module("@/hooks/use-back-or", { namedExports: { useBackOr: () => () => {} } });
mock.module("@/lib/native/haptics", { namedExports: { triggerHaptic() {} } });

let RTL: typeof import("@testing-library/react");
let CommerceModeProvider: typeof import("@/components/shop/commerce-mode-provider").CommerceModeProvider;
let MobileProductView: typeof import("@/components/mobile/product/mobile-product-view").MobileProductView;
let MobileProductCard: typeof import("@/components/mobile/home/mobile-product-card").MobileProductCard;
before(async () => {
  RTL = await import("@testing-library/react");
  ({ CommerceModeProvider } = await import("@/components/shop/commerce-mode-provider"));
  ({ MobileProductView } = await import("@/components/mobile/product/mobile-product-view"));
  ({ MobileProductCard } = await import("@/components/mobile/home/mobile-product-card"));
});

afterEach(() => { RTL.cleanup(); added.length = 0; lines = []; });

/* Test fixture only: the price is a placeholder, not a catalogue value. */
const detail: ProductDetail = {
  id: "11111111-1111-4111-8111-111111111111", slug: "test-cement", title: "Test Cement", description: null,
  brandName: "Test Brand", brandSlug: "test-brand", categoryName: "Cement", categorySlug: "cement", categoryIsBulk: true,
  deliverySpeed: null, unitLabel: "per bag", specs: [], ratingAvg: 0, ratingCount: 0, images: [], purchasable: true,
  variants: [{ id: "v-50", name: "50 kg", sku: "T-50", pricePaise: 10000, compareAtPaise: null, isDefault: true, bulkTiers: [], inStock: true }],
};
const item: CatalogItem = {
  id: detail.id, slug: detail.slug, title: detail.title, brandName: "Test Brand", categorySlug: "cement", categoryIsBulk: true,
  deliverySpeed: null, imageUrl: null, unitLabel: "per bag", purchasable: true, variantId: "v-50", variantName: "50 kg", variantCount: 1, pricePaise: 10000,
  compareAtPaise: null, hasBulkTiers: false, gradeLabel: null, attributes: {}, ratingAvg: 0, ratingCount: 0, inStock: true,
};

test("mobile product page: Add to Cart goes through the cart provider, not the server action", async () => {
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductView product={detail} related={[]} boughtWith={[]} /></CommerceModeProvider>);
  await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name: "Add to Cart" })); });
  assert.deepEqual(added, [{ variantId: "v-50", qty: 1 }]);
});

test("mobile product card: quick add goes through the cart provider, not the server action", async () => {
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductCard item={item} /></CommerceModeProvider>);
  await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name: "Add Test Cement, 50 kg to cart" })); });
  assert.deepEqual(added, [{ variantId: "v-50", qty: 1 }]);
});

test("mobile product card: a product with several options opens them instead of adding one unseen", () => {
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductCard item={{ ...item, variantCount: 3 }} /></CommerceModeProvider>);
  assert.equal(RTL.screen.queryByRole("button", { name: /to cart$/ }), null);
  const link = RTL.screen.getByRole("link", { name: /option/i });
  assert.equal(link.getAttribute("href"), "/product/test-cement");
});

test("mobile product page: the price follows the quantity's bulk tier", async () => {
  const tiered = { ...detail, variants: [{ ...detail.variants[0], bulkTiers: [{ minQty: 2, pricePaise: 9000 }] }] };
  lines = [{ itemId: "line-1", variantId: "v-50", qty: 2 }];
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductView product={tiered} related={[]} boughtWith={[]} /></CommerceModeProvider>);
  assert.ok(RTL.screen.getByRole("button", { name: /^Increase Test Cement/ }));
  assert.match(document.body.textContent ?? "", /₹90\b/);
});

test("mobile product page: a failed delivery check never reads as 'not delivered'", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 429 })) as typeof fetch;
  try {
    RTL.render(<CommerceModeProvider orderingOpen><MobileProductView product={detail} related={[]} boughtWith={[]} /></CommerceModeProvider>);
    RTL.fireEvent.change(RTL.screen.getByLabelText(/pincode/i), { target: { value: "190001" } });
    await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name: /^check/i })); });
    assert.ok(await RTL.screen.findByText("Could not check right now. Try again."));
    assert.equal(RTL.screen.queryByText(/don.t deliver/i), null);
  } finally { globalThis.fetch = realFetch; }
});
