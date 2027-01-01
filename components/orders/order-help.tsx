import { CONTACT } from "@/lib/data";

/** A delivered order's way to a person. No return window is stated: the owner has not set one. */
export function OrderHelp({ orderNo, status }: { orderNo: string; status: string }) {
  if (status !== "delivered") return null;
  return (
    <p className="rounded-2xl border border-line bg-white p-4 text-sm font-medium text-ink-700">
      Something missing, damaged or wrong?{" "}
      <a href={`mailto:${CONTACT.email}?subject=${encodeURIComponent(`Problem with order ${orderNo}`)}`} className="font-bold text-ink underline underline-offset-2">
        Email us about this order
      </a>
    </p>
  );
}
