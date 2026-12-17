import crypto from 'node:crypto';
import { now } from './db.js';
import { HttpError } from './validate.js';

/**
 * Subscription billing: businesses pay the platform their monthly plan fee through Razorpay Subscriptions,
 * charged to the PLATFORM's Razorpay account (separate from each business's own account for customer orders).
 *
 * Flow: the owner picks a plan → the server creates a Razorpay subscription that starts when the free trial
 * ends → the owner authorises a UPI AutoPay / card mandate in Razorpay Checkout → Razorpay charges every month
 * and tells us through webhooks (charged, pending = payment failed and retrying, halted, cancelled).
 */

const rand = () => crypto.randomBytes(6).toString('hex');
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const DAY = 86400e3;

export function razorpayBilling({ keyId, keySecret, webhookSecret, fetchImpl = fetch }) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(`https://api.razorpay.com/v1${path}`, {
      method,
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.description || `Razorpay error ${res.status}`);
    return data;
  };
  return {
    name: 'razorpay',
    keyId,
    async createPlan({ name, amountCents, currency }) {
      const p = await call('POST', '/plans', { period: 'monthly', interval: 1, item: { name, amount: amountCents, currency } });
      return p.id;
    },
    async createSubscription({ planId, startAt, notes }) {
      const body = { plan_id: planId, total_count: 120, customer_notify: 1, notes };
      if (startAt) body.start_at = Math.floor(startAt / 1000);
      const s = await call('POST', '/subscriptions', body);
      return { id: s.id };
    },
    async changePlan(subscriptionId, planId) {
      await call('PATCH', `/subscriptions/${encodeURIComponent(subscriptionId)}`, { plan_id: planId, schedule_change_at: 'now', customer_notify: 1 });
    },
    async cancel(subscriptionId, atCycleEnd) {
      await call('POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 });
    },
    /** Checkout returns payment id + subscription id + signature = HMAC(payment_id|subscription_id, key_secret). */
    verifyCheckout({ subscriptionId, payload }) {
      const { razorpay_payment_id: pid, razorpay_subscription_id: sid, razorpay_signature: sig } = payload || {};
      if (typeof pid !== 'string' || typeof sig !== 'string' || sid !== subscriptionId) return false;
      return safeEqual(hmac(keySecret, `${pid}|${subscriptionId}`), sig);
    },
    parseWebhook(rawBody, signature) {
      if (!webhookSecret) throw new HttpError(400, 'Billing webhook secret is not set', 'WEBHOOK_NOT_CONFIGURED');
      if (!signature || !safeEqual(hmac(webhookSecret, rawBody), signature)) throw new HttpError(400, 'Invalid webhook signature', 'BAD_SIGNATURE');
      const body = JSON.parse(rawBody.toString('utf8'));
      const sub = body.payload?.subscription?.entity;
      const pay = body.payload?.payment?.entity;
      return {
        event: body.event,
        subscriptionId: sub?.id,
        currentEnd: sub?.current_end ? new Date(sub.current_end * 1000).toISOString() : null,
        payment: pay ? { id: pay.id, amountCents: pay.amount, currency: pay.currency } : null,
      };
    },
  };
}

/** Development stand-in: a "Subscribe (test)" button instead of Razorpay Checkout. Never used in production. */
export function mockBilling() {
  return {
    name: 'mock',
    keyId: '',
    async createPlan({ name }) { return `mock_plan_${name.toLowerCase().replace(/\W+/g, '_')}`; },
    async createSubscription() { return { id: `mock_sub_${rand()}` }; },
    async changePlan() {},
    async cancel() {},
    verifyCheckout: ({ payload }) => payload?.mockResult === 'success',
  };
}

export function makeBilling({ config, fetchImpl = fetch }) {
  const b = config.billing || { provider: 'none' };
  if (b.provider === 'razorpay') return razorpayBilling({ keyId: b.keyId, keySecret: b.keySecret, webhookSecret: b.webhookSecret, fetchImpl });
  if (b.provider === 'mock') return mockBilling();
  return null;
}

/**
 * Can this business take orders, and what should its owner be told?
 * Only enforced when billing is switched on. Businesses the platform bills by hand ('manual') are never locked.
 */
export function billingState(t, { enforced = true, graceDays = 3 } = {}) {
  const at = Date.now();
  const trialEnd = t.trial_ends_at ? Date.parse(t.trial_ends_at) : null;
  const periodEnd = t.current_period_end ? Date.parse(t.current_period_end) : null;
  const daysUntil = ms => Math.max(0, Math.ceil((ms - at) / DAY));
  const out = (level, message, lockAt = null) => {
    const locked = enforced && lockAt !== null && at >= lockAt;
    return {
      status: t.billing_status, level: locked ? 'locked' : level, canTakeOrders: !locked, message: locked ? lockedMessage : message,
      trialEndsAt: t.trial_ends_at || null, trialDaysLeft: trialEnd ? daysUntil(trialEnd) : null,
      currentPeriodEnd: t.current_period_end || null, enforced,
    };
  };
  const lockedMessage = 'Online ordering is paused because the subscription is not active. Subscribe on the Billing tab to turn it back on.';
  switch (t.billing_status) {
    case 'manual':
      return out('ok', '');
    case 'active':
      return out('ok', '');
    case 'authenticated':
      return out('ok', trialEnd && trialEnd > at ? `Subscribed. Your first payment is taken when the trial ends in ${daysUntil(trialEnd)} day(s).` : '');
    case 'past_due':
      return out('warn', 'Your last subscription payment failed. Razorpay will retry it; make sure your UPI AutoPay or card is working.');
    case 'halted': {
      const lockAt = Date.parse(t.billing_updated_at || now()) + graceDays * DAY;
      return out('warn', `Your subscription payments failed. Subscribe again within ${daysUntil(lockAt)} day(s) to keep taking orders.`, lockAt);
    }
    case 'cancelled': {
      const end = periodEnd ?? trialEnd ?? at;
      return out('warn', `Your subscription is cancelled. Online ordering stays on until ${new Date(end).toDateString()}.`, end);
    }
    case 'trialing':
    default: {
      if (!trialEnd) return out('ok', '');
      if (at < trialEnd) return out('info', `Free trial: ${daysUntil(trialEnd)} day(s) left. Subscribe any time; you are only charged when the trial ends.`);
      const lockAt = trialEnd + graceDays * DAY;
      return out('warn', `Your free trial has ended. Subscribe within ${daysUntil(lockAt)} day(s) to keep taking orders.`, lockAt);
    }
  }
}

