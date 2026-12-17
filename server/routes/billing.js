import { Router } from 'express';
import { HttpError, bad, oneOf } from '../validate.js';
import { now } from '../db.js';
import { planOut } from '../serializers.js';
import { billingState, razorpayPlanFor, recordInvoice, billingEmail } from '../billing.js';

const SUBSCRIBED = ['authenticated', 'active', 'past_due'];
const DAY = 86400e3;

/** Checks the stall limit, updates the Razorpay subscription if there is one, then records the new plan. */
export async function changeTenantPlan({ db, billing }, t, planId) {
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(String(planId));
  if (!plan) throw bad('Unknown plan');
  const stalls = db.prepare('SELECT COUNT(*) AS n FROM stalls WHERE tenant_id = ? AND archived = 0').get(t.id).n;
  if (stalls > plan.max_stalls) {
    throw new HttpError(409, `${t.name} has ${stalls} stalls or stations; the ${plan.name} plan allows ${plan.max_stalls}. Remove some first.`, 'PLAN_LIMIT');
  }
  const subscribed = SUBSCRIBED.includes(t.billing_status) && t.razorpay_subscription_id;
  if (subscribed && billing) {
    try {
      await billing.changePlan(t.razorpay_subscription_id, await razorpayPlanFor(db, billing, plan));
    } catch (err) {
      throw new HttpError(502, `Could not change the subscription: ${err.message}`, 'BILLING_PROVIDER_ERROR');
    }
  }
  db.prepare('UPDATE tenants SET plan_id = ?, subscription_plan_id = ?, billing_updated_at = ? WHERE id = ?')
    .run(plan.id, subscribed ? plan.id : t.subscription_plan_id, now(), t.id);
  return plan;
}

