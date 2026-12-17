import crypto from 'node:crypto';
import { HttpError } from './validate.js';
import { encrypt, decrypt } from './secrets.js';

/**
 * Payment gateways. Each one has:
 *   createPayment({ orderId, amountCents, currency, notes }) -> { providerOrderId }   (server-side, before checkout)
 *   clientParams({ providerOrderId, amountCents, currency, description })           (what the browser needs)
 *   verifyPayment({ providerOrderId, payload }) -> { ok, paymentId }                 (checks the browser's proof)
 *   parseWebhook(rawBody, signature) -> { type: 'paid' | 'ignored', ... }            (optional)
 *   refund({ paymentId, amountCents }) -> { refundId }
 *
 * Money flow: each food court connects its own Razorpay account, so customer payments settle straight
 * to the food court. The platform never holds their money; it charges food courts its subscription.
 */

const rand = () => crypto.randomBytes(6).toString('hex');
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Simulated payments for development: the browser shows a "Pay (test)" dialog. Never enabled in production. */
export function mockGateway() {
  return {
    name: 'mock',
    async createPayment() {
      return { providerOrderId: `mock_order_${rand()}` };
    },
    clientParams: ({ providerOrderId, amountCents, currency, description }) => ({ provider: 'mock', providerOrderId, amountCents, currency, description }),
    verifyPayment: ({ payload }) => (payload?.mockResult === 'success' ? { ok: true, paymentId: `mock_pay_${rand()}` } : { ok: false }),
    async refund() {
      return { refundId: `mock_rfnd_${rand()}` };
    },
  };
}

const RZP_API = 'https://api.razorpay.com/v1';

async function razorpayCall({ keyId, keySecret, fetchImpl }, method, path, body) {
  const res = await fetchImpl(RZP_API + path, {
    method,
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.description || `Razorpay error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Razorpay Standard Checkout:
 *   1. server creates a Razorpay order for the exact amount (POST /v1/orders)
 *   2. the browser opens Razorpay Checkout with that order id; the customer pays by UPI / card / etc.
 *   3. the browser sends back payment id + signature; the server checks HMAC(order_id|payment_id, key_secret)
 *   4. a webhook (payment.captured / order.paid) confirms it too, in case the customer closed the page
 * Turn on automatic capture in the Razorpay dashboard so payments are captured without an extra call.
 */
export function razorpayGateway({ keyId, keySecret, webhookSecret, fetchImpl = fetch }) {
  const creds = { keyId, keySecret, fetchImpl };
  return {
    name: 'razorpay',
    async createPayment({ orderId, amountCents, currency, notes }) {
      const data = await razorpayCall(creds, 'POST', '/orders', { amount: amountCents, currency, receipt: orderId.slice(0, 40), notes });
      return { providerOrderId: data.id };
    },
    clientParams: ({ providerOrderId, amountCents, currency, description }) => ({ provider: 'razorpay', keyId, providerOrderId, amountCents, currency, description }),
    verifyPayment({ providerOrderId, payload }) {
      const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = payload || {};
      if (typeof pid !== 'string' || typeof sig !== 'string' || oid !== providerOrderId) return { ok: false };
      return safeEqual(hmac(keySecret, `${providerOrderId}|${pid}`), sig) ? { ok: true, paymentId: pid } : { ok: false };
    },
    parseWebhook(rawBody, signature) {
      if (!webhookSecret) throw new HttpError(400, 'Webhook secret is not set for this food court', 'WEBHOOK_NOT_CONFIGURED');
      if (!signature || !safeEqual(hmac(webhookSecret, rawBody), signature)) throw new HttpError(400, 'Invalid webhook signature', 'BAD_SIGNATURE');
      const body = JSON.parse(rawBody.toString('utf8'));
      const payment = body.payload?.payment?.entity;
      if (body.event === 'payment.captured' && payment) {
        return { type: 'paid', providerOrderId: payment.order_id, paymentId: payment.id, amountCents: payment.amount };
      }
      if (body.event === 'order.paid' && payment) {
        return { type: 'paid', providerOrderId: body.payload.order?.entity?.id || payment.order_id, paymentId: payment.id, amountCents: payment.amount };
      }
      return { type: 'ignored', event: body.event };
    },
    async refund({ paymentId, amountCents }) {
      const data = await razorpayCall(creds, 'POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountCents });
      return { refundId: data.id };
    },
  };
}

/** Checks keys with a harmless read call. Returns false if Razorpay rejects them. */
export async function validateRazorpayKeys({ keyId, keySecret, fetchImpl = fetch }) {
  try {
    await razorpayCall({ keyId, keySecret, fetchImpl }, 'GET', '/orders?count=1');
    return true;
  } catch (err) {
    if (err.status === 401) return false;
    throw err;
  }
}

/** Picks the gateway for a food court: its own Razorpay account, else the simulator in development. */
export function makePayments({ config, fetchImpl = fetch }) {
  const devMock = config.paymentProvider === 'mock';
  const razorpayFor = t => (t.razorpay_key_id
    ? razorpayGateway({
      keyId: t.razorpay_key_id,
      keySecret: decrypt(config, t.razorpay_key_secret_enc),
      webhookSecret: decrypt(config, t.razorpay_webhook_secret_enc),
      fetchImpl,
    })
    : null);

  return {
    devMock,
    forTenant: t => razorpayFor(t) || (devMock ? mockGateway() : null),
    gatewayFor: (t, name) => (name === 'razorpay' ? razorpayFor(t) : name === 'mock' && devMock ? mockGateway() : null),
    methodsFor: t => (t.razorpay_key_id || devMock ? ['upi', 'card', 'cash'] : ['cash']),
    validateRazorpayKeys: (keyId, keySecret) => validateRazorpayKeys({ keyId, keySecret, fetchImpl }),
    encrypt: v => encrypt(config, v),
  };
}
