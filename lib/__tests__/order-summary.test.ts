import test from "node:test";
import assert from "node:assert/strict";
import { summaryPayment, summaryTotals } from "../order-summary";

test("unpaid COD never becomes paid merely because an order is confirmed/delivered", () => {
  assert.match(summaryPayment("cod", [{ status: "created", amountPaise: 11800, refunds: [] }]), /collection not recorded/);
  assert.match(summaryPayment("razorpay", []), /Payment not recorded/);
});
test("captured and refunded amounts are reported from all payment records", () => {
  const text = summaryPayment("razorpay", [
    { status: "captured", amountPaise: 11800, refunds: [] },
    { status: "refunded", amountPaise: 11800, refunds: [{ status: "processed", amountPaise: 11800 }] },
  ]);
  assert.match(text, /Captured: ₹236/);
  assert.match(text, /Refunded: ₹118/);
});
test("discounted mixed-tax totals use stored amounts and do not subtract savings again", () => {
  const view = summaryTotals({ subtotalPaise: 9000, discountPaise: 1180, taxPaise: 1620, deliveryFeePaise: 0, totalPaise: 10620 }, true);
  assert.equal(view.reconciles, true);
  assert.equal(view.lines.some(l => /Discount/.test(l.label)), false);
  assert.match(view.discountNote!, /11.80/);
  assert.equal(view.lines.some(l => /%/.test(l.label)), false);
});
test("legacy order displays the stored tax without inventing an 18% calculation", () => {
  const view = summaryTotals({ subtotalPaise: 10000, discountPaise: 0, taxPaise: 500, deliveryFeePaise: 0, totalPaise: 10500 }, false);
  assert.match(view.lines.find(l => l.label === "GST")!.value, /₹5/);
  assert.match(view.note!, /unavailable/);
});
