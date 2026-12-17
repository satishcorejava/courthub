import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { ROOT } from './config.js';
import { HttpError } from './validate.js';
import { makeAuth } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { publicRoutes } from './routes/public.js';
import { kitchenRoutes } from './routes/kitchen.js';
import { adminRoutes } from './routes/admin.js';
import { platformRoutes } from './routes/platform.js';
import { webhookRoutes } from './routes/webhooks.js';
import { signupRoutes } from './routes/signup.js';
import { billingRoutes } from './routes/billing.js';
import { brandOut } from './serializers.js';

export function createApp({ db, hub, payments, notifier, billing = null, mailer, config }) {
  const auth = makeAuth({ db, config });
  const deps = { db, hub, payments, notifier, billing, mailer, config, auth };
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      // Razorpay Checkout loads its script from checkout.razorpay.com and opens in an iframe.
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self' https://checkout.razorpay.com",
        "frame-src https://api.razorpay.com https://checkout.razorpay.com",
        "connect-src 'self' https://*.razorpay.com",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://*.razorpay.com",
        "frame-ancestors 'none'",
      ].join('; '),
    });
    next();
  });
  // White-label: a request on a restaurant's own web address (e.g. order.sindus.com) belongs to that business.
  const byDomain = db.prepare('SELECT * FROM tenants WHERE custom_domain = ?');
  app.use((req, res, next) => {
    req.siteTenant = byDomain.get(String(req.hostname || '').toLowerCase()) || null;
    next();
  });
  app.use('/api/webhooks', webhookRoutes(deps)); // before the JSON parser: needs the raw body
  app.use(express.json({ limit: '400kb' })); // room for a logo image
  app.use(cookieParser());

  // CSRF defence: the session cookie is SameSite=Lax, and state-changing API calls must be JSON,
  // which a cross-site HTML form cannot send.
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.is('application/json')) {
      throw new HttpError(415, 'Requests must be sent as JSON', 'UNSUPPORTED_MEDIA_TYPE');
    }
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));
  // Tells the browser whether it is on the platform site or on one business's own branded site.
  app.get('/api/site', (req, res) => {
    const t = req.siteTenant;
    res.json(t ? { mode: 'tenant', brand: brandOut(db, t), active: t.status === 'active' } : { mode: 'platform' });
  });
  app.use('/api/auth', authRoutes(deps));
  app.use('/api/public', publicRoutes(deps));
  app.use('/api/kitchen', kitchenRoutes(deps));
  app.use('/api/admin', adminRoutes(deps));
  app.use('/api/platform', platformRoutes(deps));
  app.use('/api/signup', signupRoutes(deps));
  app.use('/api/billing', billingRoutes(deps));
  app.use('/api', () => {
    throw new HttpError(404, 'Not found', 'NOT_FOUND');
  });

  app.use(express.static(path.join(ROOT, 'public')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON', code: 'BAD_JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large', code: 'TOO_LARGE' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong', code: 'INTERNAL' });
  });

  return app;
}
