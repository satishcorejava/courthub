import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer } from './helpers.js';

const DAY = 86400e3;
const iso = ms => new Date(ms).toISOString();
let n = 0;

/** Signs up a new business and returns its signed-in owner client plus its tenant row helpers. */
async function newBusiness(app, extra = {}) {
  n++;
  const c = app.client();
  const r = await c.post('/signup', {
    businessType: 'restaurant', name: `Bill Test ${n}`, slug: `bill-test-${n}`, planId: 'solo',
    ownerName: 'Owner', email: `owner${n}@billtest.test`, password: 'password123', ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const slug = r.data.tenant.slug;
  const row = () => app.db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
  const set = fields => {
    const k = Object.keys(fields);
    app.db.prepare(`UPDATE tenants SET ${k.map(x => `${x} = ?`).join(', ')} WHERE slug = ?`).run(...k.map(x => fields[x]), slug);
  };
  const menu = async () => (await app.client().get(`/public/courts/${slug}`)).data;
  const canOrder = async () => (await menu()).court.acceptingOrders;
  const placeOrder = async () => {
    const stallId = (await c.get('/admin/stalls')).data.stalls[0].id;
    const item = (await c.post('/admin/items', { stallId, name: `Item ${Math.random()}`, priceCents: 10000 })).data.item;
    return app.client().post(`/public/courts/${slug}/orders`, { customerName: 'C', paymentMethod: 'cash', items: [{ itemId: item.id, qty: 1 }] });
  };
  return { c, slug, row, set, canOrder, placeOrder };
}

describe('billing rules (simulated billing)', () => {
  let app;
  before(async () => { app = await startServer(); });
  after(() => app.stop());

  test('new sign-up is on a free trial; plans shown fit the business type', async () => {
    const b = await newBusiness(app);
    const d = (await b.c.get('/billing')).data;
    assert.equal(d.provider, 'mock');
    assert.equal(d.state.status, 'trialing');
    assert.equal(d.state.level, 'info');
    assert.equal(d.state.trialDaysLeft, 14);
    assert.deepEqual(d.plans.map(p => p.id).sort(), ['enterprise', 'solo']);
    assert.equal(d.plans.find(p => p.id === 'solo').currency, 'INR');
    assert.equal(await b.canOrder(), true);
  });

  test('subscribing during the trial: no charge until the trial ends', async () => {
    const b = await newBusiness(app);
    const s = await b.c.post('/billing/subscribe', { planId: 'enterprise' });
    assert.equal(s.data.checkout.provider, 'mock');
    assert.equal((await b.c.post('/billing/confirm', { mockResult: 'failed' })).status, 402);
    const ok = await b.c.post('/billing/confirm', { mockResult: 'success' });
    assert.equal(ok.data.state.status, 'authenticated');
    assert.equal(ok.data.planId, 'enterprise');
    assert.equal(ok.data.invoices.length, 0, 'nothing charged yet');
    assert.equal((await b.c.post('/billing/subscribe', { planId: 'solo' })).status, 409, 'already subscribed');
  });

  test('trial ends: grace period, then online ordering pauses until they subscribe', async () => {
    const b = await newBusiness(app);
    b.set({ trial_ends_at: iso(Date.now() - DAY) });
    let st = (await b.c.get('/billing')).data.state;
    assert.equal(st.level, 'warn');
    assert.match(st.message, /trial has ended/);
    assert.equal(await b.canOrder(), true, 'still inside the 3-day grace period');

    b.set({ trial_ends_at: iso(Date.now() - 4 * DAY) });
    assert.equal(await b.canOrder(), false);
    const blocked = await b.placeOrder();
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'NOT_ACCEPTING');
    st = (await b.c.get('/billing')).data.state;
    assert.equal(st.level, 'locked');
    assert.equal((await b.c.get('/admin/stalls')).status, 200, 'owner can still sign in and manage');

    await b.c.post('/billing/subscribe', { planId: 'solo' });
    const paid = (await b.c.post('/billing/confirm', { mockResult: 'success' })).data;
    assert.equal(paid.state.status, 'active');
    assert.equal(paid.invoices.length, 1);
    assert.equal(paid.invoices[0].amountCents, 299900);
    assert.equal(await b.canOrder(), true, 'ordering back on');
    assert.equal((await b.placeOrder()).status, 201);
  });

  test('cancelling keeps ordering on until the paid period ends', async () => {
    const b = await newBusiness(app);
    b.set({ trial_ends_at: iso(Date.now() - 4 * DAY) });
    await b.c.post('/billing/subscribe', { planId: 'solo' });
    await b.c.post('/billing/confirm', { mockResult: 'success' });
    const c = (await b.c.post('/billing/cancel', {})).data;
    assert.equal(c.state.status, 'cancelled');
    assert.equal(await b.canOrder(), true);
    b.set({ current_period_end: iso(Date.now() - 1000) });
    assert.equal(await b.canOrder(), false);
    assert.equal((await b.c.post('/billing/cancel', {})).status, 409);
  });

  test('plan change respects the kitchen-station limit', async () => {
    const b = await newBusiness(app);
    await b.c.post('/billing/change-plan', { planId: 'enterprise' }); // during trial: just switches plan
    for (const name of ['Grill', 'Drinks', 'Desserts']) await b.c.post('/admin/stalls', { name });
    const r = await b.c.post('/billing/change-plan', { planId: 'solo' });
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'PLAN_LIMIT');
  });

  test('businesses the platform bills directly are never paused', async () => {
    const admin = app.client();
    await admin.login('metroAdmin');
    const d = (await admin.get('/billing')).data;
    assert.equal(d.state.status, 'manual');
    assert.equal(d.state.canTakeOrders, true);
  });

  test('platform admin: extend a trial, bill directly, and revenue counts only paying businesses', async () => {
    const p = app.client();
    await p.login('platform');
    const b = await newBusiness(app);
    b.set({ trial_ends_at: iso(Date.now() - 10 * DAY) });
    assert.equal(await b.canOrder(), false);
    const id = b.row().id;

    const before = (await p.get('/platform/overview')).data.kpis;
    assert.ok(before.locked >= 1);
    await p.patch(`/platform/tenants/${id}`, { extendTrialDays: 14 });
    assert.equal(await b.canOrder(), true);
    assert.equal(b.row().billing_status, 'trialing');

    await p.patch(`/platform/tenants/${id}`, { billingStatus: 'manual' });
    assert.equal(b.row().billing_status, 'manual');

    const paying = await newBusiness(app);
    paying.set({ trial_ends_at: iso(Date.now() - 4 * DAY) });
    await paying.c.post('/billing/subscribe', { planId: 'solo' });
    const mid = (await p.get('/platform/overview')).data.kpis;
    await paying.c.post('/billing/confirm', { mockResult: 'success' });
    const after = (await p.get('/platform/overview')).data.kpis;
    assert.equal(after.mrrCents - mid.mrrCents, 299900, 'an active subscription adds its plan price');
    assert.equal(after.paying, mid.paying + 1);
  });

  test('with billing switched off, nothing is paused', async () => {
    const off = await startServer({ config: { billing: { provider: 'none' } } });
    try {
      const b = await newBusiness(off);
      b.set({ trial_ends_at: iso(Date.now() - 30 * DAY) });
      assert.equal(await b.canOrder(), true);
      assert.equal((await b.c.post('/billing/subscribe', { planId: 'solo' })).status, 409);
    } finally {
      off.stop();
    }
  });
});

