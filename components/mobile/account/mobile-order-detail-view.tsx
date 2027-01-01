"use client";

import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import { isLatePaid, LATE_PAYMENT_MESSAGE } from "@/lib/payment-window";
import { checkoutTimeoutSeconds, PAYMENT_WINDOW_CLOSED_MESSAGE } from "@/lib/payment-window";
import React, { useRef, useState, useTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  MapPin,
  Clock,
  FileText,
  Loader2,
  XCircle,
  RotateCcw,
  Share2,
  Truck,
} from "lucide-react";
import { formatPaise } from "@/lib/money";
import { IST_ZONE } from "@/lib/ist";
import { triggerHaptic } from "@/lib/native/haptics";
import { cancelOrder, retryOrderPayment, checkPaymentStatus } from "@/actions/orders";
import { confirmRazorpayPayment } from "@/actions/checkout";
import { OrderStatusBadge } from "@/components/account/order-status-badge";
import type { OrderAddressSnapshot } from "@/lib/services/orders";
import { cn } from "@/lib/utils";
import { CONTACT } from "@/lib/data";
import { canTrack, customerCancelState, etaLine, orderTotals, paymentLabel } from "@/lib/order-display";
import { OrderExpressSelection, type DeliverySelectionShipment } from "@/components/orders/express-selection";
import { DeliveryCodeCard, type DeliveryCodeShipment } from "@/components/orders/delivery-code-card";
import { PaymentStatusNotice } from "@/components/shop/payment-status-notice";
import { loadRazorpayScript, PAYMENT_WINDOW_UNAVAILABLE_MESSAGE } from "@/lib/razorpay-script";
import { lineLabel } from "@/lib/variant-label";
import { useReorder } from "@/hooks/use-reorder";
import { useBackOr } from "@/hooks/use-back-or";
import { OrderHelp } from "@/components/orders/order-help";
import { useOrderingOpen } from "@/components/shop/commerce-mode-provider";

interface MobileOrderDetailViewProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  order: any;
  shipments: ({ speedClass: string } & DeliverySelectionShipment & Partial<DeliveryCodeShipment>)[];
}

const TIMELINE = ["confirmed", "packed", "out_for_delivery", "delivered"] as const;
const TIMELINE_LABEL: Record<string, string> = {
  confirmed: "Confirmed",
  packed: "Packed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
};

