import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer } from './helpers.js';
import { expireStale } from '../server/checkout.js';

/** A fake Razorpay API: records calls and answers like the real one. */
function fakeRazorpay() {
  const fake = {
    calls: [], validKeys: { rzp_test_abc123: 'secret_abc' }, failRefund: false, n: 0,
    async fetch(url, opts) {
      const path = url.replace('https://api.razorpay.com/v1', '');
      const [keyId, keySecret] = Buffer.from(opts.headers.Authorization.slice(6), 'base64').toString().split(':');
      const body = opts.body ? JSON.parse(opts.body) : null;
      fake.calls.push({ method: opts.method, path, body, keyId });
      const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (fake.validKeys[keyId] !== keySecret) return json(401, { error: { description: 'Authentication failed' } });
      if (opts.method === 'GET' && path.startsWith('/orders')) return json(200, { items: [] });
      if (opts.method === 'POST' && path === '/orders') return json(200, { id: `order_${++fake.n}`, amount: body.amount, currency: body.currency });
      if (path.endsWith('/refund')) {
        return fake.failRefund ? json(400, { error: { description: 'Refund amount exceeds balance' } }) : json(200, { id: `rfnd_${++fake.n}` });
      }
      return json(404, {});
    },
  };
  return fake;
}

const KEY_ID = 'rzp_test_abc123', KEY_SECRET = 'secret_abc', WEBHOOK_SECRET = 'whsec_xyz';
const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

let app, rzp, admin, staff;
before(async () => {
  rzp = fakeRazorpay();
  app = await startServer({ fetchImpl: rzp.fetch });
  admin = app.client();
  await admin.login('metroAdmin');
  staff = app.client();
  await staff.login('burgerStaff');
});
after(() => app.stop());
beforeEach(() => { rzp.calls.length = 0; rzp.failRefund = false; });

const menu = async slug => (await app.client().get(`/public/courts/${slug}`)).data;
async function order(method, slug = 'metro-mall', item = 'Classic Burger') {
  const m = await menu(slug);
  return app.client().post(`/public/courts/${slug}/orders`, {
    customerName: 'Kai', paymentMethod: method, items: [{ itemId: m.items.find(i => i.name === item).id, qty: 2 }],
  });
}
const burgerTickets = async () => {
  const { stalls } = (await staff.get('/kitchen/stalls')).data;
  return (await staff.get(`/kitchen/stalls/${stalls[0].id}/tickets`)).data.tickets;
};
const board = async () => (await app.client().get('/public/courts/metro-mall/board')).data;
const confirm = (o, token, payload) => app.client().post(`/public/orders/${o.id}/pay/confirm`, { token, ...payload });
const webhook = (body, secret = WEBHOOK_SECRET) => {
  const raw = JSON.stringify(body);
  return fetch(`${app.base}/webhooks/razorpay/metro-mall`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sign(secret, raw) }, body: raw,
  }).then(async r => ({ status: r.status, data: await r.json() }));
};

test('simulated payment: kitchen and board only see the order after it is paid', async () => {
  const r = await order('upi');
  assert.equal(r.status, 201);
  const o = r.data.order;
  assert.equal(o.status, 'awaiting_payment');
  assert.equal(r.data.payment.provider, 'mock');
  assert.ok(!(await burgerTickets()).some(t => t.number === o.number), 'kitchen does not see unpaid order');
  assert.ok(!(await board()).preparing.includes(o.number));

  const ticketId = o.tickets[0].id;
  assert.equal((await staff.patch(`/kitchen/tickets/${ticketId}`, { status: 'preparing' })).status, 409, 'cannot cook unpaid order');

  assert.equal((await confirm(o, r.data.trackToken, { mockResult: 'failed' })).status, 402);
  assert.equal((await confirm(o, 'wrong-token', { mockResult: 'success' })).status, 404);
  const paid = await confirm(o, r.data.trackToken, { mockResult: 'success' });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.order.paymentStatus, 'paid');
  assert.equal(paid.data.order.status, 'new');
  assert.ok((await burgerTickets()).some(t => t.number === o.number), 'kitchen sees it now');
  assert.ok((await board()).preparing.includes(o.number));
  assert.equal((await confirm(o, r.data.trackToken, { mockResult: 'success' })).status, 200, 'confirming twice is harmless');
});

