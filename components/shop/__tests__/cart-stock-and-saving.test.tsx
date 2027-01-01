import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { act, cleanup, render, screen } from "@testing-library/react";
import { CartStateProvider, UPDATE_FAILED, type CartActions } from "@/components/shop/cart-provider";
import { CartView } from "@/components/shop/cart-view";
import { CommerceModeProvider } from "@/components/shop/commerce-mode-provider";
import type { CartLine, CartSummary } from "@/lib/services/cart";

afterEach(cleanup);

/**
 * A mixed basket on the desktop cart: one line in stock, one short, one out.
 * What cannot be supplied is named with the customer's own number and is not in
 * a shipment or the subtotal; nothing changes until they choose. And a quantity
 * that is not saved yet cannot be taken to checkout.
 */
const line = (id: string, title: string, qty: number, extra: Partial<CartLine> = {}): CartLine => ({
  itemId: id, variantId: `v-${id}`, productSlug: id, productId: `p-${id}`, categorySlug: "switches", categoryIsBulk: false,
  deliverySpeed: null, title, variantName: "Standard", brandName: "B", imageUrl: null, unitLabel: "per piece", qty,
  requestedQty: qty, basePricePaise: 1000, unitPricePaise: 1000, appliedTierMinQty: null, nextTier: null,
  lineTotalPaise: 1000 * qty, inStock: true, ...extra,
});
const summaryOf = (lines: CartLine[]): CartSummary => ({
  cartId: "c", lines, count: lines.reduce((n, l) => n + (l.inStock ? l.qty : 0), 0),
  subtotalPaise: lines.reduce((n, l) => n + (l.inStock ? l.lineTotalPaise : 0), 0),
  freeDeliveryThresholdPaise: 0, freeDeliveryRemainingPaise: 0, qualifiesFreeDelivery: false,
});
const MIXED = [
  line("wire", "Wire", 3),
  line("cement", "Cement", 4, { requestedQty: 10, adjusted: true, adjustmentReason: "limited" }),
  line("switch", "Switch", 8, { inStock: false, adjustmentReason: "out_of_stock" }),
];
const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

function setup(over: Partial<CartActions> = {}) {
  const updates: { itemId: string; qty: number }[] = [];
  let lines = MIXED;
  const actions = {
    getCart: async () => summaryOf(lines),
    getMyWishlistIds: async () => [],
    addToCart: async () => { throw new Error("unused"); },
    removeCartItem: async ({ itemId }: { itemId: string }) => { lines = lines.filter((l) => l.itemId !== itemId); return { ok: true, data: summaryOf(lines) }; },
    updateCartItem: async (input: { itemId: string; qty: number }) => {
      updates.push(input);
      lines = lines.map((l) => (l.itemId === input.itemId ? line(l.itemId, l.title, input.qty) : l));
      return { ok: true, data: { summary: summaryOf(lines) } };
    },
    ...over,
  } as unknown as CartActions;
  render(<CommerceModeProvider orderingOpen><CartStateProvider actions={actions}><CartView /></CartStateProvider></CommerceModeProvider>);
  return { updates };
}
const text = () => document.body.textContent ?? "";

test("what cannot be supplied is named with the customer's numbers, outside the shipment and the subtotal", async () => {
  const h = setup();
  await tick(20);
  const alert = screen.getByRole("alert");
  assert.match(alert.textContent ?? "", /Cement, Standard.*Only 4 of 10 available/);
  assert.match(alert.textContent ?? "", /Switch, Standard.*Not available \(you asked for 8\)/);
  const shipment = screen.getByRole("region", { name: /Shipment 1/ });
  assert.doesNotMatch(shipment.textContent ?? "", /Switch/);
  assert.match(text(), /Subtotal.*₹70/);
  assert.deepEqual(h.updates, [], "opening the cart changes nothing");
});

test("ordering what is available is the customer's own action, and settles the notice", async () => {
  const h = setup();
  await tick(20);
  await act(async () => { screen.getByRole("button", { name: "Order 4 of Cement, Standard" }).click(); });
  await tick(500);
  assert.deepEqual(h.updates, [{ itemId: "cement", qty: 4 }]);
  assert.doesNotMatch(text(), /Only 4 of 10/);
  await act(async () => { screen.getByRole("button", { name: "Remove Switch, Standard from the cart" }).click(); });
  await tick(20);
  assert.equal(screen.queryByRole("alert"), null);
});

test("checkout is held from the tap until the quantity is saved", async () => {
  setup();
  await tick(20);
  assert.ok(screen.getByRole("link", { name: /Checkout/ }));
  await act(async () => { screen.getByRole("button", { name: "Increase Wire, Standard" }).click(); });
  assert.equal(screen.queryByRole("link", { name: /Checkout/ }), null);
  assert.equal((screen.getByRole("button", { name: "Updating cart…" }) as HTMLButtonElement).disabled, true);
  await tick(500);
  assert.ok(screen.getByRole("link", { name: /Checkout/ }));
});

test("a change that could not be saved says so and puts the old quantity back", async () => {
  setup({ updateCartItem: async () => { throw new Error("offline"); } });
  await tick(20);
  await act(async () => { screen.getByRole("button", { name: "Increase Wire, Standard" }).click(); });
  await tick(500);
  assert.ok(screen.getByText(UPDATE_FAILED));
  assert.equal((screen.getByRole("textbox", { name: "Quantity of Wire, Standard" }) as HTMLInputElement).value, "3");
  assert.ok(screen.getByRole("link", { name: /Checkout/ }), "checkout is not held for ever");
});
