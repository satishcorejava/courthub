// Gateway tests: run the real server.js in front of a fake backend that records what it receives.
//   npm test
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const seen = []; // requests the fake backend received
const COURTS = {
  noodle: { name: 'Noodle "House"', color: '#1864ab', tagline: 'Fresh noodles', logo: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#ff0000"/></svg>').toString('base64')}` },
  plain: { name: 'Plain', color: '', tagline: '', logo: '' },
  broken: { name: 'Broken', color: 'red', tagline: '', logo: 'data:image/png;base64,AAAA' },
};
let backend, gateway, base, backendUp = true;

/** Fake Spring Boot backend: answers like the real one for the few paths the tests use. */
function fakeBackend() {
  return http.createServer((req, res) => {
    let body = Buffer.alloc(0);
    req.on('data', c => { body = Buffer.concat([body, c]); });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/api/auth/login') {
        const { password } = JSON.parse(body.toString() || '{}');
        return password === 'right' ? send(200, { user: { id: 'u1' }, token: 'session-token-123', maxAgeSeconds: 3600 })
          : send(401, { error: 'Wrong email or password', code: 'BAD_CREDENTIALS' });
      }
      if (req.url === '/api/auth/me') return req.headers.authorization === 'Bearer session-token-123' ? send(200, { user: { id: 'u1' } })
        : req.headers.authorization ? (res.setHeader('X-Session-Ended', '1'), send(200, { signedIn: false })) : send(200, { signedIn: false });
      if (req.url === '/api/site') return send(200, req.headers['x-site-host'] === 'order.noodle.test' ? { mode: 'tenant', brand: { slug: 'noodle' } } : { mode: 'platform' });
      const court = /^\/api\/public\/courts\/([a-z-]+)$/.exec(req.url)?.[1];
      if (COURTS[court] || court === 'nobody') return COURTS[court] ? send(200, { court: { slug: court, ...COURTS[court] } }) : send(404, { error: 'Not found' });
      if (req.url === '/api/expired') return send(401, { error: 'Session expired' });
      if (req.url === '/api/kitchen/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return res.end('event: hello\ndata: {}\n\n');
      }
      send(200, { ok: true });
    });
  });
}

const freePort = () => new Promise(resolve => {
  const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

before(async () => {
  backend = fakeBackend();
  await new Promise(r => backend.listen(0, '127.0.0.1', r));
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'courthub-dist-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>CourtHub test</title>');
  fs.mkdirSync(path.join(staticDir, 'assets'));
  fs.writeFileSync(path.join(staticDir, 'assets', 'index-abc123.js'), 'console.log(1)');
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  gateway = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), BACKEND_URL: `http://127.0.0.1:${backend.address().port}`, INTERNAL_KEY: 'test-internal-key',
      STATIC_DIR: staticDir, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    gateway.stdout.on('data', d => String(d).includes('CourtHub gateway') && resolve());
    gateway.on('exit', code => reject(new Error(`gateway exited with ${code}`)));
  });
});

after(() => {
  gateway?.kill();
  backend?.close();
});

const call = (p, opts = {}) => fetch(base + p, { redirect: 'manual', ...opts });
const lastSeen = url => [...seen].reverse().find(r => r.url === url);
const cookieOf = res => res.headers.getSetCookie().find(c => c.startsWith('ch_session='));

describe('behind a hosting platform', () => {
  /** A second gateway with its own settings; resolves to its address, or rejects with what it printed. */
  const start = async extra => {
    const port = await freePort();
    const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(port), BACKEND_URL: `http://127.0.0.1:${backend.address().port}`, INTERNAL_KEY: 'test-internal-key', ...extra } });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    await new Promise((resolve, reject) => {
      p.stdout.on('data', d => String(d).includes('CourtHub gateway') && resolve());
      p.on('exit', () => reject(new Error(err)));
    });
    return { url: `http://127.0.0.1:${port}`, stop: () => p.kill() };
  };
  const wrongPassword = (url, visitor) => fetch(`${url}/api/auth/login`, { method: 'POST', body: '{"email":"a@b.test","password":"wrong"}',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': visitor } }).then(r => r.status);

  test('each visitor has their own limit, and cannot dodge it by inventing addresses', async () => {
    const g = await start({ TRUST_PROXY: '1' });
    try {
      let status, n = 0;
      // The platform adds the real address last; whatever the visitor wrote comes before it.
      do { status = await wrongPassword(g.url, `10.9.8.${n}, 203.0.113.5`); } while (status !== 429 && ++n < 200);
      assert.equal(status, 429);
      assert.equal(await wrongPassword(g.url, '203.0.113.6'), 401);
    } finally { g.stop(); }
  });

  test('TRUST_PROXY=true is refused: it would believe anyone', async () => {
    await assert.rejects(start({ TRUST_PROXY: 'true' }), /TRUST_PROXY/);
  });
});

