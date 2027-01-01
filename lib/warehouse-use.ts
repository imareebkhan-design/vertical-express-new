import type { WarehouseUse } from "@/lib/services/admin/warehouses";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What has to be dealt with before a warehouse can be switched off, in words. Empty: nothing. */
export function warehouseBlockers(use: WarehouseUse): string[] {
  return [
    use.pincodes && `${count(use.pincodes, "delivery pincode is", "delivery pincodes are")} supplied from here. Move them in Service areas.`,
    use.unitsOnHand && `${count(use.unitsOnHand, "unit is", "units are")} still counted here. Transfer them in Inventory.`,
    use.openOrders && `${count(use.openOrders, "order is", "orders are")} not finished yet.`,
    use.onlyStockedHere && `${count(use.onlyStockedHere, "product is", "products are")} stocked nowhere else and would leave the shop. Give them a stock record at another warehouse.`,
  ].filter((s): s is string => Boolean(s));
}
