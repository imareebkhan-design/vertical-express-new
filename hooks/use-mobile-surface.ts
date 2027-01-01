"use client";

import { useSyncExternalStore } from "react";

/**
 * The design treats mobile web and the app as the same product: below this width
 * the storefront renders the app-language views, not a narrowed desktop layout.
 * Matches the `< 768 · mobile web` breakpoint in the web system board.
 */
export const MOBILE_SURFACE_MAX_PX = 768;

const QUERY = `(max-width: ${MOBILE_SURFACE_MAX_PX - 0.02}px)`;

function subscribe(onChange: () => void) {
  // Fires on resize and rotation, so a desktop window dragged narrow gets the
  // mobile view and back again without a reload.
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

const isNarrow = () => window.matchMedia(QUERY).matches;

/**
 * Whether to render the app-language view: inside the native shell, or on a
 * narrow viewport. Pages read the answer as `useNativeShell().isMobile`.
 *
 * The viewport is unknowable on the server, so `phoneFirst` is the server's
 * guess from the request (lib/first-layout.ts). The server renders it and
 * hydration expects it, so the two always match; React then re-renders with the
 * measured width if the guess was wrong.
 */
export function useMobileSurface(isNative: boolean, phoneFirst: boolean): boolean {
  const narrow = useSyncExternalStore(subscribe, isNarrow, () => phoneFirst);
  return isNative || narrow;
}