/** The business owner's Billing tab: subscribe to a plan, change it, cancel, see payments. */
export function billingRoutes(deps) {
  const { db, auth, billing, config } = deps;
  const r = Router();
  r.use(auth.authenticate, auth.requireRole('court_admin'));
  const stateOpts = () => ({ enforced: !!billing, graceDays: config.billing?.graceDays ?? 3 });
  const fresh = req => db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.tenant.id);

  const view = t => ({
    provider: billing ? billing.name : 'none',
    state: billingState(t, stateOpts()),
    planId: t.plan_id,
    subscription: t.razorpay_subscription_id && t.billing_status !== 'trialing'
      ? { id: t.razorpay_subscription_id, planId: t.subscription_plan_id, status: t.billing_status, currentPeriodEnd: t.current_period_end } : null,
    plans: db.prepare('SELECT * FROM plans ORDER BY sort').all()
      .filter(p => (t.business_type === 'restaurant' ? ['solo', 'enterprise'] : ['basic', 'pro', 'enterprise']).includes(p.id) || p.id === t.plan_id)
      .map(planOut),
    invoices: db.prepare('SELECT * FROM billing_invoices WHERE tenant_id = ? ORDER BY paid_at DESC LIMIT 24').all(t.id)
      .map(i => ({ id: i.payment_id, planId: i.plan_id, amountCents: i.amount_cents, currency: i.currency, paidAt: i.paid_at })),
  });

  r.get('/', (req, res) => res.json(view(req.tenant)));

  // Creates a Razorpay subscription that starts when the trial (or the already-paid period) ends.
  r.post('/subscribe', async (req, res) => {
    if (!billing) throw new HttpError(409, 'Billing is not switched on for this platform', 'BILLING_OFF');
    const t = req.tenant;
    if (SUBSCRIBED.includes(t.billing_status)) throw new HttpError(409, 'You already have a subscription. Change plan instead.', 'ALREADY_SUBSCRIBED');
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(oneOf(req.body?.planId, 'Plan', db.prepare('SELECT id FROM plans').all().map(p => p.id)));
    const stalls = db.prepare('SELECT COUNT(*) AS n FROM stalls WHERE tenant_id = ? AND archived = 0').get(t.id).n;
    if (stalls > plan.max_stalls) throw new HttpError(409, `The ${plan.name} plan allows ${plan.max_stalls}; you have ${stalls}. Remove some first.`, 'PLAN_LIMIT');

    let subId = t.razorpay_subscription_id;
    const reusable = subId && t.subscription_plan_id === plan.id && ['trialing', 'halted', 'cancelled'].includes(t.billing_status)
      && t.billing_updated_at && Date.now() - Date.parse(t.billing_updated_at) < DAY && t.subscription_plan_id;
    if (!reusable) {
      const paidUntil = Math.max(Date.parse(t.trial_ends_at || 0) || 0, t.billing_status === 'cancelled' ? Date.parse(t.current_period_end || 0) || 0 : 0);
      const startAt = paidUntil > Date.now() + 60e3 ? paidUntil : null; // no charge until the trial / paid period ends
      try {
        ({ id: subId } = await billing.createSubscription({
          planId: await razorpayPlanFor(db, billing, plan), startAt, notes: { courthub_tenant: t.slug, plan: plan.id },
        }));
      } catch (err) {
        throw new HttpError(502, `Could not start the subscription: ${err.message}`, 'BILLING_PROVIDER_ERROR');
      }
      db.prepare('UPDATE tenants SET razorpay_subscription_id = ?, subscription_plan_id = ?, billing_updated_at = ? WHERE id = ?')
        .run(subId, plan.id, now(), t.id);
    }
    res.json({
      checkout: { provider: billing.name, keyId: billing.keyId, subscriptionId: subId, planName: plan.name, amountCents: plan.price_cents, currency: plan.currency },
    });
  });

  // The owner finished Razorpay Checkout; check Razorpay's signature before trusting it.
  r.post('/confirm', (req, res) => {
    if (!billing) throw new HttpError(409, 'Billing is not switched on', 'BILLING_OFF');
    const t = req.tenant;
    if (!t.razorpay_subscription_id) throw new HttpError(409, 'Start a subscription first', 'NOT_STARTED');
    if (!billing.verifyCheckout({ subscriptionId: t.razorpay_subscription_id, payload: req.body })) {
      throw new HttpError(402, 'The payment authorisation was not completed. Please try again.', 'BILLING_FAILED');
    }
    const trialRunning = t.trial_ends_at && Date.parse(t.trial_ends_at) > Date.now();
    if (trialRunning) {
      // Mandate set up; Razorpay takes the first payment when the trial ends (webhook: subscription.charged).
      db.prepare(`UPDATE tenants SET billing_status = 'authenticated', plan_id = subscription_plan_id, current_period_end = trial_ends_at,
        billing_updated_at = ? WHERE id = ?`).run(now(), t.id);
    } else {
      db.prepare(`UPDATE tenants SET billing_status = 'active', plan_id = subscription_plan_id, current_period_end = ?, billing_updated_at = ? WHERE id = ?`)
        .run(new Date(Date.now() + 30 * DAY).toISOString(), now(), t.id);
      // Razorpay's subscription.charged webhook records the real invoice; the simulator records one here.
      if (billing.name === 'mock') {
        const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(t.subscription_plan_id);
        const payment = { id: `mock_pay_${Date.now()}`, amountCents: p.price_cents, currency: p.currency };
        recordInvoice(db, fresh(req), t.razorpay_subscription_id, payment);
        billingEmail(deps, t.id, 'receipt', { payment });
      }
    }
    billingEmail(deps, t.id, 'started');
    res.json(view(fresh(req)));
  });

  r.post('/change-plan', async (req, res) => {
    await changeTenantPlan(deps, req.tenant, req.body?.planId);
    res.json(view(fresh(req)));
  });

  // Stops future charges. The business keeps working until the end of the period already paid for.
  r.post('/cancel', async (req, res) => {
    const t = req.tenant;
    if (!SUBSCRIBED.includes(t.billing_status)) throw new HttpError(409, 'There is no active subscription to cancel', 'NOT_SUBSCRIBED');
    const notChargedYet = t.billing_status === 'authenticated';
    try {
      if (billing) await billing.cancel(t.razorpay_subscription_id, !notChargedYet);
    } catch (err) {
      throw new HttpError(502, `Could not cancel the subscription: ${err.message}`, 'BILLING_PROVIDER_ERROR');
    }
    db.prepare(`UPDATE tenants SET billing_status = 'cancelled', current_period_end = COALESCE(current_period_end, trial_ends_at, ?),
      billing_updated_at = ? WHERE id = ?`).run(now(), now(), t.id);
    billingEmail(deps, t.id, 'cancelled');
    res.json(view(fresh(req)));
  });

  return r;
}
