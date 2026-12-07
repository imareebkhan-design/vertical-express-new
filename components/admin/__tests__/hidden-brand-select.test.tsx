import test, { afterEach, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

/**
 * Issue #103: a product whose brand was hidden must still show that brand —
 * on the products list row and in the editor — until an operator chooses
 * another one. Before the fix both selects were given active brands only, so
 * the browser fell back to the first option and showed a brand the product
 * does not have. Hidden brands other than the product's own stay unavailable.
 */
const assigned: unknown[] = [];
const saved: unknown[] = [];
mock.module("@/actions/brands", {
  namedExports: { adminAssignProductBrand: async (i: unknown) => (assigned.push(i), { ok: true, data: null }) },
});
mock.module("@/actions/products", {
  namedExports: {
    adminSaveProduct: async (i: unknown) => (saved.push(i), { ok: true, data: null }),
    adminSetVariantPrice: async () => ({ ok: true, data: { changed: false } }),
  },
});
mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh() {}, replace() {}, push() {} }) } });

let RTL: typeof import("@testing-library/react");
let Select: typeof import("../product-brand-select");
let Editor: typeof import("../product-editor");
before(async () => {
  RTL = await import("@testing-library/react");
  Select = await import("../product-brand-select");
  Editor = await import("../product-editor");
});
beforeEach(() => { assigned.length = 0; saved.length = 0; });
afterEach(() => RTL.cleanup());

const HIDDEN = "00000000-0000-4000-8000-000000000001";
const AQUA = "00000000-0000-4000-8000-000000000002";
const BUILD = "00000000-0000-4000-8000-000000000003";
const OTHER_HIDDEN = "00000000-0000-4000-8000-000000000004";
/* What the pages pass: active brands only, alphabetical. */
const active = [{ id: AQUA, name: "AquaSeal" }, { id: BUILD, name: "BuildPro" }];
const hiddenBrand = { id: HIDDEN, name: "VE QA Brand", isActive: false };

const product = (currentBrand: { id: string; name: string; isActive: boolean }) => ({
  id: "p1", title: "QA product", slug: "qa-product", status: "archived", brandId: currentBrand.id, currentBrand,
  categoryName: "Cement", categoryGroup: "materials", categoryIsBulk: false, deliverySpeed: "",
  hsn: null, gstRatePct: null, variants: [],
});

function optionLabels(select: HTMLSelectElement) {
  return Array.from(select.options).map((o) => o.textContent);
}

test("list row: a hidden assigned brand is shown as selected, marked hidden, with no write", () => {
  const { render, screen } = RTL;
  render(<Select.ProductBrandSelect productId="p1" currentBrand={hiddenBrand} brands={active} />);
  const select = screen.getByRole("combobox", { name: "Brand" }) as HTMLSelectElement;
  assert.equal(select.value, HIDDEN);
  assert.equal(select.selectedOptions[0]?.textContent, "VE QA Brand (hidden)");
  assert.deepEqual(optionLabels(select), ["VE QA Brand (hidden)", "AquaSeal", "BuildPro"]);
  assert.equal(assigned.length, 0);
});

test("list row: an active assigned brand is shown as itself, and no hidden brand is offered", () => {
  const { render, screen } = RTL;
  render(<Select.ProductBrandSelect productId="p1" currentBrand={{ id: BUILD, name: "BuildPro", isActive: true }} brands={active} />);
  const select = screen.getByRole("combobox", { name: "Brand" }) as HTMLSelectElement;
  assert.equal(select.value, BUILD);
  assert.deepEqual(optionLabels(select), ["AquaSeal", "BuildPro"]);
  assert.ok(!Array.from(select.options).some((o) => o.value === OTHER_HIDDEN || o.value === HIDDEN));
  assert.equal(assigned.length, 0);
});

test("list row: choosing an active brand reassigns once, to that brand", async () => {
  const { render, screen, fireEvent, act } = RTL;
  render(<Select.ProductBrandSelect productId="p1" currentBrand={hiddenBrand} brands={active} />);
  const select = screen.getByRole("combobox", { name: "Brand" }) as HTMLSelectElement;
  await act(async () => { fireEvent.change(select, { target: { value: AQUA } }); });
  assert.deepEqual(assigned, [{ productId: "p1", brandId: AQUA }]);
  assert.equal(select.value, AQUA);
});

test("editor: a hidden assigned brand is shown, and Save keeps it unless changed", async () => {
  const { render, screen, fireEvent, act } = RTL;
  render(<Editor.ProductEditor product={product(hiddenBrand)} brands={active} />);
  const select = screen.getByDisplayValue("VE QA Brand (hidden)") as HTMLSelectElement;
  assert.equal(select.value, HIDDEN);
  assert.equal(saved.length, 0);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
  assert.equal((saved[0] as { brandId: string }).brandId, HIDDEN);
});

test("editor: choosing an active brand saves that brand", async () => {
  const { render, screen, fireEvent, act } = RTL;
  render(<Editor.ProductEditor product={product(hiddenBrand)} brands={active} />);
  const select = screen.getByDisplayValue("VE QA Brand (hidden)") as HTMLSelectElement;
  await act(async () => { fireEvent.change(select, { target: { value: BUILD } }); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
  assert.equal((saved[0] as { brandId: string }).brandId, BUILD);
});
