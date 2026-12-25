// CourtHub gateway (backend-for-frontend).
//
//   Browser ──► Express (this file) ──► Spring Boot backend ──► PostgreSQL
//
// The browser only ever talks to this server. It:
//   • serves the React app (frontend/dist)
//   • keeps the sign-in token in an HttpOnly cookie and sends it on to the backend as a Bearer token,
//     so page scripts can never read it
//   • blocks cross-site form posts (writes must be JSON), rate-limits sign-in and similar endpoints,
//     and sets security headers
//   • forwards every other /api call, live-update streams and Razorpay webhooks to the backend,
//     adding the shared X-Internal-Key so the backend refuses anything that skipped the gateway
import express from 'express';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { createProxyMiddleware } from 'http-proxy-middleware';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pwaRoutes } from './pwa.js';

const env = process.env;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = {
  port: Number(env.PORT) || 4000,
  backendUrl: env.BACKEND_URL || 'http://127.0.0.1:8080',
  internalKey: env.INTERNAL_KEY || 'dev-internal-key-change-me',
  cookieSecure: env.NODE_ENV === 'production',
  staticDir: env.STATIC_DIR || path.join(ROOT, '..', 'frontend', 'dist'),
};
if (env.NODE_ENV === 'production' && !env.INTERNAL_KEY) throw new Error('INTERNAL_KEY must be set in production');

const COOKIE = 'ch_session';
const app = express();
app.disable('x-powered-by');
// Whose X-Forwarded-For to believe, so the limits see each visitor's address and not the proxy's.
// Behind a hosting platform: TRUST_PROXY=1 (one proxy in front). Behind Caddy or nginx on a private network: uniquelocal.
// Set it only when visitors can't reach this server directly, or they could pretend to be anyone.
const trust = (env.TRUST_PROXY || 'loopback').trim();
if (/^(true|false|0)$/i.test(trust)) throw new Error('TRUST_PROXY: use the number of proxies in front (usually 1), or their addresses');
app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust);

// ---------- Security headers ----------
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")',
    ...(config.cookieSecure && { 'Strict-Transport-Security': 'max-age=31536000' }),
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' https://checkout.razorpay.com",
      'frame-src https://api.razorpay.com https://checkout.razorpay.com',
      "connect-src 'self' https://*.razorpay.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://*.razorpay.com",
      "base-uri 'none'",
      "form-action 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  });
  next();
});
app.use(cookieParser());

// ---------- One way to write each address, and a size limit ----------
// The limits below match on the path as written, and the backend also understands other spellings of it
// (/api/auth/%6Cogin). No address the app uses needs any of these characters.
const MAX_BODY = 1024 * 1024, MAX_WEBHOOK_BODY = 256 * 1024;
app.use((req, res, next) => {
  const p = req.path;
  if (!/^\/api(\/|$)/i.test(p) && !/^\/+(%61|a)(%70|p)(%69|i)/i.test(p)) return next();
  if (!/^\/api(\/[A-Za-z0-9._~-]+)*\/?$/.test(p) || /\/\.{1,2}(\/|$)/.test(p)) return res.status(400).json({ error: 'Bad address', code: 'BAD_PATH' });
  if (Number(req.headers['content-length']) > (p.startsWith('/api/webhooks/') ? MAX_WEBHOOK_BODY : MAX_BODY)) {
    return res.status(413).set('Connection', 'close').json({ error: 'That is too large to send', code: 'TOO_LARGE' });
  }
  next();
});

// ---------- CSRF guard: writes must be JSON (a cross-site HTML form cannot send that) ----------
app.use('/api', (req, res, next) => {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (write && !req.path.startsWith('/webhooks/') && !req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must be sent as JSON', code: 'UNSUPPORTED_MEDIA_TYPE' });
  }
  next();
});

