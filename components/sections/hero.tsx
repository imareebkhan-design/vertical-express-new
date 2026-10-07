"use client";

import { HeroBanners } from "@/components/merchandising/hero-banners";

/* The pincode bar that sat under the banners repeated the header's own
   delivery-pincode control, so it went; the header is the one place to set it.
   No delivery time, slot, COD ceiling or seasonal lead time is stated here —
   none is set by the owner (ISS-054, ISS-057). */
export function Hero() {
  return (
    <section className="pt-6">
      {/* The banners carry the campaign copy (lib/merchandising/home.ts). The
          page's one h1 stays here, out of the carousel, so it does not rotate
          away or repeat per slide. */}
      <h1 className="sr-only">Building material delivered across Srinagar — Vertical Express</h1>
      <div className="mx-auto max-w-[1200px] px-6">
        <HeroBanners />
      </div>
    </section>
  );
}
