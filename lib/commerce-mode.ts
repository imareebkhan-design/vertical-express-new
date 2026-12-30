/**
 * How this deployment trades (owner decision, 31 Oct 2026: build a catalogue-
 * and-enquiries mode alongside the transactional one).
 *
 *   transactional — the shop takes orders and payments. The local default and the
 *                   only mode before this file existed; its production payment
 *                   checks are unchanged (`assertPaymentConfig`).
 *   catalogue     — browsing and enquiries only. The server refuses to place an
 *                   order or start a payment, for the website and the app alike.
 *                   Money that already moved is still handled: the Razorpay
 *                   webhook, a payment the customer already made, refunds and
 *                   admin order operations keep working.
 *
 * Set with COMMERCE_MODE. Anything else is refused at boot and treated as
 * closed at runtime: a typo must never open checkout.
 */

export type CommerceMode = "transactional" | "catalogue";

export class CommerceModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommerceModeError";
  }
}

export function commerceMode(): CommerceMode {
  const value = process.env.COMMERCE_MODE;
  if (value === undefined || value === "") {
    if (process.env.VE_DEPLOY_ENV === "production" || process.env.PAYMENT_GATEWAY === "razorpay-live") {
      throw new CommerceModeError("COMMERCE_MODE must be explicitly set for production or live payments.");
    }
    return "transactional";
  }
  if (value === "transactional" || value === "catalogue") return value;
  throw new CommerceModeError(`Invalid COMMERCE_MODE (expected "transactional" or "catalogue").`);
}

/** May this deployment place an order or start a payment? Fails closed. */
export function orderingOpen(): boolean {
  try {
    return commerceMode() === "transactional";
  } catch {
    return false;
  }
}

/** The thrown marker; `classifyPlaceOrderError` turns it into ORDERING_CLOSED. */
export const ORDERING_CLOSED = "ORDERING_CLOSED";

/* Owner wording, 1 Nov 2026. */
export const ORDERING_CLOSED_MESSAGE =
  "Online ordering isn’t available yet. Send an enquiry to confirm pricing, availability and delivery.";
