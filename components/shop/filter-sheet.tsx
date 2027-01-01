"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { SlidersHorizontal, X } from "lucide-react";
import { useDialogFocus } from "@/hooks/use-dialog-focus";
import type { CatalogFacets } from "@/lib/services/catalog";
import { FilterSidebar } from "@/components/shop/filter-sidebar";

/** Mobile bottom-sheet wrapper around the shared FilterSidebar. */
export function FilterSheet({ facets, activeCount }: { facets: CatalogFacets; activeCount: number }) {
  const [open, setOpen] = useState(false);
  const dialog = useDialogFocus<HTMLDivElement>(open, () => setOpen(false));

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="flex min-h-11 items-center gap-2 rounded-full border border-neutral-200 px-4 text-sm font-bold transition-colors hover:border-ink lg:hidden"
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        Filters
        {activeCount > 0 && (
          <span className="grid size-5 place-items-center rounded-full bg-brand text-[11px] font-extrabold text-ink">
            {activeCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <>
            <motion.button
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-ink/50 lg:hidden"
              onClick={() => setOpen(false)}
              aria-label="Close filters"
            />
            <motion.div
              ref={dialog}
              tabIndex={-1}
              aria-modal="true"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-2xl bg-white p-5 pb-8 shadow-card-hover lg:hidden"
              role="dialog"
              aria-label="Filters"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-extrabold">Filters</h2>
                <button
                  onClick={() => setOpen(false)}
                  className="grid size-11 cursor-pointer place-items-center rounded-full hover:bg-surface"
                  aria-label="Close"
                >
                  <X className="size-5" />
                </button>
              </div>
              <FilterSidebar facets={facets} />
              <button
                onClick={() => setOpen(false)}
                className="mt-6 w-full cursor-pointer rounded-full bg-ink py-3 text-sm font-extrabold uppercase tracking-widest text-white"
              >
                Show results
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
