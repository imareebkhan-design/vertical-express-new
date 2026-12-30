"use client";

import { useCallback, useRef, useState } from "react";
import type { ServiceabilityResult } from "@/lib/services/serviceability";

export const PINCODE_INVALID = "Enter a valid 6-digit pincode";
export const PINCODE_CHECK_FAILED = "Could not check right now. Try again.";

/**
 * The product page's delivery check, for both layouts. The answer keeps the
 * pincode it was given for, and only a real answer counts: a rate limit or an
 * error used to read as "We don't deliver" on desktop and as nothing on phones.
 */
export function usePincodeCheck() {
  const [answer, setAnswer] = useState<{ pincode: string; result: ServiceabilityResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);

  const check = useCallback(async (pincode: string) => {
    const mine = ++latest.current;
    setAnswer(null);
    setError(null);
    if (!/^[1-9][0-9]{5}$/.test(pincode)) {
      setLoading(false);
      setError(PINCODE_INVALID);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/serviceability/${pincode}`);
      const result = res.ok ? ((await res.json()) as ServiceabilityResult) : null;
      if (mine !== latest.current) return;
      if (typeof result?.serviceable === "boolean") setAnswer({ pincode, result });
      else setError(PINCODE_CHECK_FAILED);
    } catch {
      if (mine === latest.current) setError(PINCODE_CHECK_FAILED);
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, []);

  /** The field was edited: the last answer is about another pincode. */
  const clear = useCallback(() => {
    latest.current++;
    setAnswer(null);
    setError(null);
    setLoading(false);
  }, []);

  return { answer, error, loading, check, clear };
}
