import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import {
  activeGateway,
  assertBootConfig,
  assertPaymentConfig,
  getPaymentProvider,
  PaymentConfigError,
} from "../payments";

/**
 * Closed Beta & Production Readiness tests for unified PaymentProvider interfaces.
 */

const ENV_KEYS = [
  "NODE_ENV",
  "PAYMENT_GATEWAY",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "DATABASE_URL",
  "ALLOW_TEST_GATEWAY",
  "NEXT_PUBLIC_RAZORPAY_KEY_ID",
  "COMMERCE_MODE",
  "VE_DEPLOY_ENV",
] as const;

type MutableEnv = Record<string, string | undefined>;

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete (process.env as MutableEnv)[key];
  else (process.env as MutableEnv)[key] = value;
}

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  // Baseline configuration
  setEnv("PAYMENT_GATEWAY", "dummy");
  setEnv("DATABASE_URL", "postgresql://localhost:5432/db");
  setEnv("RAZORPAY_KEY_ID", undefined);
  setEnv("RAZORPAY_KEY_SECRET", undefined);
  setEnv("RAZORPAY_WEBHOOK_SECRET", undefined);
  setEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", undefined);
  setEnv("COMMERCE_MODE", undefined);
});

afterEach(() => {
  for (const k of ENV_KEYS) setEnv(k, saved[k]);
});

test("development returns the dummy gateway when Razorpay is not configured", () => {
  setEnv("NODE_ENV", "development");
  assert.equal(activeGateway(), "dummy");
});

test("production without Razorpay keys throws PaymentConfigError", () => {
  setEnv("NODE_ENV", "production");
  assert.throws(() => activeGateway(), PaymentConfigError);
});

test("production with keys present but PAYMENT_GATEWAY = dummy still throws", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "dummy");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_id");
  setEnv("RAZORPAY_KEY_SECRET", "super-secret-value");
  assert.throws(() => activeGateway(), PaymentConfigError);
});

test("production with keys present but PAYMENT_GATEWAY = razorpay-test still throws", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_id");
  setEnv("RAZORPAY_KEY_SECRET", "super-secret-value");
  assert.throws(() => activeGateway(), PaymentConfigError);
});

test("production with Razorpay fully configured in live mode succeeds", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-live");
  setEnv("RAZORPAY_KEY_ID", "rzp_live_id");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  setEnv("RAZORPAY_WEBHOOK_SECRET", "webhook_secret");
  assert.equal(activeGateway(), "razorpay-live");
});

test("assertPaymentConfig throws in a misconfigured production environment", () => {
  setEnv("NODE_ENV", "production");
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
});

test("assertPaymentConfig throws if DATABASE_URL is missing", () => {
  setEnv("NODE_ENV", "development");
  setEnv("DATABASE_URL", undefined);
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
});

test("assertPaymentConfig does not throw in development with dummy", () => {
  setEnv("NODE_ENV", "development");
  assert.doesNotThrow(() => assertPaymentConfig());
});

test("dummy provider refuses to resolve or create an order in production", () => {
  setEnv("NODE_ENV", "production");
  assert.throws(
    () => getPaymentProvider("dummy"),
    PaymentConfigError
  );
});

test("dummy provider settles instantly in development", async () => {
  setEnv("NODE_ENV", "development");
  const provider = getPaymentProvider("dummy");
  const res = await provider.createOrder({ orderId: "order_123", amountPaise: 1000 });
  assert.equal(res.settled, true);
  assert.ok(res.gatewayOrderId?.startsWith("dummy_"));
});

test("dummy provider verify methods succeed in development but throw in production", () => {
  setEnv("NODE_ENV", "development");
  const provider = getPaymentProvider("dummy");
  assert.equal(provider.verifyPayment({}), true);
  assert.equal(provider.verifyWebhook("body", "signature"), true);

  setEnv("NODE_ENV", "production");
  assert.throws(() => provider.verifyPayment({}), PaymentConfigError);
  assert.throws(() => provider.verifyWebhook("body", "signature"), PaymentConfigError);
});

test("provider selection resolves appropriate classes based on gateway environment config", () => {
  setEnv("NODE_ENV", "development");
  
  setEnv("PAYMENT_GATEWAY", "dummy");
  const dummyProv = getPaymentProvider("dummy");
  assert.equal(dummyProv.id, "dummy");

  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("RAZORPAY_KEY_ID", "test_id");
  setEnv("RAZORPAY_KEY_SECRET", "test_secret");
  const testProv = getPaymentProvider("razorpay");
  assert.equal(testProv.id, "razorpay-test");
});

