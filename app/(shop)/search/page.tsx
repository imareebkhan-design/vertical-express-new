import type { Metadata } from "next";
import {
  listProducts,
  brandsForSearchEntry,
  closestInStock,
} from "@/lib/services/catalog";
import { searchQueryFromParams } from "@/lib/category-query";
import { SearchSwitcher } from "@/components/mobile/search/search-switcher";

export const metadata: Metadata = {
  title: "Search",
  robots: { index: false },
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function SearchPage({ searchParams }: PageProps) {
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [key, values] of Object.entries(sp)) {
    for (const value of Array.isArray(values) ? values : values === undefined ? [] : [values]) params.append(key, value);
  }
  const query = params.get("q") ?? "";
  /* The shelf a category chip picked (W-17) — the app's `category` parameter. */
  const category = params.get("category") || null;
  const filters = searchQueryFromParams(params);
  const result = await listProducts(filters);

  const activeFilterCount =
    (filters.brandSlugs?.length ?? 0) + (params.get("minPrice") ? 1 : 0) + (params.get("maxPrice") ? 1 : 0) + (filters.inStock ? 1 : 0);

  /* Both are resolved on the server so the client view never has to fetch to
     fill its own empty states. "Closest" is only computed when there is
     actually nothing to show — it costs a query per word, and running it
     behind a full results page would be work nobody sees. */
  const [brands, closest] = await Promise.all([
    brandsForSearchEntry(),
    query && result.items.length === 0
      ? closestInStock(query)
      : Promise.resolve({ items: [], matchedOn: [] }),
  ]);

  return (
    <SearchSwitcher
      query={query}
      category={query ? category : null}
      result={result}
      activeFilterCount={activeFilterCount}
      brands={brands}
      closest={closest}
    />
  );
}
