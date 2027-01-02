import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { withSentryConfig } from "@sentry/nextjs";
import { siteIsIndexable } from "./lib/site-indexing";

/**
 * Origin of a configured URL, or null when it is unset or unparseable.
 *
 * `NEXT_PUBLIC_SENTRY_DSN` carries credentials in the userinfo position
 * (`https://<key>@o0.ingest.sentry.io/0`); `URL.origin` drops them, so nothing
 * secret can reach a response header through here.
 */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const supabaseOrigin = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
/* Product photographs (Task 6): the bucket or CDN they are served from, e.g.
   https://storage.googleapis.com/<bucket>. Unset = no external image host; only
   same-origin pictures render, exactly as before. */
const productImageBase = process.env.NEXT_PUBLIC_PRODUCT_IMAGE_BASE;
// Explicit, temporary allowlist during a verified bucket cutover. It permits
// the old rows until the database transaction switches them; never all GCS.
const previousProductImageBase = process.env.NEXT_PUBLIC_PRODUCT_IMAGE_PREVIOUS_BASE;
const productImageOrigin = originOf(productImageBase);
const productImageBases = [productImageBase, previousProductImageBase]
  .filter((base): base is string => Boolean(base && originOf(base)));
/* CSP source with the bucket path, not just the origin: storage.googleapis.com
   serves every Google Cloud customer's public files. */
const productImageSource =
  productImageBase && productImageOrigin ? `${productImageBase.replace(/\/$/, "")}/` : null;
// Mirrors how `lib/observability` resolves the DSN, so the policy cannot allow a
// different ingest host than the one the app actually reports to. Only the
// origin is used — the key in the DSN's userinfo never reaches the header.
const sentryOrigin = originOf(
  process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN
);
const posthogOrigin =
  originOf(process.env.NEXT_PUBLIC_POSTHOG_HOST) ?? "https://app.posthog.com";

/**
 * Razorpay Checkout.
 *
 * Checkout.js is loaded from `checkout.razorpay.com` but talks to several sibling
 * hosts at runtime (`api.razorpay.com`, `cdn.razorpay.com`, and their analytics
 * host), and Razorpay publishes no authoritative CSP host list. A missing host
 * here does not degrade gracefully — it silently breaks the payment modal, which
 * is the one screen that must never break.
 *
 * So the wildcard is deliberate: it is scoped to the single payment provider we
 * have integrated on purpose, and it is narrower than the `'unsafe-inline'` we
 * already have to carry for scripts. Revisit if Razorpay ever publishes an
 * explicit list.
 */
const RAZORPAY = "https://*.razorpay.com";


/**
 * Firebase Auth's origins.
 *
 * Sign-in touches more hosts than it looks: identitytoolkit and
 * securetoken for the auth API, the project's own authDomain for the OAuth
 * handshake, apis.google.com for the Google sign-in client, and
 * gstatic/recaptcha for the invisible bot check phone auth requires.
 *
 * A missing host here does not degrade — it blanks the sign-in form and the
 * only clue is a console CSP violation. That is exactly how the previous
 * provider's widget failed silently, so the list is explicit rather than
 * discovered later.
 */
const FIREBASE_AUTH_DOMAIN = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
  ? `https://${process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN}`
  : null;
const GOOGLE_APIS = "https://*.googleapis.com";
const GOOGLE_CLIENT = "https://apis.google.com";
const GSTATIC = "https://www.gstatic.com";
const RECAPTCHA = "https://www.google.com https://www.recaptcha.net";

/**
 * Google Maps JavaScript API — the live delivery map on the order tracking
 * screen. The loader script and its tiles, sprites and fonts come from these
 * hosts; the key itself is referrer-restricted to our origins in Google Cloud.
 */
const MAPS_SCRIPT = "https://maps.googleapis.com";
const MAPS_IMAGES = "https://maps.gstatic.com https://*.googleapis.com https://*.ggpht.com";
const MAPS_FONTS_CSS = "https://fonts.googleapis.com";
const MAPS_FONTS = "https://fonts.gstatic.com";

