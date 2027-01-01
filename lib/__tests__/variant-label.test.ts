import test from "node:test";
import assert from "node:assert/strict";
import { lineLabel, variantDetail } from "@/lib/variant-label";

test("the variant is named when it adds something, and only then", () => {
  assert.equal(lineLabel({ title: "Emulsion Paint", variantName: "20 L" }), "Emulsion Paint, 20 L");
  assert.equal(variantDetail({ title: "OPC 53 Grade Cement, 50 kg Bag", variantName: "bag" }), null, "the unit is not a variant");
  assert.equal(variantDetail({ title: "Modular Switch 16 A, White", variantName: "Piece" }), null);
  assert.equal(variantDetail({ title: "Modular Switch 16 A, White", variantName: "white" }), null, "already in the title");
  assert.equal(lineLabel({ title: "Hinge", variantName: null }), "Hinge");
  assert.equal(lineLabel({ title: "Hinge", variantName: " " }), "Hinge");
});
