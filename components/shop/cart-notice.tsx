"use client";

import { X } from "lucide-react";
import { useCart } from "@/components/shop/cart-provider";
import { cn } from "@/lib/utils";

/** The last cart change that did not happen as asked, in words. See `CartNotice` in cart-provider. */
export function CartNoticeBar({ className }: { className?: string }) {
  const { notice, dismissNotice } = useCart();
  if (!notice) return null;
  return (
    <div role="alert" className={cn("flex items-center justify-between gap-3 rounded-2xl border border-amber bg-amber-soft py-1 pl-4 pr-1 text-[13px] font-bold leading-[18px] text-ink", className)}>
      <span>{notice.message}</span>
      <button type="button" onClick={dismissNotice} aria-label="Dismiss" className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-ink/5">
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
