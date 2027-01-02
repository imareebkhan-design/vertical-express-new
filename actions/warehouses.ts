"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getAdminUser } from "@/lib/services/admin/authz";
import { saveWarehouse, setWarehouseActive, type WarehouseResult } from "@/lib/services/admin/warehouses";
import { INDIA_PINCODE } from "@/lib/pincode";
import { warehouseBlockers } from "@/lib/warehouse-use";
import { type ActionResult, fail, succeed } from "@/lib/validators";

const schema = z.object({
  id: z.guid().nullable(), // seeded main warehouse is 00000000-…-0001; see warehouse-id-validation.test.ts
  /* A comma or a line break would split the name in the CSV files that use it. */
  name: z.string().trim().min(2, "Give the warehouse a name").max(80).regex(/^[^,"\r\n]+$/, "The name cannot contain a comma or a quotation mark"),
  city: z.string().trim().min(2, "Name the city").max(60),
  pincode: z.string().trim().regex(INDIA_PINCODE, "A pincode is six digits and does not start with 0"),
});

function refused(r: Extract<WarehouseResult, { ok: false }>): ActionResult<never> {
  switch (r.code) {
    case "NOT_FOUND": return fail("NOT_FOUND", "That warehouse no longer exists");
    case "DUPLICATE_NAME": return fail("CONFLICT", "Another warehouse already has that name");
    case "LAST_ACTIVE": return fail("CONFLICT", "This is the only active warehouse. Add or switch on another one first.");
    case "IN_USE": return fail("CONFLICT", `Not switched off. ${warehouseBlockers(r.use).join(" ")}`);
  }
}

function revalidateWarehouses() {
  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
}

/** Add a warehouse, or rename or relocate one. Rules: lib/services/admin/warehouses.ts. */
export async function adminSaveWarehouse(input: unknown): Promise<ActionResult<{ id: string; created: boolean }>> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Those details are not valid");
  const { id, ...data } = parsed.data;
  const r = await saveWarehouse(id, data, { id: admin.id, email: admin.email });
  if (!r.ok) return refused(r);
  revalidateWarehouses();
  return succeed(r.value);
}

/** Switch a warehouse off (refused while anything depends on it) or on. */
export async function adminSetWarehouseActive(input: unknown): Promise<ActionResult<null>> {
  const admin = await getAdminUser();
  if (!admin) return fail("FORBIDDEN", "Admin access required");
  const parsed = z.object({ id: z.guid(), isActive: z.boolean() }).safeParse(input);
  if (!parsed.success) return fail("VALIDATION", "Pick a warehouse");
  const r = await setWarehouseActive(parsed.data.id, parsed.data.isActive, { id: admin.id, email: admin.email });
  if (!r.ok) return refused(r);
  revalidateWarehouses();
  return succeed(null);
}
