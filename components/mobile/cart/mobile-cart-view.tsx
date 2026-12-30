"use client";

import React, { useState, useRef, useTransition, useEffect } from "react";
import Link from "next/link";
import { RefreshCw, ArrowRight, ShoppingCart } from "lucide-react";
import { useCart } from "@/hooks/use-cart";
import { formatPaise } from "@/lib/money";
import { triggerHaptic } from "@/lib/native/haptics";
import { groupCartByShipment } from "@/lib/cart-shipments";
import { CartShipmentGroups } from "@/components/mobile/cart/cart-shipment-groups";
import { CartLoadError } from "@/components/shop/cart-load-error";
import { CartNoticeBar } from "@/components/shop/cart-notice";
import { StockShortfall } from "@/components/shop/stock-shortfall";
import { splitCartByStock, CART_SHORTFALL_HINT, CART_SHORTFALL_HEADING } from "@/lib/cart-availability";
import { useOrderingOpen } from "@/components/shop/commerce-mode-provider";
import { ORDERING_CLOSED_MESSAGE } from "@/lib/commerce-mode";

export function MobileCartView() {
  const { summary, loaded, loadFailed, refresh, updateItem, removeItem, saving } = useCart();
  const orderingOpen = useOrderingOpen();
  const [refreshing, setRefreshing] = useState(false);
  const [mounted, setMounted] = useState(false);

  // Pull to refresh gesture states
  const [pullY, setPullY] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const startY = useRef(0);
  const [, startTransition] = useTransition();

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleRefresh = () => {
    triggerHaptic("medium");
    setRefreshing(true);
    setPullY(0);

    startTransition(async () => {
      await refresh();
      setTimeout(() => {
        setRefreshing(false);
        triggerHaptic("light");
      }, 1000);
    });
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (window.scrollY === 0 && !refreshing) {
      startY.current = e.touches[0].clientY;
      setIsPulling(true);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isPulling) return;
    const currentY = e.touches[0].clientY;
    const diff = currentY - startY.current;
    if (diff > 0) {
      setPullY(Math.min(diff * 0.4, 80));
    }
  };

  const handleTouchEnd = () => {
    setIsPulling(false);
    if (pullY > 55) {
      handleRefresh();
    } else {
      setPullY(0);
    }
  };

  const handleQuantity = async (itemId: string, qty: number) => {
    triggerHaptic("light");
    if (qty > 0) await updateItem(itemId, qty);
    else await removeItem(itemId);
  };

  const handleItemRemove = async (itemId: string) => {
    triggerHaptic("medium");
    await removeItem(itemId);
  };

  /* Not "Your cart is empty" before the cart has arrived (W-B1-G2). */
  if (mounted && !loaded && loadFailed) return <CartLoadError onRetry={refresh} />;
  if (!mounted || !loaded) return <CartSkeleton />;

  const isEmpty = !summary || summary.lines.length === 0;
  const { available, short } = splitCartByStock(summary.lines);

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="relative flex flex-col min-h-screen bg-surface pb-32 overflow-x-hidden"
    >
      {/* Pull-to-refresh spinner */}
      <div
        className="absolute left-0 right-0 z-20 flex items-center justify-center pointer-events-none transition-all duration-150"
        style={{
          top: `${pullY - 44}px`,
          opacity: pullY > 15 ? 1 : 0,
        }}
      >
        <div className="flex size-9 items-center justify-center rounded-full bg-white shadow-md text-brand-deep">
          <RefreshCw className={`size-4 ${refreshing || pullY > 55 ? "animate-spin text-brand" : ""}`} />
        </div>
      </div>

      {/* Sticky Native Header */}
      <div className="native-header sticky top-0 z-30 flex items-center justify-between border-b border-mist/20 bg-surface/95 px-4 pb-3 pt-[calc(env(safe-area-inset-top,12px)+6px)] backdrop-blur-md shadow-xs">
        <div>
          <h1 className="text-base font-extrabold text-ink leading-none">Your Cart</h1>
          {!isEmpty && (
            <p className="text-[10px] text-ink/40 font-semibold mt-1 block">
              {summary.count} {summary.count === 1 ? "item" : "items"} inside
            </p>
          )}
        </div>
        <button
          onClick={handleRefresh}
          className={`flex size-8 items-center justify-center rounded-full bg-mist/20 text-ink transition-transform ${
            refreshing ? "animate-spin text-brand-deep" : ""
          }`}
          title="Refresh Cart"
        >
          <RefreshCw className="size-3.5" />
        </button>
      </div>

      {/* Cart Content */}
      <div className="flex-1 flex flex-col">
        {isEmpty ? (
          <div className="flex-1 flex flex-col items-center justify-center p-12 text-center bg-white">
            <ShoppingCart className="size-16 text-ink/15 mb-4" strokeWidth={1.2} />
            <h2 className="text-base font-extrabold text-ink">Your cart is empty</h2>
            <p className="mt-1.5 text-xs text-ink/40 max-w-xs mx-auto leading-relaxed">
              Add cement, painting, plumbing supplies, or electrical gear to get started.
            </p>
            <Link
              href="/categories"
              onClick={() => triggerHaptic("light")}
              className="mt-6 inline-flex items-center gap-1.5 rounded-xl bg-brand-deep px-6 py-3 text-xs font-extrabold text-white shadow-md active:scale-95"
            >
              Browse Categories <ArrowRight className="size-4" />
            </Link>
          </div>
        ) : (
          <div className="p-4 space-y-4">
            <CartNoticeBar />
            <StockShortfall
              items={short}
              heading={CART_SHORTFALL_HEADING}
              hint={CART_SHORTFALL_HINT}
              onOrderAvailable={handleQuantity}
              onRemove={handleItemRemove}
            />
            {/* One card per shipment — the split checkout persists (W-18). */}
            <CartShipmentGroups
              shipments={groupCartByShipment(available)}
              count={summary.count}
              saving={saving}
              onQuantity={handleQuantity}
              onRemove={handleItemRemove}
            />

            {/* Delivery serviceability info card — it points at checkout, so not in COMMERCE_MODE=catalogue. */}
            {orderingOpen && (
            <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs space-y-3">
              <h3 className="text-[10px] font-extrabold uppercase tracking-wider text-ink/40 leading-none">
                Delivery Details
              </h3>
              <p className="text-xs font-semibold text-ink/75 leading-relaxed">
                Vertical Express delivers building materials across Srinagar. Choose your exact delivery address on the next screen.
              </p>
            </div>
            )}
          </div>
        )}
      </div>

      {/* Sticky Bottom Summary Bar */}
      {!isEmpty && (
        <div className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-mist/25 px-4 pb-[calc(env(safe-area-inset-bottom,12px)+6px)] pt-3.5 flex items-center justify-between shadow-2xl">
          <div>
            <span className="text-[10px] font-extrabold text-ink/40 uppercase block leading-none">Cart Subtotal</span>
            <span className="text-base font-extrabold text-ink mt-1.5 block leading-none">
              {/* The server's own subtotal: adding the lines up here counted what cannot be supplied. */}
              {saving ? "Updating…" : formatPaise(summary.subtotalPaise)}
            </span>
            <span className="text-[9px] text-ink/40 font-semibold mt-1 block">
              Includes GST · delivery calculated at checkout
            </span>
          </div>

          {/* COMMERCE_MODE=catalogue: checkout is closed; say so instead of offering it. */}
          {!orderingOpen ? (
            <p className="max-w-[55%] text-[11px] font-semibold leading-snug text-ink/70">{ORDERING_CLOSED_MESSAGE}</p>
          ) : saving ? (
            <button type="button" disabled className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-6 text-sm font-extrabold text-white opacity-60">
              Updating cart…
            </button>
          ) : (
          <Link
            href="/checkout"
            onClick={() => triggerHaptic("medium")}
            className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-8 text-xs font-extrabold text-white shadow-md hover:opacity-95 active:scale-98"
          >
            Checkout <ArrowRight className="ml-1.5 size-4" />
          </Link>
          )}
        </div>
      )}
    </div>
  );
}

function CartSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading your cart" className="flex flex-col min-h-screen bg-surface pb-24 animate-pulse">
      {/* Header Skeleton */}
      <div className="flex items-center justify-between border-b border-mist/20 bg-surface/95 px-4 pb-3 pt-[calc(env(safe-area-inset-top,12px)+6px)]">
        <div className="space-y-1.5">
          <div className="h-4.5 w-24 bg-mist/30 rounded-full" />
          <div className="h-3 w-16 bg-mist/25 rounded-full" />
        </div>
        <div className="size-8 rounded-full bg-mist/30" />
      </div>

      {/* Cart items skeleton */}
      <div className="p-4 space-y-4">
        <div className="rounded-2xl border border-mist/20 bg-white p-4 space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="flex gap-3">
              <div className="size-16 rounded-xl bg-mist/20 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-32 bg-mist/30 rounded-full" />
                <div className="h-3 w-16 bg-mist/20 rounded-full" />
                <div className="flex justify-between items-center mt-2">
                  <div className="h-4 w-12 bg-mist/30 rounded-full" />
                  <div className="h-7 w-20 bg-mist/25 rounded-lg" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