// ---------- Rate limits (per address) ----------
/** One home or phone gets a whole /64 of IPv6 addresses, so those count as one caller. */
const caller = req => {
  const ip = String(req.ip || '');
  if (net.isIPv4(ip)) return ip;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':');
};
const limit = (windowMs, max) => rateLimit({
  windowMs, limit: max, keyGenerator: caller, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.', code: 'RATE_LIMITED' }),
});
app.use('/api/auth/login', limit(15 * 60e3, 20));
app.use('/api/auth/forgot', limit(15 * 60e3, 5));
app.use('/api/auth/reset', limit(15 * 60e3, 20));
app.use('/api/auth/mfa/verify', limit(15 * 60e3, 20));
app.use('/api/auth/mfa/passkey-options', limit(15 * 60e3, 30));
app.use('/api/auth/mfa/confirm', limit(15 * 60e3, 30));
app.use('/api/signup', limit(60 * 60e3, 30));
app.use('/api/auth/change-password', limit(15 * 60e3, 10));
app.use('/api/auth/verify', limit(15 * 60e3, 20));
app.use('/api/auth/resend-verification', limit(60 * 60e3, 5));
// Everyone eating at a food court may share its Wi-Fi address, so these are generous: they stop scripts, not a lunch rush.
const writesOnly = l => (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : l(req, res, next));
app.use(/^\/api\/public\/courts\/[^/]+\/orders\/?$/i, writesOnly(limit(10 * 60e3, 100)));
app.use(/^\/api\/public\/orders\/[^/]+\/pay/i, writesOnly(limit(10 * 60e3, 200)));
app.use('/api/public/tables', writesOnly(limit(10 * 60e3, 150)));
app.use('/api/admin/users', writesOnly(limit(60 * 60e3, 100)));
app.use('/api/admin/payments/razorpay', limit(15 * 60e3, 10));
// Online table bookings and guest cancellations (looking up free times is not limited).
app.use(['/api/public/book', '/api/public/reservations'], writesOnly(limit(60 * 60e3, 20)));

// ---------- Live-update streams: a cap per address, since each one stays open ----------
const MAX_STREAMS = Number(env.MAX_STREAMS_PER_ADDRESS) || 200;
const streams = new Map();
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' || !/\/events\/?$/i.test(req.path)) return next();
  const who = caller(req), open = streams.get(who) || 0;
  if (open >= MAX_STREAMS) return res.status(429).json({ error: 'Too many live screens from this address', code: 'TOO_MANY_STREAMS' });
  streams.set(who, open + 1);
  res.once('close', () => {
    const left = streams.get(who) - 1;
    if (left > 0) streams.set(who, left); else streams.delete(who);
  });
  next();
});

// ---------- Calling the backend ----------
const backendHeaders = req => {
  const h = { 'X-Internal-Key': config.internalKey, 'X-Site-Host': req.hostname || '' };
  const token = req.cookies?.[COOKIE];
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
};

const setSession = (res, token, maxAgeSeconds) => res.cookie(COOKIE, token, {
  httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: maxAgeSeconds * 1000,
});
const clearSession = res => res.clearCookie(COOKIE, { path: '/' });

/** Calls the backend, takes the session token out of the reply and puts it in the cookie instead. */
async function sessionCall(req, res, backendPath) {
  const r = await fetch(config.backendUrl + backendPath, {
    method: 'POST',
    headers: { ...backendHeaders(req), 'Content-Type': 'application/json' },
    body: JSON.stringify(req.body ?? {}),
  });
  const data = await r.json().catch(() => ({}));
  if (r.ok && data.token) {
    setSession(res, data.token, data.maxAgeSeconds || 12 * 3600);
    delete data.token;
    delete data.maxAgeSeconds;
  }
  res.status(r.status).json(data);
}

