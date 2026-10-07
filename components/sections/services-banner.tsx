import { ExternalLink } from "lucide-react";

export const SERVICES_SITE_URL = "https://verticalconstruction.in";

/** One quiet band on the home page pointing to the services site. */
export function ServicesBanner() {
  return (
    <section aria-labelledby="services-banner-heading" className="py-16">
      <div className="mx-auto max-w-[1200px] px-6">
        <div className="flex flex-col gap-6 rounded-[28px] bg-amber-soft p-8 sm:p-10 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2
              id="services-banner-heading"
              className="text-2xl font-extrabold tracking-[-0.025em] text-ink sm:text-[26px]"
            >
              Need an architect or contractor?
            </h2>
            <p className="mt-2 max-w-xl text-[14.5px] leading-[22px] font-medium text-ink-700">
              Book architects, contractors, electricians, plumbers and carpenters on our services site.
            </p>
          </div>

          <a
            href={SERVICES_SITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 flex-none items-center justify-center gap-2 rounded-full bg-ink px-8 text-[14px] font-bold text-white shadow-card transition-colors hover:bg-ink/90"
          >
            <span>Explore services</span>
            <ExternalLink className="size-4 text-white" aria-hidden />
          </a>
        </div>
      </div>
    </section>
  );
}
