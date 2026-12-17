import { Router } from 'express';
import { HttpError, notFound, oneOf, opt, int } from '../validate.js';
import { updateRow, now } from '../db.js';
import { tenantOut, planOut } from '../serializers.js';
import { createTenant } from '../tenants.js';
import { billingState } from '../billing.js';
import { changeTenantPlan } from './billing.js';
import { createToken, DAY } from '../tokens.js';

/** The SaaS owner: onboards businesses (tenants), sets their plan and billing, suspends or reactivates them. */
export function platformRoutes(deps) {
  const { db, hub, auth, billing, config } = deps;
  const r = Router();
  r.use(auth.authenticate, auth.requireRole('platform_admin'));

  const plans = () => db.prepare('SELECT * FROM plans ORDER BY sort').all();

  r.get('/plans', (req, res) => res.json({ plans: plans().map(planOut) }));

  r.get('/overview', (req, res) => {
    const rows = db.prepare(`
      SELECT t.*, p.name AS plan_name, p.price_cents AS plan_price_cents,
        (SELECT COUNT(*) FROM stalls s WHERE s.tenant_id = t.id AND s.archived = 0) AS stall_count,
        (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = t.id) AS order_count,
        (SELECT COALESCE(SUM(total_cents), 0) FROM orders o WHERE o.tenant_id = t.id AND o.payment_status IN ('pending','paid')) AS gmv_cents,
        (SELECT email FROM users u WHERE u.tenant_id = t.id AND u.role = 'court_admin' ORDER BY u.created_at LIMIT 1) AS admin_email,
        (SELECT COUNT(*) FROM notifications n WHERE n.tenant_id = t.id AND n.status = 'sent' AND n.created_at >= ?) AS messages_30d
      FROM tenants t JOIN plans p ON p.id = t.plan_id ORDER BY t.created_at`).all(new Date(Date.now() - 30 * 86400e3).toISOString());
    const tenants = rows.map(t => ({
      ...tenantOut(t), planName: t.plan_name, planPriceCents: t.plan_price_cents, stallCount: t.stall_count,
      orderCount: t.order_count, gmvCents: t.gmv_cents, adminEmail: t.admin_email, messages30d: t.messages_30d,
      onlinePayments: !t.razorpay_key_id ? 'none' : t.razorpay_key_id.startsWith('rzp_live_') ? 'live' : 'test',
      billing: billingState(t, { enforced: !!billing, graceDays: config.billing?.graceDays ?? 3 }),
    }));
    const active = tenants.filter(t => t.status === 'active');
    const onTrial = t => t.trialEndsAt && t.trialEndsAt > new Date().toISOString();
    // Monthly revenue: subscriptions being charged, plus businesses billed by hand once past any trial.
    const paying = active.filter(t => ['active', 'past_due'].includes(t.billingStatus) || (t.billingStatus === 'manual' && !onTrial(t)));
    const mrr = paying.reduce((a, t) => a + t.planPriceCents, 0);
    res.json({
      kpis: {
        tenants: tenants.length, activeTenants: active.length, mrrCents: mrr, arrCents: mrr * 12,
        stalls: tenants.reduce((a, t) => a + t.stallCount, 0), orders: tenants.reduce((a, t) => a + t.orderCount, 0),
        messages30d: tenants.reduce((a, t) => a + t.messages30d, 0),
        onTrial: tenants.filter(t => t.trialEndsAt && t.trialEndsAt > new Date().toISOString()).length,
        paying: paying.length,
        pastDue: tenants.filter(t => ['past_due', 'halted'].includes(t.billingStatus)).length,
        locked: tenants.filter(t => !t.billing.canTakeOrders).length,
        billingProvider: billing ? billing.name : 'none',
        selfSignups30d: tenants.filter(t => t.signupSource === 'self' && t.createdAt >= new Date(Date.now() - 30 * 86400e3).toISOString()).length,
      },
      tenants, plans: plans().map(planOut),
    });
  });

  // Email log. Message bodies (which can contain sign-in links) are only shown in development (mock email),
  // so a platform admin can never use a live password-reset link meant for someone else.
  r.get('/emails', (req, res) => {
    const showBodies = config.email?.provider === 'mock';
    const rows = db.prepare(`SELECT e.*, t.name AS tenant_name FROM emails e LEFT JOIN tenants t ON t.id = e.tenant_id
      ORDER BY e.created_at DESC LIMIT 50`).all();
    res.json({
      provider: config.email?.provider || 'none', showBodies,
      emails: rows.map(e => ({
        id: e.id, to: e.to_email, template: e.template, subject: e.subject, status: e.status, error: e.error,
        business: e.tenant_name, createdAt: e.created_at, text: showBodies ? e.body_text : undefined,
      })),
    });
  });

  r.post('/tenants', (req, res) => {
    const { tenant, user } = createTenant(db, req.body || {}, { source: 'platform', invite: true });
    // The owner chooses their own password from the email, instead of being sent one.
    const token = createToken(db, user.id, 'reset_password', 7 * DAY);
    deps.mailer.send('account_ready', user.email, {
      name: user.name, tenantName: tenant.name, role: 'owner', link: deps.mailer.link(`reset/${token}`),
    }, { tenantId: tenant.id });
    res.status(201).json({ tenant: tenantOut(tenant) });
  });

  r.patch('/tenants/:id', async (req, res) => {
    const t = db.prepare('SELECT * FROM tenants WHERE id = ?').get(String(req.params.id));
    if (!t) throw notFound('Business');
    const b = req.body || {};
    const planId = opt(b.planId, v => oneOf(v, 'Plan', plans().map(p => p.id)));
    const status = opt(b.status, v => oneOf(v, 'Status', ['active', 'suspended']));
    const extendTrialDays = opt(b.extendTrialDays, v => int(v, 'Days', { min: 1, max: 365 }));
    const billingStatus = opt(b.billingStatus, v => oneOf(v, 'Billing', ['manual']));
    if (planId) await changeTenantPlan(deps, t, planId); // also updates a Razorpay subscription if there is one
    if (extendTrialDays) {
      if (['authenticated', 'active', 'past_due'].includes(t.billing_status)) {
        throw new HttpError(409, 'This business already has a paid subscription', 'ALREADY_SUBSCRIBED');
      }
      const from = Math.max(Date.now(), Date.parse(t.trial_ends_at || 0) || 0);
      db.prepare(`UPDATE tenants SET trial_ends_at = ?, billing_status = 'trialing', billing_updated_at = ? WHERE id = ?`)
        .run(new Date(from + extendTrialDays * 86400e3).toISOString(), now(), t.id);
    }
    // "Billed by us directly": never locked, not charged through Razorpay (e.g. invoiced enterprise customers).
    if (billingStatus === 'manual') {
      if (['authenticated', 'active', 'past_due'].includes(t.billing_status)) {
        throw new HttpError(409, 'Cancel the business\'s Razorpay subscription first', 'ALREADY_SUBSCRIBED');
      }
      db.prepare(`UPDATE tenants SET billing_status = 'manual', billing_updated_at = ? WHERE id = ?`).run(now(), t.id);
    }
    updateRow(db, 'tenants', t.id, { status });
    if (status) hub.publish(`public:${t.id}`, 'menu', {});
    res.json({ tenant: tenantOut(db.prepare('SELECT * FROM tenants WHERE id = ?').get(t.id)) });
  });

  return r;
}
