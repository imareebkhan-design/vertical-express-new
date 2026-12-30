"use client";

import { GoogleMark } from "@/components/auth/google-mark";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { RECAPTCHA_HOLDER_ID, useFirebaseSignIn } from "@/hooks/use-firebase-sign-in";

/**
 * Sign-in: phone OTP, then Google.
 *
 * The order is the market's, not the framework's. Phone-based identity is the
 * norm in Srinagar, so it leads.
 *
 * WHY THERE IS NO EMAIL AND PASSWORD OPTION
 *
 * There was one, and it was the weakest path in the product. Nothing ever sent
 * a verification email, so `email_verified` was false for every account created
 * that way — which meant the link policy would not let them claim an existing
 * row and they could never be an admin. Nothing sent a reset either, so a
 * forgotten password locked the account permanently. It was a method offered in
 * the UI and supported nowhere (ISS-048).
 *
 * Removing it also removes the only thing in this project that Firebase's
 * per-project scrypt signer key protects. That key has no documented rotation
 * path, so making it guard nothing is the available remediation.
 *
 * A contractor standing on a slab is not inventing a password. Phone and Google
 * cover the market; Apple joins them when the developer account exists.
 *
 * Whatever the method, it ends the same way: Firebase issues an ID token, we
 * exchange it for an httpOnly session cookie, and the server reads that. The
 * browser never holds anything the server trusts.
 */

export function SignInForm({ next }: { next: string }) {
  /* Credential handling lives in the hook, shared with the mobile screen. This
     component owns only its markup and which fields it is showing. */
  const auth = useFirebaseSignIn(next);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");

  const { busy, error, confirmation } = auth;

  const field =
    "h-12 w-full rounded-full bg-canvas px-4 text-[14px] font-semibold text-ink placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-ink/15";
  const primary =
    "flex h-12 w-full items-center justify-center gap-2 rounded-full bg-ink text-[14px] font-bold text-white disabled:opacity-50";

  return (
    <div className="rounded-[28px] bg-paper p-6 shadow-card sm:p-7">
      <h1 className="text-[23px] font-extrabold leading-7 tracking-[-0.022em] text-ink">
        Sign in
      </h1>
      <p className="mt-1.5 text-[13px] font-medium text-ink-700">
        We&apos;ll text you a one-time code.
      </p>

      {!confirmation && (
        <div className="mt-5 space-y-3">
          <input
            aria-label="Phone number"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone number"
            className={field}
          />
          <button onClick={() => auth.sendCode(phone)} disabled={busy || phone.length < 10} className={primary}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : "Send code"}
          </button>
        </div>
      )}

      {confirmation && (
        <div className="mt-5 space-y-3">
          <input
            aria-label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="6-digit code"
            className={`${field} tracking-[0.4em]`}
          />
          <button onClick={() => auth.verifyCode(code)} disabled={busy || code.length < 6} className={primary}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : "Verify and continue"}
          </button>
          <button
            onClick={() => {
              auth.reset();
              setCode("");
            }}
            className="w-full text-[12px] font-bold text-ink-500 hover:text-ink"
          >
            Use a different number
          </button>
        </div>
      )}

      <div className="my-5 flex items-center gap-3">
        <span className="h-px flex-1 bg-line" />
        <span className="text-xs font-semibold text-ink-500">or</span>
        <span className="h-px flex-1 bg-line" />
      </div>

      <button
        onClick={auth.withGoogle}
        disabled={busy}
        className="flex h-12 w-full items-center justify-center gap-2.5 rounded-full bg-chip text-[14px] font-bold text-ink disabled:opacity-50"
      >
        <GoogleMark /> Continue with Google
      </button>

      {error && (
        <p role="alert" className="mt-4 text-[12.5px] font-semibold text-danger">
          {error}
        </p>
      )}

      {/* RecaptchaVerifier needs a real element to attach to, even invisible. */}
      <div id={RECAPTCHA_HOLDER_ID} />
    </div>
  );
}