/* ---- a staging backend on a production runtime (Firebase App Hosting, Cloud Run) ---- */

test("staging opt-in: production + ALLOW_TEST_GATEWAY=1 + rzp_test_ keys runs the test gateway", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("ALLOW_TEST_GATEWAY", "1");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_abc123");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  assert.equal(activeGateway(), "razorpay-test");
  assert.doesNotThrow(() => assertPaymentConfig());
});

test("staging opt-in never admits a LIVE key under the test gateway", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("ALLOW_TEST_GATEWAY", "1");
  setEnv("RAZORPAY_KEY_ID", "rzp_live_abc123");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  assert.throws(() => activeGateway(), PaymentConfigError);
});

test("staging opt-in needs the flag: test keys alone are not enough in production", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_abc123");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  assert.throws(() => activeGateway(), PaymentConfigError);
  setEnv("ALLOW_TEST_GATEWAY", "true"); // only the exact string "1" counts
  assert.throws(() => activeGateway(), PaymentConfigError);
});

test("a backend declared production refuses the test gateway even with the full staging opt-in", () => {
  setEnv("NODE_ENV", "production");
  setEnv("VE_DEPLOY_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("ALLOW_TEST_GATEWAY", "1");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_abc123");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  assert.throws(() => activeGateway(), /RAZORPAY_TEST_IN_PRODUCTION/);
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
  /* Catalogue mode needs no gateway, but one that IS configured must still pass. */
  setEnv("COMMERCE_MODE", "catalogue");
  assert.throws(() => assertBootConfig(), PaymentConfigError);
  /* The same settings on a backend declared staging are the supported setup. */
  setEnv("VE_DEPLOY_ENV", "staging");
  assert.equal(activeGateway(), "razorpay-test");
});

test("the opt-in does not touch the dummy gateway, which stays forbidden in production", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "dummy");
  setEnv("ALLOW_TEST_GATEWAY", "1");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_abc123");
  assert.throws(() => activeGateway(), PaymentConfigError);
});

/* A production backend whose environment file switches to live mode but still
   inherits the staging key ids from apphosting.yaml would take "payments" in
   Razorpay TEST mode — orders confirmed, no money collected (the ISS-002 class).
   Live mode therefore refuses to start on anything but live key ids. */
function liveEnv() {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", "razorpay-live");
  setEnv("RAZORPAY_KEY_ID", "rzp_live_abc123");
  setEnv("RAZORPAY_KEY_SECRET", "secret");
  setEnv("RAZORPAY_WEBHOOK_SECRET", "webhook_secret");
}

test("live mode refuses a TEST key id (inherited staging config)", () => {
  liveEnv();
  setEnv("RAZORPAY_KEY_ID", "rzp_test_abc123");
  assert.throws(() => activeGateway(), PaymentConfigError);
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
});

test("live mode refuses a browser key id that is not the server's live key", () => {
  liveEnv();
  setEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_test_abc123");
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
  setEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_live_other");
  assert.throws(() => assertPaymentConfig(), PaymentConfigError);
});

test("live mode with live key ids (browser id equal or unset) starts", () => {
  liveEnv();
  assert.doesNotThrow(() => assertPaymentConfig());
  setEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_live_abc123");
  assert.doesNotThrow(() => assertPaymentConfig());
});

/* ------------------------------------------------- commerce mode at boot */

test("boot: transactional (the default) is exactly assertPaymentConfig — production without a gateway still refuses", () => {
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", undefined);
  assert.throws(() => assertBootConfig(), PaymentConfigError);
});

test("boot: catalogue mode in production needs no gateway", () => {
  setEnv("NODE_ENV", "production");
  setEnv("COMMERCE_MODE", "catalogue");
  setEnv("PAYMENT_GATEWAY", undefined);
  assert.doesNotThrow(() => assertBootConfig());
});

test("boot: catalogue mode does not excuse a bad gateway — dummy, unauthorised TEST and live-on-test-key are still refused", () => {
  setEnv("NODE_ENV", "production");
  setEnv("COMMERCE_MODE", "catalogue");
  setEnv("PAYMENT_GATEWAY", "dummy");
  assert.throws(() => assertBootConfig(), PaymentConfigError);
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_x");
  setEnv("RAZORPAY_KEY_SECRET", "s");
  setEnv("ALLOW_TEST_GATEWAY", undefined);
  assert.throws(() => assertBootConfig(), PaymentConfigError);
  setEnv("PAYMENT_GATEWAY", "razorpay-live");
  setEnv("RAZORPAY_WEBHOOK_SECRET", "w");
  assert.throws(() => assertBootConfig(), PaymentConfigError);
});

