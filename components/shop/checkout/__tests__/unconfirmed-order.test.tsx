import test, { afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CartStateProvider, useCart, type CartActions } from "@/components/shop/cart-provider";
import type { CheckoutActions } from "@/components/shop/checkout-view";
import type { CheckoutTotals } from "@/lib/services/checkout";
import type { CartLine, CartSummary } from "@/lib/services/cart";

/**
 * Both checkouts, one set of rules:
 *  - "place order" got no answer → say so, and retry only the same request
 *    (same key), so a second order is impossible and a changed address is never
 *    sent under the old key;
 *  - an item this address cannot supply in full → no amount and no "place
 *    order" until the customer chooses; the choice is sent with the address's
 *    pincode, and the new total is asked for only after it is saved;
 *  - the payment window cannot load → the order is shown with a way to pay it.
 */
const line = (qty: number, over: Partial<CartLine> = {}): CartLine => ({
  itemId: "i1", variantId: "v1", productSlug: "cement", productId: "p1", categorySlug: "cement", categoryIsBulk: true, deliverySpeed: null,
  title: "OPC 53 Cement", variantName: "50 kg", brandName: "B", imageUrl: null, unitLabel: "per bag", qty, requestedQty: qty,
  basePricePaise: 10000, unitPricePaise: 10000, appliedTierMinQty: null, nextTier: null, lineTotalPaise: 10000 * qty, inStock: true, ...over,
});
const summary = (l: CartLine[]): CartSummary => ({
  cartId: "c", lines: l, count: l.reduce((n, x) => n + x.qty, 0), subtotalPaise: l.reduce((n, x) => n + x.lineTotalPaise, 0),
  freeDeliveryThresholdPaise: 0, freeDeliveryRemainingPaise: 0, qualifiesFreeDelivery: false,
});
const address = (id: string, pincode: string, isDefault: boolean) => ({
  id, label: "site" as const, name: `Site ${id}`, phone: "9000000000", line1: "Plot 1", city: "Srinagar", state: "Jammu & Kashmir", pincode, isDefault,
});
const ADDRESSES = [address("a", "190001", true), address("b", "190002", false)];

let placeAnswer: (input: Record<string, unknown>) => Promise<unknown>;
let placed: Record<string, unknown>[] = [];
let quotes: string[] = [];
let stock = 999;
let cod = false;
let couponRejection: CheckoutTotals["couponRejection"] = null;
let serverQty = 10;
let updates: Record<string, unknown>[] = [];
let pushed: string[] = [];

const totals = (): CheckoutTotals => {
  const available = Math.min(stock, serverQty);
  const short = available < serverQty;
  return {
    subtotalPaise: 10000 * available, deliveryFeePaise: 0,
    express: { available: false, reason: "no_price", feePaise: null, eligibleVariantIds: [], ineligibleVariantIds: ["v1"] },
    expressChosen: false, discountPaise: 0, couponDeliveryWaivedPaise: 0, couponRejection, taxPaise: 0,
    gst: { ratePct: 28, hsn: "2523", taxPaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, intraState: true },
    totalPaise: 10000 * available, etaMinutes: null, serviceable: true, codAllowed: cod, placeOfSupplyState: "Jammu & Kashmir",
    unavailableLines: short ? ["OPC 53 Cement"] : [],
    unavailableItems: short ? [{ itemId: "i1", variantId: "v1", title: "OPC 53 Cement", variantName: "50 kg", unitLabel: "per bag", requested: serverQty, available }] : [],
    lines: [line(available, { requestedQty: serverQty })],
  };
};
const actions = {
  getCheckoutTotals: async (pincode: string) => { quotes.push(`${pincode}:${serverQty}`); return { ok: true, data: totals() }; },
  placeOrder: async (input: Record<string, unknown>) => { placed.push(input); return placeAnswer(input); },
  confirmRazorpayPayment: async () => { throw new Error("unused"); },
  validateCoupon: async () => ({ ok: true, data: {} }),
  checkPaymentStatus: async () => ({ ok: true, data: { state: "unpaid" } }),
};
const cartActions = {
  getCart: async () => summary([line(serverQty)]), getMyWishlistIds: async () => [], addToCart: async () => { throw new Error("unused"); },
  updateCartItem: async (input: Record<string, unknown>) => { updates.push(input); serverQty = input.qty as number; return { ok: true, data: { summary: summary([line(serverQty)]) } }; },
  removeCartItem: async () => { serverQty = 0; return { ok: true, data: summary([]) }; },
} as unknown as CartActions;

/* The phone view binds the real server actions; it gets the same stand-ins. */
mock.module("@/hooks/use-cart", { namedExports: { useCart } });
mock.module("@/actions/checkout", { namedExports: actions });
mock.module("@/actions/orders", { namedExports: { checkPaymentStatus: actions.checkPaymentStatus } });
mock.module("@/actions/address", { namedExports: { saveAddress: async () => { throw new Error("unused"); }, removeAddress: async () => ({ ok: true }) } });
mock.module("@/components/location/address-location", { namedExports: { AddressLocation: () => null } });
let views: Record<"desktop" | "phone", () => React.ReactNode>;
before(async () => {
  const { CheckoutView } = await import("@/components/shop/checkout-view");
  const { MobileCheckoutView } = await import("@/components/mobile/checkout/mobile-checkout-view");
  views = {
    desktop: () => <CheckoutView addresses={ADDRESSES} email="b@example.com" actions={actions as unknown as CheckoutActions} />,
    phone: () => <MobileCheckoutView initialAddresses={ADDRESSES} email="b@example.com" />,
  };
});
afterEach(() => {
  cleanup();
  document.getElementById("razorpay-checkout-js")?.remove();
  placed = []; quotes = []; updates = []; pushed = []; stock = 999; serverQty = 10; cod = false; couponRejection = null;
  window.history.replaceState(null, "", "/checkout");
});

