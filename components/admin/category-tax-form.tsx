"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/validators";

export type SetCategoryTax = (input: {
  slug: string;
  hsn: string;
  ratePct: string;
  confirmedBy: string;
  acceptWithdrawals: number;
}) => Promise<ActionResult<{ changed: boolean; reviewsWithdrawn: number }>>;

interface Props {
  category: { slug: string; name: string; tax: { hsn: string; ratePct: number } | null };
  setTax: SetCategoryTax;
  onClose: () => void;
}

/**
 * One category's HSN and GST rate. Changing them withdraws the price approvals
 * made at the old rate, so the server answers first with how many, and the
 * operator accepts that number before anything is saved.
 */
export function CategoryTaxForm({ category, setTax, onClose }: Props) {
  const [hsn, setHsn] = useState(category.tax?.hsn ?? "");
  const [ratePct, setRatePct] = useState(category.tax ? String(category.tax.ratePct) : "");
  const [confirmedBy, setConfirmedBy] = useState("");
  const [withdraws, setWithdraws] = useState(0);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const first = useRef<HTMLInputElement>(null);
  /* Opened from a row further down the page: bring the operator to it. */
  useEffect(() => first.current?.focus(), []);

  const edit = (apply: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setWithdraws(0);
    setMessage(null);
    apply(e.target.value);
  };

  const submit = () => {
    setMessage(null);
    start(async () => {
      const r = await setTax({ slug: category.slug, hsn, ratePct, confirmedBy, acceptWithdrawals: withdraws });
      if (r.ok) {
        const n = r.data.reviewsWithdrawn;
        setWithdraws(0);
        setConfirmedBy("");
        setMessage({
          ok: true,
          text: !r.data.changed
            ? "Confirmed. Nothing else changed."
            : n
              ? `Saved. Approve the price of ${n} product${n === 1 ? "" : "s"} again to put ${n === 1 ? "it" : "them"} back on sale.`
              : "Saved.",
        });
        return;
      }
      const reviews = (r.error.metadata as { reviews?: number } | undefined)?.reviews;
      if (reviews) setWithdraws(reviews);
      else setMessage({ ok: false, text: r.error.message });
    });
  };

  const field =
    "h-10 w-full rounded-field bg-chip-soft px-3.5 text-[13px] font-semibold text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ink";
  const label = "mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-ink-700";
  const hint = "mt-1 block text-[11px] text-ink-700";

  return (
    <form
      aria-label={`Tax for ${category.name}`}
      className="rounded-panel bg-white p-4 shadow-card"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-[13px] font-bold text-ink">Tax for {category.name}</p>
      <p className="mt-1 text-[12px] text-ink-700">
        Use the code and rate your accountant gave you. Customers pay the same price; this decides how much of it is recorded as GST.
        Orders already placed keep the rate they were sold at.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <label className="block">
            <span className={label}>HSN code</span>
            <input ref={first} value={hsn} onChange={edit(setHsn)} inputMode="numeric" required aria-describedby="tax-hsn-hint" className={field} />
          </label>
          <span id="tax-hsn-hint" className={hint}>4, 6 or 8 digits</span>
        </div>
        <div>
          <label className="block">
            <span className={label}>GST rate (%)</span>
            <input value={ratePct} onChange={edit(setRatePct)} inputMode="decimal" required aria-describedby="tax-rate-hint" className={field} />
          </label>
          <span id="tax-rate-hint" className={hint}>A number from 0 to 40, without the % sign</span>
        </div>
        <label className="block">
          <span className={label}>Confirmed by</span>
          <input value={confirmedBy} onChange={edit(setConfirmedBy)} maxLength={200} placeholder="Accountant's name and date" required className={field} />
        </label>
      </div>
      {withdraws > 0 && (
        <p role="alert" className="mt-2 rounded-field bg-ops-warn-tint p-2 text-[12px] font-semibold text-ops-warn">
          {withdraws} product{withdraws === 1 ? " has a price" : "s have prices"} approved at the old tax. Saving withdraws{" "}
          {withdraws === 1 ? "that approval" : "those approvals"}, so {withdraws === 1 ? "it" : "they"} cannot be sold until approved again.
          Nothing has been saved yet.
        </p>
      )}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={"mt-2 text-[12px] font-bold " + (message.ok ? "text-success" : "text-danger")}>
          {message.text}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={pending} className="h-10 rounded-field bg-ink px-4 text-[13px] font-bold text-white disabled:opacity-50">
          {pending ? "Saving…" : withdraws > 0 ? `Save and withdraw ${withdraws} approval${withdraws === 1 ? "" : "s"}` : "Save tax"}
        </button>
        <button type="button" onClick={onClose} className="h-10 rounded-field px-4 text-[13px] font-bold text-ink-700">
          Close
        </button>
      </div>
    </form>
  );
}
