import test from "node:test";
import assert from "node:assert/strict";
import { acceptShortfallLabel, cartStockNote, shortfallText, unavailableMessage } from "@/lib/checkout-fulfilment";

test("names the lines the address's warehouse cannot supply; silent otherwise", () => {
  assert.equal(unavailableMessage({ serviceable: true, unavailableLines: ["QA TEST ITEM"] }, "110054"),
    "QA TEST ITEM isn't in stock for delivery to 110054. Choose another address.");
  assert.equal(unavailableMessage({ serviceable: true, unavailableLines: [] }, "190008"), null);
  assert.equal(unavailableMessage({ serviceable: false, unavailableLines: [] }, "999999"), null, "unserved has its own message");
  assert.equal(unavailableMessage(null, "190008"), null, "no quote yet");
});

test("a short line says how many this address can have and how many were asked for", () => {
  const item = { title: "Cement", variantName: "50 kg", requested: 10, available: 4 };
  assert.equal(shortfallText(item, "190008"), "Cement (50 kg): 4 available for 190008, you asked for 10.");
  assert.equal(shortfallText({ ...item, available: 0 }, null), "Cement (50 kg) isn't in stock for delivery to this address.");
});

test("the button says what it will do to the order", () => {
  assert.equal(acceptShortfallLabel([{ available: 4 }]), "Order the available quantity");
  assert.equal(acceptShortfallLabel([{ available: 0 }]), "Remove this item");
  assert.equal(acceptShortfallLabel([{ available: 0 }, { available: 0 }]), "Remove these items");
  assert.equal(acceptShortfallLabel([{ available: 4 }, { available: 0 }]), "Order what's available, remove the rest");
});

test("the cart explains a smaller number it did not get from the customer", () => {
  assert.equal(cartStockNote({ qty: 4, requestedQty: 10, availableStock: 4, adjustmentReason: "limited" }), "Only 4 in stock. You asked for 10.");
  assert.match(cartStockNote({ qty: 10, requestedQty: 10, availableStock: 0, adjustmentReason: "out_of_stock" })!, /Out of stock/);
  assert.equal(cartStockNote({ qty: 10, requestedQty: 10, availableStock: 50 }), null);
});
