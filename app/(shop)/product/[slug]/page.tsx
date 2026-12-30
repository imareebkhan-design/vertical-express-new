import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { preload } from "react-dom";
import { productForPage } from "./data";
import {
  getRelatedProducts,
  boughtWithProduct,
  listProductSlugs,
} from "@/lib/services/catalog";
import { ProductSwitcher } from "@/components/mobile/product/product-switcher";
import { JsonLdScript } from "@/components/seo/json-ld-script";
import { productJsonLd } from "@/lib/seo/structured-data";
import { categoryImage } from "@/lib/merchandising/home";
import { isGenericPlaceholder } from "@/components/ui/product-panel";

export const dynamic = "force-dynamic";

export async function generateStaticParams() {
  const slugs = await listProductSlugs();
  return slugs.map((slug) => ({ slug }));
}

interface PageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const product = await productForPage(slug);
  if (!product) return { title: "Product not found" };
  return {
    /* The layout's title template appends "| Vertical Express" already, so
       adding it here rendered every product page as "…| Vertical Express |
       Vertical Express" — the doubling fixed in 5d36431 across the static
       titles, surviving here because this one is built at request time.
       /category/[slug] does the same thing correctly, with `absolute`, which
       bypasses the template instead of feeding it. */
    title: product.title,
    description:
      product.description ??
      `Buy ${product.title} from ${product.brandName} delivered across Srinagar.`,
    alternates: { canonical: `/product/${slug}` },
    openGraph: {
      title: product.title,
      images: product.images[0]?.url ? [product.images[0].url] : undefined,
      type: "website",
    },
  };
}

export default async function ProductPage({ params }: PageProps) {
  const { slug } = await params;
  const product = await productForPage(slug);
  if (!product) notFound();

  /* A product with no photograph shows its category's picture, and it is the
     largest thing on the screen. The switcher draws it only after the scripts
     run, so ask for it now. */
  if (product.images.every((i) => isGenericPlaceholder(i.url))) {
    const picture = categoryImage(product.categorySlug);
    if (picture) preload(picture.src, { as: "image", fetchPriority: "high" });
  }

  /* Two different rails and they are not interchangeable. `related` is more of
     the same category, ordered by isDeal and ratingCount — and the ratings are
     fabricated (ISS-018), so it is a shelf, not a recommendation.
     `boughtWith` is order co-occurrence: what people actually put in the same
     basket. It is empty until there are orders, and renders nothing when it
     is. */
  const [related, boughtWith] = await Promise.all([
    getRelatedProducts(product.categorySlug, product.slug),
    boughtWithProduct(product.slug),
  ]);

  return (
    <>
      {/* Server-rendered so crawlers see it on every surface; the switcher
          renders only a loader until the client knows its screen size. */}
      <JsonLdScript data={productJsonLd(product)} />
      <ProductSwitcher
        product={product}
        related={related}
        boughtWith={boughtWith}
      />
    </>
  );
}
