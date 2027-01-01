import test from "node:test";
import assert from "node:assert/strict";
import { matchesSpec, specTokens } from "@/lib/spec-terms";

test("trade spellings of one size are one size", () => {
  for (const group of [
    ["16A", "16 A", "16 amp", "16-Amp", "16 Amps"],
    ["20L", "20 L", "20 litre", "20 ltr"],
    ["1/2 inch", "half inch", '1/2"', "½ inch", "half-inch", "1/2in", "1 / 2 inch"],
    ["3/4 inch", "three quarter inch", '¾"'],
    ["2.5 sq mm", "2.5sqmm", "2.5 sq.mm", "2.5 mm²"],
    ["50kg", "50 KG", "50 kgs"],
  ]) {
    const [first, ...rest] = group.map((g) => specTokens(g).join("|"));
    for (const [i, other] of rest.entries()) assert.equal(other, first, group[i + 1]);
  }
});
test("a size matches only that size", () => {
  assert.ok(matchesSpec("16a switch", "Modular Switch 16 A, White"));
  assert.ok(matchesSpec("switches 16 amp", "Modular Switch 16 A, White"));
  assert.ok(matchesSpec("20l emulsion", "Interior Emulsion 20 L"));
  assert.ok(matchesSpec("16 switch", "Modular Switch 16 A"), "a bare number matches with its unit");
  assert.equal(matchesSpec("6a", "Modular Switch 16 A"), false);
  assert.equal(matchesSpec("2 inch", "Pipe 1/2 inch"), false);
  assert.equal(matchesSpec("16a", "Pipe 16 mm"), false);
  assert.equal(matchesSpec("acc", "Accessories box"), false, "short names match a whole word");
});
test("nothing to look for matches nothing", () => {
  assert.equal(matchesSpec("", "Cement"), false);
  assert.equal(matchesSpec("of the", "Cement"), false);
});
