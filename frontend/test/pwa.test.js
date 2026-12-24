import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { appOf, isApple } from '../src/pwa.js';

const own = { mode: 'tenant', brand: { slug: 'noodle' } };

test('each page belongs to the right app', () => {
  assert.deepEqual(appOf('/c/metro-mall'), { app: 'store', slug: 'metro-mall' });
  assert.deepEqual(appOf('/book/sindus'), { app: 'store', slug: 'sindus' });
  assert.deepEqual(appOf('/', { site: own }), { app: 'store', slug: 'noodle' });
  assert.equal(appOf('/', { site: { mode: 'platform' } }), null);
  assert.deepEqual(appOf('/staff/kitchen', { me: { tenant: { slug: 'sindus' } } }), { app: 'staff', slug: 'sindus' });
  assert.equal(appOf('/staff/kitchen', { me: null }), null);
  assert.deepEqual(appOf('/console/plans'), { app: 'console', slug: null });
  assert.deepEqual(appOf('/board', { site: own }), { app: 'board', slug: 'noodle' });
  for (const p of ['/t/secret', '/r/secret', '/reset/secret', '/login', '/c']) assert.equal(appOf(p), null, p);
});

test('iPhones and iPads get the Share instructions, Macs do not', () => {
  assert.equal(isApple('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', 5), true);
  assert.equal(isApple('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.equal(isApple('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
});

// The service worker itself, run with stand-ins for the browser.
const ORIGIN = 'https://food.test';
function worker() {
  const stores = new Map(), on = {};
  const key = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;
  const open = async n => {
    if (!stores.has(n)) stores.set(n, new Map());
    const m = stores.get(n);
    return { match: async r => m.get(key(r))?.clone(), put: async (r, v) => { m.set(key(r), v); }, delete: async r => m.delete(key(r)), keys: async () => [...m.keys()],
      add: async r => { m.set(key(r), await sandbox.fetch(r)); }, addAll: async l => { for (const r of l) m.set(key(r), await sandbox.fetch(r)); } };
  };
  const sandbox = {
    URL, Date, Error, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; }, Promise, Array, Math, console,
    Request: class { constructor(u) { this.url = new URL(u, ORIGIN).href; } },
    caches: { open, keys: async () => [...stores.keys()], delete: async n => stores.delete(n), match: async r => { for (const m of stores.values()) if (m.has(key(r))) return m.get(key(r)).clone(); return undefined; } },
    fetch: async r => sandbox.server(key(r)),
  };
  sandbox.self = { location: { origin: ORIGIN }, addEventListener: (n, f) => { on[n] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const source = readFileSync(new URL('../pwa/sw.js', import.meta.url), 'utf8').replace('self.__BUILD__', '{ version: "1", shell: ["/assets/app-1.js"] }');
  vm.runInNewContext(source, sandbox);
  const fire = async (name, e = {}) => { const waits = []; on[name]({ ...e, waitUntil: p => waits.push(p) }); await Promise.all(waits); };
  const get = async (path, { mode = 'cors', method = 'GET' } = {}) => {
    let answer; const waits = [];
    on.fetch({ request: { url: ORIGIN + path, method, mode }, respondWith: p => { answer = p; }, waitUntil: p => waits.push(p) });
    const r = await answer; await Promise.all(waits); return r;
  };
  return { sandbox, stores, fire, get, answer: (body, status = 200) => new Response(body, { status, headers: { date: new Date().toUTCString() } }) };
}

test('offline: the app and a menu seen before open; private data was never kept', async () => {
  const w = worker();
  w.sandbox.server = u => w.answer(`from server ${new URL(u).pathname}`);
  await w.fire('install'); await w.fire('activate');
  assert.equal(await (await w.get('/api/public/courts/noodle')).text(), 'from server /api/public/courts/noodle');
  for (const p of ['/api/auth/me', '/api/admin/orders?limit=100', '/api/public/orders/1?token=x', '/api/public/courts/noodle/board', '/api/public/courts/noodle/events', '/pwa/store/noodle.webmanifest']) assert.equal(await w.get(p), undefined, p);
  assert.equal(await w.get('/api/public/courts/noodle', { method: 'POST' }), undefined);

  w.sandbox.server = () => { throw new TypeError('no connection'); };
  assert.equal(await (await w.get('/api/public/courts/noodle')).text(), 'from server /api/public/courts/noodle');
  assert.equal(await (await w.get('/c/noodle', { mode: 'navigate' })).text(), 'from server /index.html');
  assert.equal(await (await w.get('/assets/app-1.js')).text(), 'from server /assets/app-1.js');
  await assert.rejects(w.get('/api/public/courts/other'));
  assert.doesNotMatch([...w.stores.values()].flatMap(m => [...m.keys()]).join(), /auth|admin|orders|board/);
});

test('online: always the newest menu, and a closed page is forgotten', async () => {
  const w = worker();
  w.sandbox.server = () => w.answer('old price');
  await w.get('/api/public/courts/noodle');
  w.sandbox.server = () => w.answer('new price');
  assert.equal(await (await w.get('/api/public/courts/noodle')).text(), 'new price');
  w.sandbox.server = () => w.answer('restarting', 502);
  assert.equal(await (await w.get('/api/public/courts/noodle')).text(), 'new price');
  w.sandbox.server = () => w.answer('gone', 404);
  assert.equal((await w.get('/api/public/courts/noodle')).status, 404);
  w.sandbox.server = () => { throw new TypeError('no connection'); };
  await assert.rejects(w.get('/api/public/courts/noodle'));
});
