import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from './helpers.js';

let app;
before(async () => { app = await startServer(); });
after(() => app.stop());

let n = 0;
const newOwner = (extra = {}) => {
  n++;
  return {
    businessType: 'restaurant', name: `Wrap Shack ${n}`, slug: `wrap-shack-${n}`, location: 'Indiranagar', planId: 'solo',
    ownerName: 'Maya', email: `maya${n}@wrapshack.test`, password: 'password123', ...extra,
  };
};

test('sign-up page data: plans and trial length', async () => {
  const r = await app.client().get('/signup/plans');
  assert.equal(r.status, 200);
  assert.equal(r.data.trialDays, 14);
  assert.ok(r.data.plans.some(p => p.id === 'solo'));
});

test('web address check: available, taken, reserved, invalid', async () => {
  const c = app.client();
  assert.equal((await c.get('/signup/check?slug=brand-new-place')).data.available, true);
  assert.equal((await c.get('/signup/check?slug=metro-mall')).data.available, false);
  const reserved = (await c.get('/signup/check?slug=admin')).data;
  assert.equal(reserved.available, false);
  assert.match(reserved.reason, /reserved/);
  assert.equal((await c.get('/signup/check?slug=Bad Name!')).data.available, false);
});

test('a restaurant owner signs up, is signed in, and starts a 14-day trial with a kitchen ready', async () => {
  const c = app.client();
  const body = newOwner();
  const r = await c.post('/signup', body);
  assert.equal(r.status, 201);
  assert.equal(r.data.tenant.businessType, 'restaurant');
  assert.equal(r.data.tenant.signupSource, 'self');
  const days = (new Date(r.data.tenant.trialEndsAt) - Date.now()) / 86400e3;
  assert.ok(days > 13.9 && days <= 14, 'trial ends in 14 days');

  const me = (await c.get('/auth/me')).data;
  assert.equal(me.user.role, 'court_admin');
  assert.equal(me.tenant.slug, body.slug);
  assert.deepEqual((await c.get('/admin/stalls')).data.stalls.map(s => s.name), ['Kitchen']);
  assert.equal((await app.client().get(`/public/courts/${body.slug}`)).status, 200, 'ordering page is live');
  assert.equal((await app.client().post('/auth/login', { email: body.email, password: body.password })).status, 200);
});

test('setup checklist tracks progress', async () => {
  const c = app.client();
  const body = newOwner();
  await c.post('/signup', body);
  let s = (await c.get('/admin/setup')).data;
  const done = () => Object.fromEntries(s.steps.map(x => [x.key, x.done]));
  assert.equal(s.trialDaysLeft, 14);
  assert.deepEqual(done(), { stalls: true, menu: false, branding: false, payments: false, staff: false, first_order: false });
  assert.equal(s.complete, false);

  const stallId = (await c.get('/admin/stalls')).data.stalls[0].id;
  const item = await c.post('/admin/items', { stallId, name: 'Falafel Wrap', priceCents: 14900 });
  await c.patch('/admin/branding', { brandColor: '#e8590c' });
  await app.client().post(`/public/courts/${body.slug}/orders`, { customerName: 'T', paymentMethod: 'cash', items: [{ itemId: item.data.item.id, qty: 1 }] });
  s = (await c.get('/admin/setup')).data;
  assert.equal(done().menu && done().branding && done().first_order, true);
  assert.equal(s.complete, true, 'optional steps (payments, staff) are not required');
});

test('food court sign-up starts with no stalls', async () => {
  const c = app.client();
  const r = await c.post('/signup', newOwner({ businessType: 'food_court', planId: 'basic' }));
  assert.equal(r.status, 201);
  assert.equal((await c.get('/admin/stalls')).data.stalls.length, 0);
});

test('sign-up validation', async () => {
  const c = app.client();
  const taken = await c.post('/signup', newOwner({ slug: 'metro-mall' }));
  assert.equal(taken.status, 409);
  assert.equal((await c.post('/signup', newOwner({ slug: 'login' }))).status, 409, 'reserved');
  assert.equal((await c.post('/signup', newOwner({ email: 'admin@metromall.test' }))).data.code, 'EMAIL_TAKEN');
  assert.equal((await c.post('/signup', newOwner({ password: 'short' }))).status, 400);
  assert.equal((await c.post('/signup', newOwner({ planId: 'free-forever' }))).status, 400);
  assert.equal((await c.post('/signup', newOwner({ businessType: 'cafe' }))).status, 400);
  assert.equal((await c.post('/signup', newOwner({ name: '' }))).status, 400);
  assert.equal((await c.post('/signup', newOwner({ website: 'http://spam.example' }))).status, 400, 'spam trap');
  assert.equal((await c.get('/auth/me')).status, 401, 'nothing created, not signed in');
});

test('sign-up is limited per IP address', async () => {
  const strict = await startServer({ config: { signupPerHour: 2 } });
  try {
    const c = strict.client();
    for (let i = 0; i < 2; i++) assert.equal((await c.post('/signup', newOwner())).status, 201);
    const blocked = await c.post('/signup', newOwner());
    assert.equal(blocked.status, 429);
  } finally {
    strict.stop();
  }
});

test('sign-up can be switched off, and is not offered on a business\'s own web address', async () => {
  const closed = await startServer({ config: { signupEnabled: false } });
  try {
    assert.equal((await closed.client().post('/signup', newOwner())).status, 403);
  } finally {
    closed.stop();
  }
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: app.port, path: '/api/signup/plans', headers: { Host: 'sindus.localhost' } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 404);
});

test('platform admin sees self sign-ups and trials; trials are not counted as revenue', async () => {
  const p = app.client();
  await p.login('platform');
  const before = (await p.get('/platform/overview')).data;
  await app.client().post('/signup', newOwner({ planId: 'enterprise' }));
  const after = (await p.get('/platform/overview')).data;
  assert.equal(after.kpis.selfSignups30d, before.kpis.selfSignups30d + 1);
  assert.equal(after.kpis.onTrial, before.kpis.onTrial + 1);
  assert.equal(after.kpis.mrrCents, before.kpis.mrrCents, 'trial does not add to monthly revenue');
  const t = after.tenants.find(x => x.planId === 'enterprise' && x.signupSource === 'self');
  assert.ok(t.trialEndsAt);
});
