import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/safe-next";

/**
 * The last step of the way in is the address form itself. This route used to
 * draw its own: it said "We deliver to" any six digits and threw away the site
 * name and driver note on the way out.
 */
export default async function WelcomeSitePage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  redirect(`/account/addresses?add=1&next=${encodeURIComponent(safeNextPath(next))}`);
}