export function MobileOrderDetailView({ order, shipments }: MobileOrderDetailViewProps) {
  const router = useRouter();
  const goBack = useBackOr("/account/orders");
  const orderingOpen = useOrderingOpen();
  const [mounted, setMounted] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [paymentCheckRevision, setPaymentCheckRevision] = useState(0);
  const rzOpen = useRef(false); // one Razorpay window at a time
  const { doReorder, reordering, reorderError } = useReorder(order.orderNo);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const addr = order.address as unknown as OrderAddressSnapshot;
  const cancelled = order.status === "cancelled";
  const payment = { status: order.status, paymentMethod: order.paymentMethod, paymentStatus: order.payments?.[0]?.status };
  const cancelState = customerCancelState(payment);
  const cancellable = cancelState.kind === "allowed";
  const eta = etaLine(order, shipments);
  const totals = orderTotals(order);
  const currentIdx = TIMELINE.indexOf(order.status as (typeof TIMELINE)[number]);
  const isPendingPayment = order.status === "pending_payment";

  // Launch Razorpay Payment Window
  const openRazorpay = async (
    orderNo: string,
    rzp: { orderId: string; amountPaise: number; keyId: string; payBy?: string | null; payWithinSeconds?: number | null }
  ) => {
    const timeout = checkoutTimeoutSeconds(rzp);
    if (timeout === "closed") {
      setError(PAYMENT_WINDOW_CLOSED_MESSAGE);
      return;
    }
    try {
      await loadRazorpayScript();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Razorpay = (window as any).Razorpay;
      if (!Razorpay) {
        setError(PAYMENT_WINDOW_UNAVAILABLE_MESSAGE);
        return;
      }

      const options = {
        key: rzp.keyId,
        amount: rzp.amountPaise,
        currency: "INR",
        name: "Vertical Express",
        order_id: rzp.orderId,
        /* Closes Checkout before the order's payment window does (lib/payment-window.ts). */
        ...(timeout !== null ? { timeout } : {}),
        theme: { color: "#EDAF1C" },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        handler: async (response: any) => {
          triggerHaptic("medium");
          const confirm = await confirmRazorpayPayment({
            orderNo,
            razorpayOrderId: rzp.orderId,
            razorpayPaymentId: response.razorpay_payment_id,
            signature: response.razorpay_signature,
          }).catch(() => null);

          rzOpen.current = false;
          if (!confirm?.ok) {
            setPaymentCheckRevision((revision) => revision + 1); // unverified is not unpaid
            return;
          }
          triggerHaptic("heavy");
          router.refresh();
        },
        modal: {
          ondismiss: () => {
            rzOpen.current = false;
            setPaymentCheckRevision((revision) => revision + 1);
          },
        },
      };

      const rz = new Razorpay(options);
      rzOpen.current = true;
      rz.open();
    } catch {
      rzOpen.current = false;
      setError(PAYMENT_WINDOW_UNAVAILABLE_MESSAGE);
    }
  };

  const handleRetryPayment = () => {
    if (rzOpen.current) return;
    setError(null);
    triggerHaptic("medium");
    startTransition(async () => {
      const res = await retryOrderPayment(order.orderNo);
      if (!res.ok) {
        if (res.error.code === "UNAVAILABLE") setPaymentCheckRevision((revision) => revision + 1);
        else setError(res.error.message);
        return;
      }

      if (res.data.razorpay?.orderId && res.data.razorpay.keyId) {
        await openRazorpay(order.orderNo, res.data.razorpay);
      } else {
        router.refresh();
      }
    });
  };

  const handleCancelOrder = () => {
    setError(null);
    triggerHaptic("medium");
    startTransition(async () => {
      const res = await cancelOrder(order.orderNo, "Cancelled by mobile customer");
      if (!res.ok) {
        setError(res.error.message);
        /* A refusal can mean the server just found the order paid (E5): show
           the order as it now is, not the stale "awaiting payment". */
        setConfirmingCancel(false);
        router.refresh();
        return;
      }
      setConfirmingCancel(false);
      router.refresh();
    });
  };

  const handleShare = async () => {
    triggerHaptic("light");
    const shareUrl = `${window.location.origin}/account/orders/${order.orderNo}`;
    const { shareContent } = await import("@/lib/native/share");
    await shareContent({
      title: `Order ${order.orderNo}`,
      text: `Track my Vertical Express order ${order.orderNo}! Total: ${formatPaise(order.totalPaise)}`,
      url: shareUrl,
      dialogTitle: "Share Order Details",
    });
  };

  if (!mounted) return <div className="min-h-screen bg-surface" />;

  return (
    <div className="flex flex-col min-h-screen bg-surface pb-24 overflow-x-hidden">
      {/* Sticky Native Header */}
      <div className="native-header sticky top-0 z-30 flex items-center justify-between border-b border-mist/20 bg-surface/95 px-4 pb-3 pt-[calc(env(safe-area-inset-top,12px)+6px)] backdrop-blur-md shadow-xs">
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Back to orders"
            onClick={() => {
              triggerHaptic("light");
              goBack();
            }}
            className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
          >
            <ArrowLeft className="size-4.5" />
          </button>
          <h1 className="text-base font-extrabold text-ink leading-none">Order Details</h1>
        </div>
        <button
          type="button"
          aria-label="Share order"
          onClick={handleShare}
          className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
        >
          <Share2 className="size-4.5 text-ink/40" />
        </button>
      </div>

      <div className="p-4 space-y-4">
        {/* Error Banner */}
        {isPendingPayment && (
          <PaymentStatusNotice
            key={`${order.orderNo}-${paymentCheckRevision}`}
            orderNo={order.orderNo}
            check={checkPaymentStatus}
            onPaid={() => { router.refresh(); }}
            onPay={orderingOpen && !pending ? handleRetryPayment : undefined}
            orderHref={`/account/orders/${order.orderNo}`}
          />
        )}
        {(error ?? reorderError) && (
          <div role="alert" className="rounded-2xl bg-danger/10 p-4 text-xs font-bold text-danger">
            {error ?? reorderError}
          </div>
        )}

        {/* Order Header Summary */}
        <div className="rounded-2xl border border-mist/15 bg-white p-4 shadow-2xs flex items-center justify-between">
          <div>
            <h2 className="text-sm font-extrabold text-ink leading-none">{order.orderNo}</h2>
            <p className="text-xs text-ink/70 font-semibold mt-1.5 leading-none">
              Placed {new Date(order.placedAt).toLocaleDateString("en-IN", { timeZone: IST_ZONE, day: "numeric", month: "short", year: "numeric" })}
            </p>
          </div>
          <OrderStatusBadge status={order.status} />
        </div>

        {/* Timeline Tracking Stepper */}
        {!cancelled && (
          <div className="rounded-2xl border border-mist/15 bg-white p-5 shadow-2xs space-y-4">
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
              Order Status
            </h3>
            <ol className="flex items-start justify-between">
              {TIMELINE.map((step, i) => {
                const done = currentIdx >= i;
                return (
                  <li key={step} className="flex flex-1 flex-col items-center text-center">
                    <div className="flex w-full items-center">
                      {i > 0 && <span className={cn("h-0.5 flex-1", currentIdx >= i ? "bg-brand" : "bg-mist/20")} />}
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-full text-xs font-extrabold",
                          done ? "bg-brand text-ink" : "bg-mist/20 text-ink/70"
                        )}
                      >
                        {i + 1}
                      </span>
                      {i < TIMELINE.length - 1 && <span className={cn("h-0.5 flex-1", currentIdx > i ? "bg-brand" : "bg-mist/20")} />}
                    </div>
                    <span className={cn("mt-2 text-xs font-extrabold", done ? "text-ink" : "text-ink/70")}>
                      {TIMELINE_LABEL[step]}
                    </span>
                  </li>
                );
              })}
            </ol>
            {canTrack(order.status, shipments.length) && (
              <Link href={`/account/orders/${order.orderNo}/tracking`} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line text-sm font-bold text-ink">
                <Truck className="size-4" aria-hidden /> Track delivery
              </Link>
            )}
            {eta && (
              <div className="bg-amber-soft text-ink rounded-xl p-3 text-xs font-bold text-center flex items-center justify-center gap-1.5">
                <Clock className="size-4 shrink-0" />
                <span>{eta}</span>
              </div>
            )}
          </div>
        )}

        <DeliveryCodeCard orderNo={order.orderNo} shipments={shipments.map((s) => ({ sequence: s.sequence, deliveryCode: s.deliveryCode ?? null }))} />

        {isLatePaid(order) ? (
          <div role="status" className="rounded-2xl bg-brand/15 p-4 text-xs font-bold text-ink">
            {LATE_PAYMENT_MESSAGE}
          </div>
        ) : null}
        {cancelled && order.cancelledReason && !isLatePaid(order) && (
          <div className="rounded-2xl bg-danger/10 p-4 text-xs font-bold text-danger">
            This order was cancelled. Reason: {order.cancelledReason}
          </div>
        )}

        <OrderExpressSelection expressFeePaise={order.expressFeePaise} shipments={shipments} />

        {/* Items detail list */}
        <div className="rounded-2xl border border-mist/15 bg-white p-4 shadow-2xs space-y-4">
          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
            Items Included
          </h3>
          <ul className="divide-y divide-mist/10">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {order.items.map((item: any) => (
              <li key={item.id} className="py-3 flex gap-3 first:pt-0 last:pb-0">
                <span className={cn("size-12 shrink-0 overflow-hidden rounded-lg border border-mist/15", item.imageUrl ? PRODUCT_PHOTO_SURFACE : "bg-mist/5")}>
                  {item.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.imageUrl} alt="" className={PRODUCT_PHOTO} />
                  )}
                </span>
                <div className="min-w-0 flex-1 flex flex-col justify-between py-0.5">
                  <p className="line-clamp-2 text-xs font-bold text-ink leading-tight">{lineLabel(item)}</p>
                  <p className="text-xs font-semibold text-ink/70 mt-1 leading-none">
                    {formatPaise(item.unitPricePaise)} × {item.qty}
                  </p>
                </div>
                <span className="text-xs font-extrabold text-ink pt-0.5">{formatPaise(item.lineTotalPaise)}</span>
              </li>
            ))}
          </ul>

          <dl className="space-y-1.5 border-t border-mist/10 pt-3 text-xs font-bold text-ink/80">
            {totals.lines.map((l) => (
              <div key={l.label} className="flex justify-between">
                <dt className="font-semibold text-ink/70">{l.label}</dt>
                <dd className={l.value === "FREE" ? "font-bold text-ink" : ""}>{l.value}</dd>
              </div>
            ))}
            <div className="flex justify-between border-t border-mist/10 pt-2.5 text-sm font-extrabold text-ink">
              <dt>Total Amount</dt>
              <dd className="text-brand-deep">{totals.total}</dd>
            </div>
          </dl>
          {totals.discountNote && <p className="text-xs font-bold text-success">{totals.discountNote}</p>}
          <div className="border-t border-mist/10 pt-3 text-xs font-bold text-ink/70">
            Payment: {paymentLabel(payment)}
          </div>
        </div>

        {/* Address snapshot */}
        <div className="rounded-2xl border border-mist/15 bg-white p-4 shadow-2xs flex gap-3 text-left">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-mist/20 text-ink/65">
            <MapPin className="size-4.5" />
          </div>
          <div className="min-w-0">
            <span className="text-xs font-extrabold text-ink capitalize">
              {addr.label} · {addr.name}
            </span>
            <p className="text-xs font-semibold text-ink/70 mt-1 leading-snug">
              {addr.line1}
              {addr.line2 ? `, ${addr.line2}` : ""}, {addr.city}, {addr.state} — {addr.pincode}
              <br />
              Phone: {addr.phone}
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-col gap-2 pt-2">
          {orderingOpen && (
            <button
              type="button"
              onClick={() => { triggerHaptic("light"); doReorder(); }}
              disabled={reordering}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-ink text-sm font-extrabold text-white disabled:opacity-60"
            >
              {reordering ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RotateCcw className="size-4" aria-hidden />}
              Reorder these items
            </button>
          )}
          <OrderHelp orderNo={order.orderNo} status={order.status} />
          {/* View Invoice */}
          <Link
            href={`/account/orders/${order.orderNo}/invoice`}
            target="_blank"
            onClick={() => triggerHaptic("light")}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-mist/20 py-3 text-xs font-extrabold text-ink bg-white active:bg-mist/5"
          >
            <FileText className="size-4 text-ink/65" />
            <span>Order summary</span>
          </Link>

          {/* Cancel Trigger */}
          {cancellable && !confirmingCancel && (
            <button
              onClick={() => {
                triggerHaptic("light");
                setConfirmingCancel(true);
              }}
              disabled={pending}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-danger/30 py-3 text-xs font-extrabold text-danger bg-white active:bg-danger/5"
            >
              <XCircle className="size-4" />
              <span>Cancel Order</span>
            </button>
          )}

          {/* Paid online — no self-cancel: nothing refunds the payment yet (ISS-025). */}
          {!isPendingPayment && cancelState.kind === "paid-online" && (
            <p className="rounded-xl border border-mist/20 bg-white p-3 text-xs font-semibold leading-snug text-ink/70">
              This order is paid, so it can’t be cancelled here. To cancel it, email{" "}
              <a href={`mailto:${CONTACT.email}?subject=Cancel%20order%20${order.orderNo}`} className="font-bold text-ink underline">
                {CONTACT.email}
              </a>{" "}
              with the order number.
            </p>
          )}

          {/* Cancellation Confirm Panel */}
          {confirmingCancel && (
            <div className="rounded-2xl border border-danger/30 bg-danger/5 p-4 space-y-3">
              <p className="text-xs font-bold text-ink leading-relaxed">
                Cancel this order? This cannot be undone.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={handleCancelOrder}
                  disabled={pending}
                  className="flex-1 rounded-xl bg-danger py-2 px-4 text-xs font-extrabold text-white active:scale-95 disabled:opacity-50"
                >
                  {pending ? <Loader2 className="size-4 animate-spin mx-auto" /> : "Cancel Order"}
                </button>
                <button
                  onClick={() => setConfirmingCancel(false)}
                  disabled={pending}
                  className="flex-1 rounded-xl border border-mist/20 bg-white py-2 px-4 text-xs font-extrabold text-ink active:scale-95"
                >
                  Keep Order
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
