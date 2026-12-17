import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { normalizePhone, maskPhone } from '../server/notifications.js';
import { twilioProvider } from '../server/messaging.js';

let app, admin, staff;
before(async () => {
  app = await startServer();
  admin = app.client();
  await admin.login('metroAdmin');
  staff = app.client();
  await staff.login('burgerStaff');
});
after(() => app.stop());
beforeEach(() => {
  app.messages.sent.length = 0;
  app.messages.failWith = null;
});

const menu = async slug => (await app.client().get(`/public/courts/${slug}`)).data;
const order = async (slug, extra, names = ['Classic Burger']) => {
  const m = await menu(slug);
  const items = names.map(n => ({ itemId: m.items.find(i => i.name === n).id, qty: 1 }));
  return app.client().post(`/public/courts/${slug}/orders`, { customerName: 'Nia', paymentMethod: 'cash', items, ...extra });
};
const advanceAll = async (who, ticket, to = 'ready') => {
  for (const s of ['preparing', 'ready', 'collected']) {
    const r = await who.patch(`/kitchen/tickets/${ticket.id}`, { status: s });
    assert.equal(r.status, 200);
    if (s === to) break;
  }
};

test('phone numbers are normalised to international format', () => {
  assert.equal(normalizePhone('98765 43210', '+91'), '+919876543210');
  assert.equal(normalizePhone('098765-43210', '+91'), '+919876543210');
  assert.equal(normalizePhone('+44 7700 900123', '+91'), '+447700900123');
  assert.equal(normalizePhone('0044 7700 900123', '+91'), '+447700900123');
  assert.equal(normalizePhone('', '+91'), '');
  assert.throws(() => normalizePhone('12ab', '+91'), /valid mobile/);
  assert.equal(maskPhone('+919876543210'), '+91••••••3210');
});

test('channels offered depend on the plan', async () => {
  assert.deepEqual((await menu('metro-mall')).court.notifyChannels, ['sms', 'whatsapp']);
  assert.deepEqual((await menu('tech-park')).court.notifyChannels, [], 'Basic plan has no alerts');
  const r = await order('tech-park', { notifyChannel: 'sms', customerPhone: '9876543210' }, ['Masala Dosa']);
  assert.equal(r.status, 400);
});

test('alert needs a valid phone number', async () => {
  assert.equal((await order('metro-mall', { notifyChannel: 'whatsapp' })).status, 400);
  assert.equal((await order('metro-mall', { notifyChannel: 'whatsapp', customerPhone: 'abc' })).status, 400);
  assert.equal((await order('metro-mall', { notifyChannel: 'fax', customerPhone: '9876543210' })).status, 400);
});

test('one WhatsApp alert when the last stall is ready, none before or after', async () => {
  const r = await order('metro-mall', { notifyChannel: 'whatsapp', customerPhone: '98765 43210' }, ['Classic Burger', 'Margherita']);
  assert.equal(r.status, 201);
  const o = r.data.order;
  assert.equal(o.notifyTo, '+91••••••3210', 'customers see a masked number');
  const burger = o.tickets.find(t => t.stallName === 'Burger Barn'), pizza = o.tickets.find(t => t.stallName === 'Pizza Piazza');

  await advanceAll(staff, burger);
  await app.notifier.kick();
  assert.equal(app.messages.sent.length, 0, 'pizza is not ready yet');

  await advanceAll(admin, pizza);
  await app.notifier.kick();
  assert.equal(app.messages.sent.length, 1);
  const msg = app.messages.sent[0];
  assert.equal(msg.channel, 'whatsapp');
  assert.equal(msg.to, '+919876543210');
  assert.match(msg.body, new RegExp(`#${o.number} is ready`));
  assert.match(msg.body, /Burger Barn, Pizza Piazza/);

  await staff.patch(`/kitchen/tickets/${burger.id}`, { status: 'collected' });
  await admin.patch(`/kitchen/tickets/${pizza.id}`, { status: 'collected' });
  await app.notifier.kick();
  assert.equal(app.messages.sent.length, 1, 'no message on hand-over');

  const log = (await admin.get('/admin/notifications')).data;
  assert.equal(log.messages[0].status, 'sent');
  assert.equal(log.last30Days.sent, 1);
});

test('no alert when the customer did not opt in', async () => {
  const r = await order('metro-mall', { customerPhone: '9876543210' });
  await advanceAll(staff, r.data.order.tickets[0]);
  await app.notifier.kick();
  assert.equal(app.messages.sent.length, 0);
});

