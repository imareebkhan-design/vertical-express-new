import Link from "next/link";
import { adminListServiceability } from "@/lib/services/admin/stock";
import { listServiceAreas, listServiceabilityAudit } from "@/lib/services/admin/serviceability-write";
import { ServiceAreas } from "@/components/admin/service-areas";
import { SETTING_KEYS, parseFlag, readSettings } from "@/lib/services/settings";
import { StatusChip } from "@/components/admin/status-chip";
import { PlaceholderValue } from "@/components/ui/placeholder-value";
import { getAdminUser } from "@/lib/services/admin/authz";

export const dynamic = "force-dynamic";

export default async function AdminServiceability() {
  /* Backstop for the layout gate: a request that renders only this page
     segment never ran app/admin/layout.tsx, so the page checks too. */
  if (!(await getAdminUser())) return null;
  const [{ warehouses }, cities, settings, history] = await Promise.all([
    adminListServiceability(),
    listServiceAreas(),
    readSettings(),
    listServiceabilityAudit(15),
  ]);
  const live = cities.filter((c) => c.isLive);
  const delivering = live.reduce((n, c) => n + c.included, 0);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[22px] font-extrabold tracking-tight">Service areas</h1>
        <p className="mt-0.5 text-[11px] font-semibold text-ink-500">
          Live in {live.length === 0 ? "no city" : live.map((c) => c.name).join(", ")} · delivering to {delivering}{" "}
          {delivering === 1 ? "pincode" : "pincodes"} · {warehouses.length}{" "}
          {warehouses.length === 1 ? "warehouse" : "warehouses"}
        </p>
      </div>

      <section className="rounded-panel bg-white p-4 shadow-card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-bold tracking-tight">Warehouses</h2>
          <Link href="/admin/warehouses" className="text-[12px] font-bold text-ink underline">
            Add or change
          </Link>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {warehouses.map((w) => (
            <li key={w.id} className="flex items-center gap-3 rounded-full bg-canvas px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-bold">{w.name}</p>
                <p className="text-[11px] font-semibold text-ink-500">
                  {w.city} · <span className="tabular-nums">{w.pincode}</span>
                </p>
              </div>
              <StatusChip tone={w.isActive ? "ok" : "neutral"}>
                {w.isActive ? "Active" : "Inactive"}
              </StatusChip>
            </li>
          ))}
        </ul>
      </section>

      <ServiceAreas
        cities={cities}
        /* Open ones first: the first is the form's default. A closed one stays listed for the excluded pincodes that still name it. */
        warehouses={[...warehouses]
          .sort((a, b) => Number(b.isActive) - Number(a.isActive))
          .map((w) => ({ id: w.id, name: w.isActive ? w.name : `${w.name} (switched off)` }))}
        codGloballyOff={!parseFlag(settings[SETTING_KEYS.codEnabled])}
      />

      {/*
        Recent changes. Editing this table changes what a customer is promised,
        so the question "who put the fee up, and when" has to be answerable from
        the screen rather than from a log aggregator. Each row records only the
        fields that actually moved.
      */}
      <section className="rounded-panel bg-white p-4 shadow-card">
        <h2 className="text-[15px] font-bold tracking-tight">Recent changes</h2>
        {history.length === 0 ? (
          <p className="mt-3 text-[12.5px] font-semibold text-ink-500">
            No changes recorded yet.
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {history.map((h) => {
              const after = (h.after ?? {}) as Record<string, unknown>;
              const before = (h.before ?? {}) as Record<string, unknown>;
              const fields = Object.keys(after).filter((k) => k !== "pincode" && k !== "city" && k !== "cityId");
              return (
                <li key={h.id} className="rounded-field bg-chip-soft p-3">
                  <p className="text-[12.5px] font-bold text-ink">
                    {String(after.pincode ?? after.city ?? "—")}{" "}
                    <span className="font-semibold text-ink-500">
                      {h.action.replace("serviceability.", "").replace("service_city.", "city ").replace("_", " ")}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11.5px] font-medium leading-[16px] text-ink-700">
                    {fields.length === 0
                      ? "added"
                      : fields
                          .map((k) => `${k}: ${String(before[k] ?? "—")} → ${String(after[k])}`)
                          .join(" · ")}
                  </p>
                  <p className="mt-0.5 text-[11px] font-semibold text-ink-500">
                    {h.createdAt.toLocaleString("en-IN", {
                      day: "numeric",
                      month: "short",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/*
        The two sections the artboard puts beside the pincode table. Neither has
        a model, and the artboard's own callout says why that matters more here
        than elsewhere: "If capacity here says the 11 AM – 2 PM slot is full,
        the checkout must stop offering it — otherwise we sell a slot we cannot
        serve." A screen that showed five slots with capacities would be
        describing an arrangement that does not exist, and checkout would keep
        selling all of them regardless.
      */}
      <section className="rounded-panel bg-white p-4 shadow-card">
        <h2 className="text-[15px] font-bold tracking-tight">Delivery slots</h2>
        <div className="mt-3 rounded-field bg-ops-info-tint p-3.5">
          <p className="text-[12.5px] font-bold text-ops-info">
            There are no slots, so nothing here can be full.
          </p>
          <p className="mt-1 text-[12px] font-medium leading-[17px] text-ops-info">
            Checkout does not offer a time window, and there is no model that could hold
            one. This is the screen that would have to make the customer&rsquo;s slot
            picker honest — a slot marked full here has to disappear from checkout, or we
            sell a delivery we cannot make. Until a shipment exists to occupy a slot,
            capacity has nothing to count.
          </p>
        </div>
        <dl className="mt-3 grid gap-2.5 sm:grid-cols-2">
          <Fact
            label="Needed first"
            value="A shipment model — slots count vehicles against loads, and neither is recorded"
          />
          <Fact
            label="Then"
            value="Per-slot capacity, an assigned vehicle, and a booking cut-off"
          />
        </dl>
      </section>

      <section className="rounded-panel bg-white p-4 shadow-card">
        <h2 className="text-[15px] font-bold tracking-tight">Seasonal rules</h2>
        <p className="mt-1 text-[12px] font-medium leading-[17px] text-ink-700">
          Srinagar winters genuinely stop heavy deliveries, and the season is the
          difference between a lead time that holds and one that does not. No rule is
          stored or applied — every order is quoted the same way in January as in July.
        </p>
        <dl className="mt-3 grid gap-2.5 sm:grid-cols-3">
          <Fact
            label="Window"
            value={
              <PlaceholderValue pending="the winter window needs last year's actual delivery dates, not the calendar">
                Not set
              </PlaceholderValue>
            }
          />
          <Fact
            label="Applies to"
            value={
              <PlaceholderValue pending="which materials are affected is the owner's to say — heavy loads from Jammu is the obvious candidate">
                Not set
              </PlaceholderValue>
            }
          />
          <Fact
            label="Lead time in window"
            value={
              <PlaceholderValue pending="needs last winter's delivery data; a guess here becomes a promise on a product page">
                Not set
              </PlaceholderValue>
            }
          />
        </dl>
        <p className="mt-3 text-[11.5px] font-medium leading-[16px] text-ink-500">
          The artboard sketches 1 December to 28 February with a five-to-seven day lead
          time and marks them as placeholders itself. They are not reproduced as values
          here: a window on this screen reads as a window in force, and the storefront
          would still ignore it.
        </p>
      </section>

      <p className="rounded-panel bg-ops-info-tint p-4 text-[12px] font-semibold leading-relaxed text-ops-info">
        This table is what the storefront uses to decide whether it can take an order, what
        it charges for delivery and whether cash is offered. Every change is recorded with
        who made it — that audit trail is what it was waiting on (ISS-015).
      </p>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-field bg-chip-soft p-3">
      <dt className="text-[10px] font-extrabold uppercase tracking-[0.09em] text-ink-500">
        {label}
      </dt>
      <dd className="mt-1 text-[12.5px] font-semibold leading-[17px] text-ink">{value}</dd>
    </div>
  );
}
