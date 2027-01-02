import { adminSaveWarehouse, adminSetWarehouseActive } from "@/actions/warehouses";
import { WarehousesManager } from "@/components/admin/warehouses-manager";
import { getAdminUser } from "@/lib/services/admin/authz";
import { adminListWarehouses } from "@/lib/services/admin/warehouses";

export const dynamic = "force-dynamic";

export default async function AdminWarehouses() {
  /* Backstop for the layout gate: a request that renders only this page
     segment never ran app/admin/layout.tsx, so the page checks too. */
  if (!(await getAdminUser())) return null;
  const warehouses = await adminListWarehouses();

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[22px] font-extrabold tracking-tight">Warehouses</h1>
        <p className="mt-0.5 max-w-2xl text-[12px] font-semibold text-ink-700">
          Stock is counted at a warehouse, and each delivery pincode is supplied from one. Price, stock and pincode files use the
          name exactly, so download fresh files after renaming one.
        </p>
      </div>
      <WarehousesManager warehouses={warehouses} save={adminSaveWarehouse} setActive={adminSetWarehouseActive} />
    </div>
  );
}