test('optional confirmation when the order is placed', async () => {
  await admin.patch('/admin/settings', { notifyOnPlaced: true });
  const r = await order('metro-mall', { notifyChannel: 'sms', customerPhone: '9876543210' });
  await app.notifier.kick();
  assert.equal(app.messages.sent.length, 1);
  assert.equal(app.messages.sent[0].channel, 'sms');
  assert.match(app.messages.sent[0].body, new RegExp(`we got your order #${r.data.order.number}`));
  await admin.patch('/admin/settings', { notifyOnPlaced: false });
});

test('admin can switch a channel off', async () => {
  await admin.patch('/admin/settings', { whatsappEnabled: false });
  assert.deepEqual((await menu('metro-mall')).court.notifyChannels, ['sms']);
  assert.equal((await order('metro-mall', { notifyChannel: 'whatsapp', customerPhone: '9876543210' })).status, 400);
  await admin.patch('/admin/settings', { whatsappEnabled: true });
  assert.equal((await admin.patch('/admin/settings', { phoneCountryCode: '91' })).status, 400);
});

test('failed sends retry 3 times, then the admin can retry', async () => {
  app.messages.failWith = 'Provider down';
  const r = await order('metro-mall', { notifyChannel: 'sms', customerPhone: '9876543210' });
  await advanceAll(staff, r.data.order.tickets[0]);
  for (let i = 0; i < 3; i++) await app.notifier.kick();
  const row = app.db.prepare('SELECT * FROM notifications WHERE order_id = ?').get(r.data.order.id);
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 3);
  assert.equal(row.error, 'Provider down');

  app.messages.failWith = null;
  const retry = await admin.post(`/admin/notifications/${row.id}/retry`, {});
  assert.equal(retry.data.status, 'sent');
  assert.equal(app.messages.sent.length, 1);
  assert.equal((await admin.post(`/admin/notifications/${row.id}/retry`, {})).status, 409, 'cannot resend a sent message');
});

test('another food court cannot see or retry these messages', async () => {
  const tech = app.client();
  await tech.login('techAdmin');
  const id = app.db.prepare('SELECT id FROM notifications LIMIT 1').get().id;
  assert.equal((await tech.post(`/admin/notifications/${id}/retry`, {})).status, 404);
  assert.equal((await tech.get('/admin/notifications')).data.messages.length, 0);
  assert.equal((await tech.get('/admin/notifications')).data.planIncludes, false);
});

test('platform sees message usage per food court', async () => {
  const p = app.client();
  await p.login('platform');
  const d = (await p.get('/platform/overview')).data;
  assert.ok(d.tenants.find(t => t.slug === 'metro-mall').messages30d >= 2);
  assert.equal(d.kpis.messages30d, d.tenants.reduce((a, t) => a + t.messages30d, 0));
});

test('Twilio provider sends the right request', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ sid: 'SM123' }), { status: 201 });
  };
  const t = twilioProvider({ accountSid: 'AC1', authToken: 'tok', smsFrom: '+15550001', whatsappFrom: '+15550002', fetchImpl });
  assert.equal((await t.send({ channel: 'sms', to: '+919876543210', body: 'hi' })).ref, 'SM123');
  await t.send({ channel: 'whatsapp', to: '+919876543210', body: 'hi' });
  const [sms, wa] = calls.map(c => Object.fromEntries(c.opts.body));
  assert.match(calls[0].url, /Accounts\/AC1\/Messages\.json$/);
  assert.equal(calls[0].opts.headers.Authorization, 'Basic ' + Buffer.from('AC1:tok').toString('base64'));
  assert.deepEqual(sms, { From: '+15550001', To: '+919876543210', Body: 'hi' });
  assert.deepEqual(wa, { From: 'whatsapp:+15550002', To: 'whatsapp:+919876543210', Body: 'hi' });

  const failing = twilioProvider({ accountSid: 'AC1', authToken: 'tok', smsFrom: '+1', fetchImpl: async () => new Response(JSON.stringify({ message: 'Invalid To' }), { status: 400 }) });
  await assert.rejects(failing.send({ channel: 'sms', to: '+1', body: 'x' }), /Twilio 400: Invalid To/);
  await assert.rejects(failing.send({ channel: 'whatsapp', to: '+1', body: 'x' }), /WhatsApp is not configured/);
});
