/**
 * Homepage merchandising — the one place its copy, imagery and campaign data live.
 *
 * Every banner line, category picture, "Trending in Srinagar" pick and the Deal
 * of the Day is configured here and nowhere else, so the owner's changes are a
 * data edit, not a component edit. Components read this file; they do not carry
 * their own paths or copy.
 *
 * What this file must never contain is a commercial claim nobody has made. There
 * is no discount, offer value, ranking or deadline below that the owner has not
 * supplied — the fields that would carry one are `null`, and the components show
 * a truthful default until they are filled. See `docs/OWNER_INPUT_REQUIRED.md`.
 *
 * Imagery is editorial and generated (provenance in docs/ASSET_PROVENANCE.md):
 * banner and trending scenes cropped from the unbranded login artwork, and one
 * product picture per category. None shows a specific product or carries text.
 */

export interface MerchImage {
  src: string;
  alt: string;
  /** CSS object-position — which part of the picture survives a crop. */
  focal?: string;
}

export interface MerchLink {
  label: string;
  href: string;
}

export interface HeroBanner {
  id: string;
  /** Short label above the headline. */
  eyebrow: string;
  title: string;
  body: string;
  /**
   * An extra highlighted line for a real offer ("Free delivery on your first
   * order", say). `null` until the owner supplies one — never filled with a
   * plausible-sounding guess.
   */
  offer: string | null;
  primary: MerchLink;
  secondary?: MerchLink;
  /**
   * A photograph, or a collage of category pictures. Either can be swapped by
   * editing this file. A missing or failing file falls back to a tinted panel.
   */
  visual: { kind: "photo"; image: MerchImage } | { kind: "collage"; images: MerchImage[] };
}

/* ---------------------------------------------------------------- images */

const BUILD_SCENE: MerchImage = {
  src: "/login/build-scene.webp",
  alt: "Illustrative building site with cement sacks, bricks and steel, mountains beyond",
  focal: "70% 55%",
};
const FINISH_SCENE: MerchImage = {
  src: "/login/finish-scene.webp",
  alt: "Illustrative interior materials: tiles, wood panels, paint and fittings",
  focal: "60% 50%",
};

/**
 * Category slug → picture: one generated, unbranded product picture per active
 * category, all in one style (briefs: docs/CATEGORY_IMAGE_BRIEFS.md). It shows
 * the kind of product in a category, never a specific listing. A slug missing
 * here falls back to its icon.
 */
export const CATEGORY_IMAGERY: Readonly<Record<string, MerchImage>> = {
  cement: { src: "/merchandising/categories/cement.webp", alt: "Cement sacks with a heap of cement and a trowel" },
  tiling: { src: "/merchandising/categories/tiling.webp", alt: "Stack of floor tiles with a notched trowel and spacers" },
  painting: { src: "/merchandising/categories/painting.webp", alt: "Paint bucket with a roller and brush" },
  waterproofing: { src: "/merchandising/categories/waterproofing.webp", alt: "Bucket of waterproof coating, brush and mesh membrane" },
  "plywood-mdf-hdhmr": { src: "/merchandising/categories/plywood-mdf-hdhmr.webp", alt: "Stack of plywood sheets and an MDF board" },
  fevicol: { src: "/merchandising/categories/fevicol.webp", alt: "Adhesive tubs and a sealant gun" },
  "wires-mcb-distribution-boards": { src: "/merchandising/categories/wires-mcb-distribution-boards.webp", alt: "Coils of electrical wire and a circuit breaker" },
  "switches-sockets": { src: "/merchandising/categories/switches-sockets.webp", alt: "Modular switch plate and socket" },
  "conduits-gi-boxes": { src: "/merchandising/categories/conduits-gi-boxes.webp", alt: "PVC conduit pipes and a steel junction box" },
  lighting: { src: "/merchandising/categories/lighting.webp", alt: "LED panel light, batten and bulb" },
  "ceiling-fans-exhaust": { src: "/merchandising/categories/ceiling-fans-exhaust.webp", alt: "Ceiling fan and exhaust fan" },
  "home-appliances-power-backup": { src: "/merchandising/categories/home-appliances-power-backup.webp", alt: "Water heater, inverter and battery" },
  "cpvc-pipes-overhead-tanks": { src: "/merchandising/categories/cpvc-pipes-overhead-tanks.webp", alt: "CPVC pipes and fittings with a water tank" },
  "sanitary-bath-fittings": { src: "/merchandising/categories/sanitary-bath-fittings.webp", alt: "Wall-hung toilet, basin mixer and shower head" },
  "kitchen-sinks-faucets": { src: "/merchandising/categories/kitchen-sinks-faucets.webp", alt: "Steel kitchen sink with a pull-out faucet" },
  "hinges-channels-handles": { src: "/merchandising/categories/hinges-channels-handles.webp", alt: "Cabinet hinge, drawer channel and handles" },
  "kitchen-systems-accessories": { src: "/merchandising/categories/kitchen-systems-accessories.webp", alt: "Pull-out kitchen basket and cutlery tray" },
  "wardrobe-bed-fittings": { src: "/merchandising/categories/wardrobe-bed-fittings.webp", alt: "Hydraulic bed lift fittings and a wardrobe rail" },
  "door-locks-hardware": { src: "/merchandising/categories/door-locks-hardware.webp", alt: "Mortise lock with lever handles and keys" },
  "general-hardware-tools": { src: "/merchandising/categories/general-hardware-tools.webp", alt: "Tape measure, spirit level, hammer and screws" },
};