describe('installing as an app', () => {
  const get = (p, headers = {}) => new Promise((resolve, reject) => http.get(base + p, { headers }, res => {
    const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  }).on('error', reject));

  test('a store installs under its own name, colour and icons', async () => {
    const r = await get('/pwa/store/noodle.webmanifest', { Cookie: 'ch_session=session-token-123' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /manifest\+json/);
    const m = JSON.parse(r.body);
    assert.equal(m.name, 'Noodle "House"');
    assert.deepEqual([m.id, m.start_url, m.scope, m.display, m.theme_color], ['/c/noodle', '/c/noodle', '/c/noodle', 'standalone', '#1864ab']);
    assert.doesNotMatch(r.body.toString(), /courthub/i);
    // The answer is shared between callers, so it is never asked for as the person signed in.
    assert.equal(seen.filter(x => x.url === '/api/public/courts/noodle').at(-1).headers.authorization, undefined);
    for (const i of m.icons) {
      const png = await get(i.src);
      assert.equal(png.headers['content-type'], 'image/png');
      assert.match(png.headers['cache-control'], /immutable/);
      assert.equal(`${png.body.readUInt32BE(16)}x${png.body.readUInt32BE(20)}`, i.sizes);
    }
  });

  test('on its own web address the store starts at the home page', async () => {
    const m = JSON.parse((await get('/pwa/store/noodle.webmanifest', { Host: 'order.noodle.test' })).body);
    assert.deepEqual([m.id, m.start_url, m.scope], ['/c/noodle', '/', '/']);
  });

  test('no logo, or a damaged one, still gives an icon; unknown things are 404', async () => {
    for (const p of ['/pwa/icon/plain/512.png', '/pwa/icon/broken/maskable-512.png', '/pwa/icon/-/apple-180.png']) assert.equal((await get(p)).headers['content-type'], 'image/png', p);
    for (const p of ['/pwa/store/nobody.webmanifest', '/pwa/icon/plain/9999.png', '/pwa/icon/plain/constructor.png', '/pwa/icon/nobody/192.png', '/pwa/x']) assert.equal((await get(p)).status, 404, p);
  });

  test('staff app, kiosk, board and console', async () => {
    const m = async p => JSON.parse((await get(p)).body);
    assert.equal((await m('/pwa/staff/plain.webmanifest')).start_url, '/staff');
    assert.equal((await m('/pwa/kiosk/plain.webmanifest')).display, 'fullscreen');
    assert.equal((await m('/pwa/board/plain.webmanifest')).start_url, '/board/plain');
    assert.equal((await m('/pwa/console.webmanifest')).name, 'CourtHub Console');
  });
});

describe('session cookie', () => {
  test('successful sign-in moves the token into an HttpOnly cookie', async () => {
    const res = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.test', password: 'right' }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.token, undefined, 'token must not be visible to page scripts');
    assert.deepEqual(body.user, { id: 'u1' });
    const cookie = cookieOf(res);
    assert.match(cookie, /^ch_session=session-token-123;/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Max-Age=3600/);
  });

  test('failed sign-in sets no cookie', async () => {
    const res = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'wrong' }) });
    assert.equal(res.status, 401);
    assert.equal(cookieOf(res), undefined);
  });

  test('cookie becomes a Bearer token; browser cookies and credentials never reach the backend', async () => {
    const res = await call('/api/auth/me', { headers: { Cookie: 'ch_session=session-token-123; other=secret', 'X-Internal-Key': 'forged', 'X-Site-Host': 'evil.test' } });
    assert.equal(res.status, 200);
    const h = lastSeen('/api/auth/me').headers;
    assert.equal(h.authorization, 'Bearer session-token-123');
    assert.equal(h['x-internal-key'], 'test-internal-key', 'a browser cannot forge the internal key');
    assert.equal(h['x-site-host'], '127.0.0.1', 'site comes from the real Host, not a header the browser sent');
    assert.equal(h.cookie, undefined);
  });

  test('a browser-sent Authorization header is dropped', async () => {
    const res = await call('/api/auth/me', { headers: { Authorization: 'Bearer session-token-123' } });
    assert.equal((await res.json()).signedIn, false, 'treated as signed out');
    assert.equal(lastSeen('/api/auth/me').headers.authorization, undefined);
  });

  test('a 401 from the backend clears the cookie', async () => {
    const res = await call('/api/expired', { headers: { Cookie: 'ch_session=old-token' } });
    assert.equal(res.status, 401);
    assert.match(cookieOf(res), /Expires=Thu, 01 Jan 1970/);
  });

  test('an ended session on the sign-in check clears the cookie and hides the internal header', async () => {
    const res = await call('/api/auth/me', { headers: { Cookie: 'ch_session=old-token' } });
    assert.equal(res.status, 200);
    assert.match(cookieOf(res), /Expires=Thu, 01 Jan 1970/);
    assert.equal(res.headers.get('x-session-ended'), null);
  });

  test('signed-out sign-in check is a normal answer with no cookie change', async () => {
    const res = await call('/api/auth/me');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).signedIn, false);
    assert.equal(cookieOf(res), undefined);
  });

  test('sign-out also ends the session on the backend', async () => {
    await call('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'ch_session=session-token-123' }, body: '{}' });
    assert.equal(lastSeen('/api/auth/logout').headers.authorization, 'Bearer session-token-123');
  });

  test('sign-out clears the cookie', async () => {
    const res = await call('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 200);
    assert.match(cookieOf(res), /Expires=Thu, 01 Jan 1970/);
  });
});