/** Razorpay plan id for one of our plans, created on first use (and again if the price changes). */
export async function razorpayPlanFor(db, gw, plan) {
  if (plan.razorpay_plan_id && plan.razorpay_plan_amount === plan.price_cents) return plan.razorpay_plan_id;
  const id = await gw.createPlan({ name: `CourtHub ${plan.name}`, amountCents: plan.price_cents, currency: plan.currency });
  db.prepare('UPDATE plans SET razorpay_plan_id = ?, razorpay_plan_amount = ? WHERE id = ?').run(id, plan.price_cents, plan.id);
  return id;
}

/**
 * Billing emails to a business's owners. Each kind of email is sent once per event (dedupe keys), so
 * a webhook Razorpay delivers twice, or the same change reported by both the browser and the webhook,
 * never produces two emails.
 */
export function billingEmail({ db, mailer }, tenantId, kind, extra = {}) {
  if (!mailer) return;
  const t = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId);
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(t.subscription_plan_id || t.plan_id);
  const base = { planName: plan?.name, amountCents: plan?.price_cents, currency: plan?.currency };
  const sub = t.razorpay_subscription_id;
  switch (kind) {
    case 'started': {
      const trialRunning = t.trial_ends_at && Date.parse(t.trial_ends_at) > Date.now();
      return mailer.toOwners(t, 'subscription_started', { ...base, firstChargeAt: trialRunning ? t.trial_ends_at : null }, { dedupeKey: `started:${sub}` });
    }
    case 'receipt':
      return mailer.toOwners(t, 'payment_receipt', {
        ...base, amountCents: extra.payment.amountCents, currency: extra.payment.currency, paymentId: extra.payment.id, at: now(), periodEnd: t.current_period_end,
      }, { dedupeKey: `receipt:${extra.payment.id}` });
    case 'failed':
      return mailer.toOwners(t, 'payment_failed', base, { dedupeKey: `failed:${sub}:${now().slice(0, 10)}` });
    case 'halted':
      return mailer.toOwners(t, 'subscription_halted', { ...base, pauseAt: new Date(Date.now() + (extra.graceDays ?? 3) * DAY).toISOString() }, { dedupeKey: `halted:${sub}` });
    case 'cancelled':
      return mailer.toOwners(t, 'subscription_cancelled', { ...base, until: t.current_period_end || t.trial_ends_at }, { dedupeKey: `cancelled:${sub}` });
    default:
  }
}

/** Applies a Razorpay subscription webhook to the business it belongs to. */
export function applyBillingEvent(db, ev, { mailer = null, graceDays = 3 } = {}) {
  if (!ev.subscriptionId) return 'ignored';
  const t = db.prepare('SELECT * FROM tenants WHERE razorpay_subscription_id = ?').get(ev.subscriptionId);
  if (!t) return 'ignored';
  const result = applyBillingEventTo(db, t, ev);
  const mail = (kind, extra) => billingEmail({ db, mailer }, t.id, kind, extra);
  if (result === 'authenticated' || result === 'active') mail('started');
  if (result === 'charged' && ev.payment) mail('receipt', { payment: ev.payment });
  if (result === 'past_due') mail('failed');
  if (result === 'halted') mail('halted', { graceDays });
  if (result === 'cancelled') mail('cancelled');
  return result;
}

function applyBillingEventTo(db, t, ev) {
  const set = (status, extra = {}) => {
    const fields = { billing_status: status, billing_updated_at: now(), ...extra };
    const keys = Object.keys(fields);
    db.prepare(`UPDATE tenants SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => fields[k]), t.id);
  };
  const periodEnd = ev.currentEnd ? { current_period_end: ev.currentEnd } : {};
  switch (ev.event) {
    case 'subscription.authenticated':
      set('authenticated', { plan_id: t.subscription_plan_id || t.plan_id });
      return 'authenticated';
    case 'subscription.activated':
      set('active', { plan_id: t.subscription_plan_id || t.plan_id, ...periodEnd });
      return 'active';
    case 'subscription.charged':
      set('active', { plan_id: t.subscription_plan_id || t.plan_id, ...periodEnd });
      if (ev.payment) recordInvoice(db, t, ev.subscriptionId, ev.payment);
      return 'charged';
    case 'subscription.pending':
      set('past_due');
      return 'past_due';
    case 'subscription.halted':
      set('halted');
      return 'halted';
    case 'subscription.cancelled':
    case 'subscription.completed':
      set('cancelled', periodEnd);
      return 'cancelled';
    default:
      return 'ignored';
  }
}

export function recordInvoice(db, t, subscriptionId, payment) {
  db.prepare(`INSERT OR IGNORE INTO billing_invoices (id, tenant_id, payment_id, subscription_id, plan_id, amount_cents, currency, paid_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(crypto.randomUUID(), t.id, payment.id, subscriptionId, t.subscription_plan_id || t.plan_id, payment.amountCents, payment.currency, now());
}