const json = express.json({ limit: '400kb' });
app.post('/api/auth/login', json, (req, res, next) => sessionCall(req, res, '/api/auth/login').catch(next));
app.post('/api/auth/logout', async (req, res) => {
  clearSession(res);
  // Also end it on the backend, so a copy of the cookie stops working. Signing out of this browser works either way.
  if (req.cookies?.[COOKIE]) {
    await fetch(`${config.backendUrl}/api/auth/logout`, {
      method: 'POST', headers: { ...backendHeaders(req), 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000),
    }).catch(e => console.error('Could not end the session on the backend:', e.message));
  }
  res.json({ ok: true });
});
// Endpoints that sign the user in (or re-issue their session) when they succeed.
// Two-factor: the second step of signing in, confirming it's you, and adding the first method (which starts a new session).
for (const p of ['/api/auth/reset', '/api/auth/change-password', '/api/signup', '/api/auth/mfa/verify', '/api/auth/mfa/confirm',
  '/api/auth/mfa/totp/confirm', '/api/auth/mfa/passkey/finish']) {
  app.post(p, json, (req, res, next) => sessionCall(req, res, p).catch(next));
}

// Everything else under /api goes to the backend unchanged (bodies and live-update streams are piped as-is).
app.use('/api', createProxyMiddleware({
  target: config.backendUrl,
  changeOrigin: false,
  pathRewrite: p => `/api${p}`,
  on: {
    proxyReq: (proxyReq, req) => {
      // Only the gateway decides who the caller is: browser-sent credentials never reach the backend.
      proxyReq.removeHeader('cookie');
      proxyReq.removeHeader('authorization');
      for (const [k, v] of Object.entries(backendHeaders(req))) proxyReq.setHeader(k, v);
    },
    proxyRes: (proxyRes, req) => {
      // An expired or revoked session: drop the cookie so the browser stops sending it.
      const ended = proxyRes.headers['x-session-ended'];
      delete proxyRes.headers['x-session-ended'];
      if ((proxyRes.statusCode === 401 || ended) && req.cookies?.[COOKIE]) {
        proxyRes.headers['set-cookie'] = [`${COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`];
      }
      if (String(proxyRes.headers['content-type'] || '').includes('text/event-stream')) {
        proxyRes.headers['cache-control'] = 'no-cache, no-transform';
        proxyRes.headers['x-accel-buffering'] = 'no';
      }
    },
    error: (err, req, res) => {
      if (res.headersSent || typeof res.status !== 'function') return res.end?.();
      res.status(502).json({ error: 'The service is starting or unavailable. Please try again shortly.', code: 'BACKEND_UNAVAILABLE' });
    },
  },
}));

// ---------- Installing as an app: manifests and icons ----------
app.use('/pwa', limit(60e3, 240), pwaRoutes(async (p, req) => {
  const { Authorization, ...headers } = backendHeaders(req); // the same answer for everyone, so never asked as the person signed in
  const r = await fetch(config.backendUrl + p, { headers, signal: AbortSignal.timeout(8000) });
  return { status: r.status, data: await r.json().catch(() => null) };
}));

// ---------- React app ----------
if (fs.existsSync(config.staticDir)) {
  // Built files under /assets have a content hash in their name, so they never change: cache them for a year.
  // Everything else (index.html above all) must be re-checked, or browsers keep running an old build after an update.
  app.use(express.static(config.staticDir, {
    index: false,
    setHeaders: (res, file) => res.set('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  }));
  // A build file that is not there is a 404, not the page: the browser would try to run the page as a script.
  app.use('/assets', (req, res) => res.status(404).set('Cache-Control', 'no-store').type('text').send('Not found'));
  // Client-side routes (/c/metro-mall, /staff/menu, ...) all load the same page.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: path.resolve(config.staticDir), cacheControl: false });
  });
} else {
  app.get('/', (req, res) => res.type('text').send('React build not found. In development open the Vite server (npm run dev in frontend/).'));
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  const [status, error] = err.status === 400 ? [400, 'Invalid JSON'] : err.status === 413 ? [413, 'That is too large to send'] : [500, 'Something went wrong'];
  if (!res.headersSent) res.status(status).json({ error });
});

app.listen(config.port, () => {
  console.log(`CourtHub gateway on http://localhost:${config.port} → backend ${config.backendUrl}`);
});
