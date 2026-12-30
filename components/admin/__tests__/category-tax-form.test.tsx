import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CategoriesManager } from "@/components/admin/categories-manager";
import { CategoryTaxForm, type SetCategoryTax } from "@/components/admin/category-tax-form";

afterEach(cleanup);

const cement = { slug: "cement", name: "Cement", tax: { hsn: "2523", ratePct: 28 } };
type Input = Parameters<SetCategoryTax>[0];

function open(reply: (i: Input) => Awaited<ReturnType<SetCategoryTax>>, category: React.ComponentProps<typeof CategoryTaxForm>["category"] = cement) {
  const calls: Input[] = [];
  render(<CategoryTaxForm category={category} setTax={async (i) => { calls.push(i); return reply(i); }} onClose={() => {}} />);
  return calls;
}
/* The button reads "Saving…" until the save has settled, so wait for its name. */
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("a change that withdraws approvals is shown, then saved only on a second press", async () => {
  const calls = open((i) =>
    i.acceptWithdrawals >= 3
      ? { ok: true, data: { changed: true, reviewsWithdrawn: 3 } }
      : { ok: false, error: { code: "CONFLICT", message: "This change withdraws price approvals", metadata: { reviews: 3 } } }
  );
  type(/gst rate/i, "18");
  type(/confirmed by/i, "R. Bhat, 2 Jan");
  await press("Save tax");
  assert.match((await screen.findByRole("alert")).textContent ?? "", /3 products have prices approved.*Nothing has been saved yet/);
  await press("Save and withdraw 3 approvals");
  assert.match((await screen.findByRole("status")).textContent ?? "", /Approve the price of 3 products again/);
  assert.deepEqual(calls.map((c) => [c.ratePct, c.acceptWithdrawals]), [["18", 0], ["18", 3]]);
});

test("editing after the warning takes back the acceptance", async () => {
  const calls = open(() => ({ ok: false, error: { code: "CONFLICT", message: "x", metadata: { reviews: 2 } } }));
  type(/confirmed by/i, "R. Bhat");
  await press("Save tax");
  await screen.findByRole("button", { name: "Save and withdraw 2 approvals" });
  type(/gst rate/i, "12");
  assert.equal(screen.queryByRole("alert"), null);
  await press("Save tax");
  await screen.findByRole("alert");
  assert.deepEqual(calls.map((c) => c.acceptWithdrawals), [0, 0]);
});

test("a category with no tax opens blank: no rate is suggested", () => {
  open(() => ({ ok: true, data: { changed: true, reviewsWithdrawn: 0 } }), { slug: "plywood", name: "Plywood", tax: null });
  assert.equal((screen.getByLabelText(/hsn code/i) as HTMLInputElement).value, "");
  assert.equal((screen.getByLabelText(/gst rate/i) as HTMLInputElement).value, "");
});

test("closing the form returns focus to the row it was opened from, after switching rows too", () => {
  const row = { group: "other" as const, description: null, sortOrder: 1, isActive: true, seoTitle: null, seoDescription: null, productCount: 0, visibleCount: 0, taxConfirmed: null };
  render(
    <CategoriesManager
      save={async () => ({ ok: true, data: { created: false } })}
      setTax={async () => ({ ok: true, data: { changed: false, reviewsWithdrawn: 0 } })}
      categories={[{ ...row, ...cement }, { ...row, slug: "plywood", name: "Plywood", tax: null }]}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "Change or confirm tax for Cement" }));
  assert.ok(document.activeElement === screen.getByLabelText(/hsn code/i));
  const plywood = screen.getByRole("button", { name: "Set tax for Plywood" });
  fireEvent.click(plywood);
  assert.ok(document.activeElement === screen.getByLabelText(/hsn code/i));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  assert.ok(document.activeElement === plywood);
});

test("the format is described on each box before anything is typed", () => {
  open(() => ({ ok: true, data: { changed: false, reviewsWithdrawn: 0 } }));
  const hint = (l: RegExp) => document.getElementById(screen.getByLabelText(l).getAttribute("aria-describedby")!)?.textContent;
  assert.equal(hint(/hsn code/i), "4, 6 or 8 digits");
  assert.match(hint(/gst rate/i)!, /0 to 40/);
});
