"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reorder } from "@/actions/orders";
import { useCart } from "@/hooks/use-cart";
import { reorderNotice } from "@/lib/reorder";

/** Reorder for both order pages: fills the cart, then says there what did not come across. */
export function useReorder(orderNo: string) {
  const router = useRouter();
  const { refresh, announce } = useCart();
  const [reordering, start] = useTransition();
  const [reorderError, setReorderError] = useState<string | null>(null);

  const doReorder = () => {
    if (reordering) return;
    setReorderError(null);
    start(async () => {
      const res = await reorder(orderNo).catch(() => null);
      if (!res) {
        /* No answer is not a failure: the items may be in the cart, and asking again would add them twice. */
        await refresh();
        return setReorderError("We couldn't confirm that. Check your cart before trying again.");
      }
      if (!res.ok) return setReorderError(res.error.message);
      const message = reorderNotice(res.data);
      if (res.data.added === 0) return setReorderError(message);
      await refresh();
      if (message) announce(message);
      router.push("/cart");
    });
  };
  return { doReorder, reordering, reorderError };
}