describe('Razorpay Subscriptions (against a fake Razorpay)', () => {
  const KEY = 'rzp_test_platform', SECRET = 'platform_secret', WH = 'platform_webhook_secret';
  const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
  const calls = [];
  let seq = 0;
  async function fakeFetch(url, opts) {
    const path = url.replace('https://api.razorpay.com/v1', '');
    const body = opts.body ? JSON.parse(opts.body) : null;
    const [key, secret] = Buffer.from(opts.headers.Authorization.slice(6), 'base64').toString().split(':');
    calls.push({ method: opts.method, path, body });
    const json = (status, data) => new Response(JSON.stringify(data), { status });
    if (key !== KEY || secret !== SECRET) return json(401, { error: { description: 'Authentication failed' } });
    if (opts.method === 'POST' && path === '/plans') return json(200, { id: `plan_${++seq}` });
    if (opts.method === 'POST' && path === '/subscriptions') return json(200, { id: `sub_${++seq}`, status: 'created' });
    if (opts.method === 'PATCH' && path.startsWith('/subscriptions/')) return json(200, { id: path.split('/')[2] });
    if (opts.method === 'POST' && path.endsWith('/cancel')) return json(200, { id: path.split('/')[2], status: 'cancelled' });
    return json(404, {});
  }

  let app;
  before(async () => {
    app = await startServer({ fetchImpl: fakeFetch, config: { billing: { provider: 'razorpay', keyId: KEY, keySecret: SECRET, webhookSecret: WH, graceDays: 3 } } });
  });
  after(() => app.stop());

  const webhook = (event, subId, extra = {}, secret = WH) => {
    const raw = JSON.stringify({
      event,
      payload: {
        subscription: { entity: { id: subId, current_end: Math.floor((Date.now() + 30 * DAY) / 1000) } },
        ...(extra.payment ? { payment: { entity: extra.payment } } : {}),
      },
    });
    return fetch(`${app.base}/webhooks/billing`, { method: 'POST', headers: { 'X-Razorpay-Signature': sign(secret, raw) }, body: raw })
      .then(async r => ({ status: r.status, data: await r.json() }));
  };

  test('subscribing creates the Razorpay plan once and a subscription starting at the trial end', async () => {
    const b = await newBusiness(app);
    calls.length = 0;
    const r = await b.c.post('/billing/subscribe', { planId: 'solo' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const plan = calls.find(c => c.path === '/plans');
    assert.deepEqual(plan.body, { period: 'monthly', interval: 1, item: { name: 'CourtHub Solo Restaurant', amount: 299900, currency: 'INR' } });
    const sub = calls.find(c => c.path === '/subscriptions');
    assert.equal(sub.body.total_count, 120);
    assert.equal(sub.body.start_at, Math.floor(Date.parse(b.row().trial_ends_at) / 1000), 'first charge when the trial ends');
    assert.equal(r.data.checkout.keyId, KEY);

    const b2 = await newBusiness(app);
    calls.length = 0;
    await b2.c.post('/billing/subscribe', { planId: 'solo' });
    assert.equal(calls.filter(c => c.path === '/plans').length, 0, 'Razorpay plan reused');
  });

  test('checkout confirmation needs a genuine Razorpay signature', async () => {
    const b = await newBusiness(app);
    const sid = (await b.c.post('/billing/subscribe', { planId: 'solo' })).data.checkout.subscriptionId;
    const forged = await b.c.post('/billing/confirm', { razorpay_payment_id: 'pay_x', razorpay_subscription_id: sid, razorpay_signature: 'nope' });
    assert.equal(forged.status, 402);
    const ok = await b.c.post('/billing/confirm', {
      razorpay_payment_id: 'pay_x', razorpay_subscription_id: sid, razorpay_signature: sign(SECRET, `pay_x|${sid}`),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.state.status, 'authenticated');
  });

  test('webhooks: charged, payment failure, halted, and bad signatures', async () => {
    const b = await newBusiness(app);
    const sid = (await b.c.post('/billing/subscribe', { planId: 'solo' })).data.checkout.subscriptionId;
    await b.c.post('/billing/confirm', { razorpay_payment_id: 'pay_a', razorpay_subscription_id: sid, razorpay_signature: sign(SECRET, `pay_a|${sid}`) });

    assert.equal((await webhook('subscription.charged', sid, {}, 'wrong-secret')).status, 400);
    const payment = { id: 'pay_month1', amount: 299900, currency: 'INR' };
    assert.equal((await webhook('subscription.charged', sid, { payment })).data.handled, 'charged');
    await webhook('subscription.charged', sid, { payment }); // Razorpay may retry deliveries
    let d = (await b.c.get('/billing')).data;
    assert.equal(d.state.status, 'active');
    assert.equal(d.invoices.length, 1, 'duplicate webhook does not double-record');
    assert.ok(Date.parse(d.state.currentPeriodEnd) > Date.now() + 29 * DAY);

    await webhook('subscription.pending', sid);
    d = (await b.c.get('/billing')).data;
    assert.equal(d.state.status, 'past_due');
    assert.equal(await b.canOrder(), true, 'Razorpay is still retrying');

    await webhook('subscription.halted', sid);
    assert.equal(await b.canOrder(), true, 'grace period after payments stop');
    b.set({ billing_updated_at: iso(Date.now() - 4 * DAY) });
    assert.equal(await b.canOrder(), false);

    assert.equal((await webhook('subscription.charged', 'sub_unknown', { payment: { id: 'pay_zz', amount: 1, currency: 'INR' } })).data.handled, 'ignored');
  });

  test('plan change and cancellation go through Razorpay', async () => {
    const b = await newBusiness(app);
    const sid = (await b.c.post('/billing/subscribe', { planId: 'solo' })).data.checkout.subscriptionId;
    await b.c.post('/billing/confirm', { razorpay_payment_id: 'pay_b', razorpay_subscription_id: sid, razorpay_signature: sign(SECRET, `pay_b|${sid}`) });
    await webhook('subscription.charged', sid, { payment: { id: 'pay_b1', amount: 299900, currency: 'INR' } });

    calls.length = 0;
    const ch = await b.c.post('/billing/change-plan', { planId: 'enterprise' });
    assert.equal(ch.status, 200);
    assert.equal(ch.data.planId, 'enterprise');
    const patch = calls.find(c => c.method === 'PATCH');
    assert.equal(patch.path, `/subscriptions/${sid}`);
    assert.equal(patch.body.schedule_change_at, 'now');
    assert.match(patch.body.plan_id, /^plan_/);

    calls.length = 0;
    const cancel = await b.c.post('/billing/cancel', {});
    assert.equal(cancel.data.state.status, 'cancelled');
    assert.deepEqual(calls.find(c => c.path.endsWith('/cancel')).body, { cancel_at_cycle_end: 1 }, 'runs to the end of the paid month');
  });

  test('a new price creates a new Razorpay plan', async () => {
    app.db.prepare("UPDATE plans SET price_cents = 349900 WHERE id = 'solo'").run();
    const b = await newBusiness(app);
    calls.length = 0;
    await b.c.post('/billing/subscribe', { planId: 'solo' });
    const plan = calls.find(c => c.path === '/plans');
    assert.equal(plan.body.item.amount, 349900);
  });
});
