"use client";

import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import React, { useState, useEffect, useTransition } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowLeft,
  Heart,
  ChevronDown,
  Check,
  Loader2,
  AlertTriangle,
  ZoomIn,
  ZoomOut,
  X,
  Share2,
  Trash2,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import type { ProductDetail, CatalogItem } from "@/lib/services/catalog";
import { formatPaise, discountPercent, struckMrpPaise } from "@/lib/money";
import { useCart } from "@/hooks/use-cart";
import { toggleWishlist } from "@/actions/wishlist";
import { triggerHaptic } from "@/lib/native/haptics";
import { cn } from "@/lib/utils";
import { MobileProductCard } from "../home/mobile-product-card";
import { trackProductView, type RecentlyViewedItem } from "@/components/shop/recently-viewed";
import { PdpPromises } from "@/components/shop/pdp-promises";
import { speedClassFor } from "@/components/ui/speed-chip";
import { etaPhrase } from "@/lib/order-display";
import { PRICE_ON_REQUEST_LABEL } from "@/lib/catalog-visibility";
import { ProductEnquiry } from "@/components/shop/product-enquiry";
import { useOrderingOpen } from "@/components/shop/commerce-mode-provider";
import { ENQUIRE_LABEL } from "@/lib/catalog-visibility";
import { useBackOr } from "@/hooks/use-back-or";
import { usePincodeCheck } from "@/hooks/use-pincode-check";
import { tierPrice } from "@/lib/tier-price";
import { lineLabel } from "@/lib/variant-label";
import { useDialogFocus } from "@/hooks/use-dialog-focus";
import { QuantityStepper } from "@/components/shop/quantity-stepper";
import { ProductPanel, isGenericPlaceholder } from "@/components/ui/product-panel";

interface MobileProductViewProps {
  product: ProductDetail;
  related: CatalogItem[];
  /** Order co-occurrence, not category. Empty until orders exist. */
  boughtWith: CatalogItem[];
}

