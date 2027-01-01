import type { CatalogQuery, CatalogSort } from "@/lib/services/catalog";
import { attributeConfigFor } from "@/lib/catalog-attributes";

function priceParam(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 100)) ? Math.round(n * 100) : undefined;
}
const brandParam = (params: URLSearchParams) => params.getAll("brand").flatMap((b) => b.split(",")).filter(Boolean);
const pageParam = (params: URLSearchParams) => {
  const n = Number(params.get("page"));
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
};

/** The same contract for /search: the server page and the phone's next pages. */
export function searchQueryFromParams(params: URLSearchParams): CatalogQuery {
  const search = params.get("q")?.trim() || undefined;
  const brandSlugs = brandParam(params);
  const sort = params.get("sort");
  return {
    search,
    /* A shelf belongs to a query (W-17). */
    categorySlug: search ? params.get("category") || undefined : undefined,
    brandSlugs: brandSlugs.length ? brandSlugs : undefined,
    minPaise: priceParam(params, "minPrice"),
    maxPaise: priceParam(params, "maxPrice"),
    inStock: params.get("stock") === "in" || undefined,
    sort: ["newest", "price_asc", "price_desc", "discount"].includes(sort ?? "") ? (sort as CatalogSort) : "popular",
    page: pageParam(params),
  };
}

/** One URL contract for the initial server page and subsequent phone pages. */
export function categoryQueryFromParams(slug: string, params: URLSearchParams): CatalogQuery {
  const attrs: Record<string, string> = {};
  for (const label of attributeConfigFor(slug).attributes) {
    const value = params.get(label.toLowerCase());
    if (value) attrs[label] = value;
  }
  const requestedSort = params.get("sort");
  const sort = ["newest", "most_ordered", "price_asc", "price_desc", "discount"].includes(requestedSort ?? "")
    ? requestedSort as CatalogSort : "newest";
  return {
    categorySlug: slug,
    ...(params.get("stock") === "in" ? { inStock: true } : {}),
    brandSlugs: brandParam(params),
    attrs, minPaise: priceParam(params, "minPrice"), maxPaise: priceParam(params, "maxPrice"), sort,
    page: pageParam(params),
  };
}