/**
 * Content Security Policy — ISS-022.
 *
 * Deliberately NOT nonce-based. Next.js applies nonces during server-side
 * rendering, so a nonce forces every page to render dynamically: "Static
 * optimization and Incremental Static Regeneration (ISR) are disabled" — which
 * would cost all 96 prerendered pages. On mid-tier Android over degrading 4G
 * that is a worse trade than the weaker `script-src` this policy accepts.
 * Owner-approved; see the Next.js CSP guide, "Without Nonces".
 *
 * `'unsafe-inline'` on `script-src` is therefore load-bearing: it covers the
 * three JSON-LD blocks (`site-jsonld`, and the category and product switchers),
 * whose content is dynamic and so cannot be covered by a static hash. The one
 * genuinely executable inline script the app used to ship — the invoice print
 * handler — was removed in favour of a client component, so no application code
 * depends on `'unsafe-inline'` any more; only Next's own framework inlines and
 * the JSON-LD do.
 *
 * `style-src` needs `'unsafe-inline'` for Next's injected styles and for the
 * styles Razorpay's modal writes at runtime.
 */
export function contentSecurityPolicy(isDev: boolean): string {
  return [
  `default-src 'self'`,
  `base-uri 'self'`,
  `object-src 'none'`,
  `frame-ancestors 'none'`,
  `form-action 'self'`,
  // 'unsafe-eval' is required in development only — React uses eval to rebuild
  // server error stacks in the browser. Neither React nor Next use it in production.
  [
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    RAZORPAY,
    posthogOrigin,
    GOOGLE_CLIENT,
    GSTATIC,
    RECAPTCHA,
    MAPS_SCRIPT,
  ]
    .filter(Boolean)
    .join(" "),
  `style-src 'self' 'unsafe-inline' ${MAPS_FONTS_CSS}`,
  // Supabase Storage is the provisioned image host (DEC-011); product imagery
  // moves there with admin product management (ISS-019).
  [`img-src 'self' data: blob:`, RAZORPAY, supabaseOrigin, productImageSource, previousProductImageBase ? `${previousProductImageBase.replace(/\/$/, "")}/` : null, GSTATIC, "https://*.googleusercontent.com", MAPS_IMAGES]
    .filter(Boolean)
    .join(" "),
  `font-src 'self' data: ${MAPS_FONTS}`,
  [
    `connect-src 'self'`,
    RAZORPAY,
    posthogOrigin,
    supabaseOrigin,
    sentryOrigin,
    GOOGLE_APIS,
    "https://securetoken.googleapis.com",
    "https://identitytoolkit.googleapis.com",
    FIREBASE_AUTH_DOMAIN,
    /* reCAPTCHA does not only load a script and an iframe — it posts back to
       https://www.google.com/recaptcha/api2/clr. script-src and frame-src had
       it; connect-src did not, so the browser blocked the callback and the
       invisible bot check could never complete. Phone sign-in depends on that
       check passing, which makes this an auth bug wearing a CSP costume: the
       console shows a policy violation and the sign-in simply never proceeds. */
    RECAPTCHA,
    // Turbopack HMR runs over a websocket in development.
    isDev ? "ws: wss:" : null,
  ]
    .filter(Boolean)
    .join(" "),
  [`frame-src 'self'`, RAZORPAY, FIREBASE_AUTH_DOMAIN, GOOGLE_CLIENT, RECAPTCHA]
    .filter(Boolean)
    .join(" "),
  `worker-src 'self' blob:`,
  `media-src 'self'`,
  `manifest-src 'self'`,
  // Would break plain-http localhost in development.
  isDev ? null : `upgrade-insecure-requests`,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Security headers — ISS-022.
 *
 * Applied at `/(.*)`, which covers static pages too: Next checks headers before
 * the filesystem. HSTS used to be left to Vercel; hosting is Firebase App
 * Hosting now, so it is set here, production only (a dev server on plain HTTP
 * must not pin itself). One year, this host only: includeSubDomains/preload
 * would commit every subdomain and the browsers' preload list — an owner call.
 */
export function securityHeaders(isDev: boolean) {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(isDev) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      /* Geolocation is first-party only: "Use my location" on the storefront
         asks for it (W-15, owner-approved 25 Sep 2026). No embedded frame may,
         and the browser still asks the customer. Everything else stays off. */
      value: "camera=(), microphone=(), geolocation=(self), browsing-topics=()",
    },
    // Superseded by frame-ancestors above, kept for browsers that predate it.
    { key: "X-Frame-Options", value: "DENY" },
    ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
    /* Every response from a non-production site, whatever a page's own metadata
       says (lib/site-indexing.ts). */
    ...(siteIsIndexable() ? [] : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
  ];
}

/**
 * The config is a function of the build PHASE, not of `process.env.NODE_ENV`.
 *
 * Next loads this file before it settles NODE_ENV, defaulting it to
 * "development" when the shell has not set it. A `NODE_ENV === "development"`
 * check here therefore reported *development* during `next build`, and an
 * earlier revision of this change baked `'unsafe-eval'` into the production
 * CSP — silently, because the header test imported the config under
 * `NODE_ENV=test` and so evaluated a different branch than the build did.
 *
 * The phase is supplied by Next itself and is unambiguous.
 */
function config(phase: string): NextConfig {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    /* No reason to tell a scanner which framework serves the site. */
    poweredByHeader: false,

    async headers() {
      return [{ source: "/(.*)", headers: securityHeaders(isDev) }];
    },

    /* Only the configured product-image host and path prefix — never a wildcard. */
    images:
      productImageBases.length
        ? { remotePatterns: [...productImageBases.map((base) => new URL(`${base.replace(/\/$/, "")}/**`)), ...(process.env.VE_DEPLOY_ENV === "production" && process.env.PRODUCTION_IMAGE_DELIVERY === "1" ? [{ protocol: "https" as const, hostname: "storage.googleapis.com", port: "", pathname: "/ve-production-product-images/**" }] : [])] }
        : undefined,

    outputFileTracingRoot: process.cwd(),
    turbopack: {
      root: process.cwd(),
    },

    experimental: {
      /**
     * Static generation concurrency, sized to the database connection pool.
     *
     * `generateStaticParams` prerenders every published product page — around 45
     * today and growing with the catalogue. Each one runs Prisma queries, and
     * `DATABASE_URL` points at the Supabase pooler with `connection_limit=5` and
     * a 10s pool timeout. At Next's default concurrency the build opened more
     * concurrent queries than the pool allows, and pages failed with:
     *
     *   Timed out fetching a new connection from the connection pool
     *
     * It failed on a different product each run, which is the signature of pool
     * exhaustion rather than a bad page. Because the deploy build runs `next build`,
     * a flaky prerender is a flaky deploy.
     *
     * Concurrency is held below the connection limit so queued pages wait on the
     * scheduler instead of racing for a connection. The retry covers a genuinely
     * slow response rather than masking a real error — a page that fails twice
       * still fails the build.
       */
      staticGenerationMaxConcurrency: 2,
      staticGenerationRetryCount: 2,
    },
  };
}

/**
 * Sentry build-time integration (ISS-012).
 *
 * `withSentryConfig` supports a function config, so the phase-driven config above
 * is passed through unchanged — the CSP and the header set it returns are not
 * touched by this wrapper.
 *
 * `tunnelRoute` is deliberately NOT enabled. It proxies events through our own
 * origin to dodge ad-blockers, which would mean excluding the tunnel path from
 * `middleware.ts` and changing what `connect-src` has to allow. The CSP already
 * derives the Sentry ingest origin from the DSN, so events reach Sentry directly
 * without it. Worth revisiting only if reports actually go missing.
 *
 * Source-map upload activates when `SENTRY_AUTH_TOKEN` is present; until then the
 * build simply skips it, so production stack traces will point at minified code.
 * That is the "readable stack traces" follow-up, not part of first-error setup.
 */
export default withSentryConfig(config, {
  org: "vertical-express",
  project: "javascript-nextjs",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  widenClientFileUpload: true,
  silent: !process.env.CI,
});
