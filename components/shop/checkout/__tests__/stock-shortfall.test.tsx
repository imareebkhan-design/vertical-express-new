import test, { afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";
import type { CartActions } from "@/components/shop/cart-provider";
import type { CheckoutActions } from "@/components/shop/checkout-view";
import type { CartSummary } from "@/lib/services/cart";
import type { CheckoutTotals } from "@/lib/services/checkout";

/**
 * The dead end: 10 asked for, 4 in stock. The cart showed 4, and checkout said
 * "isn't in stock, choose another address" with no way to order the 4. Run
 * against both checkouts, on a small in-memory server that, like the real one,
 * keeps the 10 until the customer accepts fewer.
 */
const server = { asked: 10, stock: 4, removed: false, placed: [] as unknown[], updates: [] as unknown[], refuseOnce: false, failWrites: false };
const LINE = {
  itemId: "line-1", variantId: "v-1", productSlug: "qa", productId: "p-1", categorySlug: "switches", categoryIsBulk: false,
  deliverySpeed: null, title: "QA CEMENT", variantName: "50 kg", brandName: "VE QA", imageUrl: null, unitLabel: "per bag",
  basePricePaise: 10000, unitPricePaise: 10000, appliedTierMinQty: null, nextTier: null,
};
const priced = () => (server.removed ? 0 : Math.min(server.asked, server.stock));
const cart = (): CartSummary => ({
  cartId: "c", count: priced(), subtotalPaise: priced() * 10000, freeDeliveryThresholdPaise: 0, freeDeliveryRemainingPaise: 0, qualifiesFreeDelivery: true,
  lines: server.removed ? [] : [{ ...LINE, qty: priced() || server.asked, requestedQty: server.asked, inStock: server.stock > 0, lineTotalPaise: priced() * 10000 }],
});
const totals = (): CheckoutTotals => {
  const short = !server.removed && server.stock < server.asked;
  const totalPaise = priced() * 10000;
  return {
    subtotalPaise: totalPaise, deliveryFeePaise: 0,
    express: { available: false, reason: "no_price", feePaise: null, eligibleVariantIds: [], ineligibleVariantIds: ["v-1"] },
    expressChosen: false, discountPaise: 0, couponDeliveryWaivedPaise: 0, couponRejection: null, taxPaise: 0,
    gst: { ratePct: 18, hsn: "2523", taxPaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, intraState: true },
    totalPaise, etaMinutes: 60, serviceable: true, codAllowed: false, placeOfSupplyState: "Jammu & Kashmir",
    unavailableLines: short ? [LINE.title] : [],
    unavailableItems: short ? [{ itemId: LINE.itemId, variantId: LINE.variantId, title: LINE.title, variantName: LINE.variantName, unitLabel: LINE.unitLabel, requested: server.asked, available: server.stock }] : [],
  };
};
const cartActions = {
  getCart: async () => cart(),
  getMyWishlistIds: async () => [],
  updateCartItem: async (input: { qty: number }) => {
    server.updates.push(input);
    if (server.failWrites) return { ok: false, error: { code: "NOT_FOUND", message: "no" } };
    server.asked = input.qty;
    return { ok: true, data: { summary: cart() } };
  },
  removeCartItem: async () => { server.removed = true; return { ok: true, data: cart() }; },
  addToCart: async () => { throw new Error("unused"); },
} as unknown as CartActions;
const checkoutActions = {
  getCheckoutTotals: async () => ({ ok: true, data: totals() }),
  placeOrder: async (input: unknown) => {
    if (server.refuseOnce) {
      server.refuseOnce = false;
      server.stock = 4;
      return { ok: false, error: { code: "OUT_OF_STOCK", message: "QA CEMENT: not enough stock for this address. Nothing has been placed.", metadata: { stockChanged: true } } };
    }
    server.placed.push(input);
    return { ok: false, error: { code: "CONFLICT", message: "stop here" } };
  },
  validateCoupon: async () => { throw new Error("unused"); },
  confirmRazorpayPayment: async () => { throw new Error("unused"); },
} as unknown as CheckoutActions;

/* The phone checkout imports its actions; the desktop one takes them as props. */
mock.module("@/actions/checkout", { namedExports: checkoutActions as unknown as Record<string, unknown> });
mock.module("@/actions/cart", { namedExports: cartActions as unknown as Record<string, unknown> });
mock.module("@/actions/wishlist", { namedExports: { getMyWishlistIds: async () => [] } });
mock.module("@/actions/address", { namedExports: { saveAddress: async () => { throw new Error("unused"); }, removeAddress: async () => { throw new Error("unused"); } } });
mock.module("@/actions/orders", { namedExports: { checkPaymentStatus: async () => { throw new Error("unused"); } } });
mock.module("@/lib/native/haptics", { namedExports: { triggerHaptic() {} } });
mock.module("@/hooks/use-delivery-pincode", { namedExports: { useDeliveryPincode: () => ({ pincode: "190008", city: null, place: null }) } });
mock.module("@/components/location/address-location", { namedExports: { AddressLocation: () => null } });

let RTL: typeof import("@testing-library/react");
let Router: typeof import("next/dist/shared/lib/app-router-context.shared-runtime").AppRouterContext;
let CartStateProvider: typeof import("@/components/shop/cart-provider").CartStateProvider;
let CheckoutView: typeof import("@/components/shop/checkout-view").CheckoutView;
let MobileCheckoutView: typeof import("@/components/mobile/checkout/mobile-checkout-view").MobileCheckoutView;
before(async () => {
  RTL = await import("@testing-library/react");
  ({ AppRouterContext: Router } = await import("next/dist/shared/lib/app-router-context.shared-runtime"));
  ({ CartStateProvider } = await import("@/components/shop/cart-provider"));
  ({ CheckoutView } = await import("@/components/shop/checkout-view"));
  ({ MobileCheckoutView } = await import("@/components/mobile/checkout/mobile-checkout-view"));
});
afterEach(() => {
  RTL.cleanup();
  Object.assign(server, { asked: 10, stock: 4, removed: false, placed: [], updates: [], refuseOnce: false, failWrites: false });
});

const SITE = { id: "site", label: "site" as const, name: "Rajbagh site", phone: "9000000000", line1: "45, Rajbagh", city: "Srinagar", state: "Jammu & Kashmir", pincode: "190008", latitude: 34.06, longitude: 74.83, isDefault: true };
const router = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} };
const settle = async () => { for (let i = 0; i < 8; i++) await RTL.act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent ?? "";
const click = async (name: string | RegExp) => { await RTL.act(async () => { RTL.fireEvent.click(RTL.screen.getByRole("button", { name })); }); await settle(); };

for (const surface of ["desktop", "phone"] as const) {
  const PLACE = surface === "desktop" ? "Place order" : "Pay & Place Order";
  const place = () => RTL.screen.queryByRole("button", { name: PLACE }) as HTMLButtonElement | null;
  const open = async () => {
    RTL.render(
      <Router.Provider value={router as never}>
        <CartStateProvider actions={cartActions}>
          {surface === "desktop"
            ? <CheckoutView addresses={[SITE]} email="buyer@example.com" actions={checkoutActions} />
            : <MobileCheckoutView initialAddresses={[SITE]} email="buyer@example.com" />}
        </CartStateProvider>
      </Router.Provider>
    );
    await settle();
  };

  test(`${surface}: 4 of 10 in stock is explained, and one press makes it an order for 4`, async () => {
    await open();
    assert.match(text(), /4 available for 190008, you asked for 10/);
    assert.notEqual(place()?.disabled, false, "not placeable until the customer decides");
    assert.deepEqual(server.updates, [], "nothing changes on its own");

    await click("Order the available quantity");
    assert.deepEqual(server.updates, [{ itemId: "line-1", qty: 4, pincode: "190008" }]);
    assert.doesNotMatch(text(), /you asked for 10/);
    assert.equal(place()?.disabled, false, "re-quoted although the cart showed 4 all along");
    await click(PLACE);
    assert.equal((server.placed[0] as { expectedTotalPaise: number }).expectedTotalPaise, 40000);
  });

  test(`${surface}: an item with none left can be removed from checkout`, async () => {
    server.stock = 0;
    await open();
    await click("Remove this item");
    assert.equal(server.removed, true);
    assert.deepEqual(server.updates, []);
  });

  test(`${surface}: stock sold between the quote and the order re-quotes and offers what is left`, async () => {
    server.stock = 10;
    server.refuseOnce = true;
    await open();
    await click(PLACE);
    assert.equal(server.placed.length, 0);
    assert.match(text(), /4 available for 190008, you asked for 10/);
  });

  test(`${surface}: a change that did not reach the server says so and stays unplaceable`, async () => {
    server.failWrites = true;
    await open();
    await click("Order the available quantity");
    assert.match(text(), /couldn't update your cart/);
    assert.notEqual(place()?.disabled, false);
  });
}
