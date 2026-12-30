"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import type { CartSummary } from "@/lib/services/cart";
import { onAuthChanged } from "@/lib/auth/auth-events";

const EMPTY_SUMMARY: CartSummary = {
  cartId: null,
  lines: [],
  count: 0,
  subtotalPaise: 0,
  freeDeliveryThresholdPaise: 0,
  freeDeliveryRemainingPaise: 0,
  qualifiesFreeDelivery: false,
};

interface CartContextValue {
  summary: CartSummary;
  /**
   * False until the first server answer (or failure). Before it, `summary` is
   * the empty placeholder — not an empty cart — so a screen that says "Your
   * cart is empty" on it told customers on slow 4G their cart was gone for
   * 1–3 s (W-B1-G2).
   */
  loaded: boolean;
  /**
   * The cart could not be read (server error, network failure, timeout) and no
   * authoritative cart is on screen. Screens show an error with Retry instead
   * of a skeleton that never ends — a failed read used to leave `loaded` false
   * forever (staging, 10 Oct: every server action was refused and the cart
   * page spun indefinitely).
   */
  loadFailed: boolean;
  count: number;
  pending: boolean;
  lastAddedTitle: string | null;
  /**
   * True from the tap until the server has answered: a quantity on screen that
   * is not saved yet. `pending` misses the 400 ms the write waits for further
   * taps, so checkout could be opened on the old quantity. Screens hold
   * checkout, and do not show a subtotal, while this is true.
   */
  saving: boolean;
  /** Why the last cart change did not happen as asked. Every failure used to be silent. */
  notice: CartNotice | null;
  dismissNotice: () => void;
  /** Something that changed the cart from outside it (a reorder) and must be said there. */
  announce: (message: string) => void;
  addItem: (variantId: string, qty: number, title?: string) => Promise<boolean>;
  /** `pincode`: the delivery site, when one is chosen (checkout), so stock is judged there. */
  updateItem: (itemId: string, qty: number, pincode?: string) => Promise<void>;
  removeItem: (itemId: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** Wishlist product ids for the signed-in user (empty for guests). */
  wishlistIds: Set<string>;
  setWishlisted: (productId: string, added: boolean) => void;
}

export interface CartNotice {
  message: string;
  /** The line it is about; absent for an add. */
  itemId?: string;
}

export const ADD_FAILED = "We couldn't add that to your cart. Check your connection and try again.";
export const UPDATE_FAILED = "We couldn't save that change, so your cart is as it was. Check your connection and try again.";

/** Units that can be supplied — the server's own count (`getCartSummary`). */
const unitsOf = (lines: CartSummary["lines"]) => lines.reduce((n, l) => n + (l.inStock ? l.qty : 0), 0);

const CartContext = createContext<CartContextValue | null>(null);

/** A cart read that has not answered by now is treated as failed (reads only:
 *  a write is never abandoned, because it may still land). */
export const CART_READ_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Cart read timed out")), ms);
    /* Node (tests) only: an unanswered read must not keep the process alive. */
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Server-backed cart. Initial state hydrates from the DB; mutations call
 *  server actions and reconcile with the authoritative returned summary. */
export interface CartActions {
  getCart: typeof import("@/actions/cart").getCart;
  addToCart: typeof import("@/actions/cart").addToCart;
  updateCartItem: typeof import("@/actions/cart").updateCartItem;
  removeCartItem: typeof import("@/actions/cart").removeCartItem;
  getMyWishlistIds: typeof import("@/actions/wishlist").getMyWishlistIds;
}

export function CartStateProvider({
  children,
  actions,
  readTimeoutMs = CART_READ_TIMEOUT_MS,
  paused = false,
}: {
  children: React.ReactNode;
  actions: CartActions;
  readTimeoutMs?: number;
  /**
   * True where no screen shows a cart (the operations console). Nothing is
   * read on its own while paused — not on arrival, on focus, when the tab is
   * shown again, or after a sign-in — and the cart is read as soon as it is
   * lifted. Next.js sends a page's server actions one at a time, so these
   * reads stood in front of whatever the operator did next: on staging, 14 Nov
   * 2026, a price save clicked just after the page opened was sent ~3.5 s
   * later, behind a cart read and a wishlist read nobody was looking at.
   */
  paused?: boolean;
}) {
  const { getCart, addToCart, updateCartItem, removeCartItem, getMyWishlistIds } = actions;
  const [summary, setSummary] = useState<CartSummary>(EMPTY_SUMMARY);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [optimisticCount, setOptimisticCount] = useState<number | null>(null);
  const [lastAddedTitle, setLastAddedTitle] = useState<string | null>(null);
  const [notice, setNotice] = useState<CartNotice | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const announce = useCallback((message: string) => setNotice({ message }), []);
  /* Lines changed on screen whose last write has not been answered. */
  const [unsaved, setUnsaved] = useState<Map<string, number>>(new Map());
  const hold = useCallback((itemId: string, request: number) => {
    setUnsaved((prev) => new Map(prev).set(itemId, request));
  }, []);
  /* Only the newest change to a line releases it: an older answer must not. */
  const release = useCallback((itemId: string, request: number) => {
    setUnsaved((prev) => {
      if (prev.get(itemId) !== request) return prev;
      const next = new Map(prev);
      next.delete(itemId);
      return next;
    });
  }, []);
  const [wishlistIds, setWishlistIds] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const lastAddedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const identity = useRef(0);
  const cartRequest = useRef(0);
  const wishlistRequest = useRef(0);
  /* Cart writes awaiting the server. An answer that is no longer the newest is
     not shown — but it may carry a write the newest answer did not see, so once
     the last write is back the cart is read again (E8: two quick changes, or a
     change racing a tab-refresh, cannot leave a line on screen that the server
     no longer holds). */
  const writes = useRef(0);

  /* `loaded` goes false only when the customer changes (sign-in/out): then the
     summary on screen is nobody's. A re-read or a quantity change keeps the
     current lines on screen — turning it off there replaced the cart, and its
     stepper, with a skeleton on every tap. */
  const refresh = useCallback(async () => {
    const request = ++cartRequest.current;
    const owner = identity.current;
    try {
      const s = await withTimeout(getCart(), readTimeoutMs);
      if (owner !== identity.current || request !== cartRequest.current) return;
      setSummary(s);
      setOptimisticCount(null);
      setLoaded(true);
      setLoadFailed(false);
    } catch {
      /* The cart on screen does not change: after a sign-in/out `loaded` is
         already false, so checkout stays blocked until an authoritative read
         succeeds, and the previous customer's cart is never resurrected;
         otherwise the last authoritative cart stays on screen. What changes is
         that the failure is reported, so a screen without a cart can say so
         and offer Retry instead of loading forever. */
      if (owner !== identity.current || request !== cartRequest.current) return;
      setOptimisticCount(null);
      setLoadFailed(true);
    }
  }, [getCart, readTimeoutMs]);

  /* After a write's answer: show it if it is the newest; if not, and no other
     write is still out, read the cart once so the screen matches the server. */
  const settleWrite = useCallback((owner: number, request: number, apply: () => void) => {
    if (owner !== identity.current) return;
    if (request === cartRequest.current) apply();
    else if (writes.current === 0) void refresh();
  }, [refresh]);

  const refreshWishlist = useCallback(async () => {
    const owner = identity.current;
    const request = ++wishlistRequest.current;
    try {
      const ids = await getMyWishlistIds();
      if (owner === identity.current && request === wishlistRequest.current) setWishlistIds(new Set(ids));
    } catch { /* A wishlist outage must not restore a previous identity. */ }
  }, [getMyWishlistIds]);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  /* On arrival, and again whenever a pause is lifted (console → shop). */
  useEffect(() => {
    if (paused) return;
    void refresh();
    void refreshWishlist();
  }, [paused, refresh, refreshWishlist]);

  /* E8: the cart belongs to whoever is signed in. After sign-in (the guest cart
     merged) or sign-out, re-fetch rather than keep the previous customer's
     lines on screen; and when the tab is shown again, pick up changes made in
     another tab instead of showing — and quoting — a cart that has moved on. */
  useEffect(() => {
    const reload = () => {
      identity.current++;
      setSummary(EMPTY_SUMMARY);
      setLoaded(false);
      setLoadFailed(false);
      setOptimisticCount(null);
      setWishlistIds(new Set());
      setLastAddedTitle(null);
      setNotice(null);
      setUnsaved(new Map());
      if (lastAddedTimer.current) clearTimeout(lastAddedTimer.current);
      for (const timer of syncTimers.current.values()) clearTimeout(timer);
      syncTimers.current.clear();
      /* The previous customer's cart is cleared either way; it is only read
         again where a cart is shown. */
      if (pausedRef.current) return;
      void refresh();
      void refreshWishlist();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && !pausedRef.current) void refresh();
    };
    /* Two windows side by side: switching between them fires no
       visibilitychange, only focus. */
    const onFocus = () => {
      if (!pausedRef.current) void refresh();
    };
    const off = onAuthChanged(reload);
    const timers = syncTimers.current;
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      off();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      /* A counter, not a DOM node: bumping it makes every answer still in
         flight for this provider land nowhere. */
      // eslint-disable-next-line react-hooks/exhaustive-deps
      identity.current++;
      if (lastAddedTimer.current) clearTimeout(lastAddedTimer.current);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [refresh, refreshWishlist]);

  const setWishlisted = useCallback((productId: string, added: boolean) => {
    setWishlistIds((prev) => {
      const next = new Set(prev);
      if (added) next.add(productId);
      else next.delete(productId);
      return next;
    });
  }, []);

  const addItem = useCallback(
    async (variantId: string, qty: number, title?: string) => {
      const owner = identity.current;
      const request = ++cartRequest.current;
      setOptimisticCount((c) => (c ?? summary.count) + qty);
      setNotice(null);
      writes.current++;
      /* A thrown action (refused request, network failure) is a failed add,
         not an exception for the button to swallow: the caller gets `false`,
         the optimistic count is rolled back, and nothing says "added". */
      let result: Awaited<ReturnType<typeof addToCart>> | null;
      try {
        result = await addToCart({ variantId, qty });
      } catch {
        result = null;
      } finally {
        writes.current--;
      }
      if (owner !== identity.current) return false;
      if (result?.ok) {
        if (title) {
          setLastAddedTitle(title);
          if (lastAddedTimer.current) clearTimeout(lastAddedTimer.current);
          lastAddedTimer.current = setTimeout(() => setLastAddedTitle(null), 2500);
        }
        const data = result.data;
        settleWrite(owner, request, () => {
          setSummary(data);
          setOptimisticCount(null);
          setLoaded(true);
        });
        return true;
      }
      // rollback
      setOptimisticCount(null);
      setNotice({ message: result?.error.message ?? ADD_FAILED });
      await refresh();
      return false;
    },
    [summary.count, refresh, addToCart, settleWrite]
  );

  const updateItem = useCallback(async (itemId: string, qty: number, pincode?: string) => {
    const owner = identity.current;
    const request = ++cartRequest.current;
    const clamped = Math.max(0, Math.min(999, qty));
    setNotice(null);
    hold(itemId, request);
    // Optimistic line update (functional → rapid clicks accumulate correctly).
    setSummary((prev) => {
      const lines = prev.lines
        .map((l) =>
          l.itemId === itemId
            ? { ...l, qty: clamped, requestedQty: clamped, adjusted: false, adjustmentReason: undefined, lineTotalPaise: l.unitPricePaise * clamped }
            : l
        )
        .filter((l) => l.qty > 0);
      return { ...prev, lines, count: unitsOf(lines) };
    });
    // Debounce the server sync so only the final quantity is written, then
    // reconcile with authoritative tier-adjusted pricing from the server.
    const existing = syncTimers.current.get(itemId);
    if (existing) clearTimeout(existing);
    syncTimers.current.set(
      itemId,
      setTimeout(() => {
        syncTimers.current.delete(itemId);
        startTransition(async () => {
          if (owner !== identity.current) return;
          writes.current++;
          let result: Awaited<ReturnType<typeof updateCartItem>> | null;
          try {
            result = await updateCartItem({ itemId, qty: clamped, ...(pincode ? { pincode } : {}) });
          } catch {
            result = null;
          } finally {
            writes.current--;
          }
          if (!result?.ok) {
            if (owner === identity.current) {
              setNotice({ message: UPDATE_FAILED, itemId });
              await refresh();
              release(itemId, request);
            }
            return;
          }
          const { summary: data, adjustment } = result.data;
          if (adjustment && owner === identity.current && request === cartRequest.current) {
            setNotice({ message: adjustment.message, itemId });
          }
          settleWrite(owner, request, () => setSummary(data));
          release(itemId, request);
        });
      }, 400)
    );
  }, [updateCartItem, refresh, settleWrite, hold, release]);

  const removeItem = useCallback(async (itemId: string) => {
    const owner = identity.current;
    const request = ++cartRequest.current;
    setNotice(null);
    hold(itemId, request);
    /* A quantity still waiting to be written for this line has nothing left to change. */
    const queued = syncTimers.current.get(itemId);
    if (queued) {
      clearTimeout(queued);
      syncTimers.current.delete(itemId);
    }
    setSummary((prev) => {
      const lines = prev.lines.filter((l) => l.itemId !== itemId);
      return { ...prev, lines, count: unitsOf(lines) };
    });
    startTransition(async () => {
      writes.current++;
      let result: Awaited<ReturnType<typeof removeCartItem>> | null;
      try {
        result = await removeCartItem({ itemId });
      } catch {
        result = null;
      } finally {
        writes.current--;
      }
      if (!result?.ok) {
        if (owner === identity.current) {
          setNotice({ message: UPDATE_FAILED, itemId });
          await refresh();
          release(itemId, request);
        }
        return;
      }
      const data = result.data;
      settleWrite(owner, request, () => setSummary(data));
      release(itemId, request);
    });
  }, [removeCartItem, refresh, settleWrite, hold, release]);

  const value = useMemo<CartContextValue>(
    () => ({
      summary,
      loaded,
      loadFailed,
      count: optimisticCount ?? summary.count,
      pending,
      saving: unsaved.size > 0,
      notice,
      dismissNotice,
      announce,
      lastAddedTitle,
      addItem,
      updateItem,
      removeItem,
      refresh,
      wishlistIds,
      setWishlisted,
    }),
    [summary, loaded, loadFailed, optimisticCount, pending, unsaved, notice, dismissNotice, announce, lastAddedTitle, addItem, updateItem, removeItem, refresh, wishlistIds, setWishlisted]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used within CartProvider");
  return ctx;
}
