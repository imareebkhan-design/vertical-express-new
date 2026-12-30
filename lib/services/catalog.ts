import { specSearch } from "@/lib/services/spec-search";
import { productImageDeliveryUrl } from "@/lib/catalog/image-delivery";
import "server-only";
import { cache } from "react";
import { attributeConfigFor, attributesOf } from "@/lib/catalog-attributes";
import { Prisma } from "@/prisma/generated/client/client";
import { db } from "@/lib/db";
import { expandedSearchTerms } from "@/lib/search-terms";
import { approvedImageWhere, catalogListingWhere } from "@/lib/catalog-policy";
import { buildCategoryDirectory, isCuratedCategory, type DirectoryGroup } from "@/lib/category-directory";
export type CatalogSort = "popular" | "price_asc" | "price_desc" | "newest" | "discount";

/** Serializable product card payload shared by PLP, search, deals, wishlist. */
export interface CatalogItem {
  id: string;
  slug: string;
  title: string;
  brandName: string;
  categorySlug: string;
  /** Heavy material — drives the delivery-speed chip. From Category.isBulk. */
  categoryIsBulk: boolean;
  /** Product.deliverySpeed — overrides the category. Null means use the category. */
  deliverySpeed: "express" | "scheduled" | null;
  imageUrl: string | null;
  unitLabel: string;
  /** False for catalog-only products: no variant, no price, never in a cart.
   *  The card shows PRICE_ON_REQUEST_LABEL (lib/catalog-visibility.ts). */
  purchasable: boolean;
  variantId: string | null;
  /** The variant this card prices and adds, and how many the product has. A card
   *  with more than one opens the product page instead of adding this one unseen. */
  variantName: string | null;
  variantCount: number;
  pricePaise: number | null;
  compareAtPaise: number | null;
  hasBulkTiers: boolean;
  /** The product's own Grade attribute, when it carries one. */
  gradeLabel: string | null;
  /** Every attribute the product carries, keyed by label — "Type", "Size",
   *  "Finish", "Room". Drives the category rail and the sidebar filters, and
   *  is read from the record, never composed. */
  attributes: Record<string, string>;
  ratingAvg: number;
  ratingCount: number;
  inStock: boolean;
}

export interface CatalogQuery {
  categorySlug?: string;
  /** Attribute filters, label -> selected value, e.g. { Type: "Vitrified" }. */
  attrs?: Record<string, string>;
  search?: string;
  brandSlugs?: string[];
  minPaise?: number;
  maxPaise?: number;
  sort?: CatalogSort;
  page?: number;
  perPage?: number;
  dealsOnly?: boolean;
  /** Only products whose listed variant has stock somewhere. */
  inStock?: boolean;
}

export interface CatalogFacets {
  brands: { slug: string; name: string; count: number }[];
  priceRange: { minPaise: number; maxPaise: number };
  /** Attribute groups for this category, in the order catalog-attributes.ts
   *  configures, each carrying only the values actually stocked. Empty when the
   *  catalogue has no attribute data for the category. */
  attributes: { label: string; values: { value: string; count: number }[] }[];
  /** Search only: which shelves the query matched, largest first
   *  ("In Cement 23 · In Adhesives 6"). Counted over every match. */
  categories?: { slug: string; name: string; count: number }[];
}

/**
 * Counts attribute values across the matched products.
 *
 * Derived from the items themselves rather than a separate query: the values
 * live in a JSON column, so there is nothing to group by in SQL, and the page
 * window is small enough that counting in memory is honest and cheap.
 */
