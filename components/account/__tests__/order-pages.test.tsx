import test, { afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";

/* The order pages: which item, what reorder left out, where a shipment is, and a delete that asks first. */
const pushed: string[] = [];
const announced: string[] = [];
const removed: string[] = [];
let reorderResult = { added: 1, skipped: ["Old tap"], repriced: [] as string[] };
const unused = () => { throw new Error("Unexpected action"); };
mock.module("@/actions/orders", { namedExports: {
  cancelOrder: unused, retryOrderPayment: unused, checkPaymentStatus: unused,
  reorder: async () => ({ ok: true, data: reorderResult }),
} });
mock.module("@/actions/checkout", { namedExports: { confirmRazorpayPayment: unused } });
mock.module("@/actions/address", { namedExports: { removeAddress: async (id: string) => { removed.push(id); return { ok: true, data: null }; } } });
mock.module("@/hooks/use-cart", { namedExports: { useCart: () => ({ refresh: async () => {}, announce: (m: string) => announced.push(m) }) } });
mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh() {}, push: (u: string) => pushed.push(u), back() {}, replace() {} }), usePathname: () => "/" } });
mock.module("@/components/shop/commerce-mode-provider", { namedExports: { useOrderingOpen: () => true } });
mock.module("@/components/tracking/live-tracking-card", { namedExports: { LiveTrackingCard: () => null } });

let rtl: typeof import("@testing-library/react");
let Desktop: typeof import("../order-actions").OrderActions;
let Mobile: typeof import("@/components/mobile/account/mobile-order-detail-view").MobileOrderDetailView;
let Tracking: typeof import("@/components/mobile/account/tracking-view").TrackingView;
let DeleteAddress: typeof import("../delete-address").DeleteAddress;
before(async () => {
  rtl = await import("@testing-library/react");
  ({ OrderActions: Desktop } = await import("../order-actions"));
  ({ MobileOrderDetailView: Mobile } = await import("@/components/mobile/account/mobile-order-detail-view"));
  ({ TrackingView: Tracking } = await import("@/components/mobile/account/tracking-view"));
  ({ DeleteAddress } = await import("../delete-address"));
});
afterEach(() => { rtl.cleanup(); pushed.length = announced.length = removed.length = 0; });

const order = {
  orderNo: "T-1", status: "delivered", paymentMethod: "cod", payments: [], placedAt: "2026-01-01T00:00:00Z",
  items: [{ id: "i1", title: "Emulsion", variantName: "20 L", qty: 2, unitPricePaise: 100, lineTotalPaise: 200, imageUrl: null }],
  address: {}, totalPaise: 200, subtotalPaise: 200, taxPaise: 0, deliveryFeePaise: 0, discountPaise: 0,
};

for (const surface of ["desktop", "phone"]) {
  const show = () => rtl.render(surface === "desktop"
    ? <Desktop orderNo="T-1" status="delivered" cancelState={{ kind: "not-cancellable" }} />
    : <Mobile order={order} shipments={[]} />);
  void test(`${surface}: reorder opens the cart and says there what was left out`, async () => {
    reorderResult = { added: 1, skipped: ["Old tap"], repriced: [] };
    show();
    await rtl.act(async () => rtl.fireEvent.click(await rtl.screen.findByRole("button", { name: /reorder/i })));
    assert.deepEqual(pushed, ["/cart"]);
    assert.match(announced[0], /Old tap/);
  });
  void test(`${surface}: a reorder that adds nothing stays here and says so`, async () => {
    reorderResult = { added: 0, skipped: ["Old tap"], repriced: [] };
    show();
    await rtl.act(async () => rtl.fireEvent.click(await rtl.screen.findByRole("button", { name: /reorder/i })));
    assert.deepEqual(pushed, []);
    assert.match((await rtl.screen.findByRole("alert")).textContent ?? "", /nothing was added: Old tap/);
  });
}

void test("phone order names the variant and a delivered order offers help", async () => {
  rtl.render(<Mobile order={order} shipments={[]} />);
  assert.ok(await rtl.screen.findByText("Emulsion, 20 L"));
  assert.match(rtl.screen.getByRole("link", { name: "Email us about this order" }).getAttribute("href") ?? "", /T-1/);
});

const shipment = (status: string) => ({
  id: "s1", sequence: 1, speedClass: "express", status, promisedAt: new Date("2026-01-02T10:00:00Z"), dispatchedAt: null, deliveredAt: null,
  deliveryCode: null, driver: null, vehicle: null, warehouse: { name: "Store" }, items: [{ qty: 1 }],
});
const track = (status: string) => rtl.render(<Tracking order={{ orderNo: "T-1", address: null, shipments: [shipment(status)] } as never} />);

void test("a shipment nobody has packed is not shown as packed", () => {
  track("pending");
  const done = (label: string) => rtl.screen.getByText(label).className.includes("font-bold");
  assert.equal(done("Getting ready"), true);
  assert.equal(done("Packed"), false);
  assert.match(document.body.textContent ?? "", /2 Jan/, "a promised time carries its day");
});
void test("a cancelled shipment promises no arrival", () => {
  track("cancelled");
  assert.ok(rtl.screen.getByText("Cancelled"));
  assert.doesNotMatch(document.body.textContent ?? "", /Arriving|Nobody is assigned|On the way/);
});
void test("deleting an address asks first", async () => {
  let gone = 0;
  rtl.render(<DeleteAddress id="a1" name="Site A" onDeleted={() => { gone++; }} />);
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "Delete Site A" }));
  assert.deepEqual(removed, []);
  await rtl.act(async () => rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "Delete" })));
  assert.deepEqual([removed, gone], [["a1"], 1]);
});
