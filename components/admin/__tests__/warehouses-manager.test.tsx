import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WarehousesManager, type WarehouseRow } from "@/components/admin/warehouses-manager";

afterEach(cleanup);
const idle = { pincodes: 0, unitsOnHand: 0, openOrders: 0, onlyStockedHere: 0 };
const main: WarehouseRow = { id: "1", name: "Main", city: "Srinagar", pincode: "190001", isActive: true, use: { ...idle, pincodes: 25, unitsOnHand: 1 } };
const spare: WarehouseRow = { ...main, id: "2", name: "Spare", use: idle };

function open(reply: { ok: true } | { ok: false; text: string } = { ok: true }) {
  const saves: unknown[] = [];
  const switches: unknown[] = [];
  render(
    <WarehousesManager
      warehouses={[main, spare]}
      save={async (i) => {
        saves.push(i);
        return reply.ok ? { ok: true, data: { id: i.id ?? "3", created: !i.id } } : { ok: false, error: { code: "CONFLICT", message: reply.text } };
      }}
      setActive={async (i) => {
        switches.push(i);
        return { ok: true, data: null };
      }}
    />
  );
  return { saves, switches };
}
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("one in use says what is in the way and is not sent; an idle one is switched off", async () => {
  const { switches } = open();
  await press("Switch off Main");
  const why = screen.getByRole("alert").textContent ?? "";
  assert.match(why, /25 delivery pincodes are supplied from here/);
  assert.match(why, /1 unit is still counted here/);
  assert.equal(switches.length, 0);
  await press("Switch off Spare");
  assert.match((await screen.findByRole("status")).textContent ?? "", /Spare switched off/);
  assert.deepEqual(switches, [{ id: "2", isActive: false }]);
});

test("edit fills the form and saves that warehouse; a refusal keeps what was typed", async () => {
  const { saves } = open({ ok: false, text: "Another warehouse already has that name" });
  await press("Edit Spare");
  type("Name", "Main");
  await press("Save changes");
  assert.match((await screen.findByRole("alert")).textContent ?? "", /already has that name/);
  assert.equal((screen.getByLabelText("Name") as HTMLInputElement).value, "Main");
  assert.deepEqual(saves, [{ id: "2", name: "Main", city: "Srinagar", pincode: "190001" }]);
});
