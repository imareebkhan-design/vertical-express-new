"use client";

import { useRef, useState, useTransition } from "react";
import { StatusChip } from "@/components/admin/status-chip";
import type { ActionResult } from "@/lib/validators";
import { warehouseBlockers } from "@/lib/warehouse-use";

export interface WarehouseRow {
  id: string;
  name: string;
  city: string;
  pincode: string;
  isActive: boolean;
  use: { pincodes: number; unitsOnHand: number; openOrders: number; onlyStockedHere: number };
}

interface Props {
  warehouses: WarehouseRow[];
  save: (input: { id: string | null; name: string; city: string; pincode: string }) => Promise<ActionResult<{ id: string; created: boolean }>>;
  setActive: (input: { id: string; isActive: boolean }) => Promise<ActionResult<null>>;
}

const EMPTY = { name: "", city: "", pincode: "" };

/** Add, rename and switch warehouses. Switching off shows what is in the way before asking the server, which checks again. */
export function WarehousesManager({ warehouses, save, setActive }: Props) {
  const [draft, setDraft] = useState(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const nameBox = useRef<HTMLInputElement>(null);

  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const reset = () => {
    setEditing(null);
    setDraft(EMPTY);
  };
  const begin = (w: WarehouseRow) => {
    setMessage(null);
    setEditing(w.id);
    setDraft({ name: w.name, city: w.city, pincode: w.pincode });
    nameBox.current?.focus();
  };
  const submit = () => {
    setMessage(null);
    start(async () => {
      const r = await save({ id: editing, ...draft });
      setMessage(r.ok ? { ok: true, text: `${draft.name.trim()} ${r.data.created ? "added" : "saved"}.` } : { ok: false, text: r.error.message });
      if (r.ok) reset();
    });
  };
  const toggle = (w: WarehouseRow) => {
    setMessage(null);
    if (w.isActive && warehouseBlockers(w.use).length > 0) {
      setBlocked(blocked === w.id ? null : w.id);
      return;
    }
    setBlocked(null);
    start(async () => {
      const r = await setActive({ id: w.id, isActive: !w.isActive });
      setMessage(r.ok ? { ok: true, text: `${w.name} switched ${w.isActive ? "off" : "on"}.` } : { ok: false, text: r.error.message });
    });
  };

  const field =
    "h-10 w-full rounded-field bg-chip-soft px-3.5 text-[13px] font-semibold text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ink";
  const label = "mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-ink-700";
  const button = "h-9 rounded-field bg-chip px-3.5 text-[12px] font-bold text-ink disabled:opacity-50";

  return (
    <>
      <form
        aria-label={editing ? "Edit warehouse" : "Add a warehouse"}
        className="rounded-panel bg-white p-4 shadow-card"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="text-[13px] font-bold text-ink">{editing ? "Edit warehouse" : "Add a warehouse"}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className={label}>Name</span>
            <input ref={nameBox} value={draft.name} onChange={set("name")} maxLength={80} required className={field} />
          </label>
          <label className="block">
            <span className={label}>City</span>
            <input value={draft.city} onChange={set("city")} maxLength={60} required className={field} />
          </label>
          <label className="block">
            <span className={label}>Pincode</span>
            <input value={draft.pincode} onChange={set("pincode")} inputMode="numeric" maxLength={6} required className={field} />
          </label>
        </div>
        {message && (
          <p role={message.ok ? "status" : "alert"} className={"mt-2 text-[12px] font-bold " + (message.ok ? "text-success" : "text-danger")}>
            {message.text}
          </p>
        )}
        <div className="mt-3 flex gap-2">
          <button type="submit" disabled={pending} className="h-10 rounded-field bg-ink px-4 text-[13px] font-bold text-white disabled:opacity-50">
            {pending ? "Saving…" : editing ? "Save changes" : "Add warehouse"}
          </button>
          {editing && (
            <button type="button" onClick={reset} className="h-10 rounded-field px-4 text-[13px] font-bold text-ink-700">
              Cancel
            </button>
          )}
        </div>
      </form>

      <ul className="grid gap-3 lg:grid-cols-2">
        {warehouses.map((w) => (
          <li key={w.id} className="rounded-panel bg-white p-4 shadow-card">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-[14px] font-bold text-ink">{w.name}</h2>
                <p className="text-[12px] font-semibold text-ink-700">
                  {w.city} · <span className="tabular-nums">{w.pincode}</span>
                </p>
              </div>
              <StatusChip tone={w.isActive ? "ok" : "neutral"} className={w.isActive ? undefined : "text-ink-700"}>{w.isActive ? "Active" : "Switched off"}</StatusChip>
            </div>
            <p className="mt-2 text-[12px] font-semibold tabular-nums text-ink-700">
              Units: {w.use.unitsOnHand} · Delivery pincodes: {w.use.pincodes} · Open orders: {w.use.openOrders}
            </p>
            {blocked === w.id && (
              <div role="alert" className="mt-2 rounded-field bg-ops-warn-tint p-2 text-[12px] font-semibold text-ops-warn">
                <p>It cannot be switched off yet:</p>
                <ul className="ml-4 list-disc">
                  {warehouseBlockers(w.use).map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => begin(w)} disabled={pending} aria-label={`Edit ${w.name}`} className={button}>
                Edit
              </button>
              <button
                type="button"
                onClick={() => toggle(w)}
                disabled={pending}
                aria-label={`Switch ${w.isActive ? "off" : "on"} ${w.name}`}
                className={button}
              >
                {w.isActive ? "Switch off" : "Switch on"}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
