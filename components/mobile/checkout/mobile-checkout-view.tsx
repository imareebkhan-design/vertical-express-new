"use client";

import { generateIdempotencyKey } from "@/lib/idempotency-key";
import { UnpinnedAddressNotice, hasMapPin } from "@/components/location/unpinned-address-notice";
import { checkoutTimeoutSeconds, PAYMENT_WINDOW_CLOSED_MESSAGE } from "@/lib/payment-window";
import React, { useState, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  MapPin,
  Plus,
  Tag,
  Loader2,
  AlertCircle,
  Check,
  CreditCard,
  Building,
} from "lucide-react";
import { useCart } from "@/hooks/use-cart";
import { useDeliveryPincode } from "@/hooks/use-delivery-pincode";
import { formatPaise } from "@/lib/money";
import { CheckoutSummaryLines } from "@/components/shop/checkout/summary-lines";
import { triggerHaptic } from "@/lib/native/haptics";
import type { AddressFormValues } from "@/components/account/address-form";
import { saveAddress } from "@/actions/address";
import { getCheckoutTotals, placeOrder, confirmRazorpayPayment, validateCoupon } from "@/actions/checkout";
import { checkPaymentStatus } from "@/actions/orders";
import { BottomSheetLayout } from "../bottom-sheet-layout";
import { DeleteAddress } from "@/components/account/delete-address";
import { cn } from "@/lib/utils";
import { AddressLocation } from "@/components/location/address-location";
import { pinnedFromAddress, pinnedFromPlace, placeFromPin, STATE_FROM_PINCODE_NOTE, withPinnedLocation, type PinnedLocation } from "@/lib/location/address-pin";
import { groupCartByShipment } from "@/lib/cart-shipments";
import { ExpressChoice } from "@/components/shop/checkout/express-choice";
import { ShipmentReview } from "@/components/shop/checkout/shipment-review";
import { quoteShort } from "@/lib/order-display";
import { CodSplitNotice } from "@/components/shop/cod-split-notice";
import { CouponRevisedNotice } from "@/components/shop/checkout/coupon-revised-notice";
import { useCheckoutAddressSelection } from "@/components/shop/use-checkout-address";
import { DeliveringTo, PinBadge, RequestedAddressMissing } from "@/components/shop/checkout/delivering-to";
import { QuotePending } from "@/components/mobile/checkout/quote-pending";
import { useCheckoutQuote, QUOTE_NOT_CURRENT, cartKeyOf } from "@/components/shop/checkout/use-checkout-quote";
import { StockShortfall } from "@/components/shop/stock-shortfall";
import { CartNoticeBar } from "@/components/shop/cart-notice";
import { CartLoading } from "@/components/shop/cart-loading";
import { CartLoadError } from "@/components/shop/cart-load-error";
import { EmptyState } from "@/components/shop/empty-state";
import { usePlaceOrder } from "@/components/shop/checkout/use-place-order";
import { UnconfirmedOrder } from "@/components/shop/checkout/unconfirmed-order";
import { loadRazorpayScript, PAYMENT_WINDOW_UNAVAILABLE_MESSAGE } from "@/lib/razorpay-script";
import { couponRevisionFromPlaceError, couponRevisionFromQuote, type CouponRevision } from "@/lib/coupon-refusal";
import { needsRequote } from "@/lib/checkout-errors";
import { PaymentStatusNotice } from "@/components/shop/payment-status-notice";
import type { PaymentStateName } from "@/lib/payment-status-copy";

interface MobileCheckoutViewProps {
  initialAddresses: (AddressFormValues & { id: string })[];
  email: string | null;
}

const LABEL_DISPLAY: Record<string, string> = {
  site: "Site",
  office: "Work",
  home: "Home",
  other: "Other",
};

