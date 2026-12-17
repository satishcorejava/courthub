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
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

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
// Whose X-Forwarded-For to believe, so rate limits see the visitor's address and not the proxy's.
// Behind Caddy in Docker the proxy is on a private network: TRUST_PROXY=uniquelocal.
app.set('trust proxy', env.TRUST_PROXY || 'loopback');

// ---------- Security headers ----------
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' https://checkout.razorpay.com",
      'frame-src https://api.razorpay.com https://checkout.razorpay.com',
      "connect-src 'self' https://*.razorpay.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://*.razorpay.com",
      "frame-ancestors 'none'",
    ].join('; '),
  });
  next();
});
app.use(cookieParser());

// ---------- CSRF guard: writes must be JSON (a cross-site HTML form cannot send that) ----------
app.use('/api', (req, res, next) => {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (write && !req.path.startsWith('/webhooks/') && !req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must be sent as JSON', code: 'UNSUPPORTED_MEDIA_TYPE' });
  }
  next();
});

// ---------- Rate limits (per IP) ----------
const limit = (windowMs, max) => rateLimit({
  windowMs, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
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
app.use('/api/admin/payments/razorpay', limit(15 * 60e3, 10));
// Online table bookings and guest cancellations (looking up free times is not limited).
const bookingWrites = limit(60 * 60e3, 20);
app.use(['/api/public/book', '/api/public/reservations'], (req, res, next) => (req.method === 'GET' ? next() : bookingWrites(req, res, next)));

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
app.post('/api/auth/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});
// Endpoints that sign the user in (or re-issue their session) when they succeed.
// Two-factor: the second step of signing in, confirming it's you, and adding the first method (which starts a new session).
for (const p of ['/api/auth/reset', '/api/auth/change-password', '/api/signup', '/api/auth/mfa/verify', '/api/auth/mfa/confirm',
  '/api/auth/mfa/totp/confirm', '/api/auth/mfa/passkey/finish']) {
  app.post(p, json, (req, res, next) => sessionCall(req, res, p).catch(next));
}

// ---------- Certificates for businesses' own web addresses ----------
// Caddy asks this before getting an HTTPS certificate for an unknown name (on-demand TLS):
// 200 only when a business has that address, so strangers can't make the server request certificates.
// The Caddyfile hides /internal/ from the internet; Caddy calls the gateway directly.
app.get('/internal/tls-allowed', async (req, res) => {
  const domain = String(req.query.domain || '').toLowerCase();
  if (!/^[a-z0-9.-]{1,253}$/.test(domain)) return res.sendStatus(400);
  try {
    const r = await fetch(`${config.backendUrl}/api/site`, { headers: { 'X-Internal-Key': config.internalKey, 'X-Site-Host': domain } });
    const site = r.ok ? await r.json() : {};
    res.sendStatus(site.mode === 'tenant' ? 200 : 404);
  } catch {
    res.sendStatus(503);
  }
});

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

// ---------- React app ----------
if (fs.existsSync(config.staticDir)) {
  // Built files under /assets have a content hash in their name, so they never change: cache them for a year.
  // Everything else (index.html above all) must be re-checked, or browsers keep running an old build after an update.
  app.use(express.static(config.staticDir, {
    index: false,
    setHeaders: (res, file) => res.set('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  }));
  // Client-side routes (/c/metro-mall, /staff/menu, ...) all load the same page.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.staticDir, 'index.html'), { cacheControl: false });
  });
} else {
  app.get('/', (req, res) => res.type('text').send('React build not found. In development open the Vite server (npm run dev in frontend/).'));
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  if (!res.headersSent) res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? 'Invalid JSON' : 'Something went wrong' });
});

app.listen(config.port, () => {
  console.log(`CourtHub gateway on http://localhost:${config.port} → backend ${config.backendUrl}`);
});
