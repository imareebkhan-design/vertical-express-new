"use client";

import { useEffect, useRef, useState } from "react";
import { fetchProductsAction } from "@/actions/catalog";
import type { CatalogItem, CatalogQuery, CatalogResult } from "@/lib/services/catalog";

/**
 * The rest of a phone listing, page by page as it is scrolled — the category
 * page's behaviour, now shared with search, which showed the first 24 results
 * under a count of all of them. `query` must describe the same listing as
 * `initialResult`; a page that arrives after the listing changed is dropped.
 */
export function useLoadMore(initialResult: CatalogResult, query: CatalogQuery) {
  const [items, setItems] = useState<CatalogItem[]>(initialResult.items);
  const [page, setPage] = useState(initialResult.page);
  const [hasMore, setHasMore] = useState(initialResult.page * initialResult.perPage < initialResult.total);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const current = useRef(initialResult);
  current.current = initialResult;
  const request = useRef<object | null>(null);

  useEffect(() => {
    setItems(initialResult.items);
    setPage(initialResult.page);
    setHasMore(initialResult.page * initialResult.perPage < initialResult.total);
    setLoading(false);
    setFailed(false);
    request.current = null;
  }, [initialResult]);

  const loadMore = async () => {
    if (request.current || !hasMore) return;
    const mine = {};
    request.current = mine;
    const listing = initialResult;
    setLoading(true);
    setFailed(false);
    try {
      const next = await fetchProductsAction({ ...query, page: page + 1, perPage: initialResult.perPage });
      if (current.current !== listing) return;
      if (next.items.length > 0) {
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...next.items.filter((p) => !seen.has(p.id))];
        });
        setPage((p) => p + 1);
        setHasMore(next.page * next.perPage < next.total);
      } else {
        setHasMore(false);
      }
    } catch {
      if (current.current === listing) setFailed(true);
    } finally {
      if (request.current === mine) {
        request.current = null;
        setLoading(false);
      }
    }
  };
  /* Scrolling never retries a failed page; only the Retry button does. */
  const latest = useRef<() => void>(() => {});
  latest.current = () => { if (!failed) void loadMore(); };

  useEffect(() => {
    const target = sentinel.current;
    if (!target || !hasMore || loading || failed) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) latest.current(); },
      { threshold: 0.1, rootMargin: "150px" }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loading, failed, page, initialResult]);

  return { items, loading, failed, loadMore, sentinel };
}
