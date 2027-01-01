"use client";

import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Shortfall {
  itemId: string;
  title: string;
  variantName: string;
  requested: number;
  available: number;
}

export { lineLabel, variantDetail } from "@/lib/variant-label";
import { lineLabel } from "@/lib/variant-label";

/** "Only 4 of 10 available" · "Not available" — never a bare "out of stock" beside a quantity. */
export const shortfallText = (s: { requested: number; available: number }) =>
  s.available > 0 ? `Only ${s.available} of ${s.requested} available` : `Not available (you asked for ${s.requested})`;

/**
 * What cannot be supplied in full, and the customer's choice for each: order
 * what there is, or take it out. Nothing is changed for them — reading a cart
 * used to lower the number silently, and checkout could only say "choose
 * another address". Shared by the cart and checkout at every width.
 */
export function StockShortfall({
  items,
  heading,
  hint,
  busy = false,
  onOrderAvailable,
  onRemove,
  className,
}: {
  items: Shortfall[];
  heading: string;
  hint?: string;
  busy?: boolean;
  onOrderAvailable: (itemId: string, qty: number) => void;
  onRemove: (itemId: string) => void;
  className?: string;
}) {
  if (items.length === 0) return null;
  const action =
    "inline-flex min-h-11 items-center justify-center rounded-full border border-ink bg-white px-4 text-[13px] font-bold text-ink transition-colors hover:bg-ink hover:text-white disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <section role="alert" aria-label={heading} className={cn("rounded-2xl border border-amber bg-amber-soft p-4 text-ink", className)}>
      <h3 className="flex items-start gap-2 text-sm font-extrabold leading-5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        {heading}
      </h3>
      {hint && <p className="mt-1 text-[13px] font-medium leading-[18px] text-ink-700">{hint}</p>}
      <ul className="mt-3 space-y-3">
        {items.map((item) => {
          const label = lineLabel(item);
          return (
            <li key={item.itemId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-ink/10 pt-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-bold leading-5">{label}</p>
                <p className="text-[13px] font-medium leading-[18px] text-ink-700">{shortfallText(item)}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {item.available > 0 && (
                  <button type="button" className={action} disabled={busy} onClick={() => onOrderAvailable(item.itemId, item.available)} aria-label={`Order ${item.available} of ${label}`}>
                    Order {item.available}
                  </button>
                )}
                <button type="button" className={action} disabled={busy} onClick={() => onRemove(item.itemId)} aria-label={`Remove ${label} from the cart`}>
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
