import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { DEMO_ACCOUNTS } from '../server/seed.js';

let app, base;
before(async () => {
  app = await startServer();
  base = app.base;
});
after(() => app.stop());
const client = () => app.client();

const menu = async slug => (await client().get(`/public/courts/${slug}`)).data;
const itemNamed = (m, name) => m.items.find(i => i.name === name);

test('public menu is available without login', async () => {
  const m = await menu('metro-mall');
  assert.equal(m.court.name, 'Metro Mall Food Court');
  assert.equal(m.stalls.length, 5);
  assert.ok(m.items.length >= 15);
  assert.equal((await client().get('/public/courts/nope')).status, 404);
});

test('order is priced on the server, taxed, and split into one ticket per stall', async () => {
  const m = await menu('metro-mall');
  const burger = itemNamed(m, 'Classic Burger'), biryani = itemNamed(m, 'Chicken Biryani');
  const r = await client().post('/public/courts/metro-mall/orders', {
    customerName: 'Test', paymentMethod: 'upi',
    items: [{ itemId: burger.id, qty: 2, priceCents: 1 }, { itemId: biryani.id, qty: 1 }, { itemId: burger.id, qty: 1 }],
  });
  assert.equal(r.status, 201);
  const o = r.data.order;
  const subtotal = burger.priceCents * 3 + biryani.priceCents;
  assert.equal(o.subtotalCents, subtotal, 'client-sent price is ignored');
  assert.equal(o.taxCents, Math.round(subtotal * 0.05));
  assert.equal(o.totalCents, subtotal + o.taxCents);
  assert.equal(o.tickets.length, 2);
  assert.equal(o.paymentStatus, 'awaiting', 'UPI orders wait for payment');
  assert.equal(r.data.payment.provider, 'mock');
  assert.equal(o.customerPhone, undefined, 'public view hides phone');

  const track = await client().get(`/public/orders/${o.id}?token=${r.data.trackToken}`);
  assert.equal(track.status, 200);
  assert.equal((await client().get(`/public/orders/${o.id}?token=wrong`)).status, 404);
});

test('order validation: empty cart, other tenant item, sold-out item', async () => {
  const c = client();
  assert.equal((await c.post('/public/courts/metro-mall/orders', { customerName: 'A', paymentMethod: 'upi', items: [] })).status, 400);
  const tech = await menu('tech-park');
  const r = await c.post('/public/courts/metro-mall/orders', { customerName: 'A', paymentMethod: 'upi', items: [{ itemId: tech.items[0].id, qty: 1 }] });
  assert.equal(r.status, 409, 'cannot order an item from a different food court');

  const admin = client();
  await admin.login('metroAdmin');
  const fries = itemNamed(await menu('metro-mall'), 'Peri Peri Fries');
  assert.equal((await admin.patch(`/admin/items/${fries.id}`, { isAvailable: false })).status, 200);
  const sold = await c.post('/public/courts/metro-mall/orders', { customerName: 'A', paymentMethod: 'cash', items: [{ itemId: fries.id, qty: 1 }] });
  assert.equal(sold.status, 409);
  assert.match(sold.data.error, /sold out/);
  await admin.patch(`/admin/items/${fries.id}`, { isAvailable: true });
});

test('login: wrong password rejected, roles enforced', async () => {
  const c = client();
  assert.equal((await c.post('/auth/login', { email: DEMO_ACCOUNTS.metroAdmin, password: 'wrong-password' })).status, 401);
  assert.equal((await c.get('/admin/dashboard')).status, 401);
  await c.login('burgerStaff');
  assert.equal((await c.get('/admin/dashboard')).status, 403, 'stall staff cannot open admin');
  assert.equal((await c.get('/platform/overview')).status, 403);
});

