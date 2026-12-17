import { now } from './db.js';
import { HttpError } from './validate.js';
import { getOrderView, publishOrder } from './orders.js';

/** Sends an order to the kitchens, the pickup board and (if enabled) the customer's phone. */
export function releaseOrder({ db, hub, notifier }, tenant, orderId) {
  const view = getOrderView(db, orderId);
  publishOrder(hub, view);
  if (tenant.notify_on_placed) notifier.enqueue('placed', tenant, view);
  return view;
}

/** Starts (or restarts) online payment for an order; returns what the browser needs to open checkout. */
export async function startPayment({ db, payments }, tenant, order) {
  if (!['awaiting', 'expired'].includes(order.payment_status)) throw new HttpError(409, 'This order does not need payment', 'NOT_AWAITING');
  const gw = payments.forTenant(tenant);
  if (!gw) throw new HttpError(409, 'Online payment is not available here. Please pay cash at the counter.', 'PAYMENT_UNAVAILABLE');
  const description = `Order #${order.number} at ${tenant.name}`;
  let providerOrderId = order.payment_provider === gw.name ? order.provider_order_id : '';
  if (!providerOrderId) {
    try {
      ({ providerOrderId } = await gw.createPayment({
        orderId: order.id, amountCents: order.total_cents, currency: tenant.currency,
        notes: { courthub_order_id: order.id, order_number: String(order.number), food_court: tenant.slug },
      }));
    } catch (err) {
      console.error(`[payments] could not create ${gw.name} payment for order ${order.id}: ${err.message}`);
      throw new HttpError(502, 'Could not start the payment. Please try again, or pay cash at the counter.', 'PAYMENT_PROVIDER_ERROR');
    }
  }
  db.prepare("UPDATE orders SET payment_provider = ?, provider_order_id = ?, payment_status = 'awaiting' WHERE id = ?")
    .run(gw.name, providerOrderId, order.id);
  return gw.clientParams({ providerOrderId, amountCents: order.total_cents, currency: tenant.currency, description });
}

/**
 * Marks an order paid and releases it, exactly once. Called by both the browser confirmation and the
 * webhook, whichever arrives first. Late payments for expired orders are still honoured.
 */
export function markPaid(deps, tenant, orderId, { paymentId, amountCents }) {
  const o = deps.db.prepare('SELECT * FROM orders WHERE id = ? AND tenant_id = ?').get(orderId, tenant.id);
  if (!o) return false;
  if (amountCents !== undefined && amountCents !== o.total_cents) {
    console.error(`[payments] amount mismatch for order ${o.id}: paid ${amountCents}, expected ${o.total_cents}`);
    return false;
  }
  const { changes } = deps.db.prepare(`UPDATE orders SET payment_status = 'paid', payment_ref = ?, paid_at = ?
    WHERE id = ? AND payment_status IN ('awaiting', 'expired')`).run(paymentId, now(), o.id);
  if (changes) releaseOrder(deps, tenant, o.id);
  return changes > 0;
}

/** Checks the proof of payment the browser received from the gateway. */
export function confirmPayment(deps, tenant, order, payload) {
  if (order.payment_status === 'paid') return getOrderView(deps.db, order.id);
  if (!['awaiting', 'expired'].includes(order.payment_status)) throw new HttpError(409, 'This order does not need payment', 'NOT_AWAITING');
  const gw = deps.payments.gatewayFor(tenant, order.payment_provider);
  if (!gw) throw new HttpError(409, 'Payment has not been started for this order', 'NOT_STARTED');
  const result = gw.verifyPayment({ providerOrderId: order.provider_order_id, payload });
  if (!result.ok) throw new HttpError(402, 'The payment was not completed. You can try again.', 'PAYMENT_FAILED');
  markPaid(deps, tenant, order.id, { paymentId: result.paymentId });
  return getOrderView(deps.db, order.id);
}

export function handleWebhook(deps, tenant, rawBody, signature) {
  const gw = deps.payments.gatewayFor(tenant, 'razorpay');
  if (!gw) throw new HttpError(400, 'Razorpay is not connected for this food court', 'WEBHOOK_NOT_CONFIGURED');
  const ev = gw.parseWebhook(rawBody, signature);
  if (ev.type === 'paid' && ev.providerOrderId) {
    const o = deps.db.prepare('SELECT id FROM orders WHERE tenant_id = ? AND provider_order_id = ?').get(tenant.id, ev.providerOrderId);
    if (o) markPaid(deps, tenant, o.id, { paymentId: ev.paymentId, amountCents: ev.amountCents });
  }
  return ev;
}

/** Orders whose online payment never completed stop counting as "waiting" after a while. */
export function expireStale(db, minutes = 30) {
  const cutoff = new Date(Date.now() - minutes * 60e3).toISOString();
  return db.prepare("UPDATE orders SET payment_status = 'expired' WHERE payment_status = 'awaiting' AND created_at < ?").run(cutoff).changes;
}

/** Full refund. Online payments are refunded through the gateway first; cash is just recorded. */
export async function refundOrder(deps, tenant, order) {
  if (order.payment_status !== 'paid') throw new HttpError(409, 'Only paid orders can be refunded', 'BAD_TRANSITION');
  let refundRef = '';
  if (order.payment_provider && order.payment_ref) {
    const gw = deps.payments.gatewayFor(tenant, order.payment_provider);
    if (!gw) throw new HttpError(409, 'Reconnect the payment account to refund this order', 'PAYMENT_UNAVAILABLE');
    try {
      ({ refundId: refundRef } = await gw.refund({ paymentId: order.payment_ref, amountCents: order.total_cents }));
    } catch (err) {
      throw new HttpError(502, `Refund failed: ${err.message}`, 'REFUND_FAILED');
    }
  }
  deps.db.prepare("UPDATE orders SET payment_status = 'refunded', refund_ref = ? WHERE id = ? AND payment_status = 'paid'").run(refundRef, order.id);
  return getOrderView(deps.db, order.id);
}
