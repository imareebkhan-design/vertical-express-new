import test, { afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";

/* The deal cards add to the cart through a server action; this test renders
   none, so the cart hook only needs to exist. */
mock.module("@/hooks/use-cart", { namedExports: { useCart: () => ({ addItem: async () => true }) } });

let RTL: typeof import("@testing-library/react");
let Deals: typeof import("../deals").Deals;

before(async () => {
  RTL = await import("@testing-library/react");
  ({ Deals } = await import("../deals"));
});

afterEach(() => RTL.cleanup());

/**
 * With nothing buyable (production in catalogue mode has no published deals),
 * the home page printed a "Deals" heading and a "See all" link over an empty
 * grid. Filler like that is what the storefront clean-up removes.
 */
test("no buyable deal: the Deals section is absent, not an empty heading", () => {
  const { container } = RTL.render(<Deals items={[]} />);
  assert.equal(container.querySelector("#deals"), null);
  assert.doesNotMatch(container.textContent ?? "", /Deals|See all/);
});
