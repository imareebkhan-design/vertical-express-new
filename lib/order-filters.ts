import type { OrderStatus } from "@/prisma/generated/client/enums";

/** The order list's tabs. Applied by the query, so a tab covers every page, not the one on screen. */
export const ORDER_FILTERS = {
  all: { label: "All", statuses: null },
  active: { label: "Active", statuses: ["pending_payment", "confirmed", "packed", "out_for_delivery"] },
  delivered: { label: "Delivered", statuses: ["delivered"] },
  cancelled: { label: "Cancelled", statuses: ["cancelled", "refund_initiated", "refunded"] },
} as const satisfies Record<string, { label: string; statuses: readonly OrderStatus[] | null }>;

export type OrderFilter = keyof typeof ORDER_FILTERS;

export const orderFilterFrom = (value: string | null | undefined): OrderFilter =>
  value && Object.hasOwn(ORDER_FILTERS, value) ? (value as OrderFilter) : "all";

export function ordersHref(filter: OrderFilter, page = 1): string {
  const q = new URLSearchParams();
  if (filter !== "all") q.set("status", filter);
  if (page > 1) q.set("page", String(page));
  return q.size ? `/account/orders?${q}` : "/account/orders";
}
