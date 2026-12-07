import { formatPaise } from "@/lib/money";
import { orderTotals, type TotalsInput } from "@/lib/order-display";

/** Report recorded money, never infer payment from fulfilment status. */
export function summaryPayment(method: string, payments: {
  status: string; amountPaise: number; refunds: { status: string; amountPaise: number }[];
}[]): string {
  const captured = payments.filter(p => p.status === "captured" || p.status === "refunded")
    .reduce((n, p) => n + p.amountPaise, 0);
  const refunded = payments.reduce((n, p) => n + p.refunds.filter(r => r.status === "processed").reduce((a, r) => a + r.amountPaise, 0), 0);
  if (captured > 0) return `Captured: ${formatPaise(captured)}${refunded > 0 ? ` · Refunded: ${formatPaise(refunded)}` : ""}`;
  if (payments.some(p => p.status === "authorized")) return "Authorized; capture not yet recorded";
  return method === "cod" ? "Cash collection not recorded — pay on delivery" : "Payment not recorded";
}

export function summaryTotals(order: TotalsInput, hasSnapshots: boolean) {
  const view = orderTotals(order);
  return {
    ...view,
    note: !hasSnapshots
      ? "Historical order: stored totals are shown; the original per-item tax breakdown is unavailable."
      : !view.reconciles ? "The stored breakdown does not reconcile with the recorded total. Please contact support." : null,
  };
}
