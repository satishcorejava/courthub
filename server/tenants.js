import crypto from 'node:crypto';
import { now, tx } from './db.js';
import { HttpError, bad, str, oneOf, email, password } from './validate.js';
import { hashPassword } from './auth.js';

// Web addresses that would clash with the app's own pages or look official.
const RESERVED = new Set(['admin', 'api', 'app', 'www', 'platform', 'signup', 'sign-up', 'login', 'staff', 'board',
  'courthub', 'support', 'help', 'billing', 'static', 'assets', 'mail', 'test', 'demo', 'root', 'system']);

export function checkSlug(db, raw) {
  const slug = str(raw, 'Web address', { max: 40 }).toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length < 3) {
    throw bad('Web address must be 3-40 lowercase letters, numbers and dashes');
  }
  if (RESERVED.has(slug)) throw new HttpError(409, 'That web address is reserved. Please choose another.', 'SLUG_TAKEN');
  if (db.prepare('SELECT 1 FROM tenants WHERE slug = ?').get(slug)) throw new HttpError(409, 'That web address is taken', 'SLUG_TAKEN');
  return slug;
}

/**
 * Creates a business (tenant) and its owner account. Used by platform onboarding and self-service sign-up.
 * A standalone restaurant starts with one kitchen station so it can add its menu straight away.
 */
export function createTenant(db, b, { source = 'platform', trialDays = 0, invite = false } = {}) {
  const name = str(b.name, 'Business name', { max: 80 });
  const slug = checkSlug(db, b.slug);
  const planIds = db.prepare('SELECT id FROM plans').all().map(p => p.id);
  const planId = oneOf(b.planId, 'Plan', planIds);
  const businessType = oneOf(b.businessType ?? 'food_court', 'Business type', ['food_court', 'restaurant']);
  const location = str(b.location, 'Location', { max: 120, optional: true });
  const adminEmail = email(b.adminEmail);
  const adminName = str(b.adminName, 'Your name', { max: 80 });
  // With `invite`, the owner gets an email to choose their password, so none has to be set here.
  const adminHash = hashPassword(invite && !b.adminPassword ? crypto.randomBytes(24).toString('base64url') : password(b.adminPassword));
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(adminEmail)) {
    throw new HttpError(409, 'That email is already registered. Sign in instead.', 'EMAIL_TAKEN');
  }

  const id = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const at = now();
  const trialEnds = trialDays ? new Date(Date.now() + trialDays * 86400e3).toISOString() : null;
  tx(db, () => {
    db.prepare(`INSERT INTO tenants (id, slug, name, location, plan_id, status, tax_rate_bp, currency, created_at,
        business_type, trial_ends_at, signup_source, billing_status, billing_updated_at)
      VALUES (?, ?, ?, ?, ?, 'active', 500, 'INR', ?, ?, ?, ?, ?, ?)`)
      .run(id, slug, name, location, planId, at, businessType, trialEnds, source, trialEnds ? 'trialing' : 'manual', at);
    db.prepare(`INSERT INTO users (id, tenant_id, email, name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, 'court_admin', ?)`).run(userId, id, adminEmail, adminName, adminHash, at);
    if (businessType === 'restaurant') {
      db.prepare('INSERT INTO stalls (id, tenant_id, name, emoji, cuisine, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), id, 'Kitchen', '🍳', '', at);
    }
  });
  return {
    tenant: db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
    user: db.prepare('SELECT * FROM users WHERE id = ?').get(userId),
  };
}
