"use client";

import { PRODUCT_PHOTO, PRODUCT_PHOTO_SURFACE } from "@/lib/product-media";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import { formatPaise } from "@/lib/money";
import type { SearchSuggestions } from "@/lib/services/search";
import { cn } from "@/lib/utils";
import { PRICE_ON_REQUEST_LABEL } from "@/lib/catalog-visibility";

const EMPTY: SearchSuggestions = { products: [], categories: [], brands: [] };

/** Navbar typeahead search with debounced suggestions and a results-page submit. */
export function SearchBox({ className }: { className?: string }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);

  /* The "/" drawn in the box now does what it says. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      field.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const [suggestions, setSuggestions] = useState<SearchSuggestions>(EMPTY);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (query.trim().length < 2) {
      setSuggestions(EMPTY);
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        });
        /* A refusal (429) has another shape; keep what is shown. */
        if (res.ok) setSuggestions(await res.json());
      } catch {
        /* aborted */
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      router.push(`/search?q=${encodeURIComponent(query.trim())}`);
      setOpen(false);
    }
  };

  const hasResults =
    suggestions.products.length > 0 ||
    suggestions.categories.length > 0 ||
    suggestions.brands.length > 0;

  return (
    <div ref={boxRef} className={cn("relative", className)}>
      <form role="search" onSubmit={submit} className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-4.5 size-4 text-ink-500"
          aria-hidden
        />
        <input
            ref={field}
          type="search"
          placeholder="Search cement, wire, tiles, fittings…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          className="h-[46px] w-full rounded-full bg-chip-soft pl-11 pr-12 text-[13px] font-medium text-ink transition-all placeholder:text-ink-500 focus:bg-paper focus:shadow-card focus:outline-none"
          aria-label="Search products"
          autoComplete="off"
        />
        <span className="pointer-events-none absolute right-4 hidden rounded-[8px] bg-paper px-2 py-0.5 text-xs font-semibold text-ink-500 shadow-xs sm:inline-block">
          /
        </span>
        {loading && (
          <Loader2 className="absolute right-10 size-4 animate-spin text-ink-500" />
        )}
      </form>

      {open && query.trim().length >= 2 && (
        <div className="absolute inset-x-0 top-full z-50 mt-2 overflow-hidden rounded-panel border border-line bg-white shadow-card-hover">
          {!hasResults && !loading && (
            <p className="px-4 py-6 text-center text-sm font-semibold text-neutral-500">
              No matches for “{query}”. Press Enter to search anyway.
            </p>
          )}

          {suggestions.categories.length > 0 && (
            <div className="border-b border-neutral-100 p-2">
              <p className="px-2 py-1 text-[11px] font-extrabold uppercase tracking-widest text-neutral-500">
                Categories
              </p>
              {suggestions.categories.map((c) => (
                <Link
                  key={c.slug}
                  href={`/category/${c.slug}`}
                  onClick={() => setOpen(false)}
                  className="block rounded-full px-2 py-2 text-sm font-bold text-neutral-700 hover:bg-surface"
                >
                  {c.name}
                </Link>
              ))}
            </div>
          )}

          {suggestions.products.length > 0 && (
            <div className="p-2">
              <p className="px-2 py-1 text-[11px] font-extrabold uppercase tracking-widest text-neutral-500">
                Products
              </p>
              {suggestions.products.map((p) => (
                <Link
                  key={p.slug}
                  href={`/product/${p.slug}`}
                  onClick={() => setOpen(false)}
                  className="flex items-center gap-3 rounded-full px-2 py-2 hover:bg-surface"
                >
                  <span className={cn("grid size-10 shrink-0 place-items-center overflow-hidden rounded-chip", p.imageUrl ? PRODUCT_PHOTO_SURFACE : "bg-tile")}>
                    {p.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.imageUrl} alt="" className={PRODUCT_PHOTO} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-ink">{p.title}</span>
                    <span className="block text-xs font-semibold text-neutral-500">{p.brandName}</span>
                  </span>
                  <span className="text-sm font-extrabold">
                    {p.pricePaise == null ? <span className="text-xs text-ink-500">{PRICE_ON_REQUEST_LABEL}</span> : formatPaise(p.pricePaise)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
