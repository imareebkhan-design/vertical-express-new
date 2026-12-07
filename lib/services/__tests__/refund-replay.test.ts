import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { requestRefund } from "../refunds";
import { settleCapturedPayment, listCapturedPaymentsOnDeadOrders } from "../checkout";

let userId: string;
const orders: string[] = [];
const payments: string[] = [];
before(async () => {
  userId = (await db.user.create({ data: { id: randomUUID(), firebaseUid: `refund-replay-${randomUUID()}` } })).id;
});
after(async () => {
  await db.paymentRefund.deleteMany({ where: { orderId: { in: orders } } });
  await db.auditLog.deleteMany({ where: { entityType: "payment", entityId: { in: payments } } });
  await db.orderStatusEvent.deleteMany({ where: { orderId: { in: orders } } });
  await db.payment.deleteMany({ where: { orderId: { in: orders } } });
  await db.order.deleteMany({ where: { id: { in: orders } } });
  await db.user.delete({ where: { id: userId } });
});

async function fixture() {
  const order = await db.order.create({ data: {
    orderNo: `REPLAY-${randomUUID()}`, userId, address: {}, status: "cancelled",
    paymentMethod: "razorpay", subtotalPaise: 19900, totalPaise: 19900,
  } });
  orders.push(order.id);
  const payment = await db.payment.create({ data: {
    orderId: order.id, gateway: "razorpay", gatewayOrderId: `order_${randomUUID()}`,
    gatewayPaymentId: `pay_${randomUUID()}`, amountPaise: 19900, status: "captured", signatureVerified: true,
  } });
  payments.push(payment.id);
  const params = { paymentId: payment.id, orderId: order.id, orderNo: order.orderNo,
    amountPaise: 19900, gatewayPaymentId: payment.gatewayPaymentId };
  return { order, payment, params };
}
async function refund(paymentId: string) {
  return requestRefund({ paymentId, reason: "Synthetic cancelled order refund", actorEmail: "ops@example.test" }, {
    provider: { refundPayment: async () => ({ refundId: `rfnd_${randomUUID()}`, status: "processed" }) },
  });
}

test("refunded capture stays refunded on client and new webhook event replays", async () => {
  const { order, payment, params } = await fixture();
  assert.equal((await refund(payment.id)).ok, true);
  const beforeEvents = await db.orderStatusEvent.count({ where: { orderId: order.id } });
  for (const source of ["client", "webhook"] as const) {
    await settleCapturedPayment({ ...params, source, eventId: `evt_${randomUUID()}` });
    assert.equal((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "refunded");
  }
  assert.equal(await db.orderStatusEvent.count({ where: { orderId: order.id } }), beforeEvents);
  assert.equal((await listCapturedPaymentsOnDeadOrders()).some(p => p.id === payment.id), false);
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "cancelled");
});

test("a new capture after a refund is recorded once; its refunded replay is not another capture", async () => {
  const { order, payment, params } = await fixture();
  await refund(payment.id);
  const secondId = `pay_${randomUUID()}`;
  const second = { ...params, gatewayPaymentId: secondId, source: "webhook" as const };
  await Promise.all([settleCapturedPayment(second), settleCapturedPayment(second)]);
  let rows = await db.payment.findMany({ where: { orderId: order.id } });
  assert.equal(rows.length, 2);
  assert.equal(rows.find(p => p.id === payment.id)?.status, "refunded");
  const duplicate = rows.find(p => p.gatewayPaymentId === secondId)!;
  payments.push(duplicate.id);
  assert.equal(duplicate.status, "captured");
  assert.equal((await refund(duplicate.id)).ok, true);
  await settleCapturedPayment(second);
  rows = await db.payment.findMany({ where: { orderId: order.id } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(p => p.status === "refunded"));
});

test("concurrent refund completion and capture replay preserve the final refund", async () => {
  const { payment, params } = await fixture();
  await Promise.all([refund(payment.id), settleCapturedPayment({ ...params, source: "client" })]);
  assert.equal((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "refunded");
});
