"use client";

import { Loader2 } from "lucide-react";
import type { UnavailableItem } from "@/lib/services/checkout";
import { acceptShortfallLabel, shortfallText } from "@/lib/checkout-fulfilment";
import { cn } from "@/lib/utils";

/**
 * What this address cannot have in full, and the way out. The smaller order is
 * only ever the customer's choice: nothing changes until they press the button.
 * Shared by the desktop and phone checkouts.
 */
export function StockShortfall({
  items,
  pincode,
  busy,
  onAccept,
  className,
}: {
  items: UnavailableItem[];
  pincode: string | null | undefined;
  busy: boolean;
  onAccept: () => void;
  className?: string;
}) {
  return (
    <div role="alert" className={cn("rounded-card border border-danger/30 bg-white p-4", className)}>
      <ul className="space-y-1.5 text-sm font-bold text-danger">
        {items.map((item) => (
          <li key={item.itemId}>{shortfallText(item, pincode)}</li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onAccept}
        disabled={busy}
        className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-ink px-4 text-sm font-extrabold text-ink disabled:opacity-50"
      >
        {busy && <Loader2 className="size-4 animate-spin" />}
        {acceptShortfallLabel(items)}
      </button>
      <p className="mt-2 text-xs font-semibold text-neutral-500">Or choose another delivery address.</p>
    </div>
  );
}