test('cash orders go to the kitchen immediately and can be marked paid', async () => {
  const r = await order('cash');
  assert.equal(r.data.order.paymentStatus, 'pending');
  assert.equal(r.data.payment, undefined);
  assert.ok((await burgerTickets()).some(t => t.number === r.data.order.number));
  const paid = await admin.patch(`/admin/orders/${r.data.order.id}/payment`, { status: 'paid' });
  assert.equal(paid.data.order.paymentStatus, 'paid');
});

test('without Razorpay or the simulator, only cash is offered', async () => {
  const cashOnly = await startServer({ paymentProvider: 'none' });
  try {
    const m = (await cashOnly.client().get('/public/courts/metro-mall')).data;
    assert.deepEqual(m.court.paymentMethods, ['cash']);
    const r = await cashOnly.client().post('/public/courts/metro-mall/orders', { customerName: 'A', paymentMethod: 'upi', items: [{ itemId: m.items[0].id, qty: 1 }] });
    assert.equal(r.status, 400);
    assert.equal(r.data.code, 'PAYMENT_UNAVAILABLE');
  } finally {
    cashOnly.stop();
  }
});

test('connecting Razorpay checks the keys and never returns or stores the secret in plain text', async () => {
  const bad = await admin.put('/admin/payments', { keyId: KEY_ID, keySecret: 'wrong' });
  assert.equal(bad.status, 400);
  assert.equal((await admin.put('/admin/payments', { keyId: 'abc', keySecret: 'x' })).status, 400);
  assert.equal((await staff.put('/admin/payments', { keyId: KEY_ID, keySecret: KEY_SECRET })).status, 403, 'stall staff cannot');

  const ok = await admin.put('/admin/payments', { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.connected, true);
  assert.equal(ok.data.mode, 'test');
  assert.equal(ok.data.webhookConfigured, true);
  assert.ok(!JSON.stringify(ok.data).includes(KEY_SECRET));
  const row = app.db.prepare("SELECT * FROM tenants WHERE slug = 'metro-mall'").get();
  assert.ok(!row.razorpay_key_secret_enc.includes(KEY_SECRET) && row.razorpay_key_secret_enc.startsWith('v1:'));
  assert.ok(!row.razorpay_webhook_secret_enc.includes(WEBHOOK_SECRET));
});

test('Razorpay checkout: order created for the exact amount; forged signatures are rejected', async () => {
  const r = await order('card');
  const o = r.data.order, p = r.data.payment;
  assert.equal(p.provider, 'razorpay');
  assert.equal(p.keyId, KEY_ID);
  const create = rzp.calls.find(c => c.path === '/orders' && c.method === 'POST');
  assert.equal(create.body.amount, o.totalCents);
  assert.equal(create.body.currency, 'INR');
  assert.equal(create.keyId, KEY_ID);

  const forged = await confirm(o, r.data.trackToken, { razorpay_order_id: p.providerOrderId, razorpay_payment_id: 'pay_1', razorpay_signature: 'deadbeef' });
  assert.equal(forged.status, 402);
  const otherOrder = await confirm(o, r.data.trackToken, {
    razorpay_order_id: 'order_other', razorpay_payment_id: 'pay_1', razorpay_signature: sign(KEY_SECRET, 'order_other|pay_1'),
  });
  assert.equal(otherOrder.status, 402, 'signature for another Razorpay order is rejected');

  const good = await confirm(o, r.data.trackToken, {
    razorpay_order_id: p.providerOrderId, razorpay_payment_id: 'pay_1', razorpay_signature: sign(KEY_SECRET, `${p.providerOrderId}|pay_1`),
  });
  assert.equal(good.status, 200);
  assert.equal(good.data.order.paymentStatus, 'paid');
  assert.ok((await burgerTickets()).some(t => t.number === o.number));

  const retry = await app.client().post(`/public/orders/${o.id}/pay`, { token: r.data.trackToken });
  assert.equal(retry.status, 409, 'paid orders cannot be paid again');
});

test('retrying payment reuses the same Razorpay order', async () => {
  const r = await order('upi');
  const again = await app.client().post(`/public/orders/${r.data.order.id}/pay`, { token: r.data.trackToken });
  assert.equal(again.data.payment.providerOrderId, r.data.payment.providerOrderId);
  assert.equal(rzp.calls.filter(c => c.path === '/orders' && c.method === 'POST').length, 1);
});

test('webhook confirms payment if the customer closed the page; checks signature and amount', async () => {
  const r = await order('upi');
  const o = r.data.order, rzpOrder = r.data.payment.providerOrderId;
  const captured = amount => ({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_w1', order_id: rzpOrder, amount } } } });

  assert.equal((await webhook(captured(o.totalCents), 'not-the-secret')).status, 400, 'bad signature rejected');
  assert.equal((await webhook(captured(o.totalCents - 100))).status, 200);
  assert.equal(app.db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(o.id).payment_status, 'awaiting', 'wrong amount not accepted');

  assert.equal((await webhook(captured(o.totalCents))).data.handled, 'paid');
  assert.equal(app.db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(o.id).payment_status, 'paid');
  assert.equal((await webhook(captured(o.totalCents))).status, 200, 'duplicate webhook is harmless');
  assert.equal((await webhook({ event: 'refund.created', payload: {} })).data.handled, 'ignored');
});

test('abandoned payments expire, and a late payment is still honoured', async () => {
  const r = await order('upi');
  const o = r.data.order;
  app.db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 3600e3).toISOString(), o.id);
  assert.equal(expireStale(app.db, 30), 1);
  const view = (await app.client().get(`/public/orders/${o.id}?token=${r.data.trackToken}`)).data.order;
  assert.equal(view.status, 'expired');
  await webhook({ event: 'order.paid', payload: { order: { entity: { id: r.data.payment.providerOrderId } }, payment: { entity: { id: 'pay_late', amount: o.totalCents } } } });
  assert.equal(app.db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(o.id).payment_status, 'paid');
});

test('refunds go through Razorpay; a failed refund is not recorded', async () => {
  const r = await order('card');
  const p = r.data.payment;
  await confirm(r.data.order, r.data.trackToken, { razorpay_order_id: p.providerOrderId, razorpay_payment_id: 'pay_r1', razorpay_signature: sign(KEY_SECRET, `${p.providerOrderId}|pay_r1`) });

  rzp.failRefund = true;
  const failed = await admin.patch(`/admin/orders/${r.data.order.id}/payment`, { status: 'refunded' });
  assert.equal(failed.status, 502);
  assert.match(failed.data.error, /exceeds balance/);
  assert.equal(app.db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(r.data.order.id).payment_status, 'paid');

  rzp.failRefund = false;
  const ok = await admin.patch(`/admin/orders/${r.data.order.id}/payment`, { status: 'refunded' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.order.paymentStatus, 'refunded');
  const call = rzp.calls.find(c => c.path === '/payments/pay_r1/refund');
  assert.equal(call.body.amount, r.data.order.totalCents);
  assert.match(ok.data.order.refundRef, /^rfnd_/);
});

test('unpaid orders do not count as sales', async () => {
  const before = (await admin.get('/admin/dashboard?days=1')).data.salesCents;
  await order('upi');
  assert.equal((await admin.get('/admin/dashboard?days=1')).data.salesCents, before);
});

test('one food court cannot use another food court\'s webhook or payments', async () => {
  const tech = app.client();
  await tech.login('techAdmin');
  assert.equal((await tech.get('/admin/payments')).data.connected, false);
  const raw = JSON.stringify({ event: 'payment.captured', payload: {} });
  const res = await fetch(`${app.base}/webhooks/razorpay/tech-park`, { method: 'POST', headers: { 'X-Razorpay-Signature': sign(WEBHOOK_SECRET, raw) }, body: raw });
  assert.equal(res.status, 400, 'tech-park has no Razorpay connected');
});
