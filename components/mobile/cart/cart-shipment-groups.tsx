"use client";

import { cn } from "@/lib/utils";
import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import Image from "next/image";
import { Trash2 } from "lucide-react";
import { QuantityStepper } from "@/components/shop/quantity-stepper";
import { lineLabel, variantDetail } from "@/lib/variant-label";
import { ProductPanel, isGenericPlaceholder } from "@/components/ui/product-panel";
import { SpeedChip } from "@/components/ui/speed-chip";
import { formatPaise } from "@/lib/money";
import type { CartShipment } from "@/lib/cart-shipments";
import type { CartLine } from "@/lib/services/cart";

interface CartShipmentGroupsProps {
  /** `groupCartByShipment(summary.lines)` — the split checkout will persist. */
  shipments: CartShipment<CartLine>[];
  /** Units in the cart, for the lead line. */
  count: number;
  /** A quantity on screen is not saved yet, so amounts are not the server's. */
  saving: boolean;
  onQuantity: (itemId: string, qty: number) => void;
  onRemove: (itemId: string) => void;
}

/**
 * The phone-web cart's lines, one card per shipment (W-18).
 *
 * The desktop cart and both checkouts already showed the split; the phone
 * showed one list for a basket that would arrive as two deliveries. Grouping
 * comes from the same rule checkout persists, and the wording is the desktop
 * cart's, so a basket reads the same at any width. No delivery time is stated
 * for either shipment — none exists yet.
 */
export function CartShipmentGroups({
  shipments,
  count,
  saving,
  onQuantity,
  onRemove,
}: CartShipmentGroupsProps) {
  const total = shipments.length;
  return (
    <div className="space-y-4">
      {total > 1 && (
        <p className="px-1 text-[12.5px] font-medium leading-[18px] text-ink-700">
          {count} {count === 1 ? "item" : "items"}, splitting into{" "}
          <strong className="font-bold text-ink">{total === 2 ? "two shipments" : `${total} shipments`}</strong>, delivered
          separately.
        </p>
      )}

      {shipments.map((group) => (
        <section
          key={group.sequence}
          aria-label={total > 1 ? `Shipment ${group.sequence} of ${total}` : "Shipment"}
          className="rounded-2xl border border-mist/20 bg-white shadow-2xs"
        >
          <header className="border-b border-mist/10 px-4 pb-3 pt-3.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <SpeedChip speed={group.speedClass} />
              {total > 1 && (
                <span className="text-[12.5px] font-bold tracking-[-0.01em] text-ink">
                  Shipment {group.sequence} of {total}
                </span>
              )}
              <span className="text-[11.5px] font-medium text-ink-500">
                {group.itemCount} {group.itemCount === 1 ? "item" : "items"}
              </span>
            </div>
            <p className="mt-1.5 text-[11.5px] font-medium leading-4 text-ink-500">
              {group.speedClass === "express"
                ? "Small goods from the Srinagar store."
                : "Heavy material by truck, unloaded at the gate."}
            </p>
          </header>

          <ul className="divide-y divide-mist/10">
            {group.lines.map((line) => (
              <li key={line.itemId} className="flex gap-3 p-4">
                <div className={cn("relative size-16 shrink-0 overflow-hidden rounded-xl border border-mist/15", line.imageUrl && !isGenericPlaceholder(line.imageUrl) ? PRODUCT_PHOTO_SURFACE : "bg-tile")}>
                  {line.imageUrl && !isGenericPlaceholder(line.imageUrl) ? (
                    <Image src={line.imageUrl} alt={line.title} fill className={PRODUCT_PHOTO} sizes="64px" />
                  ) : (
                    <ProductPanel categorySlug={line.categorySlug} label={line.title} className="size-full" />
                  )}
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div>
                    <h4 className="line-clamp-2 text-sm font-bold leading-[18px] text-ink">{line.title}</h4>
                    {variantDetail(line) && <p className="mt-0.5 text-[13px] font-medium leading-[18px] text-ink-700">{variantDetail(line)}</p>}
                    <p className="text-xs font-medium leading-4 text-ink-500">
                      {formatPaise(line.unitPricePaise)} {line.unitLabel}
                    </p>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-extrabold leading-none tabular-nums text-ink">
                      {saving ? "Updating…" : formatPaise(line.lineTotalPaise)}
                    </span>

                    <div className="ml-auto flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onRemove(line.itemId)}
                        className="flex size-11 items-center justify-center rounded-xl text-danger hover:bg-danger/5"
                        title="Remove item"
                        aria-label={`Remove ${lineLabel(line)}`}
                      >
                        <Trash2 className="size-4" />
                      </button>

                      <QuantityStepper tone="dark" value={line.qty} label={lineLabel(line)} onChange={(qty) => onQuantity(line.itemId, qty)} />
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
