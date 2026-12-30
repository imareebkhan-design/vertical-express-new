"use client";

import { useCallback, useState } from "react";

/**
 * Placing an order when the answer may be lost.
 *
 * A dropped connection made the server action reject, and the customer landed
 * on the site's error page not knowing whether they had ordered. Now the exact
 * request is kept — same idempotency key, address, method and total — and only
 * that same request can be sent again. The server answers a repeated key with
 * the order it already made, so a retry can never place a second one; and a
 * changed address or method is never sent under the old key, which would have
 * confirmed the first order as if it were the new choice. While a request is
 * unanswered (`unconfirmed`), the screen offers only: retry, or look at orders.
 */
export function usePlaceOrder<Input, Result>(placeOrder: (input: Input) => Promise<Result>) {
  const [unconfirmed, setUnconfirmed] = useState<Input | null>(null);
  /** The server's answer, or null when none arrived. */
  const place = useCallback(
    async (input: Input): Promise<Result | null> => {
      try {
        const result = await placeOrder(input);
        setUnconfirmed(null);
        return result;
      } catch {
        setUnconfirmed(input);
        return null;
      }
    },
    [placeOrder]
  );
  return { place, unconfirmed };
}
