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

const added: Array<{ variantId: string; qty: number }> = [];
mock.module("@/hooks/use-cart", {
  namedExports: {
    useCart: () => ({
      summary: { cartId: null, lines: [], count: 0 },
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

afterEach(() => { RTL.cleanup(); added.length = 0; });

/* Test fixture only: the price is a placeholder, not a catalogue value. */
const detail: ProductDetail = {
  id: "11111111-1111-4111-8111-111111111111", slug: "test-cement", title: "Test Cement", description: null,
  brandName: "Test Brand", brandSlug: "test-brand", categoryName: "Cement", categorySlug: "cement", categoryIsBulk: true,
  deliverySpeed: null, unitLabel: "per bag", specs: [], ratingAvg: 0, ratingCount: 0, images: [], purchasable: true,
  variants: [{ id: "v-50", name: "50 kg", sku: "T-50", pricePaise: 10000, compareAtPaise: null, isDefault: true, bulkTiers: [], inStock: true }],
};
const item: CatalogItem = {
  id: detail.id, slug: detail.slug, title: detail.title, brandName: "Test Brand", categorySlug: "cement", categoryIsBulk: true,
  deliverySpeed: null, imageUrl: null, unitLabel: "per bag", purchasable: true, variantId: "v-50", pricePaise: 10000,
  compareAtPaise: null, hasBulkTiers: false, gradeLabel: null, attributes: {}, ratingAvg: 0, ratingCount: 0, inStock: true,
};

test("mobile product page: Add to Cart goes through the cart provider, not the server action", async () => {
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductView product={detail} related={[]} boughtWith={[]} /></CommerceModeProvider>);
  await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name: "Add to Cart" })); });
  assert.deepEqual(added, [{ variantId: "v-50", qty: 1 }]);
});

test("mobile product card: quick add goes through the cart provider, not the server action", async () => {
  RTL.render(<CommerceModeProvider orderingOpen><MobileProductCard item={item} /></CommerceModeProvider>);
  await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name: "Add Test Cement to cart" })); });
  assert.deepEqual(added, [{ variantId: "v-50", qty: 1 }]);
});
