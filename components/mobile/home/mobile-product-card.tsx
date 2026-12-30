"use client";

import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import React, { useTransition } from "react";
import Link from "next/link";
import Image from "next/image";
import { Plus, Star, Heart } from "lucide-react";
import { motion } from "framer-motion";
import type { CatalogItem } from "@/lib/services/catalog";
import { formatPaise, discountPercent, struckMrpPaise } from "@/lib/money";
import { toggleWishlist } from "@/actions/wishlist";
import { useCart } from "@/hooks/use-cart";
import { triggerHaptic } from "@/lib/native/haptics";
import { cn } from "@/lib/utils";
import { ProductPanel, isGenericPlaceholder } from "@/components/ui/product-panel";
import { lineLabel, variantDetail } from "@/lib/variant-label";
import { CHOOSE_OPTIONS_LABEL, ENQUIRE_LABEL, PRICE_ON_REQUEST_LABEL, isPurchasableItem } from "@/lib/catalog-visibility";
import { useOrderingOpen } from "@/components/shop/commerce-mode-provider";

const MotionImage = motion(Image);

interface MobileProductCardProps {
  item: CatalogItem;
}

export function MobileProductCard({ item }: MobileProductCardProps) {
  const { summary, refresh, wishlistIds, setWishlisted, addItem, updateItem, removeItem } = useCart();
  const [isPending, startTransition] = useTransition();
  const [, startWishlist] = useTransition();
  const orderingOpen = useOrderingOpen();

  const saved = wishlistIds.has(item.id);
  // Catalog-only cards carry no variant or price and never reach the cart.
  const sellable = isPurchasableItem(item) ? item : null;
  // "Sold out" is a stock claim; a catalog-only card has no stock to claim.
  const soldOut = sellable !== null && !item.inStock;
  const discount = sellable ? discountPercent(sellable.pricePaise, sellable.compareAtPaise) : null;
  const struckMrp = sellable ? struckMrpPaise(sellable.pricePaise, sellable.compareAtPaise) : null;

  // Find if item is already in cart
  const cartItem = sellable ? summary?.lines?.find((l) => l.variantId === sellable.variantId) : undefined;

  const handleQuickAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!sellable || !orderingOpen || !item.inStock || isPending) return;

    triggerHaptic("medium");

    /* Through the cart provider, not the server action directly (P0-11b; see
       mobile-product-view.tsx). */
    startTransition(async () => {
      await addItem(sellable.variantId, 1, item.title);
    });
  };

  const handleQuantityDecrease = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!cartItem || isPending) return;

    triggerHaptic("light");
    startTransition(async () => {
      if (cartItem.qty > 1) {
        await updateItem(cartItem.itemId, cartItem.qty - 1);
      } else {
        await removeItem(cartItem.itemId);
      }
    });
  };

  const handleQuantityIncrease = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!cartItem || isPending) return;

    triggerHaptic("light");
    startTransition(async () => {
      await updateItem(cartItem.itemId, cartItem.qty + 1);
    });
  };

  const handleWishlistToggle = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    triggerHaptic("light");
    setWishlisted(item.id, !saved); // optimistic update

    startWishlist(async () => {
      const res = await toggleWishlist(item.id);
      if (res.ok) {
        setWishlisted(item.id, res.data.added);
      } else {
        setWishlisted(item.id, false); // rollback
      }
      await refresh();
    });
  };

  return (
    /* The title is the link and covers the card; the buttons sit above it. A
       button inside a link is announced as one thing and cannot be reached alone. */
    <article
      className="group relative flex flex-col justify-between rounded-2xl border border-mist/20 bg-surface p-3 shadow-card transition-shadow hover:shadow-card-hover active:scale-[0.98]"
    >
      <div>
        {/* Badges Overlay */}
        <div className="flex items-center justify-between gap-1 mb-2">
          {discount && item.inStock ? (
            <span className="rounded-md bg-amber-soft px-1.5 py-0.5 text-[11px] font-extrabold text-ink">
              -{discount}% OFF
            </span>
          ) : <div />}
        </div>

        {/* Product Image Container */}
        <div className={cn("relative aspect-square w-full overflow-hidden rounded-xl mb-3", isGenericPlaceholder(item.imageUrl) ? "bg-mist/10" : PRODUCT_PHOTO_SURFACE)}>
          {!isGenericPlaceholder(item.imageUrl) ? (
            <MotionImage
              src={item.imageUrl ?? ""}
              alt={item.title}
              layoutId={`img-${item.id}`}
              fill
              className={cn(
                /* contain, never cover: a cover crop cuts the product (lib/product-media.ts) */
                PRODUCT_PHOTO,
                "transition-transform group-hover:scale-105",
                /* catalog-only cards make no stock claim, so only a sellable product greys out */
                soldOut && "opacity-40 grayscale"
              )}
              sizes="(max-width: 768px) 50vw, 33vw"
            />
          ) : (
            <ProductPanel
              categorySlug={item.categorySlug}
              label={item.title}
              className={cn("size-full", soldOut && "opacity-40 grayscale")}
            />
          )}

          {/* Out of Stock Overlay */}
          {soldOut && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/5 backdrop-blur-[0.5px]">
              <span className="rounded-lg bg-ink/80 px-2.5 py-1 text-[11px] font-extrabold tracking-wider text-white uppercase shadow-sm">
                Sold Out
              </span>
            </div>
          )}

          {/* Wishlist Heart Icon */}
          <button
            type="button"
            onClick={handleWishlistToggle}
            className="absolute top-1 right-1 z-10 flex size-10 items-center justify-center rounded-full bg-white/90 shadow-xs backdrop-blur-xs transition-transform active:scale-90"
            aria-label={saved ? "Remove from wishlist" : "Save to wishlist"}
          >
            <Heart
              className={cn(
                "size-4 transition-colors",
                saved ? "fill-ink text-ink" : "text-ink/40"
              )}
            />
          </button>
        </div>

        {/* Title & Brand */}
        <p className="text-[11px] font-bold uppercase tracking-wide text-ink-500">{item.brandName}</p>
        <h3 className="line-clamp-2 text-xs font-bold text-ink mt-0.5 leading-snug">
          <Link href={`/product/${item.slug}`} onClick={() => triggerHaptic("light")} className="after:absolute after:inset-0 after:rounded-2xl">
            {item.title}
          </Link>
        </h3>
        {sellable && variantDetail(item) && <p className="mt-0.5 text-xs font-medium text-ink-700">{variantDetail(item)}</p>}

        {/* Rating */}
        {item.ratingCount > 0 && (
          <div className="flex items-center gap-1 mt-1 text-[10px] font-bold text-ink/60">
            <Star className="size-3 fill-amber-400 text-amber-400" />
            <span>{item.ratingAvg.toFixed(1)}</span>
            <span className="text-ink/35">({item.ratingCount})</span>
          </div>
        )}
      </div>

      {/* Pricing & Add Button */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-mist/20">
        {!sellable ? (
          <p className="text-[11px] font-extrabold text-ink/70 leading-tight">{PRICE_ON_REQUEST_LABEL}</p>
        ) : (
        <div>
          <p className="text-sm font-extrabold text-ink leading-tight">{formatPaise(sellable.pricePaise)}</p>
          {struckMrp != null && (
            <p className="text-xs text-ink-500 line-through leading-none mt-0.5">{formatPaise(struckMrp)}</p>
          )}
        </div>
        )}

        {/* Button / Quantity Selector */}
        {!sellable ? null : !orderingOpen ? (
          /* COMMERCE_MODE=catalogue: the card is a link to the product page and its enquiry form. */
          <span className="flex h-8 items-center rounded-xl bg-brand-deep px-3 text-[11px] font-extrabold text-white">
            {ENQUIRE_LABEL}
          </span>
        ) : item.inStock && item.variantCount > 1 ? (
          <Link
            href={`/product/${item.slug}`}
            aria-label={`${CHOOSE_OPTIONS_LABEL} for ${item.title}`}
            className="relative z-10 flex h-10 items-center rounded-xl border border-brand-deep px-3 text-xs font-extrabold text-brand-deep"
          >
            Options
          </Link>
        ) : cartItem && item.inStock ? (
          <div className="relative z-10 flex h-10 items-center bg-brand-deep text-white rounded-xl px-1">
            <button
              type="button"
              onClick={handleQuantityDecrease}
              disabled={isPending}
              aria-label={`Remove one ${lineLabel(item)}`}
              className="flex size-10 items-center justify-center font-bold hover:bg-white/10 rounded-md disabled:opacity-50"
            >
              -
            </button>
            <span className="text-xs font-extrabold px-0.5 text-center min-w-5">
              {cartItem.qty}
            </span>
            <button
              type="button"
              onClick={handleQuantityIncrease}
              disabled={isPending}
              aria-label={`Add one more ${lineLabel(item)}`}
              className="flex size-10 items-center justify-center font-bold hover:bg-white/10 rounded-md disabled:opacity-50"
            >
              +
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleQuickAdd}
            disabled={isPending || !item.inStock}
            aria-label={item.inStock ? `Add ${lineLabel(item)} to cart` : `${lineLabel(item)} is out of stock`}
            className={cn(
              "relative z-10 flex size-10 items-center justify-center rounded-xl transition-all shadow-xs",
              !item.inStock
                ? "bg-mist/30 text-ink/30 cursor-not-allowed" :"bg-brand-deep text-white hover:opacity-95 active:scale-90"
            )}
            title={!item.inStock ? "Out of stock" : "Quick Add to Cart"}
          >
            <Plus className="size-4" />
          </button>
        )}
      </div>
    </article>
  );
}