describe('request checks', () => {
  test('writes must be JSON (blocks cross-site form posts)', async () => {
    const before = seen.length;
    const res = await call('/api/admin/stalls', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: 'ch_session=session-token-123' }, body: 'name=x' });
    assert.equal(res.status, 415);
    assert.equal(seen.length, before, 'the backend never saw it');
  });

  test('webhooks pass through byte-for-byte with their signature', async () => {
    const raw = '{"event":"payment.captured",  "x":1}';
    const res = await call('/api/webhooks/razorpay/abc', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'sig-1' }, body: raw });
    assert.equal(res.status, 200);
    const got = lastSeen('/api/webhooks/razorpay/abc');
    assert.equal(got.body.toString(), raw, 'spacing preserved so the signature still matches');
    assert.equal(got.headers['x-razorpay-signature'], 'sig-1');
  });

  test('sign-in attempts are rate limited', async () => {
    let last;
    for (let i = 0; i < 25; i++) {
      last = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'wrong' }) });
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429);
    assert.equal((await last.json()).code, 'RATE_LIMITED');
  });

  test('live-update streams are not cached or buffered', async () => {
    const res = await call('/api/kitchen/events');
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    assert.match(await res.text(), /event: hello/);
  });
});

describe('limits', () => {
  /** A request exactly as written: fetch would tidy the address first. */
  const raw = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path: p, method, headers, agent: false }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });

  test('other spellings of an address are refused, so they cannot skip the limits', async () => {
    const before = seen.length;
    for (const p of ['/api/auth/%6Cogin', '/api/auth//login', '/api/auth/login;x=1', '/api/x/../auth/login', '/%61pi/auth/login', '//api/auth/login', '/API/auth/login', '/api/auth/\\login']) {
      const res = await raw(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.ok([400, 404].includes(res.status), `${p} → ${res.status}`);
    }
    assert.equal(seen.length, before, 'the backend never saw them');
  });

  test('ordinary addresses still pass, query included', async () => {
    const res = await call('/api/public/courts/metro-mall/cover?v=1&q=%20a//b');
    assert.equal(res.status, 200);
  });

  test('very large bodies are refused', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const before = seen.length;
    assert.equal((await raw('/api/admin/items', { method: 'POST', headers: { ...headers, 'Content-Length': 2_000_000 } }).catch(() => ({ status: 413 }))).status, 413);
    assert.equal((await raw('/api/webhooks/billing', { method: 'POST', headers: { ...headers, 'Content-Length': 300_000 } }).catch(() => ({ status: 413 }))).status, 413);
    assert.equal(seen.length, before);
  });

  test('ordering is limited per address, reading is not', async () => {
    let last, placed = 0;
    for (; placed < 120; placed++) {
      last = await call('/api/public/courts/metro-mall/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429);
    assert.equal(placed, 100, 'room for a busy food court on one Wi-Fi address');
    assert.equal((await call('/api/public/courts/metro-mall')).status, 200);
  });
});

describe('pages and headers', () => {
  test('security headers are set', async () => {
    const res = await call('/');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self' https:\/\/checkout\.razorpay\.com/);
    assert.match(res.headers.get('content-security-policy'), /base-uri 'none'/);
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('app routes load the React page', async () => {
    const res = await call('/staff/menu');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /CourtHub test/);
  });

  test('the page is always re-checked; fingerprinted build files are cached for good', async () => {
    for (const p of ['/', '/staff/settings', '/kiosk/metro-mall']) {
      const res = await call(p);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-cache', p);
    }
    const asset = await call('/assets/index-abc123.js');
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal((await call('/assets/index-gone.js')).status, 404, 'a missing build file is not answered with the page');
  });

  test('backend down gives a clear 502', async () => {
    if (backendUp) { backend.close(); backend.closeAllConnections?.(); backendUp = false; }
    const res = await call('/api/public/courts');
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'BACKEND_UNAVAILABLE');
  });
});
