"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

const MAX = 999;

/**
 * Minus, a number that can be typed, plus — one control for the cart and the
 * product page at every width.
 *
 * Trade quantities are large: 200 bags took 199 taps while the number was only
 * text. Typing is sent once, on Enter or when the field is left, so "200" is not
 * three orders of 2, 20 and 200; an empty or zero field goes back to what it
 * was, and minus stops at one, because removing a line has its own button and
 * must not happen by one tap too many or by clearing a field. Each button is at least 44 × 44 px.
 */
export function QuantityStepper({
  value,
  label,
  onChange,
  disabled = false,
  tone = "light",
  className,
}: {
  value: number;
  /** What is being counted, for assistive technology: "OPC 53 Cement, 50 kg". */
  label: string;
  onChange: (next: number) => void;
  disabled?: boolean;
  tone?: "light" | "dark";
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const typed = Number.parseInt(draft, 10);
    setDraft(null);
    if (Number.isFinite(typed) && typed >= 1 && typed !== value) onChange(Math.min(MAX, typed));
  };
  const button = cn(
    "grid size-11 shrink-0 cursor-pointer place-items-center transition-colors disabled:cursor-not-allowed disabled:opacity-40",
    tone === "dark" ? "hover:bg-white/15" : "hover:bg-neutral-200"
  );
  return (
    <div
      role="group"
      aria-label={`Quantity of ${label}`}
      className={cn(
        "inline-flex h-11 shrink-0 items-center overflow-hidden rounded-xl",
        tone === "dark" ? "bg-brand-deep text-white" : "border border-hairline-border bg-white text-ink",
        className
      )}
    >
      <button type="button" className={button} disabled={disabled || value <= 1} onClick={() => onChange(value - 1)} aria-label={`Decrease ${label}`}>
        <Minus className="size-4" aria-hidden />
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        enterKeyHint="done"
        aria-label={`Quantity of ${label}`}
        value={draft ?? String(value)}
        disabled={disabled}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 3))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setDraft(null);
          }
        }}
        className="h-full w-10 min-w-0 bg-transparent text-center text-base font-extrabold tabular-nums outline-none focus-visible:underline focus-visible:underline-offset-4"
      />
      <button type="button" className={button} disabled={disabled || value >= MAX} onClick={() => onChange(value + 1)} aria-label={`Increase ${label}`}>
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  );
}