export function MobileProductView({ product, related, boughtWith }: MobileProductViewProps) {
  /* Opened from a shared link there is nothing behind this page; Back then
     goes to the product's category rather than nowhere (lib/back-stack.ts). */
  const goBack = useBackOr(`/category/${product.categorySlug}`);

  // Cart & Wishlist hooks
  const { summary, refresh, wishlistIds, setWishlisted, addItem, updateItem, removeItem } = useCart();
  const [isPending, startTransition] = useTransition();
  const [, startWishlist] = useTransition();
  const orderingOpen = useOrderingOpen();

  // Variant state
  /* Undefined for a catalog-only product (no variants are exposed): the view
     then shows PRICE_ON_REQUEST_LABEL and no cart controls. */
  const defaultVariant = product.variants.find((v) => v.isDefault) ?? product.variants.at(0);
  const [selectedVariant, setSelectedVariant] = useState(defaultVariant);

  // Gallery states
  const photos = product.images.filter((i) => !isGenericPlaceholder(i.url));
  const [activeImg, setActiveImg] = useState(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const lightbox = useDialogFocus<HTMLDivElement>(isLightboxOpen, () => setIsLightboxOpen(false));
  const [zoomScale, setZoomScale] = useState(1);

  // Serviceability check state
  const [pincode, setPincode] = useState("");
  const { answer: pinAnswer, error: pinError, loading: checkingPin, check: checkServiceability, clear: clearPinAnswer } = usePincodeCheck();

  // Specifications/Description collapse state
  const [expandDesc, setExpandDesc] = useState(true);
  const [expandSpecs, setExpandSpecs] = useState(false);

  // Recently Viewed state
  const [recentItems, setRecentItems] = useState<RecentlyViewedItem[]>([]);

  const saved = wishlistIds.has(product.id);
  const discount = selectedVariant ? discountPercent(selectedVariant.pricePaise, selectedVariant.compareAtPaise) : null;
  const struckMrp = selectedVariant ? struckMrpPaise(selectedVariant.pricePaise, selectedVariant.compareAtPaise) : null;

  // Cart item matching selected variant
  const cartItem = selectedVariant ? summary?.lines?.find((l) => l.variantId === selectedVariant.id) : undefined;

  const soldOut = selectedVariant ? !selectedVariant.inStock : false;
  const label = lineLabel({ title: product.title, variantName: selectedVariant?.name });
  const barQty = cartItem?.qty ?? 1;
  const unitPaise = selectedVariant ? tierPrice(selectedVariant.pricePaise, selectedVariant.bulkTiers, barQty).unitPaise : 0;

  // Track product view on mount
  useEffect(() => {
    trackProductView({
      slug: product.slug,
      title: product.title,
      imageUrl: product.images[0]?.url ?? null,
      pricePaise: defaultVariant?.pricePaise ?? null,
      brandName: product.brandName,
    });

    // Load recent items from storage (excluding current product)
    try {
      const raw = localStorage.getItem("ve_recently_viewed_items");
      if (raw) {
        const parsed = JSON.parse(raw);
        setRecentItems(parsed.filter((item: RecentlyViewedItem) => item.slug !== product.slug));
      }
    } catch {}

    // Load pincode from storage
    const savedPin = localStorage.getItem("ve_pincode");
    if (savedPin) {
      setPincode(savedPin);
      checkServiceability(savedPin);
    }
  }, [product, defaultVariant, checkServiceability]);

  const handlePincodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    triggerHaptic("light");
    checkServiceability(pincode);
  };

  const handleWishlistToggle = () => {
    triggerHaptic("light");
    setWishlisted(product.id, !saved);

    startWishlist(async () => {
      const res = await toggleWishlist(product.id);
      if (res.ok) {
        setWishlisted(product.id, res.data.added);
      } else {
        setWishlisted(product.id, false);
      }
      await refresh();
    });
  };

  const handleShare = async () => {
    triggerHaptic("light");
    const shareUrl = `${window.location.origin}/product/${product.slug}`;
    const { shareContent } = await import("@/lib/native/share");
    await shareContent({
      title: product.title,
      text: `Check out ${product.title} from ${product.brandName} on Vertical Express!`,
      url: shareUrl,
      dialogTitle: "Share Product",
    });
  };

  const handleAddToCart = () => {
    if (isPending || !selectedVariant) return;
    triggerHaptic("medium");

    /* Through the cart provider, not the server action directly: the provider
       counts the write, shows it at once, applies the add's own answer and
       rolls back on failure. Called directly, the add was invisible until a
       second, queued cart read came back — leave the page in that window and
       the cart looked as if the item was never added (P0-11b). */
    const variantId = selectedVariant.id;
    startTransition(async () => {
      await addItem(variantId, 1, product.title);
    });
  };

  const setCartQty = (qty: number) => {
    if (!cartItem) return;
    triggerHaptic("light");
    void updateItem(cartItem.itemId, qty);
  };

  const removeFromCart = () => {
    if (!cartItem) return;
    triggerHaptic("light");
    void removeItem(cartItem.itemId);
  };

  const handleVariantSelect = (v: typeof defaultVariant) => {
    triggerHaptic("light");
    setSelectedVariant(v);
  };

  return (
    <div className="relative flex flex-col min-h-screen bg-surface pb-32 overflow-x-hidden">
      {/* Sticky Native PDP Top bar */}
      <div className="native-header sticky top-0 z-30 flex items-center justify-between border-b border-mist/20 bg-surface/95 px-4 pb-3 pt-[calc(env(safe-area-inset-top,12px)+6px)] backdrop-blur-md shadow-xs">
        <button
          onClick={() => {
            triggerHaptic("light");
            goBack();
          }}
          aria-label="Back"
          className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
        >
          <ArrowLeft className="size-4.5" />
        </button>
        <span aria-hidden className="flex-1" />
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleShare}
            aria-label="Share"
            className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
          >
            <Share2 className="size-4.5 text-ink/40" />
          </button>
          <button
            onClick={handleWishlistToggle}
            aria-label={saved ? "Remove from wishlist" : "Save to wishlist"}
            aria-pressed={saved}
            className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
          >
            <Heart className={cn("size-4.5 transition-colors", saved ? "fill-ink text-ink" : "text-ink/70")} />
          </button>
        </div>
      </div>

      {/* Swipe Gallery */}
      <div className={cn("relative aspect-square w-full border-b border-mist/10", photos.length > 0 ? PRODUCT_PHOTO_SURFACE : "bg-tile")}>
        {photos.length > 0 ? (
          <div className="scrollbar-hide flex h-full overflow-x-auto snap-x snap-mandatory"
               onScroll={(e) => {
                 const width = e.currentTarget.offsetWidth;
                 const index = Math.round(e.currentTarget.scrollLeft / width);
                 setActiveImg(index);
               }}>
            {photos.map((img, i) => (
              <div
                key={i}
                onClick={() => {
                  triggerHaptic("light");
                  setZoomScale(1);
                  setIsLightboxOpen(true);
                }}
                className="relative h-full w-full shrink-0 snap-center"
              >
                <Image
                  src={img.url}
                  alt={img.alt || product.title}
                  fill
                  priority={i === 0}
                  className={PRODUCT_PHOTO}
                  sizes="100vw"
                />
              </div>
            ))}
          </div>
        ) : (
          <ProductPanel categorySlug={product.categorySlug} label={product.title} className="size-full" glyphClassName="size-1/3" />
        )}

        {/* Floating image page indicator dots */}
        {photos.length > 1 && (
          <div className="absolute bottom-4 left-0 right-0 flex items-center justify-center gap-1.5 z-10">
            {photos.map((_, i) => (
              <div
                key={i}
                className={cn(
                  "size-1.5 rounded-full transition-all duration-200",
                  activeImg === i ? "bg-brand-deep w-3.5" : "bg-ink/20"
                )}
              />
            ))}
          </div>
        )}
      </div>

      {/* Product Info Block */}
      <div className="p-4 space-y-4">
        {/* Brand & Title */}
        <div>
          <span className="text-[11px] font-extrabold uppercase tracking-widest text-brand-deep">
            {product.brandName}
          </span>
          <h1 className="text-base font-extrabold text-ink mt-1 leading-snug">
            {product.title}
          </h1>
          {!selectedVariant ? (
            <>
              <p className="mt-2 text-base font-extrabold text-ink">{PRICE_ON_REQUEST_LABEL}</p>
              {!product.purchasable && (
                <div id="enquiry" className="mt-3 scroll-mt-20">
                  <ProductEnquiry productId={product.id} productTitle={product.title} />
                </div>
              )}
            </>
          ) : (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-base font-extrabold text-ink">
              {formatPaise(selectedVariant.pricePaise)}
            </span>
            {struckMrp != null && (
              <span className="text-xs text-ink/70 line-through">
                {formatPaise(struckMrp)}
              </span>
            )}
            {discount && (
              <span className="rounded-md bg-amber-soft px-1.5 py-0.5 text-xs font-extrabold text-ink">
                {discount}% OFF
              </span>
            )}
          </div>
          )}
          {selectedVariant && (
            <span className="text-xs text-ink/70 font-semibold mt-1 block">
              Inclusive of all taxes
            </span>
          )}
          {/* COMMERCE_MODE=catalogue: the published price stays, the cart bar
              below offers this form instead (the server refuses the add). */}
          {selectedVariant && !orderingOpen && (
            <div id="enquiry" className="mt-3 scroll-mt-20">
              <ProductEnquiry productId={product.id} productTitle={product.title} />
            </div>
          )}
        </div>

        {/* Variant Selector */}
        {product.variants.length > 1 && (
          <div className="border-t border-mist/10 pt-4">
            <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 mb-2">
              Choose an option
            </h4>
            <div className="flex flex-wrap gap-2">
              {product.variants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => handleVariantSelect(v)}
                  aria-pressed={selectedVariant?.id === v.id}
                  aria-label={v.inStock ? undefined : `${v.name}, out of stock`}
                  className={cn(
                    "min-h-11 rounded-xl border px-3.5 py-2 text-sm font-bold transition-all active:scale-95",
                    !v.inStock && "line-through",
                    selectedVariant?.id === v.id
                      ? "border-brand-deep bg-brand-deep/5 text-brand-deep"
                      : "border-mist/20 bg-white text-ink/70"
                  )}
                >
                  {v.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Serviceability / Delivery Check — only for something that can be bought
            (not in COMMERCE_MODE=catalogue; the desktop PDP hides it the same way). */}
        {selectedVariant && orderingOpen && (
        <div className="border-t border-mist/10 pt-4 space-y-3">
          <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70">
            Check delivery
          </h4>
          <form onSubmit={handlePincodeSubmit} className="flex gap-2">
            <input
              type="tel"
              maxLength={6}
              value={pincode}
              onChange={(e) => { setPincode(e.target.value.replace(/\D/g, "")); clearPinAnswer(); }}
              aria-label="Delivery pincode"
              placeholder="Enter delivery pincode"
              className="min-w-0 flex-1 rounded-xl border border-mist/20 bg-surface p-3 text-base font-bold text-ink outline-none focus:border-brand-deep"
            />
            <button
              type="submit"
              disabled={checkingPin}
              className="rounded-xl bg-brand-deep px-5 py-3 text-xs font-bold text-white shadow-xs active:scale-95 disabled:opacity-50"
            >
              {checkingPin ? <><Loader2 className="size-4 animate-spin" aria-hidden /><span className="sr-only">Checking</span></> : "Check"}
            </button>
          </form>

          {/* Serviceability feedback alerts */}
          {pinError && <p role="alert" className="text-[13px] font-semibold text-danger">{pinError}</p>}
          {pinAnswer && (
            <div role="status" className={cn(
              "flex items-center gap-2 rounded-xl p-3 text-xs font-bold",
              pinAnswer.result.serviceable
                ? "bg-amber-soft text-ink"
                : "bg-chip text-ink-700"
            )}>
              {pinAnswer.result.serviceable ? (
                <>
                  <Check className="size-4 shrink-0" />
                  {/* Was `{pinAnswer.result.etaMinutes || "60"}`. `etaMinutes` is 0
                      when an operator has set "no promise" for a pincode, so
                      this did not merely misread absence — it substituted a
                      sixty-minute delivery promise invented in a component.
                      That is the same "60 min" claim removed from the hero in
                      d86a85d as unverified, reappearing where nobody looked. */}
                  <span>
                    {/* The minute quote is the quick run's; a truck product
                        states no time (lib/order-display). */}
                    {speedClassFor(product.categoryIsBulk, product.deliverySpeed) === "express" &&
                    pinAnswer.result.etaMinutes &&
                    pinAnswer.result.etaMinutes > 0
                      ? `We deliver to ${pinAnswer.pincode} · ${etaPhrase(pinAnswer.result.etaMinutes).toLowerCase()} from dispatch`
                      : speedClassFor(product.categoryIsBulk, product.deliverySpeed) === "express"
                        ? `We deliver to ${pinAnswer.pincode}`
                        : `We deliver to ${pinAnswer.pincode}, by truck`}
                    {pinAnswer.result.deliveryFeePaise != null &&
                      (pinAnswer.result.deliveryFeePaise === 0 ? " · Free delivery" : ` · ${formatPaise(pinAnswer.result.deliveryFeePaise)} delivery`)}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>We don&apos;t deliver to {pinAnswer.pincode} yet.</span>
                </>
              )}
            </div>
          )}
        </div>
        )}

        {/*
          The artboard's promise blocks — batch verification, the slot the
          material actually arrives on, and what happens when a bag turns up
          damaged.

          This replaced a three-icon badge row that claimed "60-min delivery"
          and "Genuine brand". Both are on the fabricated-claims list: the
          60-minute SLA is unverified (ISS-018) and no brand has authorised us
          to vouch for authenticity. PdpPromises says the same things the design
          intends, and marks the batch claim with the placeholder rule because
          the Batch model does not exist yet — so the section is visible and
          honest rather than confident and wrong.

          Shared with the web PDP, which is the point: one promise, one wording,
          on both surfaces.
        */}
        {/* Dispatch and returns describe buying it; a catalog-only product cannot
            be bought yet (same rule as the desktop PDP in product-switcher). */}
        {product.purchasable && orderingOpen && (
          <PdpPromises
            speed={speedClassFor(product.categoryIsBulk, product.deliverySpeed)}
            categorySlug={product.categorySlug}
          />
        )}

        {/* Accordions */}
        <div className="space-y-2">
          {/* Description */}
          {product.description && (
            <div className="rounded-2xl border border-mist/15 bg-white overflow-hidden shadow-2xs">
              <button
                onClick={() => setExpandDesc(!expandDesc)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left text-xs font-bold text-ink hover:bg-mist/5"
              >
                <span>Product Description</span>
                <ChevronDown className={cn("size-4 text-ink/40 transition-transform duration-200", expandDesc && "rotate-180")} />
              </button>
              {expandDesc && (
                <div className="px-4 pb-4 pt-1 text-xs font-medium text-ink/75 leading-relaxed">
                  {product.description}
                </div>
              )}
            </div>
          )}

          {/* Specifications */}
          {product.specs.length > 0 && (
            <div className="rounded-2xl border border-mist/15 bg-white overflow-hidden shadow-2xs">
              <button
                onClick={() => setExpandSpecs(!expandSpecs)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left text-xs font-bold text-ink hover:bg-mist/5"
              >
                <span>Product Specifications</span>
                <ChevronDown className={cn("size-4 text-ink/40 transition-transform duration-200", expandSpecs && "rotate-180")} />
              </button>
              {expandSpecs && (
                <div className="px-4 pb-4 pt-1 divide-y divide-mist/10">
                  {product.specs.map((s) => (
                    <div key={s.label} className="flex justify-between py-2 text-xs">
                      <span className="font-semibold text-ink/70">{s.label}</span>
                      <span className="font-bold text-ink text-right">{s.value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* "Also bought with this" — the app artboard's rail. Order co-occurrence,
          so it answers "what else did this pour need" rather than "what else is
          on this shelf". Placed above the category rail because it is the
          better answer when it exists, and it renders nothing when it does
          not. */}
      {boughtWith.length > 0 && (
        <div className="py-4 border-t border-mist/10">
          <h3 className="px-4 text-xs font-extrabold text-ink uppercase tracking-wider mb-3">
            Also bought with this
          </h3>
          <div className="scrollbar-hide flex gap-3 overflow-x-auto px-4 pb-2 snap-x snap-mandatory">
            {boughtWith.map((item) => (
              <div key={item.id} className="snap-center shrink-0 w-[148px]">
                <MobileProductCard item={item} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Related Products Scroller */}
      {related.length > 0 && (
        <div className="py-4 border-t border-mist/10">
          <h3 className="px-4 text-xs font-extrabold text-ink uppercase tracking-wider mb-3">
            More in {product.categoryName}
          </h3>
          <div className="scrollbar-hide flex gap-3 overflow-x-auto px-4 pb-2 snap-x snap-mandatory">
            {related.map((item) => (
              <div key={item.id} className="snap-center shrink-0 w-[148px]">
                <MobileProductCard item={item} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recently Viewed Scroller */}
      {recentItems.length > 0 && (
        <div className="py-4 border-t border-mist/10">
          <h3 className="px-4 text-xs font-extrabold text-ink uppercase tracking-wider mb-3">
            Recently Viewed
          </h3>
          <div className="scrollbar-hide flex gap-3 overflow-x-auto px-4 pb-2 snap-x snap-mandatory">
            {recentItems.map((item) => (
              <Link
                key={item.slug}
                href={`/product/${item.slug}`}
                onClick={() => triggerHaptic("light")}
                className="snap-center shrink-0 w-[124px] rounded-xl border border-mist/20 bg-white p-2.5 shadow-card transition-shadow hover:shadow-card-hover"
              >
                <div className={cn("relative aspect-square w-full overflow-hidden rounded-lg", item.imageUrl ? PRODUCT_PHOTO_SURFACE : "bg-mist/5")}>
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl}
                      alt={item.title}
                      fill
                      className={PRODUCT_PHOTO}
                      sizes="100px"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-ink/20">VE</div>
                  )}
                </div>
                <div className="mt-2 min-w-0">
                  <h4 className="truncate text-[11px] font-extrabold uppercase text-brand-deep leading-none">
                    {item.brandName}
                  </h4>
                  <p className="truncate text-xs font-bold text-ink mt-0.5 leading-tight">{item.title}</p>
                  <p className="text-xs font-extrabold text-ink mt-1 leading-none">
                    {item.pricePaise == null ? PRICE_ON_REQUEST_LABEL : formatPaise(item.pricePaise)}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Sticky Bottom Buy Drawer/CTA bar */}
      {!selectedVariant ? (
      <div className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-mist/25 px-4 pb-[calc(env(safe-area-inset-bottom,12px)+6px)] pt-3.5 flex items-center justify-between gap-3 shadow-2xl">
        <p className="text-sm font-extrabold text-ink">{PRICE_ON_REQUEST_LABEL}</p>
        {!product.purchasable && (
          <a href="#enquiry" className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-8 text-xs font-extrabold text-white shadow-md no-underline">
            {ENQUIRE_LABEL}
          </a>
        )}
      </div>
      ) : !orderingOpen ? (
      <div className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-mist/25 px-4 pb-[calc(env(safe-area-inset-bottom,12px)+6px)] pt-3.5 flex items-center justify-between gap-3 shadow-2xl">
        <span className="text-base font-extrabold text-ink">{formatPaise(selectedVariant.pricePaise)}</span>
        <a
          href="#enquiry"
          className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-8 text-xs font-extrabold text-white shadow-md no-underline"
        >
          {ENQUIRE_LABEL}
        </a>
      </div>
      ) : (
      <div className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-mist/25 px-4 pb-[calc(env(safe-area-inset-bottom,12px)+6px)] pt-3.5 flex items-center justify-between gap-3 shadow-2xl">
        <div className="min-w-0">
          <span className="block text-lg font-extrabold leading-none tabular-nums text-ink">{formatPaise(barQty * unitPaise)}</span>
          <span className="mt-1 block text-xs font-medium text-ink-700">
            {cartItem ? `${barQty} in cart · ` : ""}{formatPaise(unitPaise)} {product.unitLabel}
          </span>
        </div>

        {cartItem && !soldOut ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={removeFromCart}
              aria-label={`Remove ${label} from cart`}
              className="grid size-11 place-items-center rounded-xl text-danger active:bg-mist/20"
            >
              <Trash2 className="size-4.5" aria-hidden />
            </button>
            <QuantityStepper value={cartItem.qty} label={label} onChange={setCartQty} tone="dark" />
          </div>
        ) : (
          <button
            type="button"
            onClick={handleAddToCart}
            disabled={isPending || soldOut}
            className={cn(
              "flex h-12 shrink-0 items-center justify-center rounded-xl px-7 text-sm font-extrabold",
              soldOut ? "bg-chip text-ink-700" : "bg-brand-deep text-white shadow-md hover:opacity-95 active:scale-98 disabled:opacity-60"
            )}
          >
            {soldOut ? "Out of stock" : isPending ? <><Loader2 className="size-4 animate-spin" aria-hidden /><span className="sr-only">Adding</span></> : "Add to Cart"}
          </button>
        )}
      </div>
      )}

      {/* Lightbox Pinch Zoom Swiper Overlay */}
      <AnimatePresence>
        {isLightboxOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            ref={lightbox}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Product photo"
            className="fixed inset-0 z-50 flex flex-col justify-between bg-black p-6 text-white outline-none"
          >
            <div className="flex items-center justify-between pt-[env(safe-area-inset-top,12px)]">
              <button
                aria-label="Close photo"
                onClick={() => setIsLightboxOpen(false)}
                className="size-11 flex items-center justify-center rounded-full bg-white/10 active:bg-white/20"
              >
                <X className="size-5" />
              </button>
              <h2 className="text-xs font-bold uppercase tracking-wider">Image Zoom</h2>
              <div className="flex gap-1.5">
                <button
                  aria-label="Zoom in"
                  onClick={() => setZoomScale(s => Math.min(s + 0.5, 3.5))}
                  className="size-11 flex items-center justify-center rounded-full bg-white/10 active:bg-white/20"
                >
                  <ZoomIn className="size-4.5" />
                </button>
                <button
                  onClick={() => setZoomScale(s => Math.max(s - 0.5, 1))}
                  className="size-10 flex items-center justify-center rounded-full bg-white/10 active:bg-white/20"
                >
                  <ZoomOut className="size-4.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 relative flex items-center justify-center overflow-hidden">
              <motion.div
                animate={{ scale: zoomScale }}
                transition={{ type: "spring", stiffness: 220, damping: 26 }}
                className="relative w-full h-[60vh] max-h-[500px]"
              >
                <Image
                  src={photos[activeImg]?.url}
                  alt={photos[activeImg]?.alt || product.title}
                  fill
                  className="object-contain"
                  sizes="100vw"
                />
              </motion.div>
            </div>

            <div className="pb-12 text-center text-xs font-bold text-white/50">
              Image {activeImg + 1} of {photos.length} • Zoom: {zoomScale.toFixed(1)}x
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