const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const router = { push: (p: string) => { pushed.push(p); }, replace: () => {}, refresh: () => {}, prefetch: () => {}, back: () => {}, forward: () => {} };
const text = () => document.body.textContent ?? "";
const place = () => screen.queryByRole("button", { name: /place order|confirm cod order/i }) as HTMLButtonElement | null;
async function open(view: "desktop" | "phone") {
  render(<AppRouterContext.Provider value={router as never}><CartStateProvider actions={cartActions}>{views[view]()}</CartStateProvider></AppRouterContext.Provider>);
  await tick(30);
}
const click = (el: Element) => act(async () => { fireEvent.click(el); });

for (const view of ["desktop", "phone"] as const) {
  test(`${view}: a lost answer keeps the request; only the same request can be retried`, async () => {
    placeAnswer = async () => { throw new Error("network"); };
    await open(view);
    await click(place()!);
    await tick(20);
    assert.match(text(), /couldn’t confirm your order/);
    assert.ok(screen.getByRole("link", { name: "Check my orders" }));
    assert.equal(place()!.disabled, true, "a new request cannot be made while the first is unanswered");

    /* What was sent is named, and the choices are frozen, so the screen cannot show another order than the retry sends. */
    assert.match(text(), /The order we sent: to Plot 1, 190001 · paying online · ₹1,000/);
    assert.ok(screen.getByText(/Site b/).closest("[inert]"), "the address cannot be changed");
    assert.ok(screen.getByLabelText("Coupon code").closest("[inert]"), "nor the coupon");
    assert.equal(screen.getByRole("button", { name: "Try again" }).closest("[inert]"), null);
    serverQty = 0; // the first request had in fact emptied the cart
    await act(async () => { window.dispatchEvent(new window.Event("focus")); });
    await tick(20);
    assert.doesNotMatch(text(), /Your cart is empty/, "an unanswered order never reads as an empty cart");

    placeAnswer = async () => ({ ok: true, data: { orderNo: "VE-1", razorpay: null, paymentState: null } });
    await click(screen.getByRole("button", { name: "Try again" }));
    await tick(30);
    assert.equal(placed.length, 2);
    assert.deepEqual(placed[1], placed[0]);
    assert.deepEqual(pushed, ["/checkout/confirmation/VE-1"]);
  });

  test(`${view}: a short item has no payable amount until the customer chooses, and is re-quoted only once saved`, async () => {
    stock = 4;
    await open(view);
    assert.match(text(), /Only 4 of 10 available/);
    assert.ok(!place() || place()!.disabled);
    assert.doesNotMatch(text(), /Total(?: Payable)?₹/);
    await click(screen.getByRole("button", { name: "Order 4 of OPC 53 Cement, 50 kg" }));
    await tick(500);
    assert.deepEqual(updates, [{ itemId: "i1", qty: 4, pincode: "190001" }]);
    assert.deepEqual(quotes, ["190001:10", "190001:4"], "never asked while the change was unsaved");
    assert.doesNotMatch(text(), /Only 4 of 10/);
    assert.match(text(), /₹400/);
    assert.equal(place()!.disabled, false);
  });

  test(`${view}: cash that stops being allowed is never switched to paying online`, async () => {
    cod = true;
    await open(view);
    await click(screen.getByText(/Cash on delivery|Pay on Delivery/));
    await tick(10);
    cod = false;
    await click(screen.getByText(/Site b/));
    await tick(30);
    assert.match(text(), /Cash on delivery isn’t available for this order\. Choose another way to pay\./);
    assert.equal(place()!.disabled, true);
    await click(screen.getByText(/Pay online/i));
    assert.equal(place()!.disabled, false);
    assert.equal(placed.length, 0);
  });

  test(`${view}: a coupon survives an address that can supply only part of the order`, async () => {
    await open(view);
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "SAVE10" } });
    await click(screen.getByRole("button", { name: "Apply" }));
    await tick(20);
    stock = 4;
    couponRejection = "below_minimum";
    await click(screen.getByText(/Site b/));
    await tick(30);
    assert.match(text(), /SAVE10/);
    assert.doesNotMatch(text(), /no longer/);
  });

  test(`${view}: stock that ran out at placement is asked about again, not left as a dead end`, async () => {
    placeAnswer = async () => { stock = 4; return { ok: false, error: { code: "OUT_OF_STOCK", message: "OPC 53 Cement: not enough stock for this address. Nothing has been placed.", metadata: { stockChanged: true } } }; };
    await open(view);
    await click(place()!);
    await tick(30);
    assert.match(text(), /Nothing has been placed/);
    assert.match(text(), /Only 4 of 10 available/);
  });

  test(`${view}: a payment window that cannot load leaves the order and a way to pay it`, async () => {
    placeAnswer = async () => ({ ok: true, data: { orderNo: "VE-2", paymentState: null, razorpay: { orderId: "o", amountPaise: 100000, keyId: "k", payBy: null, payWithinSeconds: null } } });
    await open(view);
    await click(place()!);
    await tick(10);
    await act(async () => { document.getElementById("razorpay-checkout-js")!.dispatchEvent(new window.Event("error")); });
    await tick(20);
    assert.match(text(), /payment window couldn't be loaded, so nothing has been charged/i);
    assert.ok(screen.getByRole("link", { name: "View order" }));
    assert.equal(place()!.disabled, true, "the same basket is not placed twice");
  });
}
