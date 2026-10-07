import React from "react";
import { CalendarDays, RefreshCw, PackageOpen } from "lucide-react";
import type { SpeedClass } from "@/components/ui/speed-chip";
import { storageGuidanceFor } from "@/lib/storage-guidance";

/**
 * What happens after you buy: how it arrives, what to do if it turns up wrong,
 * and — for the few categories that need it — how to store it.
 *
 * Only what is true today is printed. Nothing unsettled (batch codes, delivery
 * times, a return window) is shown as a promise or as a "to be confirmed" note;
 * each line is added when the owner sets it.
 */
export function PdpPromises({
  speed,
  categorySlug,
}: {
  speed: SpeedClass;
  /** Decides the storage line, which most categories do not get. */
  categorySlug: string;
}) {
  const storage = storageGuidanceFor(categorySlug);

  return (
    <div className="mt-[18px] rounded-[22px] bg-paper px-5 py-1.5 shadow-card">
      {/* Titled so the rows under the buy box read as one block. It was
          untitled, which left three rows floating under the buy box with
          nothing saying what they were collectively about. */}
      <p className="pt-3.5 text-[11px] font-extrabold uppercase tracking-[0.09em] text-ink-500">
        Delivery and returns
      </p>
      <Row
        icon={<CalendarDays className="size-[18px]" strokeWidth={1.7} aria-hidden />}
        title={speed === "scheduled" ? "Delivered by truck, to your gate" : "From our Srinagar store"}
      >
        {speed === "scheduled" ? (
          <>
            Unloaded at the gate. Mention stairs or a narrow lane in your site&rsquo;s access
            note.
          </>
        ) : (
          <>Small items go out separately from truck loads.</>
        )}
      </Row>

      <div className="h-px bg-line" />

      <Row
        icon={<RefreshCw className="size-[18px]" strokeWidth={1.7} aria-hidden />}
        title="Replacement for damage or wrong goods"
      >
        Report it at delivery.
      </Row>

      {/* Absent for most categories on purpose — see lib/storage-guidance.ts.
          A plausible line invented for a material nobody checked is the same
          failure as an invented delivery time in safer clothes. */}
      {storage && (
        <>
          <div className="h-px bg-line" />
          <Row
            icon={<PackageOpen className="size-[18px]" strokeWidth={1.7} aria-hidden />}
            title={storage.title}
          >
            {storage.detail}
          </Row>
        </>
      )}
    </div>
  );
}

function Row({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-[13px] py-3">
      <span className="mt-px flex-none text-ink-500">{icon}</span>
      <div>
        <p className="text-[13px] font-bold leading-[18px] text-ink">{title}</p>
        <p className="mt-[3px] text-[13px] font-medium leading-[18.5px] text-ink-700">{children}</p>
      </div>
    </div>
  );
}