test('kitchen flow: staff only see their stall, tickets move one step at a time', async () => {
  const m = await menu('metro-mall');
  const burger = itemNamed(m, 'Veg Crunch Burger'), pizza = itemNamed(m, 'Margherita');
  const { data } = await client().post('/public/courts/metro-mall/orders', {
    customerName: 'Flow', paymentMethod: 'cash', items: [{ itemId: burger.id, qty: 1 }, { itemId: pizza.id, qty: 1 }],
  });
  const order = data.order;
  const burgerTicket = order.tickets.find(t => t.stallId === burger.stallId);
  const pizzaTicket = order.tickets.find(t => t.stallId === pizza.stallId);

  const staff = client();
  await staff.login('burgerStaff');
  const stalls = (await staff.get('/kitchen/stalls')).data.stalls;
  assert.deepEqual(stalls.map(s => s.name), ['Burger Barn']);
  assert.equal((await staff.get(`/kitchen/stalls/${pizza.stallId}/tickets`)).status, 403);
  assert.equal((await staff.patch(`/kitchen/tickets/${pizzaTicket.id}`, { status: 'preparing' })).status, 403);

  assert.equal((await staff.patch(`/kitchen/tickets/${burgerTicket.id}`, { status: 'ready' })).status, 409, 'cannot skip preparing');
  assert.equal((await staff.patch(`/kitchen/tickets/${burgerTicket.id}`, { status: 'preparing' })).status, 200);
  const ready = await staff.patch(`/kitchen/tickets/${burgerTicket.id}`, { status: 'ready' });
  assert.equal(ready.data.orderStatus, 'preparing', 'order waits for the pizza stall');

  const admin = client();
  await admin.login('metroAdmin');
  await admin.patch(`/kitchen/tickets/${pizzaTicket.id}`, { status: 'preparing' });
  const both = await admin.patch(`/kitchen/tickets/${pizzaTicket.id}`, { status: 'ready' });
  assert.equal(both.data.orderStatus, 'ready');
  const board = (await client().get('/public/courts/metro-mall/board')).data;
  assert.ok(board.ready.includes(order.number));
});

test('tenant isolation: an admin cannot touch another food court', async () => {
  const tech = await menu('tech-park');
  const admin = client();
  await admin.login('metroAdmin');
  assert.equal((await admin.patch(`/admin/items/${tech.items[0].id}`, { priceCents: 1 })).status, 404);
  assert.equal((await admin.get(`/admin/items?stallId=${tech.items[0].stallId}`)).status, 404);
  assert.equal((await admin.get(`/kitchen/stalls/${tech.items[0].stallId}/tickets`)).status, 404);
});

test('plan limit stops adding stalls; platform upgrade allows it', async () => {
  const tech = client();
  await tech.login('techAdmin'); // Basic plan: 4 stalls, has 2
  assert.equal((await tech.post('/admin/stalls', { name: 'Stall 3' })).status, 201);
  assert.equal((await tech.post('/admin/stalls', { name: 'Stall 4' })).status, 201);
  const blocked = await tech.post('/admin/stalls', { name: 'Stall 5' });
  assert.equal(blocked.status, 402);

  const platform = client();
  await platform.login('platform');
  const t = (await platform.get('/platform/overview')).data.tenants.find(x => x.slug === 'tech-park');
  assert.equal((await platform.patch(`/platform/tenants/${t.id}`, { planId: 'pro' })).status, 200);
  assert.equal((await tech.post('/admin/stalls', { name: 'Stall 5' })).status, 201);
  assert.equal((await platform.patch(`/platform/tenants/${t.id}`, { planId: 'basic' })).status, 409, 'cannot downgrade below stall count');
});

test('platform onboards a tenant; suspension blocks customers and staff', async () => {
  const platform = client();
  await platform.login('platform');
  const created = await platform.post('/platform/tenants', {
    name: 'Airport Bites', slug: 'airport-bites', planId: 'basic', adminName: 'Ann', adminEmail: 'ann@airport.test', adminPassword: 'password123',
  });
  assert.equal(created.status, 201);
  assert.equal((await platform.post('/platform/tenants', { name: 'X', slug: 'airport-bites', planId: 'basic', adminName: 'B', adminEmail: 'b@x.test', adminPassword: 'password123' })).status, 409);

  const ann = client();
  assert.equal((await ann.post('/auth/login', { email: 'ann@airport.test', password: 'password123' })).status, 200);
  assert.equal((await ann.post('/admin/stalls', { name: 'Coffee' })).status, 201);
  assert.equal((await client().get('/public/courts/airport-bites')).status, 200);

  await platform.patch(`/platform/tenants/${created.data.tenant.id}`, { status: 'suspended' });
  assert.equal((await client().get('/public/courts/airport-bites')).status, 403);
  assert.equal((await ann.get('/admin/stalls')).status, 403, 'existing session is blocked immediately');
});

test('rejects non-JSON writes (CSRF guard) and bad JSON', async () => {
  const c = client();
  const form = await c.post('/auth/login', 'email=a&password=b', { raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415);
  const badJson = await c.post('/auth/login', '{nope', { raw: true, headers: { 'Content-Type': 'application/json' } });
  assert.equal(badJson.status, 400);
});

test('live events reach the pickup board channel', async () => {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/public/courts/metro-mall/events`, { signal: ctrl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  await reader.read(); // retry preamble
  const m = await menu('metro-mall');
  await client().post('/public/courts/metro-mall/orders', { customerName: 'Live', paymentMethod: 'cash', items: [{ itemId: m.items[0].id, qty: 1 }] });
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  assert.match(text, /event: order/);
  assert.doesNotMatch(text, /Live/, 'customer names are not broadcast publicly');
  ctrl.abort();
});
