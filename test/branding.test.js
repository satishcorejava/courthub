import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from './helpers.js';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../server/seed.js';

let app;
before(async () => { app = await startServer(); });
after(() => app.stop());

/** Request with a chosen Host header, as if the browser were on a business's own web address. */
function onHost(host, method, path, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: app.port, method, path: `/api${path}`,
      headers: { Host: host, ...(data ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    }, res => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : null, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }));
    });
    req.on('error', reject);
    req.end(data);
  });
}
const BB = 'sindus.localhost:1';
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('platform site vs a restaurant on its own web address', async () => {
  assert.deepEqual((await app.client().get('/site')).data, { mode: 'platform' });
  const site = (await onHost(BB, 'GET', '/site')).data;
  assert.equal(site.mode, 'tenant');
  assert.equal(site.brand.slug, 'sindus');
  assert.equal(site.brand.businessType, 'restaurant');
  assert.equal(site.brand.color, '#1864ab');
  assert.equal(site.brand.whiteLabel, true);
  assert.match(site.brand.logo, /^data:image\/svg\+xml;base64,/);
});

test('a branded site only shows its own business', async () => {
  const courts = (await onHost(BB, 'GET', '/public/courts')).data.courts;
  assert.deepEqual(courts.map(c => c.slug), ['sindus']);
  assert.equal((await onHost(BB, 'GET', '/public/courts/metro-mall')).status, 404);
  assert.equal((await onHost(BB, 'GET', '/public/courts/sindus')).status, 200);
  const all = (await app.client().get('/public/courts')).data.courts.map(c => c.slug);
  assert.ok(all.includes('sindus') && all.includes('metro-mall'), 'platform site lists everyone');
});

test('ordering works on the branded site; orders from other businesses are hidden there', async () => {
  const m = (await onHost(BB, 'GET', '/public/courts/sindus')).data;
  const r = await onHost(BB, 'POST', '/public/courts/sindus/orders', {
    customerName: 'Zoe', paymentMethod: 'cash', items: [{ itemId: m.items[0].id, qty: 1 }],
  });
  assert.equal(r.status, 201);
  assert.equal((await onHost(BB, 'GET', `/public/orders/${r.data.order.id}?token=${r.data.trackToken}`)).status, 200);

  const metro = (await app.client().get('/public/courts/metro-mall')).data;
  const other = await app.client().post('/public/courts/metro-mall/orders', { customerName: 'X', paymentMethod: 'cash', items: [{ itemId: metro.items[0].id, qty: 1 }] });
  assert.equal((await onHost(BB, 'GET', `/public/orders/${other.data.order.id}?token=${other.data.trackToken}`)).status, 404);
});

test('only the restaurant\'s own staff can sign in on its web address', async () => {
  const metro = await onHost(BB, 'POST', '/auth/login', { email: DEMO_ACCOUNTS.metroAdmin, password: DEMO_PASSWORD });
  assert.equal(metro.status, 401);
  const platform = await onHost(BB, 'POST', '/auth/login', { email: DEMO_ACCOUNTS.platform, password: DEMO_PASSWORD });
  assert.equal(platform.status, 401);
  const owner = await onHost(BB, 'POST', '/auth/login', { email: DEMO_ACCOUNTS.restaurantOwner, password: DEMO_PASSWORD });
  assert.equal(owner.status, 200);
  assert.equal((await onHost(BB, 'GET', '/admin/stalls', undefined, owner.cookie)).status, 200);

  // A session from the platform site is not accepted on the branded site.
  const c = app.client();
  await c.login('metroAdmin');
  const platformCookie = (await onHost('127.0.0.1', 'POST', '/auth/login', { email: DEMO_ACCOUNTS.metroAdmin, password: DEMO_PASSWORD })).cookie;
  assert.equal((await onHost(BB, 'GET', '/auth/me', undefined, platformCookie)).status, 401);
});

