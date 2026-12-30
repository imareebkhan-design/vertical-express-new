"use client";

import { cn } from "@/lib/utils";
import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import React from "react";
import { useNativeShell } from "@/components/mobile/native-shell-provider";
import { useMobileSurface } from "@/hooks/use-mobile-surface";

// Web Components
import { Navbar } from "@/components/sections/navbar";
import { Footer } from "@/components/sections/footer";
import { PageLoader } from "@/components/page-loader";
import { CheckCircle2, Clock, MapPin, Package, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPaise } from "@/lib/money";
import { etaShort, orderTotals, paymentLabel } from "@/lib/order-display";
import { lineLabel } from "@/lib/variant-label";
import type { OrderAddressSnapshot } from "@/lib/services/orders";
import Link from "next/link";

// Mobile Components
import { MobileConfirmationView } from "@/components/mobile/checkout/mobile-confirmation-view";

interface ConfirmationSwitcherProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  order: any;
  shipments: { speedClass: string }[];
}

export function ConfirmationSwitcher({ order, shipments }: ConfirmationSwitcherProps) {
  const { isNative } = useNativeShell();
  const { ready, isMobile } = useMobileSurface(isNative);

  if (!ready) {
    return <PageLoader />;
  }

  if (isMobile) {
    return <MobileConfirmationView order={order} shipments={shipments} />;
  }

  const addr = order.address as unknown as OrderAddressSnapshot;
  const payment = { status: order.status, paymentMethod: order.paymentMethod, paymentStatus: order.payments?.[0]?.status };
  const totals = orderTotals(order);

  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-[1200px] px-6 py-10">
        <div className="mx-auto max-w-2xl">
          <div className="text-center">
            <CheckCircle2 className="mx-auto size-16 text-success" strokeWidth={1.5} aria-hidden />
            <h1 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Order placed.</h1>
            <p className="mt-1 text-sm font-semibold text-ink-500">
              Order <span className="font-extrabold text-ink">#{order.orderNo}</span> ·{" "}
              {paymentLabel(payment)}
            </p>
          </div>

          <div className="mt-8 grid grid-cols-3 gap-3 text-center">
            {[
              /* The checkout quote belongs to the quick shipment only; a truck
                 shipment has no time to state (etaShort, lib/order-display). */
              { icon: Clock, label: "ETA", value: etaShort(order, shipments) },
              { icon: Wallet, label: "Total", value: totals.total },
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              { icon: Package, label: "Items", value: String(order.items.reduce((s: number, i: any) => s + i.qty, 0)) },
            ].map(({ icon: Icon, label, value }) => (
              <div key={label} className="rounded-[20px] bg-chip-soft p-4 border border-line">
                <Icon className="mx-auto size-5 text-ink" strokeWidth={1.8} aria-hidden />
                <p className="mt-1 text-[11px] font-bold uppercase tracking-wider text-ink-500">{label}</p>
                <p className="text-sm font-extrabold text-ink">{value}</p>
              </div>
            ))}
          </div>

          <div className="mt-8 rounded-[26px] border border-line bg-paper p-6 shadow-card">
            <h2 className="mb-4 text-sm font-extrabold uppercase tracking-widest text-ink-500">Order details</h2>
            <ul className="space-y-3">
              {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
              {order.items.map((item: any) => (
                <li key={item.id} className="flex gap-3">
                  <span className={cn("size-14 shrink-0 overflow-hidden rounded-[14px] border border-line", item.imageUrl ? PRODUCT_PHOTO_SURFACE : "bg-civil-soft")}>
                    {item.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.imageUrl} alt={item.title} className={PRODUCT_PHOTO} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-extrabold text-ink">{lineLabel(item)}</p>
                    <p className="text-xs font-semibold text-ink-500">
                      {formatPaise(item.unitPricePaise)} × {item.qty}
                    </p>
                  </div>
                  <span className="text-sm font-extrabold text-ink">{formatPaise(item.lineTotalPaise)}</span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-2 border-t border-line pt-4 text-[13.5px] font-bold">
              {totals.lines.map((l) => (
                <div key={l.label} className="flex justify-between">
                  <dt className="text-ink-500">{l.label}</dt>
                  <dd className={l.value === "FREE" ? "text-success" : "text-ink"}>{l.value}</dd>
                </div>
              ))}
              <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
                <dt className="text-ink">Total</dt>
                <dd className="text-ink">{totals.total}</dd>
              </div>
            </dl>
            {totals.discountNote && <p className="mt-2 text-xs font-bold text-success">{totals.discountNote}</p>}
          </div>

          <div className="mt-4 flex items-start gap-2.5 rounded-[22px] border border-line bg-paper p-5 shadow-card">
            <MapPin className="mt-0.5 size-4 shrink-0 text-ink-500" aria-hidden />
            <p className="text-[13.5px] font-medium text-ink-700">
              <span className="font-extrabold text-ink capitalize">{addr.label} · {addr.name}</span>
              <br />
              {addr.line1}
              {addr.line2 ? `, ${addr.line2}` : ""}, {addr.city}, {addr.state} — {addr.pincode}
              <br />
              {addr.phone}
            </p>
          </div>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link href={`/account/orders/${order.orderNo}`} className="flex-1 no-underline">
              <Button size="lg" className="w-full h-12 rounded-full font-bold">View this order</Button>
            </Link>
            <Link href="/categories" className="flex-1 no-underline">
              <Button size="lg" variant="outline" className="w-full h-12 rounded-full font-bold">Continue shopping</Button>
            </Link>
          </div>
        </div>

      </main>
      <Footer />
    </>
  );
}

