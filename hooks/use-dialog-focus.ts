"use client";

import { useEffect, useRef } from "react";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
/* Sheets open over sheets; only the top one answers Tab and Escape. */
const stack: object[] = [];

/**
 * What an overlay owes the keyboard: focus goes in when it opens, Tab stays
 * inside, Escape closes it, and focus returns to what opened it. Put the ref on
 * the dialog element and give it `tabIndex={-1}`.
 */
export function useDialogFocus<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const me = {};
    const opener = document.activeElement as HTMLElement | null;
    stack.push(me);
    /* A field that focused itself on opening keeps the focus. */
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack.at(-1) !== me) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      if (items.length === 0) return e.preventDefault();
      const active = document.activeElement;
      const outside = !dialog.contains(active) || active === dialog;
      if (e.shiftKey && (outside || active === items[0])) {
        e.preventDefault();
        items.at(-1)?.focus();
      } else if (!e.shiftKey && (outside || active === items.at(-1))) {
        e.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(me), 1);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  return ref;
}
