import { NextResponse, type NextRequest } from "next/server";
import crypto from "node:crypto";
import { cleanupExpiredPendingOrders, sweepCancelledOrdersForLateCaptures } from "@/lib/services/orders";
import { pruneRateLimits } from "@/lib/services/rate-limit";
import { deliverOrderEmails } from "@/lib/services/order-emails";
import { retryPendingDeletions } from "@/lib/services/account-deletion";
import { runWithContext, MetricsTracker, log, captureException, triggerAlert } from "@/lib/observability";

/**
 * Timing-safe comparison for two UTF-8 strings (ISS-043).
 *
 * `timingSafeEqualHex` in `lib/services/payments.ts` decodes its inputs as hex,
 * which is right for an HMAC digest and wrong for an arbitrary secret. This is
 * the same guard for a plain string. Unequal lengths short-circuit — that leaks
 * the length of the secret and nothing else, which is the standard trade the
 * payment webhook already makes.
 */
function timingSafeEqualUtf8(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Authorises a scheduled invocation (ISS-043).
 *
 * The configured scheduler supplies CRON_SECRET as a bearer token.
 *
 * **Fails closed.** An unset `CRON_SECRET` denies rather than allows. This
 * endpoint cancels orders and returns stock to inventory; the cost of refusing
 * a legitimate run is one missed five-minute cycle that the next run reconciles,
 * while the cost of allowing an anonymous one is unauthenticated mutation of
 * order and inventory state. Same reasoning as the OTP limiter in DEC-016.
 */
function isAuthorisedCron(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const header = request.headers.get("authorization");
  if (!header) return false;

  return timingSafeEqualUtf8(header, `Bearer ${secret}`);
}

/** GET /api/cron/cleanup-orders — release inventory from expired pending_payment orders. */
export async function GET(request: NextRequest) {
  // Checked before any database access, so an unauthorised caller cannot use
  // this endpoint to generate load against the connection pool.
  if (!isAuthorisedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const requestId = `cron-${crypto.randomUUID()}`;
  return runWithContext({ requestId }, async () => {
    const metric = new MetricsTracker("cron-service");
    try {
      const cancelledCount = await cleanupExpiredPendingOrders(15);
      /* Housekeeping rides on the same schedule (ISS-042) but must never cost
         the order cleanup its result: a failed prune is logged and retried on
         the next run, which finds the same rows. */
      let prunedRateLimits: number | null = null;
      try {
        prunedRateLimits = await pruneRateLimits();
      } catch (err: unknown) {
        captureException(err);
      }
      /* Money paid after a cancel, whose webhook never arrived. Same rule as
         the housekeeping above: its failure must not cost the cleanup result. */
      let lateCaptureSweep: { checked: number; lateCaptures: number } | null = null;
      try {
        lateCaptureSweep = await sweepCancelledOrdersForLateCaptures();
      } catch (err) {
        captureException(err);
        triggerAlert("late_capture_sweep_failed", "The scheduled late-capture sweep failed");
      }
      let emails = null;
      try { emails = await deliverOrderEmails(); } catch (err) { captureException(err); }
      /* Account deletions whose Firebase step failed (account-deletion.ts).
         Same rule: never costs the order cleanup its result. */
      let accountDeletions: { checked: number; finished: number } | null = null;
      try { accountDeletions = await retryPendingDeletions(); } catch (err) { captureException(err); }
      // Keep the successful expiry response retry-safe. A separate metric
      // exposes failures that an HTTP-only scheduler cannot distinguish.
      const tasks = {
        expiry: "ok",
        prune: prunedRateLimits === null ? "failed" : "ok",
        late: lateCaptureSweep === null ? "failed" : "ok",
        email: !emails ? "failed" : !emails.configured ? "unconfigured" : emails.failed ? "partial" : "ok",
        delete: !accountDeletions ? "failed" : accountDeletions.finished < accountDeletions.checked ? "partial" : "ok",
      };
      const degraded = Object.values(tasks).some(state => state !== "ok");
      // Missing email configuration can be deliberate in catalogue mode.
      // Keep that visible without paging on every scheduled run.
      // The logger masks every field containing "email". Only allow
      // task states and counters here, never provider or customer data.
      const health = {
        expiry: tasks.expiry, prune: tasks.prune, late: tasks.late,
        mail: tasks.email, deletion: tasks.delete,
        mailSent: emails?.sent, mailFailed: emails?.failed,
        deletionsChecked: accountDeletions?.checked, deletionsFinished: accountDeletions?.finished,
        lateChecked: lateCaptureSweep?.checked, lateCaptures: lateCaptureSweep?.lateCaptures,
      };
      if ([tasks.prune, tasks.email, tasks.delete].some(state => state === "failed" || state === "partial")) {
        triggerAlert("cleanup_subtask_failed", "Scheduled work needs attention", health);
      }
      // The published heartbeat tracks expiry, including partial runs.
      metric.end("cleanup_orders_cron_success", { cancelledCount, prunedRateLimits, ...health });
      if (degraded) log("WARN", {
        service: "cron-service", event: "cleanup_orders_cron_degraded", metadata: health,
      });
      return NextResponse.json({
        status: degraded ? "degraded" : "ok", tasks, cancelledCount, prunedRateLimits, lateCaptureSweep, emails, accountDeletions,
      });
    } catch (err: unknown) {
      captureException(err);
      metric.end("cleanup_orders_cron_failed");
      /* Captured above with its detail; the caller gets no internals. */
      return NextResponse.json({ error: "Cleanup error" }, { status: 500 });
    }
  });
}
