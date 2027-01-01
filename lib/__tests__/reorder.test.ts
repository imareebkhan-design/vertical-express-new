import test from "node:test";
import assert from "node:assert/strict";
import { reorderNotice } from "../reorder";

test("an unchanged reorder says nothing; every change is named", () => {
  assert.equal(reorderNotice({ added: 2, skipped: [], repriced: [] }), null);
  const n = reorderNotice({ added: 1, skipped: ["Old tap"], repriced: ["Cement, 50 kg"] }) ?? "";
  assert.match(n, /Not added.*Old tap/);
  assert.match(n, /Price changed.*Cement, 50 kg/);
});
test("nothing added is never reported as a success", () => {
  assert.match(reorderNotice({ added: 0, skipped: ["Old tap"], repriced: [] }) ?? "", /nothing was added: Old tap/);
});
test("a long list is cut with a count", () => {
  assert.match(reorderNotice({ added: 1, skipped: ["a", "b", "c", "d", "e"], repriced: [] }) ?? "", /a; b; c and 2 more/);
});
