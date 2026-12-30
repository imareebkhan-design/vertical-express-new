import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OrdersSwitcher } from "@/components/mobile/account/orders-switcher";
import { getAuthUserId } from "@/lib/auth/current-user";
import { listOrders } from "@/lib/services/orders";
import { orderFilterFrom } from "@/lib/order-filters";
import { withPlainGstRate } from "@/lib/order-display";

export const metadata: Metadata = {
  title: "My Orders",
  robots: { index: false },
};

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string }>;
}) {
  const userId = await getAuthUserId();
  if (!userId) redirect("/login?next=/account/orders");

  const sp = await searchParams;
  const page = sp.page ? parseInt(sp.page, 10) || 1 : 1;
  const filter = orderFilterFrom(sp.status);
  const { orders, total, perPage } = await listOrders(userId, page, undefined, filter);
  const pages = Math.max(1, Math.ceil(total / perPage));

  return (
    <OrdersSwitcher orders={orders.map(withPlainGstRate)} page={page} pages={pages} filter={filter} />
  );
}
