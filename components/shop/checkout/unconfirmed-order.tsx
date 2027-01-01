import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPaise } from "@/lib/money";

/** Shown when "place order" got no answer: it may or may not have been placed. See `usePlaceOrder`. */
export function UnconfirmedOrder({ sent, addresses, retrying, onRetry }: {
  /** The request that got no answer, and the one "Try again" repeats. */
  sent: { addressId: string; paymentMethod: "cod" | "online"; expectedTotalPaise?: number };
  addresses: { id: string; line1: string; pincode: string }[];
  retrying: boolean;
  onRetry: () => void;
}) {
  const to = addresses.find((a) => a.id === sent.addressId);
  const order = [
    to && `to ${to.line1}, ${to.pincode}`,
    sent.paymentMethod === "cod" ? "cash on delivery" : "paying online",
    sent.expectedTotalPaise !== undefined && formatPaise(sent.expectedTotalPaise),
  ].filter(Boolean).join(" · ");
  return (
    <div role="alert" className="rounded-2xl border border-amber bg-amber-soft p-4 text-sm font-semibold leading-5 text-ink">
      <p className="font-extrabold">We couldn&rsquo;t confirm your order</p>
      <p className="mt-1">
        The connection dropped before we got an answer, so it may already be placed. Trying again is safe: it cannot place a
        second order.
      </p>
      <p className="mt-1">The order we sent: {order}.</p>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Button type="button" onClick={onRetry} disabled={retrying} className="min-h-11">
          {retrying ? <Loader2 className="size-4 animate-spin" aria-label="Checking" /> : "Try again"}
        </Button>
        <Link href="/account/orders" className="inline-flex min-h-11 items-center underline underline-offset-2">
          Check my orders
        </Link>
      </div>
    </div>
  );
}
