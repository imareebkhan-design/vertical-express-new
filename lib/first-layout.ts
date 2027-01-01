import "server-only";
import { headers } from "next/headers";
import { looksLikePhone } from "@/lib/phone-request";

/**
 * The layout to put in the server's HTML for this request: true for the phone
 * one (ISS-120). Read once, in the root layout.
 *
 * Reading headers makes a page render per request. That costs nothing here:
 * the root layout already opts every page out of static rendering (`connection()`
 * in components/shop/category-nav-root.tsx), and such pages are sent
 * `private, no-store`, so no shared cache can hand one device's layout to
 * another. If pages are ever cached, this guess has to become part of the key.
 */
export async function requestIsPhone(): Promise<boolean> {
  const h = await headers();
  return looksLikePhone(h.get("sec-ch-ua-mobile"), h.get("user-agent"));
}
