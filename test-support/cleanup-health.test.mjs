import { test, mock } from "node:test";
import assert from "node:assert/strict";

const calls = [], alerts = [], metrics = [];
let fail = "", email = { configured: true, sent: 1, failed: 0 };
const task = (name, value) => async () => {
  calls.push(name);
  if (fail === name) throw new Error("private-provider-detail");
  return value;
};
function stub(path, namedExports) {
  mock.module(new URL("../lib/" + path + ".ts", import.meta.url), { namedExports });
}
stub("services/orders", {
  cleanupExpiredPendingOrders: task("expiry", 2),
  sweepCancelledOrdersForLateCaptures: task("late", { checked: 1, lateCaptures: 0 }),
});
stub("services/rate-limit", { pruneRateLimits: task("prune", 3) });
stub("services/order-emails", { deliverOrderEmails: () => task("email", email)() });
stub("services/account-deletion", { retryPendingDeletions: task("delete", { checked: 1, finished: 1 }) });
stub("observability/index", {
  runWithContext: (_, fn) => fn(),
  MetricsTracker: class { end(event, data) { metrics.push({ event, data }); } },
  log: (_, record) => metrics.push(record),
  captureException: () => {},
  triggerAlert: (name) => alerts.push(name),
});
const { GET } = await import("../app/api/cron/cleanup-orders/route.ts");
process.env.CRON_SECRET = "synthetic-local-only";
async function invoke(token = "synthetic-local-only") {
  calls.length = alerts.length = metrics.length = 0;
  const res = await GET(new Request("https://fixture.invalid", { headers: { authorization: "Bearer " + token } }));
  const body = await res.json();
  assert.doesNotMatch(JSON.stringify(body), /private-provider-detail|synthetic-local-only/);
  return { code: res.status, body };
}
test("refusal runs no tasks", async () => {
  assert.equal((await invoke("wrong")).code, 401);
  assert.deepEqual(calls, []);
});
test("success exposes task outcomes", async () => {
  const { body } = await invoke();
  assert.equal(body.status, "ok");
  assert.equal(body.tasks.expiry, "ok");
  assert.equal(body.tasks.email, "ok");
});
test("an ancillary exception preserves the completed expiry and other tasks", async () => {
  for (fail of ["prune", "late", "email", "delete"]) {
    const { code, body } = await invoke();
    assert.equal(code, 200);
    assert.equal(body.status, "degraded");
    assert.equal(body.cancelledCount, 2);
    assert.equal(body.tasks[fail], "failed");
    assert.equal(calls.length, 5);
    assert.ok(alerts.length);
    assert.equal(metrics[0].event, "cleanup_orders_cron_success");
    assert.equal(metrics.at(-1).event, "cleanup_orders_cron_degraded");
  }
});
test("missing email configuration differs from failed sends", async () => {
  fail = "";
  email = { configured: false, sent: 0, failed: 0 };
  assert.equal((await invoke()).body.tasks.email, "unconfigured");
  assert.deepEqual(alerts, []);
  assert.equal(metrics[0].data.mail, "unconfigured");
  email = { configured: true, sent: 1, failed: 1 };
  assert.equal((await invoke()).body.tasks.email, "partial");
});
test("expiry failure preserves the retryable response", async () => {
  fail = "expiry";
  assert.equal((await invoke()).code, 500);
  assert.equal(metrics.at(-1).event, "cleanup_orders_cron_failed");
});