test('branding can be updated; bad colours, logos and web addresses are rejected', async () => {
  const owner = app.client();
  await owner.login('restaurantOwner');
  assert.equal((await owner.patch('/admin/branding', { brandColor: 'blue' })).status, 400);
  assert.equal((await owner.patch('/admin/branding', { logo: 'data:text/html;base64,PHNjcmlwdD4=' })).status, 400);
  assert.equal((await owner.patch('/admin/branding', { logo: 'data:image/png;base64,' + 'A'.repeat(210000) })).status, 400);
  assert.equal((await owner.patch('/admin/branding', { customDomain: 'not a domain' })).status, 400);

  const ok = await owner.patch('/admin/branding', { brandColor: '#2B8A3E', logo: pixel, tagline: 'Best in town', customDomain: 'https://Order.Sindus.com/menu' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.tenant.brandColor, '#2b8a3e');
  assert.equal(ok.data.tenant.customDomain, 'order.sindus.com', 'normalised to a bare host name');
  assert.equal((await onHost('order.sindus.com:1', 'GET', '/site')).data.brand.tagline, 'Best in town');
  assert.equal((await onHost(BB, 'GET', '/site')).data.mode, 'platform', 'old address no longer maps to it');
  await owner.patch('/admin/branding', { customDomain: 'sindus.localhost' });
});

test('own web address needs a white-label plan and must be unique', async () => {
  const metro = app.client();
  await metro.login('metroAdmin'); // Pro plan: branding yes, own domain no
  assert.equal((await metro.patch('/admin/branding', { brandColor: '#123456', logo: pixel })).status, 200);
  const r = await metro.patch('/admin/branding', { customDomain: 'food.metromall.com' });
  assert.equal(r.status, 402);

  const p = app.client();
  await p.login('platform');
  const metroId = (await p.get('/platform/overview')).data.tenants.find(t => t.slug === 'metro-mall').id;
  await p.patch(`/platform/tenants/${metroId}`, { planId: 'enterprise' });
  assert.equal((await metro.patch('/admin/branding', { customDomain: 'sindus.localhost' })).status, 409, 'already taken');
  assert.equal((await metro.patch('/admin/branding', { customDomain: 'food.metromall.com' })).status, 200);
  const site = (await onHost('food.metromall.com:1', 'GET', '/site')).data;
  assert.equal(site.brand.businessType, 'food_court');
  assert.equal(site.brand.whiteLabel, true);
});

test('platform onboards a standalone restaurant with a ready kitchen station', async () => {
  const p = app.client();
  await p.login('platform');
  const r = await p.post('/platform/tenants', {
    businessType: 'restaurant', name: 'Taco Town', slug: 'taco-town', planId: 'solo',
    adminName: 'Tia', adminEmail: 'tia@tacotown.test', adminPassword: 'password123',
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.tenant.businessType, 'restaurant');
  const tia = app.client();
  assert.equal((await tia.post('/auth/login', { email: 'tia@tacotown.test', password: 'password123' })).status, 200);
  const stalls = (await tia.get('/admin/stalls')).data;
  assert.deepEqual(stalls.stalls.map(s => s.name), ['Kitchen']);
  assert.equal(stalls.maxStalls, 3, 'Solo plan allows 3 kitchen stations');
  await tia.post('/admin/stalls', { name: 'Drinks' });
  await tia.post('/admin/stalls', { name: 'Desserts' });
  assert.equal((await tia.post('/admin/stalls', { name: 'Fourth' })).status, 402);
  assert.equal((await p.post('/platform/tenants', { businessType: 'cafe', name: 'X', slug: 'xxx', planId: 'solo', adminName: 'X', adminEmail: 'x@x.test', adminPassword: 'password123' })).status, 400);
});

test('plans include the Solo Restaurant white-label plan', async () => {
  const p = app.client();
  await p.login('platform');
  const plans = (await p.get('/platform/plans')).data.plans;
  const solo = plans.find(x => x.id === 'solo');
  assert.equal(solo.priceCents, 299900);
  assert.equal(solo.currency, 'INR');
  assert.equal(solo.whiteLabel, true);
  assert.equal(plans.find(x => x.id === 'pro').whiteLabel, false);
});