export function MobileCheckoutView({ initialAddresses, email }: MobileCheckoutViewProps) {
  const router = useRouter();
  const { summary, loaded, loadFailed, refresh, saving, updateItem, removeItem } = useCart();
  const { place, unconfirmed } = usePlaceOrder(placeOrder);

  // Local state for address lists
  const [addresses, setAddresses] = useState(initialAddresses);
  /* One rule with the desktop layout, kept in `?address=`: this used to start
     on the default whatever the URL said, so coming back from adding an address
     dropped it, and a reload or a switch to the desktop layout reset the pick
     (use-checkout-address.ts). */
  const { addressId: chosenAddressId, select: selectAddress, requestedMissing } = useCheckoutAddressSelection(addresses);
  const selectedAddressId = chosenAddressId || null;
  const setSelectedAddressId = (id: string | null) => selectAddress(id ?? "");

  // Totals & Placing states
  const [error, setError] = useState<string | null>(null);
  /* Set when Checkout closed or its callback could not be verified: the server
     (checkPaymentStatus) says what happened, never the browser. */
  const [paymentCheck, setPaymentCheck] = useState<{ orderNo: string; initial: PaymentStateName | null } | null>(null);
  const rzOpen = useRef(false); // one Razorpay window at a time
  const [placing, startPlacing] = useTransition();
  /* E8: bumped when placement is refused because the cart moved, so the quote
     is asked again even if the lines on screen look the same. */
  const [requote, setRequote] = useState(0);

  // Address Editor states
  const [isAddressFormOpen, setIsAddressFormOpen] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addressForm, setAddressForm] = useState<AddressFormValues>({
    label: "site",
    name: "",
    phone: "",
    line1: "",
    line2: "",
    landmark: "",
    city: "",
    state: "",
    pincode: "",
    isDefault: false,
  });
  const [addressFormError, setAddressFormError] = useState<string | null>(null);
  const [savingAddress, startSavingAddress] = useTransition();

  /* Asked for only when the account has none — a phone sign-in carries no
     email, and the confirmation has nowhere to go without one. */
  const [contactEmail, setContactEmail] = useState("");

  // Coupons states
  const [couponCode, setCouponCode] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [couponMsg, setCouponMsg] = useState<{ text: string; success: boolean } | null>(null);
  /* E6: a coupon that stopped qualifying — shown until the customer acts again. */
  const [couponRevision, setCouponRevision] = useState<CouponRevision | null>(null);
  const shownTotalRef = useRef<number | null>(null);

  // Payments states
  const [paymentMethod, setPaymentMethod] = useState<"cod" | "online">("online");
  /* The express choice (W-B1-G1) — the desktop checkout's question. Re-priced
     on change because the fee is part of what is owed; the server re-resolves
     whether express is on offer when the order is placed. */
  const [wantsExpress, setWantsExpress] = useState(false);

  // Idempotency key stable for retry
  const idempotencyKey = useRef<string>(generateIdempotencyKey());

  const selected = addresses.find((a) => a.id === selectedAddressId);
  const { pincode: chosenPincode, city: chosenCity, place: chosenPlace } = useDeliveryPincode();
  /* The map half of the address (see lib/location/address-pin.ts); `manual` is the no-map escape hatch. */
  const [pinned, setPinned] = useState<PinnedLocation | null>(null);
  const [manual, setManual] = useState(false);
  /* A new pin re-fills city and state from the new place; the customer can still correct them. */
  const choosePin = (pin: PinnedLocation | null) => {
    setPinned(pin);
    if (pin) setAddressForm((prev) => ({ ...prev, ...placeFromPin(pin) }));
  };

  /* ISS-081: `totals` answers exactly the address, coupon and delivery choice
     on screen, or is null — the moment any of them changes, until the server
     answers the new ones. With no current totals the bottom bar (amount and
     button) is not shown, and the Order Summary says why (QuotePending). A
     slower answer for an earlier choice can never replace a newer one. */
  const {
    quote: totals,
    status: quoteStatus,
    failure: quoteFailure,
    canSubmit,
  } = useCheckoutQuote(
    {
      addressId: selectedAddressId,
      pincode: selected?.pincode ?? null,
      couponCode: appliedCoupon,
      wantsExpress,
      cartKey: `${cartKeyOf(summary.lines)}#${requote}`,
      hold: saving || !loaded,
    },
    getCheckoutTotals,
    (fresh, answered) => {
      /* The total is current again: a "being updated" notice no longer applies. */
      setError((e) => (e === QUOTE_NOT_CURRENT ? null : e));
      /* The server re-checked the applied coupon and it no longer qualifies
         (e.g. the basket changed): these totals are without it. Say so and
         stop sending it, rather than keep showing "applied". */
      /* Not while something is short: that quote prices only what this address
         can have, so falling under a coupon's minimum may be temporary. */
      const revised = fresh.unavailableItems.length > 0 ? null : couponRevisionFromQuote(fresh, answered.couponCode, shownTotalRef.current);
      if (revised) {
        setCouponRevision(revised);
        setAppliedCoupon(null);
        setCouponMsg(null);
      }
    }
  );
  /* The warehouse serving this address cannot supply every line in full (the
     quote says which, and how many it has). The customer decides for each line
     or picks another address; until then there is no amount to pay. */
  const short = totals?.serviceable ? totals.unavailableItems : [];
  const payable = totals !== null && short.length === 0;
  /* Cash was chosen and is not allowed for this order. The customer picks again; it is never switched for them. */
  const codLost = paymentMethod === "cod" && !!totals && !totals.codAllowed;
  /* The basket as this address can have it: the cart on its own judges stock at
     the default site, which may be served from another store. */
  const lines = (totals?.lines ?? summary.lines).filter((l) => l.inStock);

  /* The same split the cart shows and the order is placed with — one rule, in
     lib/shipment-plan.ts, including the express run the current quote grants
     (E7). Used by the COD option to say how many drivers the customer will
     actually be paying. */
  const standardShipments = groupCartByShipment(lines);
  const shipments = groupCartByShipment(lines, totals?.expressChosen ? totals.express.eligibleVariantIds : []);

  /* A new choice clears the last placement error, as re-quoting always did. */
  useEffect(() => {
    setError(null);
  }, [selectedAddressId, appliedCoupon, wantsExpress]);

  useEffect(() => {
    if (totals && totals.unavailableItems.length === 0) shownTotalRef.current = totals.totalPaise;
  }, [totals]);

  // Launch Razorpay gateway window
  const openRazorpay = async (
    orderNo: string,
    rzp: { orderId: string; amountPaise: number; keyId: string; payBy?: string | null; payWithinSeconds?: number | null }
  ) => {
    const timeout = checkoutTimeoutSeconds(rzp);
    if (timeout === "closed") {
      setError(PAYMENT_WINDOW_CLOSED_MESSAGE);
      return;
    }
    /* The order exists by now. A blocked or failed script must leave the
       customer with their order and a way to pay it — not an endless spinner,
       and not "try placing again" with an empty cart. Same as desktop. */
    const windowUnavailable = () => {
      setError(PAYMENT_WINDOW_UNAVAILABLE_MESSAGE);
      setPaymentCheck({ orderNo, initial: null });
    };
    try {
      await loadRazorpayScript();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Razorpay = (window as any).Razorpay;
      if (!Razorpay) {
        windowUnavailable();
        return;
      }

      const options = {
        key: rzp.keyId,
        amount: rzp.amountPaise,
        currency: "INR",
        name: "Vertical Express",
        order_id: rzp.orderId,
        /* Closes Checkout before the order's payment window does (lib/payment-window.ts). */
        ...(timeout !== null ? { timeout } : {}),
        prefill: { email: email ?? undefined },
        theme: { color: "#EDAF1C" },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        handler: async (response: any) => {
          triggerHaptic("medium");
          const confirm = await confirmRazorpayPayment({
            orderNo,
            razorpayOrderId: rzp.orderId,
            razorpayPaymentId: response.razorpay_payment_id,
            signature: response.razorpay_signature,
          }).catch(() => null);

          rzOpen.current = false;
          if (!confirm?.ok) {
            setPaymentCheck({ orderNo, initial: null }); // unverified is not unpaid
            return;
          }
          await refresh();
          router.push(`/checkout/confirmation/${orderNo}`);
        },
        modal: {
          ondismiss: () => {
            rzOpen.current = false;
            setPaymentCheck({ orderNo, initial: null });
          },
        },
      };

      const rz = new Razorpay(options);
      rzOpen.current = true;
      rz.open();
    } catch {
      rzOpen.current = false;
      windowUnavailable();
    }
  };

  // place order handler
  const handlePlaceOrder = () => {
    if (!payable || saving || unconfirmed) return;
    setError(null);
    setCouponRevision(null);
    if (!selectedAddressId) {
      setError("Please select a delivery address");
      return;
    }
    /* The button is hidden or disabled then too; this holds even if pressed anyway. */
    if (!canSubmit) {
      setError(QUOTE_NOT_CURRENT);
      return;
    }
    if (codLost) {
      setError("Cash on delivery isn't available right now");
      return;
    }

    triggerHaptic("medium");
    send({
        addressId: selectedAddressId,
        paymentMethod,
        idempotencyKey: idempotencyKey.current,
        /* This screen applies a coupon and shows the discounted total, and
           then placed the order without it — so the customer saw one price
           and was charged another. That is ISS-011, which was fixed on the
           desktop view and left here, on the surface this market actually
           uses. The server re-validates the code; the client is still never
           trusted for the discount itself. */
        couponCode: appliedCoupon,
        wantsExpress,
        /* Nothing reaches a phone-only customer otherwise: no account email,
           and no SMS channel yet. */
        contactEmail: email ? null : contactEmail.trim() || null,
        /* E8: checked, never charged — refused if the cart moved since this quote. */
        expectedTotalPaise: totals?.totalPaise,
    });
  };

  const send = (input: Parameters<typeof placeOrder>[0]) => {
    startPlacing(async () => {
      const res = await place(input);
      if (!res) return;
      if (!res.ok) {
        /* E6: the coupon no longer qualifies. Nothing was placed or charged.
           Drop it and re-quote — the bottom bar disappears until the fresh
           total is back, so nothing can be placed at the old figure — then show
           old vs new and wait for the customer to press the button again. */
        const revision = couponRevisionFromPlaceError(res.error, totals?.totalPaise ?? null);
        if (revision && appliedCoupon) {
          setCouponRevision(revision);
          setAppliedCoupon(null);
          setCouponCode("");
          setCouponMsg(null);
          return;
        }
        /* E8: the cart changed elsewhere (another tab, a sign-in merge, stock)
           since this total. Nothing was placed. Re-read the cart and re-quote;
           the bottom bar is hidden until the new total is back. */
        if (needsRequote(res.error)) {
          setError(res.error.message);
          setRequote((n) => n + 1);
          await refresh();
          return;
        }
        setError(res.error.message);
        return;
      }

      // If Razorpay gateway returned details, open online payment overlay
      /* A replay whose payment may already be on its way: no Checkout, no confirmation. */
      if (!res.data.razorpay && res.data.paymentState && res.data.paymentState !== "unpaid" && res.data.paymentState !== "failed") {
        setPaymentCheck({ orderNo: res.data.orderNo, initial: res.data.paymentState });
        return;
      }
      if (res.data.razorpay?.orderId && res.data.razorpay.keyId) {
        await openRazorpay(res.data.orderNo, res.data.razorpay);
        return;
      }

      // COD path / Dummy settlement
      await refresh();
      router.push(`/checkout/confirmation/${res.data.orderNo}`);
    });
  };

  // Coupons
  const handleApplyCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponCode.trim() || !selected) return;
    setCouponMsg(null);
    setCouponRevision(null);
    triggerHaptic("light");

    const res = await validateCoupon(couponCode.trim(), selected.pincode);
    if (!res.ok) {
      setCouponMsg({ text: res.error.message, success: false });
      return;
    }

    /* Only validated here: the total comes from the quote for the new inputs
       (which also carries the delivery choice — this answer does not). */
    setAppliedCoupon(couponCode.trim());
    setCouponMsg({ text: "Coupon applied successfully!", success: true });
    setCouponCode("");
  };

  const handleRemoveCoupon = () => {
    triggerHaptic("light");
    setAppliedCoupon(null);
    setCouponMsg(null);
    setCouponCode("");
  };

  // Address Sheets triggers
  const openAddAddressSheet = () => {
    triggerHaptic("light");
    const startPin = pinnedFromPlace(chosenPlace, chosenPincode, chosenCity);
    setAddressFormError(null);
    setEditingAddressId(null);
    setAddressForm({
      label: "site",
      name: "",
      phone: "",
      line1: "",
      line2: "",
      landmark: "",
      city: placeFromPin(startPin).city ?? "",
      state: placeFromPin(startPin).state ?? "",
      /* Never a pincode the customer did not give us (W-13): their selected
         site's, else the one they confirmed for delivery, else empty. */
      pincode: selected?.pincode || chosenPincode || "",
      isDefault: false,
    });
    setPinned(startPin);
    setManual(false);
    setIsAddressFormOpen(true);
  };

  /* `pinFirst`: from "Add a map pin" — open on the location picker even for an
     address saved without coordinates (which otherwise opens in manual mode). */
  const openEditAddressSheet = (addr: AddressFormValues & { id: string }, opts: { pinFirst?: boolean } = {}) => {
    triggerHaptic("light");
    setAddressFormError(null);
    setEditingAddressId(addr.id);
    setAddressForm({
      label: addr.label,
      name: addr.name,
      phone: addr.phone,
      line1: addr.line1,
      line2: addr.line2 || "",
      landmark: addr.landmark || "",
      accessNote: addr.accessNote || "",
      city: addr.city,
      state: addr.state,
      pincode: addr.pincode,
      isDefault: addr.isDefault,
    });
    const pin = pinnedFromAddress(addr);
    setPinned(pin);
    setManual(pin === null && !opts.pinFirst);
    setIsAddressFormOpen(true);
  };

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAddressFormError(null);

    if (!manual && !pinned) {
      setAddressFormError("Set the delivery location first, or enter the address without the map.");
      return;
    }
    if (manual && addressForm.pincode.length !== 6) {
      setAddressFormError("Please enter a valid 6-digit pincode");
      return;
    }
    const payload = manual || !pinned ? { ...addressForm, latitude: null, longitude: null, placeId: null } : withPinnedLocation(addressForm, pinned);

    triggerHaptic("medium");
    startSavingAddress(async () => {
      const res = await saveAddress(payload, editingAddressId || undefined);
      if (!res.ok) {
        setAddressFormError(res.error.message);
        return;
      }

      // Reload local address list
      // Next.js server actions revalidatePath('/checkout') updates route, but we sync locally to avoid reload latency
      const savedAddress = {
        id: res.data.id,
        ...payload,
      };

      setAddresses((prev) => {
        let updated;
        if (editingAddressId) {
          updated = prev.map((a) => (a.id === editingAddressId ? savedAddress : a));
        } else {
          updated = [...prev, savedAddress];
        }
        // Sync default states
        if (payload.isDefault) {
          updated = updated.map((a) => (a.id === savedAddress.id ? a : { ...a, isDefault: false }));
        }
        return updated;
      });

      setSelectedAddressId(savedAddress.id);
      setIsAddressFormOpen(false);
      triggerHaptic("light");
    });
  };

  if (loaded && summary.lines.length === 0 && !placing && !paymentCheck && !unconfirmed) {
    return (
      <div className="min-h-screen bg-surface p-4 pt-[calc(env(safe-area-inset-top,12px)+24px)]">
        <EmptyState
          title="Your cart is empty"
          caption="Add materials to your cart, then come back here to choose a site and pay."
          actionLabel="Start shopping"
          actionHref="/categories"
        />
      </div>
    );
  }

  return (
    /* pb-52: room for the fixed pay bar, which now also says where the order
       goes; at pb-36 the last section could sit under it on a small phone. */
    <div className="relative flex flex-col min-h-screen bg-surface pb-52 overflow-x-hidden">
      {/* Sticky Native Header */}
      <div className="native-header sticky top-0 z-30 flex items-center gap-3 border-b border-mist/20 bg-surface/95 px-4 pb-3 pt-[calc(env(safe-area-inset-top,12px)+6px)] backdrop-blur-md shadow-xs">
        <button
          onClick={() => {
            triggerHaptic("light");
            router.back();
          }}
          aria-label="Back"
          className="flex size-11 items-center justify-center rounded-full bg-mist/20 text-ink active:bg-mist/35"
        >
          <ArrowLeft className="size-4.5" />
        </button>
        <h1 className="text-base font-extrabold text-ink leading-none">Checkout Details</h1>
      </div>

      <div className="p-4 space-y-4">
        {/* Error Banner */}
        {paymentCheck && (
          <PaymentStatusNotice
            key={paymentCheck.orderNo}
            orderNo={paymentCheck.orderNo}
            check={checkPaymentStatus}
            initialState={paymentCheck.initial}
            onPaid={() => {
              void refresh();
              router.push(`/checkout/confirmation/${paymentCheck.orderNo}`);
            }}
            onPay={() => router.push(`/account/orders/${paymentCheck.orderNo}`)}
            orderHref={`/account/orders/${paymentCheck.orderNo}`}
          />
        )}
        {error && (
          <div role="alert" className="flex items-center gap-2 rounded-2xl bg-danger/10 p-4 text-xs font-bold text-danger">
            <AlertCircle className="size-4.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <CartNoticeBar />
        {unconfirmed && !paymentCheck && <UnconfirmedOrder sent={unconfirmed} addresses={addresses} retrying={placing} onRetry={() => send(unconfirmed)} />}

        {/* While an order is unanswered nothing below may change: "Try again" sends that order, so the screen must keep showing it. */}
        <div className={cn("space-y-4", unconfirmed && "opacity-60")} inert={!!unconfirmed}>
        {!loaded && (loadFailed ? <CartLoadError onRetry={refresh} /> : <CartLoading />)}

        {/* Without this a phone-only customer places an order and hears nothing
            back: the account has no email, and there is no SMS channel yet.
            Optional — an order must never be blocked on it. */}
        {!email && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs">
            <label
              htmlFor="m-contact-email"
              className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70"
            >
              Email for your receipt <span className="text-ink/70">(optional)</span>
            </label>
            <input
              id="m-contact-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              className="mt-2 h-11 w-full rounded-xl border border-mist/30 bg-white px-3 text-sm font-semibold text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
            />
            <p className="mt-2 text-xs font-semibold leading-[14px] text-ink/70">
              We do not send SMS yet. Leave it blank and your order is still placed — you will
              find it under My Orders.
            </p>
          </div>
        )}

        {/* Addresses Picker */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70">
              Delivery Address
            </h3>
            <button
              onClick={openAddAddressSheet}
              className="flex min-h-11 items-center gap-1 text-xs font-extrabold text-brand-deep hover:underline"
            >
              <Plus className="size-3" /> Add Address
            </button>
          </div>

          {addresses.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-mist/30 p-8 text-center text-xs font-bold text-ink/70 bg-white">
              No addresses saved. Add an address to continue.
            </div>
          ) : (
            <div className="space-y-2" role="radiogroup" aria-label="Delivery address">
              {requestedMissing && <RequestedAddressMissing />}
              {addresses.map((addr) => {
                const isSelected = selectedAddressId === addr.id;
                const choose = () => {
                  triggerHaptic("light");
                  setSelectedAddressId(addr.id);
                };
                return (
                  <div
                    key={addr.id}
                    className={cn(
                      "rounded-2xl border p-4 transition-all",
                      isSelected
                        ? "border-brand-deep bg-brand-deep/5 shadow-xs"
                        : "border-mist/25 bg-white"
                    )}
                  >
                    {/* Edit and Delete sit beside the choice, not inside it: a radio
                        may not contain other controls. */}
                    <div
                      role="radio"
                      aria-checked={isSelected}
                      tabIndex={0}
                      onClick={choose}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          choose();
                        }
                      }}
                      className="flex cursor-pointer gap-3 text-left"
                    >
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-mist/20 text-ink/65">
                      <MapPin className="size-4.5" aria-hidden />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-ink capitalize">
                          {addr.label} · {addr.name}
                        </span>
                        {addr.isDefault && (
                          <span className="rounded-md bg-mist/20 px-1 py-0.5 text-[11px] font-extrabold uppercase text-ink/70 leading-none">
                            Default
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-ink/70 mt-1 leading-snug">
                        {addr.line1}
                        {addr.line2 ? `, ${addr.line2}` : ""}, {addr.city}, {addr.state} — {addr.pincode}
                        <br />
                        Phone: {addr.phone}
                      </p>
                      <PinBadge address={addr} className="mt-1.5" />
                    </div>
                    </div>
                      <div className="ml-12 mt-3 flex gap-3 border-t border-mist/10 pt-1">
                        <button
                          type="button"
                          onClick={() => openEditAddressSheet(addr)}
                          aria-label={`Edit address for ${addr.name}`}
                          className="min-h-11 min-w-11 text-left text-xs font-bold text-brand-deep hover:underline"
                        >
                          Edit
                        </button>
                        <DeleteAddress
                          id={addr.id}
                          name={addr.name}
                          onDeleted={() => {
                            setAddresses((prev) => prev.filter((a) => a.id !== addr.id));
                            if (selectedAddressId === addr.id) setSelectedAddressId(null);
                          }}
                        />
                      </div>
                  </div>
                );
              })}
            </div>
          )}
          {selected && !hasMapPin(selected) && (
            <UnpinnedAddressNotice
              action={
                <button type="button" onClick={() => openEditAddressSheet(selected, { pinFirst: true })} className="font-bold underline underline-offset-2">
                  Add a map pin
                </button>
              }
            />
          )}
        </div>

        <div id="items-to-choose" className="scroll-mt-24 empty:hidden">
          <StockShortfall
            items={short}
            heading={`Not all of this can be delivered to ${selected?.pincode ?? "this address"}`}
            hint="Choose for each item, or pick another address. Nothing has been placed."
            busy={saving}
            onOrderAvailable={(id, qty) => updateItem(id, qty, selected?.pincode)}
            onRemove={removeItem}
          />
        </div>

        {/* How fast, then how it travels — the desktop checkout's steps 2 and
            3, which the phone never had (W-B1-G1). Same components, same words. */}
        {selected && totals && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs">
            <h3 className="mb-3 text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
              How fast
            </h3>
            <ExpressChoice
              express={totals.express}
              wantsExpress={wantsExpress}
              onChange={setWantsExpress}
              lineCount={lines.length}
              standardShipments={standardShipments.length}
            />
          </div>
        )}

        {shipments.length > 0 && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">Your shipments</h3>
              <Link href="/cart" className="inline-flex min-h-11 items-center text-[13px] font-bold text-ink underline underline-offset-2">
                Edit cart
              </Link>
            </div>
            <ShipmentReview shipments={shipments} />
          </div>
        )}

                {/* Coupons experience */}
        {selected && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs space-y-3">
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
              Apply Coupons
            </h3>

            {appliedCoupon ? (
              <div className="flex items-center justify-between rounded-xl bg-brand-deep/10 border border-brand/25 p-3">
                <div className="flex items-center gap-2">
                  <Tag className="size-4 text-brand-deep" />
                  <span className="text-xs font-extrabold text-brand-deep uppercase">
                    {appliedCoupon} Applied
                  </span>
                </div>
                <button
                  onClick={handleRemoveCoupon}
                  className="min-h-11 px-2 text-xs font-bold text-danger hover:underline"
                >
                  Remove
                </button>
              </div>
            ) : (
              <form onSubmit={handleApplyCoupon} className="flex gap-2">
                <input
                  type="text"
                  placeholder="Enter coupon code"
                  aria-label="Coupon code"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  className="flex-1 rounded-xl border border-mist/20 bg-surface p-3 text-xs font-bold text-ink outline-none focus:border-brand-deep placeholder:text-ink-500"
                />
                <button
                  type="submit"
                  disabled={!couponCode.trim()}
                  className="rounded-xl bg-brand-deep px-5 py-3 text-xs font-bold text-white shadow-xs active:scale-95 disabled:opacity-50"
                >
                  Apply
                </button>
              </form>
            )}

            {couponMsg && (
              <p className={cn("text-xs font-bold", couponMsg.success ? "text-ink" : "text-ink-700")}>
                {couponMsg.text}
              </p>
            )}
          </div>
        )}

        {/* Payment Methods */}
        {selected && totals && totals.serviceable && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs space-y-3">
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
              Payment Method
            </h3>
            <div className="space-y-2">
              {/* Online Payment */}
              <button
                type="button"
                aria-pressed={paymentMethod === "online"}
                onClick={() => {
                  triggerHaptic("light");
                  setPaymentMethod("online");
                }}
                className={cn(
                  "flex items-center justify-between w-full rounded-xl border p-3.5 text-left text-xs font-bold transition-all",
                  paymentMethod === "online" ?"border-brand-deep bg-brand-deep/5 text-brand-deep" :"border-mist/20 bg-surface text-ink/75"
                )}
              >
                <div className="flex items-center gap-2">
                  <CreditCard className="size-4" />
                  <span>Pay Online (UPI / Card / NetBanking)</span>
                </div>
                {paymentMethod === "online" && <Check className="size-4 text-brand-deep" />}
              </button>

              {/* COD */}
              {totals.codAllowed && <button
                type="button"
                aria-pressed={paymentMethod === "cod"}
                onClick={() => {
                  if (!totals.codAllowed) return;
                  triggerHaptic("light");
                  setPaymentMethod("cod");
                }}
                disabled={!totals.codAllowed}
                className={cn(
                  "flex items-center justify-between w-full rounded-xl border p-3.5 text-left text-xs font-bold transition-all",
                  !totals.codAllowed
                    ? "opacity-50 bg-mist/5 text-ink/70 cursor-not-allowed border-transparent"
                    : paymentMethod === "cod" ?"border-brand-deep bg-brand-deep/5 text-brand-deep" :"border-mist/20 bg-surface text-ink/75"
                )}
              >
                <div className="flex items-center gap-2">
                  <Building className="size-4" />
                  <span>Pay on Delivery (Cash / UPI)</span>
                </div>
                {paymentMethod === "cod" && <Check className="size-4 text-brand-deep" />}
              </button>}

              {/* Two shipments means two drivers and two separate cash
                  handovers, a day apart. Saying so is the difference between a
                  buyer having the right money at the gate and a delivery being
                  refused. Shared with the web checkout. */}
              {paymentMethod === "cod" && totals?.codAllowed && (
                <CodSplitNotice shipments={shipments} />
              )}
            </div>
            {!totals.codAllowed && (
              <span role={codLost ? "alert" : undefined} className="text-xs text-danger font-bold mt-1 block">
                {codLost ? "Cash on delivery isn\u2019t available for this order. Choose another way to pay." : "Cash on delivery isn\u2019t available right now"}
              </span>
            )}
          </div>
        )}

        {/* Order Totals Summary */}
        {selected && (
          <div className="rounded-2xl border border-mist/20 bg-white p-4 shadow-2xs space-y-4">
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 leading-none">
              Order Summary
            </h3>

            {totals && !payable ? (
              <p className="text-[13px] font-semibold leading-[18px] text-ink-700">
                Your total shows once you have chosen what to do with the items that can&rsquo;t be delivered.
              </p>
            ) : !totals ? (
              <QuotePending loading={quoteStatus === "loading"} failure={quoteFailure} revision={couponRevision} />
            ) : (
              <>
                <dl className="space-y-2 text-xs font-bold">
                  {/* Subtotal, discount, GST (included), delivery — from the
                      server's totals, shared with desktop (summary-lines.tsx).
                      This used to print the taxable value as "Subtotal", call
                      the GST "included", and subtract the coupon a second time. */}
                  <CheckoutSummaryLines totals={totals} variant="phone" />

                  {/* Delivery Serviceability alert banner */}
                  <div className="border-t border-mist/10 pt-3 flex items-center justify-between text-xs">
                    <span className="font-extrabold text-ink/70 uppercase">Delivery ETA</span>
                    <span className={cn("font-extrabold", totals.serviceable ? "text-ink" : "text-ink-700")}>
                      {/* `serviceable` says we deliver here, not that we
                          promised a time. The pincode quote covers the quick
                          run only — a truck shipment has no time to state
                          (quoteShort, lib/order-display). */}
                      {!totals.serviceable ? "Unavailable" : quoteShort(totals.etaMinutes, shipments)}
                    </span>
                  </div>
                </dl>

                {/* Grand Total Bar */}
                <div className="border-t border-mist/10 pt-3 flex justify-between items-center text-sm font-extrabold">
                  <span>Grand Total</span>
                  <span className="text-brand-deep text-base">{formatPaise(totals.totalPaise)}</span>
                </div>
              </>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Sticky Bottom Place Order CTA */}
      {selected && totals && (
        <div className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-mist/25 px-4 pb-[calc(env(safe-area-inset-bottom,12px)+6px)] pt-3.5 shadow-2xl">
          {couponRevision && (
            <div className="mb-3">
              <CouponRevisedNotice revision={couponRevision} currentTotalPaise={payable ? totals.totalPaise : null} variant="phone" />
            </div>
          )}
          <DeliveringTo address={selected} className="mb-2.5" />
          <div className="flex items-center justify-between">
          <div>
            <span className="text-[11px] font-extrabold text-ink/70 uppercase block leading-none">Total Payable</span>
            <span className="text-base font-extrabold text-ink mt-1.5 block leading-none">
              {payable ? formatPaise(totals.totalPaise) : "—"}
            </span>
          </div>

          {!payable ? (
            <a href="#items-to-choose" className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-6 text-sm font-extrabold text-white">
              Review items
            </a>
          ) : (
          <button
            onClick={handlePlaceOrder}
            disabled={placing || !!paymentCheck || !!unconfirmed || codLost || saving || !canSubmit}
            className="flex h-12 items-center justify-center rounded-xl bg-brand-deep px-8 text-xs font-extrabold text-white shadow-md hover:opacity-95 active:scale-98 disabled:opacity-50"
          >
            {placing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : paymentMethod === "online" ? (
              "Pay & Place Order"
            ) : (
              "Confirm COD Order"
            )}
          </button>
          )}
          </div>
        </div>
      )}

      {/* Add/Edit Address Form Bottom Sheet */}
      <BottomSheetLayout
        isOpen={isAddressFormOpen}
        onClose={() => setIsAddressFormOpen(false)}
        title={editingAddressId ? "Edit Delivery Address" : "New Delivery Address"}
      >
        <form onSubmit={handleAddressSubmit} className="space-y-4 pb-6">
          {addressFormError && (
            <div className="rounded-xl bg-danger/10 p-3 text-xs font-bold text-danger">
              {addressFormError}
            </div>
          )}

          {/* Delivery location — the map half of the address */}
          {manual ? (
            <p className="text-xs font-semibold text-ink/70">
              Entering the address by hand — the driver won&apos;t have a map pin.{" "}
              <button type="button" onClick={() => setManual(false)} className="font-bold text-ink underline underline-offset-2">
                Use the map instead
              </button>
            </p>
          ) : (
            <div className="space-y-2">
              <AddressLocation value={pinned} onChange={choosePin} />
              <button type="button" onClick={() => setManual(true)} className="text-xs font-bold text-ink/70 underline underline-offset-2">
                Can&apos;t find it? Enter the address without the map
              </button>
            </div>
          )}

          {/* Address Label */}
          <div>
            <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 mb-2">
              Address Label
            </h4>
            <div className="flex gap-2">
              {["site", "office", "home"].map((lbl) => (
                <button
                  type="button"
                  key={lbl}
                  onClick={() => {
                    triggerHaptic("light");
                    setAddressForm((f) => ({ ...f, label: lbl as AddressFormValues["label"] }));
                  }}
                  className={cn(
                    "flex-1 rounded-xl border py-2 text-xs font-bold text-center transition-all",
                    addressForm.label === lbl
                      ? "border-brand-deep bg-brand-deep/5 text-brand-deep" :"border-mist/20 bg-surface text-ink/75"
                  )}
                >
                  {LABEL_DISPLAY[lbl]}
                </button>
              ))}
            </div>
          </div>

          {/* Contact Details */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="address-name" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
                Name
              </label>
              <input
                id="address-name"
                type="text"
                required
                value={addressForm.name}
                onChange={(e) => setAddressForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Contractor/Owner Name"
                className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
              />
            </div>
            <div>
              <label htmlFor="address-phone" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
                Phone
              </label>
              <input
                id="address-phone"
                type="tel"
                required
                value={addressForm.phone}
                onChange={(e) => setAddressForm((f) => ({ ...f, phone: e.target.value.replace(/\D/g, "") }))}
                placeholder="10-digit number"
                className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
              />
            </div>
          </div>

          {/* Address Line 1 */}
          <div>
            <label htmlFor="address-house-flat-floor" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
              House / flat / floor
            </label>
            <input
              id="address-house-flat-floor"
              type="text"
              required
              value={addressForm.line1}
              onChange={(e) => setAddressForm((f) => ({ ...f, line1: e.target.value }))}
              placeholder="e.g. Site No. 4, Lane 2"
              className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
            />
          </div>

          {/* Street / area — from the map pin unless typed by hand */}
          {manual ? (
          <div>
            <label htmlFor="address-address-line-2-street-area" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
              Address Line 2 (Street, Area)
            </label>
            <input
              id="address-address-line-2-street-area"
              type="text"
              value={addressForm.line2 ?? ""}
              onChange={(e) => setAddressForm((f) => ({ ...f, line2: e.target.value }))}
              placeholder="e.g. Rajbagh"
              className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
            />
          </div>
          ) : null}

          {/* City and state: pre-filled from the pin when it has them, always the customer's to correct — never assumed. */}
          <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="address-city" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">City</label>
                  <input
                    id="address-city"
                    type="text"
                    required
                    value={addressForm.city}
                    onChange={(e) => setAddressForm((f) => ({ ...f, city: e.target.value }))}
                    className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
                  />
                </div>
                <div>
                  <label htmlFor="address-state" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">State</label>
                  <input
                    id="address-state"
                    type="text"
                    required
                    value={addressForm.state}
                    onChange={(e) => setAddressForm((f) => ({ ...f, state: e.target.value }))}
                    className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
                  />
                </div>
          </div>
          <p className="text-xs font-semibold text-ink/70">{STATE_FROM_PINCODE_NOTE}</p>

          {/* Landmark, delivery instructions, and the pincode when typed by hand */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="address-landmark" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
                Landmark
              </label>
              <input
                id="address-landmark"
                type="text"
                value={addressForm.landmark ?? ""}
                onChange={(e) => setAddressForm((f) => ({ ...f, landmark: e.target.value }))}
                placeholder="e.g. Near Mosque"
                className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
              />
            </div>
            {manual ? (
            <div>
              <label htmlFor="address-pincode" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
                Pincode
              </label>
              <input
                id="address-pincode"
                type="tel"
                maxLength={6}
                required
                value={addressForm.pincode}
                onChange={(e) => setAddressForm((f) => ({ ...f, pincode: e.target.value.replace(/\D/g, "") }))}
                placeholder="6-digit pin"
                className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
              />
            </div>
            ) : null}
          </div>

          <div>
            <label htmlFor="address-delivery-instructions-optional" className="text-[11px] font-extrabold uppercase tracking-wider text-ink/70 block mb-1">
              Delivery instructions (optional)
            </label>
            <input
              id="address-delivery-instructions-optional"
              type="text"
              maxLength={240}
              value={addressForm.accessNote ?? ""}
              onChange={(e) => setAddressForm((f) => ({ ...f, accessNote: e.target.value }))}
              placeholder="e.g. Truck can reach the rear gate"
              className="w-full rounded-xl border border-mist/20 bg-surface p-3 text-base font-semibold text-ink outline-none focus:border-brand-deep"
            />
          </div>

          {/* Default Address Checkbox */}
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={addressForm.isDefault}
              onChange={(e) => setAddressForm((f) => ({ ...f, isDefault: e.target.checked }))}
              className="rounded text-brand border-mist/30"
            />
            <span className="text-xs font-semibold text-ink/80">Make this my default address</span>
          </label>

          {/* Submit CTA */}
          <button
            type="submit"
            disabled={savingAddress}
            className="w-full rounded-xl bg-brand-deep py-3.5 text-xs font-extrabold text-white shadow-md active:scale-[0.98] disabled:opacity-50"
          >
            {savingAddress ? <Loader2 className="size-4 animate-spin mx-auto" /> : "Save Delivery Address"}
          </button>
        </form>
      </BottomSheetLayout>
    </div>
  );
}