test("boot: catalogue mode with a valid live gateway (to settle and refund what was paid before) boots", () => {
  setEnv("NODE_ENV", "production");
  setEnv("COMMERCE_MODE", "catalogue");
  setEnv("PAYMENT_GATEWAY", "razorpay-live");
  setEnv("RAZORPAY_KEY_ID", "rzp_live_x");
  setEnv("RAZORPAY_KEY_SECRET", "s");
  setEnv("RAZORPAY_WEBHOOK_SECRET", "w");
  assert.doesNotThrow(() => assertBootConfig());
});

test("refund lookup searches subsequent pages and rejects an incomplete collection", async (t) => {
  setEnv("PAYMENT_GATEWAY", "razorpay-test");
  setEnv("RAZORPAY_KEY_ID", "rzp_test_fixture");
  setEnv("RAZORPAY_KEY_SECRET", "fixture");
  const provider = getPaymentProvider("razorpay-test");
  const items = Array.from({ length: 100 }, (_, i) => ({ id: `rfnd_${i}`, receipt: null, amount: 100, status: "processed" }));
  const hit = { id: "rfnd_wanted", receipt: "claim", amount: 500, status: "processed" };
  const offsets: string[] = [];
  let lastPage: { count: number; items: unknown[] } = { count: 1, items: [hit] };
  t.mock.method(https, "get", (origin: string, options: { path: string }, callback: (stream: Readable) => void) => {
    assert.equal(origin, "https://api.razorpay.com");
    const url = new URL(options.path, origin);
    assert.equal(url.pathname, "/v1/payments/pay_fixture/refunds");
    const offset = url.searchParams.get("skip")!;
    offsets.push(offset);
    const page = offset === "0" ? { count: 100, items } : lastPage;
    callback(Object.assign(Readable.from([Buffer.from(JSON.stringify(page))]), { statusCode: 200 }));
    return new EventEmitter();
  });
  await assert.rejects(provider.findRefund("invalid", "claim"), /INVALID_PAYMENT_ID/);
  assert.deepEqual(offsets, []);
  assert.deepEqual(await provider.findRefund("pay_fixture", "claim"), {
    refundId: hit.id, amountPaise: 500, status: "processed",
  });
  assert.deepEqual(offsets, ["0", "100"]);
  lastPage = { count: 1, items: [] };
  await assert.rejects(provider.findRefund("pay_fixture", "claim"), /LOOKUP_UNREADABLE/);

  const other = { ...hit, id: "rfnd_other", receipt: "other" };
  for (const invalid of [
    { id: undefined }, { id: 123 }, { id: " " }, { receipt: undefined }, { receipt: 123 },
    { status: undefined }, { status: "unknown" }, { amount: undefined }, { amount: 0 }, { amount: 0.5 },
  ]) {
    lastPage = { count: 2, items: [hit, { ...other, ...invalid }] };
    await assert.rejects(provider.findRefund("pay_fixture", "missing"), /LOOKUP_UNREADABLE/);
    await assert.rejects(provider.findRefund("pay_fixture", "claim"), /LOOKUP_UNREADABLE/);
  }
  lastPage = { count: 1, items: [other] };
  assert.equal(await provider.findRefund("pay_fixture", "missing"), null);
});

test("boot: an unknown COMMERCE_MODE refuses to boot", () => {
  setEnv("NODE_ENV", "production");
  setEnv("COMMERCE_MODE", "catalog");
  assert.throws(() => assertBootConfig(), /Invalid COMMERCE_MODE/);
});

test("production boot requires explicit commerce mode before gateway selection", () => {
  setEnv("VE_DEPLOY_ENV", "production");
  setEnv("NODE_ENV", "production");
  setEnv("PAYMENT_GATEWAY", undefined);
  for (const value of [undefined, "", "invalid"]) {
    setEnv("COMMERCE_MODE", value);
    assert.throws(() => assertBootConfig(), /COMMERCE_MODE/);
  }
  setEnv("COMMERCE_MODE", "catalogue");
  assert.doesNotThrow(() => assertBootConfig());
  setEnv("COMMERCE_MODE", "transactional");
  assert.throws(() => assertBootConfig(), PaymentConfigError);
});
