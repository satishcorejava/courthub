import { Router } from 'express';
import { HttpError, notFound } from '../validate.js';
import { rateLimit } from '../auth.js';
import { planOut, userOut, tenantOut } from '../serializers.js';
import { createTenant, checkSlug } from '../tenants.js';
import { createToken, DAY } from '../tokens.js';

/**
 * Self-service sign-up: a restaurant or food court owner creates their business, picks a plan and starts
 * a free trial, then lands signed in on a setup checklist. Only on the platform site, not on a
 * business's own branded web address.
 */
export function signupRoutes({ db, auth, config, mailer }) {
  const r = Router();
  const enabled = (req, res, next) => {
    if (req.siteTenant) throw notFound('Page');
    if (!config.signupEnabled) throw new HttpError(403, 'Sign-up is closed. Please contact us to get started.', 'SIGNUP_CLOSED');
    next();
  };
  r.use(enabled);

  r.get('/plans', (req, res) => {
    const plans = db.prepare('SELECT * FROM plans ORDER BY sort').all().map(planOut);
    res.json({ plans, trialDays: config.trialDays ?? 14 });
  });

  r.get('/check', rateLimit({ windowMs: 60e3, max: 60 }), (req, res) => {
    try {
      res.json({ available: true, slug: checkSlug(db, req.query.slug) });
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      res.json({ available: false, reason: err.message });
    }
  });

  r.post('/', rateLimit({ windowMs: 3600e3, max: config.signupPerHour ?? 5 }), (req, res) => {
    const b = req.body || {};
    // Hidden field that people never see; simple bots fill in every field.
    if (b.website) throw new HttpError(400, 'Could not create your account', 'REJECTED');
    const { tenant, user } = createTenant(db, {
      businessType: b.businessType, name: b.name, slug: b.slug, location: b.location, planId: b.planId,
      adminName: b.ownerName, adminEmail: b.email, adminPassword: b.password,
    }, { source: 'self', trialDays: config.trialDays ?? 14 });
    const token = createToken(db, user.id, 'verify_email', 2 * DAY);
    mailer.send('welcome', user.email, {
      name: user.name, tenantName: tenant.name, trialDays: config.trialDays ?? 14, link: mailer.link(`verify/${token}`),
    }, { tenantId: tenant.id });
    auth.issue(res, user);
    res.status(201).json({ user: userOut(user), tenant: tenantOut(tenant) });
  });

  return r;
}
