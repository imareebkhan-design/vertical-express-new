"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Logo } from "@/components/ui/logo";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronDown,
  MapPin,
  ShoppingCart,
  Search,
  ExternalLink,
  LayoutGrid,
} from "lucide-react";
import { useCart } from "@/hooks/use-cart";
import { useNativeShell } from "@/components/mobile/native-shell-provider";
import { SearchBox } from "@/components/shop/search-box";
import { AccountButton } from "@/components/auth/account-button";
import { formatINR, cn } from "@/lib/utils";
import { useCategoryNav } from "@/components/shop/category-nav-provider";

export function Navbar() {
  return (
    <>
      <PrimaryHeader />
      <CategoryNavigation />
    </>
  );
}

function PrimaryHeader() {
  const { count, summary } = useCart();
  /* The location sheet is the shell's (one instance for every page). */
  const { hasChosenLocation, locationLabel, openLocationModal } = useNativeShell();

  const totalDisplay = summary.subtotalPaise > 0
    ? formatINR(summary.subtotalPaise / 100)
    : "₹0";

  return (
    <header className="sticky top-0 z-40 bg-paper shadow-[0_1px_0_rgba(17,17,17,0.05)] transition-shadow">
      {/* =========================================================================
          DESKTOP HEADER (≥ 1024px)
          Row 1: Brand · Search · Site Chip · Account · Cart with running total
          ========================================================================= */}
      <div className="hidden lg:block">
        {/* ROW 1 */}
        <div className="mx-auto flex h-[74px] max-w-[1200px] items-center gap-[22px] px-6">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-[11px] shrink-0 text-ink no-underline hover:opacity-90 transition-opacity">
            <Logo className="h-auto w-[170px]" />
          </Link>

          {/* Search Box (flex-1 full row expansion, widest element) */}
          <div className="flex-1 min-w-0">
            <SearchBox />
          </div>

          {/* Site Chip (Pincode + Area Only — No delivery speed promise in header) */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={openLocationModal}
              className="inline-flex h-11 max-w-[260px] items-center gap-2.5 rounded-full bg-paper px-4 text-left text-ink shadow-card hover:bg-hush transition-colors cursor-pointer"
            >
              <MapPin className="size-4 flex-none text-ink-500" aria-hidden />
              {hasChosenLocation ? (
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-500">Deliver to</span>
                  <span className="truncate text-[13px] font-bold">{locationLabel}</span>
                </span>
              ) : (
                <span className="text-[13px] font-bold">Where should we deliver?</span>
              )}
              <ChevronDown className="size-3.5 flex-none text-ink-500" aria-hidden />
            </button>
          </div>

          {/* Actions: Account + Cart */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* Signed out this is a Sign in link; signed in it is the account
                menu. Previously it was an unconditional /account link, so a
                signed-out visitor clicking it was bounced to login with no
                indication they were not signed in. */}
            <AccountButton />

            <Link
              href="/cart"
              className="inline-flex h-11 items-center gap-2.5 rounded-full bg-ink px-4 text-white hover:bg-ink/90 transition-colors shadow-card"
              aria-label={`Cart, ${count} items, total ${totalDisplay}`}
            >
              <span className="relative flex items-center">
                <ShoppingCart className="size-4.5" />
                {count > 0 && (
                  <span className="absolute -right-2 -top-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-brand px-1 text-[10px] font-extrabold text-ink tabular-nums">
                    {count}
                  </span>
                )}
              </span>
              <span className="text-[13.5px] font-bold tabular-nums">
                {totalDisplay}
              </span>
            </Link>
          </div>
        </div>

        {/* 1.5px Soft Rule */}
        <div className="h-[1.5px] bg-line" />
      </div>

      {/* =========================================================================
          TABLET TOP BAR (768–1023px; phones draw their own)
          ========================================================================= */}
      <div className="flex h-16 w-full items-center justify-between px-4 lg:hidden">
        {/* Left: Brand Icon + Title */}
        <Link href="/" className="flex items-center gap-2 text-ink no-underline">
          <Logo className="h-auto w-[140px]" />
        </Link>

        {/* Right: where to, categories, search, account, cart. The phone tab bar is
            not drawn at this width, so the header carries what it carries there. */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={openLocationModal}
            aria-label={hasChosenLocation ? `Deliver to ${locationLabel}. Change` : "Where should we deliver?"}
            className="inline-flex h-11 min-w-0 max-w-[240px] cursor-pointer items-center gap-2 rounded-full bg-paper px-4 text-[13px] font-bold text-ink shadow-card hover:bg-hush"
          >
            <MapPin className="size-4 flex-none text-ink-500" aria-hidden />
            <span className="truncate">{hasChosenLocation ? locationLabel : "Set location"}</span>
          </button>
          <Link href="/categories" aria-label="All categories" className="grid size-11 flex-none place-items-center rounded-full bg-paper text-ink shadow-card hover:bg-hush">
            <LayoutGrid className="size-4.5" aria-hidden />
          </Link>
          <Link href="/search" aria-label="Search" className="grid size-11 flex-none place-items-center rounded-full bg-paper text-ink shadow-card hover:bg-hush">
            <Search className="size-4.5" aria-hidden />
          </Link>
          <AccountButton />
          <Link
            href="/cart"
            className="relative grid size-11 flex-none place-items-center rounded-full bg-paper text-ink shadow-card hover:bg-hush"
            aria-label={`Cart, ${count} items`}
          >
            <ShoppingCart className="size-4.5" aria-hidden />
            {count > 0 && (
              <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand px-1 text-[10px] font-extrabold text-ink tabular-nums">
                {count}
              </span>
            )}
          </Link>
        </div>
      </div>
    </header>
  );
}

function CategoryNavigation() {
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  // The trigger scrolls beneath the pinned header. Dismiss its floating menu
  // when the page moves, without changing the height of either row.
  useEffect(() => {
    if (openGroup === null) return;
    const closeMenu = () => setOpenGroup(null);
    window.addEventListener("scroll", closeMenu, { passive: true, once: true });
    return () => window.removeEventListener("scroll", closeMenu);
  }, [openGroup]);

  const pathname = usePathname();
  /* Departments and their categories, as the shop shows them (lib/category-nav.ts).
     A switched-off category is not linked; an emptied department disappears. */
  const { departments } = useCategoryNav();

  return (
    <nav
      aria-label="Category and secondary navigation"
      className="relative z-30 hidden bg-paper shadow-header lg:block"
    >
      <div className="mx-auto flex h-[50px] max-w-[1200px] items-center gap-[26px] px-6">
        {/* All 21 Categories Ink Pill */}
        <Link
          href="/categories"
          className={cn(
            "inline-flex h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-bold tracking-[-0.01em] transition-colors",
            pathname === "/categories"
              ? "bg-ink text-white"
              : "bg-chip text-ink hover:bg-ink hover:text-white"
          )}
        >
          <LayoutGrid className="size-3.5" aria-hidden />
          <span>All categories</span>
        </Link>

        {/* 4 L1 Groups with Dropdowns */}
        {departments.map((group) => {
          const isOpen = openGroup === group.label;
          return (
            <div
              key={group.label}
              className="relative"
              onMouseEnter={() => setOpenGroup(group.label)}
              onMouseLeave={() => setOpenGroup(null)}
              onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpenGroup((g) => (g === group.label ? null : g)); }}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !isOpen) return;
                setOpenGroup(null);
                e.currentTarget.querySelector("button")?.focus();
              }}
            >
              <div className="flex items-center">
              <Link
                href={group.href}
                className={cn(
                  "inline-flex items-center gap-1 text-[13.5px] font-bold tracking-[-0.01em] text-ink-700 hover:text-ink transition-colors",
                  isOpen && "text-ink"
                )}
              >
                <span>{group.label}</span>
              </Link>
              {/* Hover opens it for a mouse; this opens it for a keyboard or a finger. */}
              <button
                type="button"
                aria-expanded={isOpen}
                aria-label={`${group.label} categories`}
                onClick={() => setOpenGroup(isOpen ? null : group.label)}
                className="grid h-[34px] w-6 cursor-pointer place-items-center rounded-full text-ink-500 hover:text-ink"
              >
                <ChevronDown className={cn("size-3 transition-transform", isOpen && "rotate-180")} aria-hidden />
              </button>
              </div>

              {/* Dropdown Menu */}
              <AnimatePresence>
                {isOpen && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.15 }}
                    className="absolute left-0 top-full z-50 min-w-[220px] pt-1"
                  >
                    <div className="rounded-card border border-line bg-paper p-2 shadow-card-hover">
                      {group.items.map((item) => (
                        <Link
                          key={item.href}
                          href={item.href}
                          className="block rounded-chip px-3 py-2 text-[13px] font-semibold text-ink-700 hover:bg-hush hover:text-ink transition-colors"
                        >
                          {item.label}
                        </Link>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}

        {/* Deals */}
        <Link
          href="/#deals"
          className="inline-flex items-center text-[13.5px] font-bold tracking-[-0.01em] text-ink-700 hover:text-ink transition-colors"
        >
          Deals
        </Link>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Right link */}
        <Link
          href="/services"
          className="inline-flex items-center gap-1 text-[13.5px] font-bold tracking-[-0.01em] text-ink hover:text-ink-700 transition-colors"
        >
          <span>Services</span>
          <ExternalLink className="size-3.5 text-ink-500" aria-hidden />
        </Link>
      </div>
    </nav>
  );
}