function buildAttributeFacets(
  items: { attributes: Record<string, string> }[],
  categorySlug: string | undefined
): CatalogFacets["attributes"] {
  if (!categorySlug) return [];
  const { attributes } = attributeConfigFor(categorySlug);

  return attributes
    .map((label) => {
      const counts = new Map<string, number>();
      for (const item of items) {
        const value = item.attributes[label];
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return {
        label,
        values: [...counts.entries()]
          .map(([value, count]) => ({ value, count }))
          .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      };
    })
    .filter((group) => group.values.length > 0);
}

export interface CatalogResult {
  items: CatalogItem[];
  total: number;
  page: number;
  perPage: number;
  facets: CatalogFacets;
}

const PER_PAGE_DEFAULT = 24;
const PER_PAGE_MAX = 48;

/**
 * What the storefront may list: purchasable products with an active default
 * variant, plus catalog-only products that carry their primary photo. A price
 * filter can only ever match something with a price, so it excludes catalog-only.
 */
function visibleWhere(minPaise?: number, maxPaise?: number): Prisma.ProductWhereInput {
  return catalogListingWhere(minPaise, maxPaise);
}

/** Stock left in at least one warehouse — the same test as the card's `inStock`. */
function inStockWhere(): Prisma.ProductWhereInput {
  return {
    status: "published",
    variants: { some: { isDefault: true, inventory: { some: { qtyOnHand: { gt: db.inventory.fields.qtyReserved } } } } },
  };
}

function buildWhere(q: CatalogQuery): Prisma.ProductWhereInput {
  return {
    AND: [visibleWhere(q.minPaise, q.maxPaise), ...(q.inStock ? [inStockWhere()] : [])],
    ...(q.categorySlug ? { category: { slug: q.categorySlug } } : {}),
    ...(q.dealsOnly ? { isDeal: true } : {}),
    ...(q.brandSlugs?.length ? { brand: { slug: { in: q.brandSlugs } } } : {}),
    ...(q.search
      ? {
          OR: [
            { title: { contains: q.search, mode: "insensitive" } },
            { brand: { name: { contains: q.search, mode: "insensitive" } } },
            { category: { name: { contains: q.search, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
}

function orderBy(sort: CatalogSort | undefined): Prisma.ProductOrderByWithRelationInput[] {
  switch (sort) {
    case "newest":
      return [{ createdAt: "desc" }];
    case "popular":
    default:
      /* `ratingCount` is zero on every product and nothing writes it — there is
         no Review model (ISS-034). As a first sort key it was inert, so every
         listing silently fell through to the second key and came out
         newest-first while the control above it said "Popular".

         The dead key is gone rather than kept as decoration. This is not a
         choice between the three ranking options ISS-058 leaves open — it is
         the same order the code already produced, named correctly. Ranking by
         real order volume, or a curated merchandising order, remains the
         owner's decision. */
      return [{ createdAt: "desc" }];
    // price/discount sorts happen in JS after fetch of the page window —
    // acceptable at current catalog size; moves to SQL with the search engine.
  }
}

/** Selectable variants, for every query that feeds `toItem`. */
export const VARIANT_COUNT = { select: { variants: { where: { isActive: true } } } } satisfies Prisma.ProductInclude["_count"];

type ProductWithRefs = Prisma.ProductGetPayload<{
  include: {
    _count: typeof VARIANT_COUNT;
    brand: true;
    category: { select: { slug: true; isBulk: true } };
    images: { where: { isPrimary: true }; take: 1 };
    variants: {
      where: { isDefault: true };
      include: {
        bulkTiers: { select: { id: true }; take: 1 };
        inventory: { select: { qtyOnHand: true; qtyReserved: true } };
      };
    };
  };
}>;

/** Reads the Grade attribute off a product's specs JSON, if present. */
function gradeOf(specs: unknown): string | null {
  if (!Array.isArray(specs)) return null;
  const row = (specs as { label?: string; value?: string }[]).find(
    (sp) => typeof sp?.label === "string" && sp.label.trim().toLowerCase() === "grade"
  );
  return typeof row?.value === "string" && row.value.trim() ? row.value.trim() : null;
}

type CardSource = Omit<ProductWithRefs, "brand" | "category"> & {
  brand: { name: string };
  category: { slug: string; isBulk: boolean };
};

/** The one card mapper: listings, search, related, deals and the wishlist all use it. */
export function toItem(p: CardSource): CatalogItem | null {
  const base = {
    id: p.id,
    slug: p.slug,
    title: p.title,
    brandName: p.brand.name,
    categorySlug: p.category.slug,
    categoryIsBulk: p.category.isBulk,
    deliverySpeed: p.deliverySpeed ?? null,
    imageUrl: productImageDeliveryUrl(p.images[0]),
    unitLabel: p.unitLabel,
    gradeLabel: gradeOf(p.specs),
    attributes: attributesOf(p.specs),
    ratingAvg: Number(p.ratingAvg),
    ratingCount: p.ratingCount,
  };
  if (p.status === "catalog_only") {
    /* The photo is the listing; without it the product stays hidden. Any
       variant it may already have is deliberately not exposed: no price,
       stock or variant id reaches a client until it is published. */
    if (!base.imageUrl) return null;
    return { ...base, purchasable: false, variantId: null, variantName: null, variantCount: 0, pricePaise: null, compareAtPaise: null, hasBulkTiers: false, inStock: false };
  }
  if (p.status !== "published") return null;
  const variant = p.variants[0];
  if (!variant) return null;
  const available = variant.inventory?.reduce((sum, i) => sum + (i.qtyOnHand - i.qtyReserved), 0) ?? 0;
  return {
    ...base,
    purchasable: true,
    variantId: variant.id,
    variantName: variant.name,
    variantCount: p._count.variants,
    pricePaise: variant.pricePaise,
    compareAtPaise: variant.compareAtPaise,
    hasBulkTiers: variant.bulkTiers.length > 0,
    inStock: available > 0,
  };
}

/** Price order with unpriced (catalog-only) cards always last. */
function byPrice(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a == null || b == null) return (a == null ? 1 : 0) - (b == null ? 1 : 0);
  return (a - b) * dir;
}

function discountOf(item: CatalogItem): number {
  return item.compareAtPaise && item.pricePaise != null ? (item.compareAtPaise - item.pricePaise) / item.compareAtPaise : 0;
}

export async function listProducts(q: CatalogQuery): Promise<CatalogResult> {
  const page = Math.max(1, q.page ?? 1);
  const perPage = Math.min(PER_PAGE_MAX, Math.max(1, q.perPage ?? PER_PAGE_DEFAULT));

  // If there is no search query active, fall back to standard Prisma behavior
  if (!q.search || !q.search.trim()) {
    const where = buildWhere(q);
    const priceSort = q.sort === "price_asc" || q.sort === "price_desc" || q.sort === "discount";
    /* Attribute values live in a JSON column, so there is nothing to filter on
       in SQL. Filtering must therefore see the whole matching set and page
       afterwards — filtering the already-paged window returned short or empty
       pages while `total` still counted the whole category. Same shape as the
       price sorts; moves into the query when the search engine lands. */
    const attrEntries = Object.entries(q.attrs ?? {}).filter(([, v]) => v);
    const windowed = priceSort || attrEntries.length > 0;

    /* Facets describe the whole category, not the page on screen: a paged
       window would report only its own items' grades and the rail would
       undercount the rest. When the full set is already fetched it is reused;
       otherwise one specs-only query, which is cheap. */
    const needsSpecs = !windowed && !!q.categorySlug && attributeConfigFor(q.categorySlug).attributes.length > 0;
    const [rows, total, brandGroups, priceAgg, specRows] = await Promise.all([
      db.product.findMany({
        where,
        orderBy: orderBy(q.sort),
        ...(windowed ? {} : { skip: (page - 1) * perPage, take: perPage }),
        include: {
          brand: true,
          category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
          _count: VARIANT_COUNT,
          variants: {
            where: { isDefault: true },
            include: {
              bulkTiers: { select: { id: true }, take: 1 },
              inventory: { select: { qtyOnHand: true, qtyReserved: true } },
            },
          },
        },
      }),
      db.product.count({ where }),
      db.product.groupBy({
        by: ["brandId"],
        where: { ...where, brand: undefined },
        _count: true,
      }),
      db.productVariant.aggregate({
        where: { isDefault: true, product: { ...where, variants: undefined } },
        _min: { pricePaise: true },
        _max: { pricePaise: true },
      }),
      needsSpecs ? db.product.findMany({ where, select: { specs: true } }) : Promise.resolve(null),
    ]);

    const fetched = rows.map(toItem).filter((x): x is CatalogItem => x !== null);
    /* Facets describe what could be chosen, so they are counted before the
       attribute filter — picking one grade must not hide the others. */
    const attributeFacets = buildAttributeFacets(
      specRows ? specRows.map((r) => ({ attributes: attributesOf(r.specs) })) : fetched,
      q.categorySlug
    );

    let items =
      attrEntries.length > 0
        ? fetched.filter((item) => attrEntries.every(([label, value]) => item.attributes[label] === value))
        : fetched;
    const matched = attrEntries.length > 0 ? items.length : total;

    if (priceSort) {
      items.sort((a, b) => {
        if (q.sort === "price_asc") return byPrice(a.pricePaise, b.pricePaise, 1);
        if (q.sort === "price_desc") return byPrice(a.pricePaise, b.pricePaise, -1);
        return discountOf(b) - discountOf(a);
      });
    }
    if (windowed) items = items.slice((page - 1) * perPage, page * perPage);

    const brandIds = brandGroups.map((g) => g.brandId);
    const brands = brandIds.length
      ? await db.brand.findMany({ where: { id: { in: brandIds } }, orderBy: { name: "asc" } })
      : [];
    const countByBrand = new Map(brandGroups.map((g) => [g.brandId, g._count]));

    return {
      items,
      total: matched,
      page,
      perPage,
      facets: {
        brands: brands.map((b) => ({ slug: b.slug, name: b.name, count: countByBrand.get(b.id) ?? 0 })),
        priceRange: {
          minPaise: priceAgg._min.pricePaise ?? 0,
          maxPaise: priceAgg._max.pricePaise ?? 0,
        },
        attributes: attributeFacets,
      },
    };
  }

  // SEARCH INTELLIGENCE ENGINE (ISS-020)
  const rawSearchQuery = q.search.trim();
  const primaryTerm = rawSearchQuery.toLowerCase();
  
  // 1. Resolve synonyms matching the tokens in the query
  const tokens = primaryTerm.split(/\s+/).filter(Boolean);
  const synonymRecords = await db.synonym.findMany({
    where: {
      OR: [
        { word: { in: tokens } },
        { synonyms: { contains: primaryTerm, mode: "insensitive" } },
      ],
    },
  });

  const synonymsList = expandedSearchTerms(primaryTerm, synonymRecords).filter(t => t !== primaryTerm);

  // 2. Build dynamic PostgreSQL filter queries and args to prevent injection
  /* Visibility mirrors visibleWhere(): catalog-only needs its primary photo.
     The price-filter conditions below require a default variant, so they
     exclude catalog-only exactly as visibleWhere() does. */
  const { eligible, matched } = await specSearch(rawSearchQuery, {
    AND: [visibleWhere(q.minPaise, q.maxPaise), ...(q.inStock ? [inStockWhere()] : [])],
  });
  const conditions = ["p.id = ANY($5::uuid[])"];

  const queryArgs: unknown[] = [
    primaryTerm,             // $1
    `${primaryTerm}%`,       // $2
    synonymsList,            // $3 (text[])
    `%${primaryTerm}%`,      // $4
    eligible, // $5: authoritative eligibility, not a second SQL policy
    matched, // $6: matches part by part, sizes normalised (lib/spec-terms.ts)
  ];

  let argIndex = 7;

  const searchCond = `(
    p.id = ANY($6::uuid[]) OR
    (CASE WHEN char_length($1) <= 3 THEN $1 = ANY(regexp_split_to_array(LOWER(p.title), '[^a-z0-9]+')) ELSE LOWER(p.title) LIKE LOWER($4) END) OR
    (CASE WHEN char_length($1) <= 3 THEN $1 = ANY(regexp_split_to_array(LOWER(b.name), '[^a-z0-9]+')) ELSE LOWER(b.name) LIKE LOWER($4) END) OR
    (CASE WHEN char_length($1) <= 3 THEN $1 = ANY(regexp_split_to_array(LOWER(c.name), '[^a-z0-9]+')) ELSE LOWER(c.name) LIKE LOWER($4) END) OR
    EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND LOWER(pv.sku) LIKE LOWER($4)) OR
    (char_length($1) > 3 AND similarity(p.title, $1) >= 0.18) OR
    EXISTS (
      SELECT 1 FROM unnest($3::text[]) term 
      WHERE LOWER(p.title) LIKE ('%' || term || '%') 
         OR LOWER(b.name) = term 
         OR LOWER(c.name) = term
    )
  )`;
  conditions.push(searchCond);

  /* Not a filter. $2 is always a non-empty string, so this is always true — it
   * exists to tell Postgres the parameter's type.
   *
   * Three queries are built from `conditions` and all three are executed with
   * the same `queryArgs`, but $2 (the prefix-match term) is referenced only by
   * the scoring expression in selectSql. Prisma's old query engine tolerated a
   * parameter it never sent; the Prisma 7 driver adapter passes everything
   * through node-postgres, and Postgres refuses a parameter whose type it
   * cannot infer from any use site — `42P18: could not determine data type of
   * parameter $2`. That took out all fourteen search tests on the upgrade.
   *
   * Putting it here rather than in one query is deliberate: the count and facet
   * queries would each need their own copy otherwise, and the next query built
   * from `conditions` would reintroduce the bug. The alternative — renumbering
   * placeholders per query — makes the three SQL strings drift apart. */
  conditions.push("$2::text IS NOT NULL");

  if (q.categorySlug) {
    conditions.push(`c.slug = $${argIndex}`);
    queryArgs.push(q.categorySlug);
    argIndex++;
  }

  if (q.dealsOnly) {
    conditions.push("p.is_deal = true");
  }

  if (q.brandSlugs && q.brandSlugs.length > 0) {
    conditions.push(`b.slug = ANY($${argIndex}::text[])`);
    queryArgs.push(q.brandSlugs);
    argIndex++;
  }

  if (q.minPaise != null) {
    conditions.push(`EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_default = true AND pv.price_paise >= $${argIndex})`);
    queryArgs.push(q.minPaise);
    argIndex++;
  }

  if (q.maxPaise != null) {
    conditions.push(`EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_default = true AND pv.price_paise <= $${argIndex})`);
    queryArgs.push(q.maxPaise);
    argIndex++;
  }

  // 3. Count total matched products
  const countSql = `
    SELECT COUNT(*)::int as count
    FROM products p
    JOIN brands b ON p.brand_id = b.id
    JOIN categories c ON p.category_id = c.id
    WHERE ${conditions.join(" AND ")};
  `;
  const countResult = await db.$queryRawUnsafe<{ count: number }[]>(countSql, ...queryArgs);
  const total = countResult[0]?.count ?? 0;

  /* 4. Fetch matched products with limit/offset and dynamic scoring.
   *
   * "Popular"/"newest" rank by search_score first — relevance is the point of
   * search. But price_asc/price_desc/discount are an explicit sort choice: a
   * shopper who picks "Price: Low to High" expects the cheapest matching item
   * first, full stop. Keeping search_score as the primary key there made the
   * control silently inert whenever matches had mixed relevance scores (e.g.
   * a title match and a category-only match for the same query) — the price
   * sort only ever broke ties within a relevance tier, so results didn't
   * visibly reorder. search_score is dropped to a tiebreaker for these three,
   * matching how the non-search branch above already sorts (price/discount
   * only, no relevance term to mix in).
   */
  let orderByClause = "ORDER BY search_score DESC, p.rating_count DESC, p.created_at DESC";
  if (q.sort === "newest") {
    orderByClause = "ORDER BY search_score DESC, p.created_at DESC";
  } else if (q.sort === "price_asc") {
    orderByClause = "ORDER BY (SELECT price_paise FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_default = true) ASC, search_score DESC";
  } else if (q.sort === "price_desc") {
    orderByClause = "ORDER BY (SELECT price_paise FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_default = true) DESC NULLS LAST, search_score DESC";
  } else if (q.sort === "discount") {
    orderByClause = "ORDER BY (SELECT (compare_at_paise - price_paise)::float / compare_at_paise FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_default = true AND compare_at_paise > 0) DESC NULLS LAST, search_score DESC";
  }

  const selectSql = `
    SELECT
      p.id,
      p.slug,
      p.title,
      b.name as brand_name,
      c.slug as category_slug,
      p.unit_label,
      p.rating_avg,
      p.rating_count,
      p.is_deal,
      (
        (CASE WHEN LOWER(p.title) = LOWER($1) THEN 100.0 ELSE 0.0 END) +
        (CASE WHEN EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND LOWER(pv.sku) = LOWER($1)) THEN 95.0 ELSE 0.0 END) +
        (CASE WHEN LOWER(p.title) LIKE LOWER($2) THEN 90.0 ELSE 0.0 END) +
        (CASE WHEN p.id = ANY($6::uuid[]) THEN 85.0 ELSE 0.0 END) +
        (CASE WHEN LOWER(b.name) = LOWER($1) THEN 80.0 ELSE 0.0 END) +
        (CASE WHEN LOWER(c.name) = LOWER($1) THEN 70.0 ELSE 0.0 END) +
        (CASE WHEN EXISTS (
           SELECT 1 FROM unnest($3::text[]) term 
           WHERE LOWER(p.title) LIKE ('%' || term || '%') 
              OR LOWER(b.name) = term 
              OR LOWER(c.name) = term
         ) THEN 60.0 ELSE 0.0 END) +
        (CASE WHEN similarity(p.title, $1) >= 0.18 THEN 50.0 * similarity(p.title, $1) ELSE 0.0 END) +
        (CASE WHEN LOWER(p.title) LIKE LOWER($4) THEN 40.0 ELSE 0.0 END) +
        LEAST(20.0, p.rating_count * 0.2) +
        LEAST(15.0, (
          SELECT COUNT(*)::float * 2.0 
          FROM order_items oi 
          JOIN product_variants pv ON oi.variant_id = pv.id 
          WHERE pv.product_id = p.id
        ))
      ) as search_score
    FROM products p
    JOIN brands b ON p.brand_id = b.id
    JOIN categories c ON p.category_id = c.id
    WHERE ${conditions.join(" AND ")}
    ${orderByClause}
    LIMIT $${argIndex} OFFSET $${argIndex + 1};
  `;

  const limit = perPage;
  const offset = (page - 1) * perPage;

  interface SearchRow {
    id: string;
    slug: string;
    title: string;
    brand_name: string;
    category_slug: string;
    unit_label: string;
    rating_avg: Prisma.Decimal;
    rating_count: number;
    is_deal: boolean;
    search_score: number;
  }

  const rows = await db.$queryRawUnsafe<SearchRow[]>(
    selectSql,
    ...queryArgs,
    limit,
    offset
  );

  // 5. Hydrate references cleanly to prevent N+1 queries
  const productIds = rows.map((r) => r.id);
  const details = productIds.length
    ? await db.product.findMany({
        where: { id: { in: productIds }, AND: [catalogListingWhere()] },
        include: {
          brand: { select: { name: true } },
          category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
          _count: VARIANT_COUNT,
          variants: {
            where: { isDefault: true },
            include: {
              bulkTiers: { select: { id: true }, take: 1 },
              inventory: { select: { qtyOnHand: true, qtyReserved: true } },
            },
          },
        },
      })
    : [];

  const detailsMap = new Map(details.map((d) => [d.id, d]));
  const items: CatalogItem[] = [];

  for (const row of rows) {
    const p = detailsMap.get(row.id);
    const item = p ? toItem(p) : null;
    if (item) items.push(item);
  }


  // 6. Query facets dynamically scoped to matched product IDs
  const allMatchedSql = `
    SELECT p.id, p.brand_id, c.slug AS category_slug, c.name AS category_name
    FROM products p
    JOIN brands b ON p.brand_id = b.id
    JOIN categories c ON p.category_id = c.id
    WHERE ${conditions.join(" AND ")};
  `;
  const allMatchedRows = await db.$queryRawUnsafe<
    { id: string; brand_id: string; category_slug: string; category_name: string }[]
  >(
    allMatchedSql,
    ...queryArgs
  );
  const matchedProductIds = allMatchedRows.map((r) => r.id);
  const shelves = new Map<string, { slug: string; name: string; count: number }>();
  for (const r of allMatchedRows) {
    const shelf = shelves.get(r.category_slug) ?? { slug: r.category_slug, name: r.category_name, count: 0 };
    shelf.count += 1;
    shelves.set(r.category_slug, shelf);
  }
  const categoryFacets = [...shelves.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const [brandGroups, priceAgg] = matchedProductIds.length
    ? await Promise.all([
        db.product.groupBy({
          by: ["brandId"],
          where: { id: { in: matchedProductIds } },
          _count: true,
        }),
        db.productVariant.aggregate({
          where: { isDefault: true, productId: { in: matchedProductIds } },
          _min: { pricePaise: true },
          _max: { pricePaise: true },
        }),
      ])
    : [[], { _min: { pricePaise: null }, _max: { pricePaise: null } }];

  const brandIds = brandGroups.map((g) => g.brandId);
  const brands = brandIds.length
    ? await db.brand.findMany({ where: { id: { in: brandIds } }, orderBy: { name: "asc" } })
    : [];
  const countByBrand = new Map(brandGroups.map((g) => [g.brandId, g._count]));

  return {
    items,
    total,
    page,
    perPage,
    facets: {
      brands: brands.map((b) => ({ slug: b.slug, name: b.name, count: countByBrand.get(b.id) ?? 0 })),
      priceRange: {
        minPaise: priceAgg._min.pricePaise ?? 0,
        maxPaise: priceAgg._max.pricePaise ?? 0,
      },
      attributes: buildAttributeFacets(items, q.categorySlug),
      categories: categoryFacets,
    },
  };
}

export interface ProductDetail {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  brandName: string;
  brandSlug: string;
  categoryName: string;
  categorySlug: string;
  /** Heavy material — drives the delivery-speed chip. From Category.isBulk. */
  categoryIsBulk: boolean;
  /** Product.deliverySpeed — overrides the category. Null means use the category. */
  deliverySpeed: "express" | "scheduled" | null;
  unitLabel: string;
  specs: { label: string; value: string }[];
  ratingAvg: number;
  ratingCount: number;
  images: { url: string; alt: string }[];
  /** False for catalog-only: `variants` is then empty and no price is shown. */
  purchasable: boolean;
  variants: {
    id: string;
    name: string;
    sku: string;
    pricePaise: number;
    compareAtPaise: number | null;
    isDefault: boolean;
    bulkTiers: { minQty: number; pricePaise: number }[];
    /** Free stock across warehouses. The PDP's structured data states
     *  availability to search engines and had nothing to state it from. */
    inStock: boolean;
  }[];
}

export async function getProductBySlug(slug: string): Promise<ProductDetail | null> {
  const p = await db.product.findFirst({
    where: { slug, AND: [catalogListingWhere()] },
    include: {
      brand: true,
      category: true,
      images: { where: approvedImageWhere(), orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }] },
      variants: {
        where: { isActive: true },
        orderBy: { isDefault: "desc" },
        include: { bulkTiers: { orderBy: { minQty: "asc" } }, inventory: true },
      },
    },
  });
  if (!p) return null;
  const purchasable = p.status === "published";
  // Same rule as the card: a catalog-only product without its photo stays hidden.
  if (!purchasable && !p.images.some((i) => i.isPrimary)) return null;

  const specs = Array.isArray(p.specs)
    ? (p.specs as { label: string; value: string }[])
    : [];

  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    brandName: p.brand.name,
    brandSlug: p.brand.slug,
    categoryName: p.category.name,
    categorySlug: p.category.slug,
    categoryIsBulk: p.category.isBulk,
    deliverySpeed: p.deliverySpeed ?? null,
    unitLabel: p.unitLabel,
    specs,
    ratingAvg: Number(p.ratingAvg),
    ratingCount: p.ratingCount,
    images: p.images.map((i) => ({ url: productImageDeliveryUrl(i)!, alt: i.alt })),
    purchasable,
    variants: (purchasable ? p.variants : []).map((v) => ({
      id: v.id,
      name: v.name,
      sku: v.sku,
      pricePaise: v.pricePaise,
          compareAtPaise: v.compareAtPaise,
      isDefault: v.isDefault,
      bulkTiers: v.bulkTiers.map((t) => ({ minQty: t.minQty, pricePaise: t.pricePaise })),
      inStock:
        (v.inventory?.reduce((sum, i) => sum + (i.qtyOnHand - i.qtyReserved), 0) ?? 0) > 0,
    })),
  };
}

/** Products in the same category, excluding the current one. */
async function getRelatedProductsRaw(
  categorySlug: string,
  excludeSlug: string,
  take = 6
): Promise<CatalogItem[]> {
  const rows = await db.product.findMany({
    where: {
      AND: [visibleWhere()],
      category: { slug: categorySlug },
      slug: { not: excludeSlug },
    },
    /* Second key was `ratingCount`, which is always zero — see orderBy above.
       Deals first, then newest, which is what it already did. */
    orderBy: [{ isDeal: "desc" }, { createdAt: "desc" }],
    take,
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });
  return rows.map(toItem).filter((x): x is CatalogItem => x !== null);
}

// Approval revocation must affect the next read, including recommendation rails.
export const getRelatedProducts = getRelatedProductsRaw;

async function getDealsRaw(take = 8): Promise<CatalogItem[]> {
  const rows = await db.product.findMany({
    where: { status: "published", isDeal: true, AND: [catalogListingWhere()] },
    orderBy: { updatedAt: "desc" },
    take,
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });
  return rows.map(toItem).filter((x): x is CatalogItem => x !== null);
}

/**
 * One published product as a catalogue card, or null. Used by the homepage's
 * Deal of the Day, which shows a configured product at its real price.
 */
export async function getCatalogItem(slug: string): Promise<CatalogItem | null> {
  const row = await db.product.findFirst({
    where: { slug, status: "published", AND: [catalogListingWhere()] },
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });
  return row ? toItem(row) : null;
}

export const getDeals = getDealsRaw;

export async function listProductSlugs(): Promise<string[]> {
  const rows = await db.product.findMany({
    where: visibleWhere(),
    select: { slug: true },
  });
  return rows.map((r) => r.slug);
}

/**
 * The category behind a /category/<slug> page, or null (404).
 *
 * An active category with a visible product, as before — or an active
 * designated material category with none yet, which renders as "Coming soon"
 * (lib/category-directory.ts). Products on that page still come only through
 * `catalogListingWhere()`, so a coming-soon page lists nothing.
 */
export async function getCategoryBySlug(slug: string) {
  if (isCuratedCategory(slug)) return db.category.findFirst({ where: { slug, isActive: true } });
  return db.category.findFirst({ where: { slug, isActive: true, products: { some: catalogListingWhere() } } });
}

/** Active categories' bulk flag and database group, for the API listing. */
export async function listCategoryFlags() {
  return db.category.findMany({ where: { isActive: true }, select: { slug: true, isBulk: true, group: true } });
}

/** How many products in this category the public can see. */
export async function visibleProductCount(categoryId: string): Promise<number> {
  return db.product.count({ where: { categoryId, AND: [catalogListingWhere()] } });
}

/**
 * The shop's category directory: every active category with its VISIBLE
 * product count, arranged by `buildCategoryDirectory`. Unlike
 * `listCategories()` it includes active categories that have nothing visible
 * yet, because a designated department is shown as "Coming soon".
 */
async function listCategoryDirectoryRaw(): Promise<DirectoryGroup[]> {
  const rows = await db.category.findMany({
    where: { isActive: true },
    orderBy: [{ group: "asc" }, { sortOrder: "asc" }],
    select: {
      slug: true, name: true, group: true, isActive: true,
      _count: { select: { products: { where: catalogListingWhere() } } },
    },
  });
  return buildCategoryDirectory(rows.map((r) => ({ ...r, group: String(r.group) })));
}

/* Once per request: the root layout reads it for the navigation (components/
   shop/category-nav-root.tsx) and the home and category pages read it again.
   Outside a React render (the /api/v1 handlers) `cache` simply calls through. */
export const listCategoryDirectory = cache(listCategoryDirectoryRaw);

/**
 * Categories, each carrying how many published products it actually holds.
 *
 * The count is here because the home page advertised one. `components/sections/
 * categories.tsx` shipped a hardcoded figure per tile — "148 products" under
 * Tiling, "134 products" under Sanitary & bath — totalling 879 across twelve
 * categories that hold 30 between them. It is the same claim as the "4,100
 * products" removed from the hero above it, one component further down.
 */
async function listCategoriesRaw() {
  return db.category.findMany({
    where: { isActive: true, products: { some: catalogListingWhere() } },
    orderBy: [{ group: "asc" }, { sortOrder: "asc" }],
    include: { _count: { select: { products: { where: catalogListingWhere() } } } },
  });
}

/** A category plus how many published products it holds. */
export type CategoryWithCount = Awaited<ReturnType<typeof listCategoriesRaw>>[number];

export const listCategories = listCategoriesRaw;

export async function listCategorySlugs(): Promise<string[]> {
  const rows = await db.category.findMany({ where: { isActive: true, products: { some: catalogListingWhere() } }, select: { slug: true } });
  return rows.map((r) => r.slug);
}

/**
 * The products a category has actually sold most of.
 *
 * WHY NOT THE EXISTING "popular" SORT
 *
 * `orderBy` treats `popular` as `ratingCount desc`. There is no Review model and
 * nothing writes that column — every product in the catalogue sits at zero — so
 * the default sort for the entire storefront silently falls through to
 * `createdAt desc`. Products are ordered newest-first by accident rather than by
 * decision, and a section headed "Most ordered" backed by that would be
 * decoration.
 *
 * `OrderItem` is the real signal, and it is the one the artboard actually asks
 * for. Cancelled and unpaid orders are excluded: something abandoned at payment
 * or cancelled at the gate is not evidence anybody wanted it.
 *
 * Returns an empty array while nothing has been ordered, which is the honest
 * answer early on — the caller renders nothing rather than filling the space
 * with whatever happened to be seeded first.
 */
export async function mostOrderedInCategory(
  categorySlug: string,
  limit = 6
): Promise<CatalogItem[]> {
  const rows = await db.orderItem.groupBy({
    by: ["variantId"],
    where: {
      order: {
        status: { notIn: ["pending_payment", "cancelled", "refunded", "refund_initiated"] },
      },
      variant: { product: { category: { slug: categorySlug }, status: "published" } },
    },
    _sum: { qty: true },
    orderBy: { _sum: { qty: "desc" } },
    take: limit,
  });

  if (rows.length === 0) return [];

  const variants = await db.productVariant.findMany({
    where: { id: { in: rows.map((r) => r.variantId) } },
    select: { id: true, productId: true },
  });

  /* Preserve the ranking the aggregate produced — findMany does not. */
  const rank = new Map(rows.map((r, i) => [r.variantId, i]));
  const productIds = [
    ...new Set(
      variants
        .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
        .map((v) => v.productId)
    ),
  ];

  if (productIds.length === 0) return [];

  const rowsFull = await db.product.findMany({
    where: { id: { in: productIds }, status: "published", AND: [catalogListingWhere()] },
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });

  /* findMany does not honour the order of an `in` list, and the whole point of
     this function is the ranking, so it is reapplied here. */
  const order = new Map(productIds.map((id, i) => [id, i]));
  return rowsFull
    .map(toItem)
    .filter((x): x is CatalogItem => x !== null)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/**
 * The brands a category actually stocks, most-stocked first.
 *
 * "Brands we stock" on the subcategory artboard. Trade buyers shop by brand
 * more than by anything else — a contractor who has always used one cement is
 * not browsing, they are looking for it — so this is a shortcut past the grid
 * rather than a decoration.
 *
 * Only brands with a published product in this category, so the strip never
 * offers a filter that returns nothing.
 */
export async function brandsInCategory(categorySlug: string) {
  const rows = await db.brand.findMany({
    where: {
      isActive: true,
      products: { some: { AND: [catalogListingWhere()], category: { slug: categorySlug } } },
    },
    select: {
      slug: true,
      name: true,
      _count: {
        select: { products: { where: { AND: [catalogListingWhere()], category: { slug: categorySlug } } } },
      },
    },
  });

  return rows
    .map((b) => ({ slug: b.slug, name: b.name, count: b._count.products }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Every brand worth offering as a shortcut, for the search screen's entry
 * state — artboard 15b's "Jump to a brand".
 *
 * Only active brands that actually have something published behind them. A
 * brand chip that leads to an empty results page is worse than no chip: the
 * customer reads it as "you stock this" and finds out you do not.
 *
 * Ordered by how much of that brand there is to buy, because the useful
 * shortcut is the one that lands somewhere substantial.
 */
export async function brandsForSearchEntry(
  limit = 12
): Promise<{ slug: string; name: string; count: number }[]> {
  const brands = await db.brand.findMany({
    where: {
      isActive: true,
      products: { some: catalogListingWhere() },
    },
    select: {
      slug: true,
      name: true,
      _count: { select: { products: { where: catalogListingWhere() } } },
    },
  });

  return brands
    .map((b) => ({ slug: b.slug, name: b.name, count: b._count.products }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/**
 * What to show when a search returns nothing — artboard 15c's "Closest things
 * we do stock".
 *
 * WHAT "CLOSEST" IS ALLOWED TO MEAN
 *
 * Not "popular products". Showing an unrelated best-seller to somebody who
 * searched for a angle grinder is not an answer to their question, and dressing
 * it as one ("closest things we stock") is a small lie that wastes their time.
 *
 * So closeness here is literal: the query is split into words and each is tried
 * on its own. "waterproof cement paint" finds nothing as a phrase but "cement"
 * and "paint" both find real shelves, and those results genuinely relate to
 * what was typed. A query whose every word is a miss returns nothing, and the
 * screen says so rather than filling the space.
 *
 * Words shorter than three characters are dropped — "of", "mm", "20" match
 * everything and would turn a miss into a random assortment.
 */
export async function closestInStock(
  query: string,
  limit = 6
): Promise<{ items: CatalogItem[]; matchedOn: string[] }> {
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/i)
        .filter((w) => w.length >= 3)
    ),
  ].slice(0, 4);

  if (words.length === 0) return { items: [], matchedOn: [] };

  const seen = new Set<string>();
  const items: CatalogItem[] = [];
  const matchedOn: string[] = [];

  for (const word of words) {
    if (items.length >= limit) break;
    const result = await listProducts({ search: word, perPage: limit, sort: "popular", inStock: true });
    if (result.items.length === 0) continue;
    matchedOn.push(word);
    for (const item of result.items) {
      if (items.length >= limit) break;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }

  return { items, matchedOn };
}

/**
 * What people actually bought alongside this product — the PDP's "Bought with
 * this" rail.
 *
 * NOT THE SAME THING AS `getRelatedProducts`
 *
 * That one returns more of the same category, ordered by `isDeal` and
 * `ratingCount`. The ratings are fabricated (ISS-018), so its ordering is
 * driven by a number nobody measured, and "more cement" is not an answer to
 * "what else do I need for this pour".
 *
 * This is order co-occurrence and nothing else: products that appeared in the
 * same real orders as this one, counted. A trowel next to a bag of cement is
 * useful because somebody buying cement bought a trowel, not because a seed
 * file said they were related.
 *
 * Cancelled and refunded orders are excluded — a basket that came back is not
 * evidence of what goes together.
 *
 * Returns empty until orders exist, and the rail renders nothing when it does.
 * An empty heading is worse than no heading, and filling it with whatever was
 * seeded first is precisely the habit this replaces.
 */
/**
 * Keep the raw export for existing service callers and regression tests.
 * Results are read fresh so revoked approvals cannot survive in a data cache.
 */
export async function boughtWithProductRaw(slug: string, take = 6): Promise<CatalogItem[]> {
  const product = await db.product.findUnique({ where: { slug }, select: { id: true } });
  if (!product) return [];

  /* Orders containing this product, then everything else in them. Two queries
     rather than a join so the counting stays legible; the order set is small
     because it is bounded by one product's sales. */
  const orderIds = (
    await db.orderItem.findMany({
      where: {
        variant: { productId: product.id },
        order: { status: { notIn: ["cancelled", "refunded"] } },
      },
      select: { orderId: true },
      distinct: ["orderId"],
      take: 500,
    })
  ).map((r) => r.orderId);

  if (orderIds.length === 0) return [];

  const companions = await db.orderItem.findMany({
    where: {
      orderId: { in: orderIds },
      variant: { productId: { not: product.id } },
    },
    select: { variant: { select: { productId: true } } },
  });

  const counts = new Map<string, number>();
  for (const c of companions) {
    const id = c.variant.productId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  if (counts.size === 0) return [];

  const topIds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, take)
    .map(([id]) => id);

  const rows = await db.product.findMany({
    where: { id: { in: topIds }, status: "published", AND: [catalogListingWhere()] },
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });

  /* Restore the co-occurrence order the database query discarded — the whole
     point is that the most-often-bought-with product comes first. */
  return topIds
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map(toItem)
    .filter((x): x is CatalogItem => x !== null);
}

export const boughtWithProduct = boughtWithProductRaw;

/**
 * What actually sold across the catalogue in the last `days` — the evidence
 * behind a heading like "Popular in Srinagar this week".
 *
 * The same rule as `mostOrderedInCategory`: real order lines, excluding
 * orders abandoned at payment, cancelled or refunded. Returns empty until
 * enough has been ordered, and the caller must not dress anything else up as
 * popular in the meantime.
 */
export async function mostOrderedRecently(days = 7, limit = 6): Promise<CatalogItem[]> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db.orderItem.groupBy({
    by: ["variantId"],
    where: {
      order: {
        placedAt: { gte: since },
        status: { notIn: ["pending_payment", "cancelled", "refunded", "refund_initiated"] },
      },
      variant: { product: { status: "published" } },
    },
    _sum: { qty: true },
    orderBy: { _sum: { qty: "desc" } },
    take: limit * 2,
  });
  if (rows.length === 0) return [];

  const variants = await db.productVariant.findMany({
    where: { id: { in: rows.map((r) => r.variantId) } },
    select: { id: true, productId: true },
  });
  const rank = new Map(rows.map((r, i) => [r.variantId, i]));
  const productIds = [
    ...new Set(
      variants.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)).map((v) => v.productId)
    ),
  ].slice(0, limit);
  if (productIds.length === 0) return [];

  const full = await db.product.findMany({
    where: { id: { in: productIds }, status: "published", AND: [catalogListingWhere()] },
    include: {
      brand: true,
      category: { select: { slug: true, isBulk: true } },
          images: { where: { isPrimary: true, ...approvedImageWhere() }, take: 1 },
      _count: VARIANT_COUNT,
      variants: {
        where: { isDefault: true },
        include: {
          bulkTiers: { select: { id: true }, take: 1 },
          inventory: { select: { qtyOnHand: true, qtyReserved: true } },
        },
      },
    },
  });
  const order = new Map(productIds.map((id, i) => [id, i]));
  return full
    .map(toItem)
    .filter((x): x is CatalogItem => x !== null)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/**
 * The curated rooms — "Shop by room" — each with the categories it leads
 * with and how many published products those hold.
 *
 * Editorial data: which categories a bathroom leads with is a merchandising
 * decision, so nothing here infers a mapping. While the tables are empty this
 * returns [] and the section does not render — a room tile that opens an
 * empty search is a dead button.
 */
export async function listRooms() {
  const rooms = await db.room.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
    select: {
      slug: true,
      name: true,
      categories: {
        where: { category: { isActive: true, products: { some: catalogListingWhere() } } },
        orderBy: { sortOrder: "asc" },
        select: {
          category: {
            select: {
              slug: true,
              name: true,
              group: true,
              imageUrl: true,
              isBulk: true,
              _count: { select: { products: { where: catalogListingWhere() } } },
            },
          },
        },
      },
    },
  });
  return rooms
    .map((r) => {
      const categories = r.categories.map(({ category: c }) => ({
        slug: c.slug,
        name: c.name,
        group: c.group,
        imageUrl: c.imageUrl,
        isBulk: c.isBulk,
        productCount: c._count.products,
      }));
      return {
        slug: r.slug,
        name: r.name,
        itemCount: categories.reduce((n, c) => n + c.productCount, 0),
        categories,
      };
    })
    .filter((r) => r.categories.length > 0);
}