export function categoryImage(slug: string): MerchImage | null {
  return CATEGORY_IMAGERY[slug] ?? null;
}

/* ---------------------------------------------------------------- banners */

/**
 * Banner 1 is the launch banner. Its wording is the owner's to finalise; the
 * lines below are deliberately general and promise no price, percentage or
 * delivery time. Put a confirmed offer in `offer`.
 */
export const LAUNCH_BANNER: HeroBanner = {
  id: "launch",
  eyebrow: "Vertical Express launch offer",
  title: "Vertical Express is now launching in Srinagar",
  body: "Building materials, delivered smarter.",
  offer: null,
  primary: { label: "Shop now", href: "/categories" },
  visual: { kind: "photo", image: BUILD_SCENE },
};

export const HERO_BANNERS: readonly HeroBanner[] = [
  LAUNCH_BANNER,
  {
    id: "interiors",
    eyebrow: "Interiors",
    title: "Tiles, paint and bath fittings",
    body: "Everything for the finishing stage.",
    offer: null,
    primary: { label: "Shop tiling", href: "/category/tiling" },
    visual: { kind: "photo", image: FINISH_SCENE },
  },
  {
    id: "store",
    eyebrow: "Electrical & hardware",
    title: "Wiring, switches and tools",
    body: "Wires, MCBs, switches and everyday hardware.",
    offer: null,
    primary: { label: "Shop electricals", href: "/category/wires-mcb-distribution-boards" },
    visual: {
      kind: "collage",
      images: [
        CATEGORY_IMAGERY["wires-mcb-distribution-boards"],
        CATEGORY_IMAGERY.painting,
        CATEGORY_IMAGERY["plywood-mdf-hdhmr"],
      ],
    },
  },
];

/* ---------------------------------------------------------------- trending */

export interface TrendingPick {
  id: string;
  title: string;
  image: MerchImage;
  /** Real category slugs with a short label; the first is the card's main link. Inactive ones are dropped at render. */
  categories: { slug: string; label: string }[];
}

/**
 * "Trending in Srinagar" is CURATED: there is no analytics or ranking source
 * behind it yet, so it never claims a position ("#1", "best-selling"). When
 * real data exists, replace `source` and feed `picks` from it — the component
 * renders whatever list it is given.
 */
export const TRENDING = {
  source: "curated" as "curated" | "analytics",
  title: "Trending in Srinagar",
  picks: [
    {
      id: "new-build",
      title: "Starting a new build",
      image: {
        src: "/merchandising/trending/new-build.webp",
        alt: "Illustrative site with cement sacks and bricks",
        focal: "40% 55%",
      },
      categories: [
        { slug: "cement", label: "Cement" },
        { slug: "waterproofing", label: "Waterproofing" },
      ],
    },
    {
      id: "floors-walls",
      title: "Floors & walls",
      image: {
        src: "/merchandising/trending/floors-walls.webp",
        alt: "Terrazzo and wood-effect tiles",
        focal: "50% 50%",
      },
      categories: [
        { slug: "tiling", label: "Tiling" },
        { slug: "painting", label: "Painting" },
      ],
    },
    {
      id: "bath-kitchen",
      title: "Bath & kitchen",
      image: {
        src: "/merchandising/trending/bath-kitchen.webp",
        alt: "Chrome taps and bath fittings",
        focal: "50% 50%",
      },
      categories: [
        { slug: "sanitary-bath-fittings", label: "Sanitary & bath" },
        { slug: "kitchen-sinks-faucets", label: "Sinks & faucets" },
        { slug: "cpvc-pipes-overhead-tanks", label: "CPVC & tanks" },
      ],
    },
    {
      id: "woodwork",
      title: "Woodwork",
      image: {
        src: "/merchandising/trending/woodwork.webp",
        alt: "Wood and laminate panels beside a paint tin",
        focal: "45% 55%",
      },
      categories: [
        { slug: "plywood-mdf-hdhmr", label: "Plywood & MDF" },
        { slug: "hinges-channels-handles", label: "Hinges & handles" },
      ],
    },
  ] satisfies TrendingPick[],
};

/* ---------------------------------------------------------------- deal */

export interface DealOfTheDayConfig {
  /** A published product. Its title, picture and prices are read from the catalogue, never typed here. */
  productSlug: string;
  /** Optional short line above the title. */
  headline?: string;
  /** ISO 8601 with offset. Without it there is no countdown. After it the deal is not shown. */
  expiresAt?: string;
}

/**
 * The live Deal of the Day, or `null` to leave the section off the page.
 *
 * OWNER INPUT: no deal has been approved, so this is null. Setting it to a
 * product shows that product at its real catalogue price; a struck-through MRP
 * and a percentage appear only if the product has a compare-at price above it.
 */
export const DEAL_OF_THE_DAY: DealOfTheDayConfig | null = null;
