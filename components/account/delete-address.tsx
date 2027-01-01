"use client";

import { useState } from "react";
import { removeAddress } from "@/actions/address";
import { cn } from "@/lib/utils";

/**
 * Delete, then confirm in place. It used to delete on the first tap, beside
 * Edit, with no way back, and a failure said nothing.
 */
export function DeleteAddress({ id, name, onDeleted, className }: { id: string; name: string; onDeleted: () => void; className?: string }) {
  const [step, setStep] = useState<"idle" | "confirm" | "deleting" | "failed">("idle");
  const button = "min-h-11 px-2 text-xs font-bold hover:underline disabled:opacity-50";

  if (step === "idle") {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); setStep("confirm"); }} aria-label={`Delete ${name}`} className={cn(button, "text-danger", className)}>
        Delete
      </button>
    );
  }
  const remove = async () => {
    setStep("deleting");
    const res = await removeAddress(id).catch(() => null);
    if (res?.ok) onDeleted();
    else setStep("failed");
  };
  return (
    <div role="group" aria-label={`Delete ${name}?`} onClick={(e) => e.stopPropagation()} className={cn("flex flex-wrap items-center gap-x-1", className)}>
      <span role="status" className="text-xs font-bold text-ink">{step === "failed" ? "Could not delete it." : "Delete this address?"}</span>
      <button type="button" autoFocus onClick={() => setStep("idle")} disabled={step === "deleting"} className={cn(button, "text-ink")}>Keep</button>
      <button type="button" onClick={remove} disabled={step === "deleting"} className={cn(button, "text-danger")}>{step === "deleting" ? "Deleting…" : step === "failed" ? "Try again" : "Delete"}</button>
    </div>
  );
}
