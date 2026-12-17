import { Router } from 'express';
import { HttpError, email, str, password } from '../validate.js';
import { rateLimit, hashPassword, verifyPassword } from '../auth.js';
import { userOut, tenantOut } from '../serializers.js';
import { now } from '../db.js';
import { createToken, consumeToken, revokeTokens, HOUR, DAY } from '../tokens.js';

export function authRoutes({ db, auth, mailer }) {
  const r = Router();
  const loadUser = id => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

  /** Sets a new password, signs the user out everywhere else, and emails them about it. */
  const setPassword = (user, pw) => {
    db.prepare(`UPDATE users SET password_hash = ?, token_version = token_version + 1,
      email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`).run(hashPassword(pw), now(), user.id);
    revokeTokens(db, user.id, 'reset_password');
    mailer.send('password_changed', user.email, { name: user.name, at: now() }, { tenantId: user.tenant_id });
    return loadUser(user.id);
  };

  r.post('/login', rateLimit({ windowMs: 15 * 60e3, max: 20 }), (req, res) => {
    const addr = email(req.body?.email);
    const pw = str(req.body?.password, 'Password', { max: 200 });
    const user = auth.checkCredentials(addr, pw);
    if (!user || (req.siteTenant && user.tenant_id !== req.siteTenant.id)) throw new HttpError(401, 'Wrong email or password', 'BAD_CREDENTIALS');
    if (user.tenant_id) {
      const t = db.prepare('SELECT status FROM tenants WHERE id = ?').get(user.tenant_id);
      if (t.status !== 'active') throw new HttpError(403, 'This food court account is suspended. Contact the platform administrator.', 'SUSPENDED');
    }
    auth.issue(res, user);
    res.json({ user: userOut(user) });
  });

  r.post('/logout', (req, res) => {
    auth.clear(res);
    res.json({ ok: true });
  });

  r.get('/me', auth.authenticate, (req, res) => {
    const stall = req.user.stall_id ? db.prepare('SELECT id, name, emoji FROM stalls WHERE id = ?').get(req.user.stall_id) : null;
    res.json({ user: userOut(req.user), tenant: req.tenant ? tenantOut(req.tenant) : null, stall: stall ? { ...stall } : null });
  });

  // Always answers the same way, so nobody can use it to find out which emails have accounts.
  r.post('/forgot', rateLimit({ windowMs: 15 * 60e3, max: 5 }), (req, res) => {
    const addr = email(req.body?.email);
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND is_active = 1').get(addr);
    if (user && (!req.siteTenant || user.tenant_id === req.siteTenant.id)) {
      const token = createToken(db, user.id, 'reset_password', HOUR);
      mailer.send('reset_password', user.email, { name: user.name, link: mailer.link(`reset/${token}`) }, { tenantId: user.tenant_id });
    }
    res.json({ ok: true });
  });

  // Also used by "Set my password" links in invitation emails. Signs the user in afterwards.
  r.post('/reset', rateLimit({ windowMs: 15 * 60e3, max: 20 }), (req, res) => {
    const pw = password(req.body?.password); // check before using up the link
    const user = setPassword(consumeToken(db, req.body?.token, 'reset_password'), pw);
    auth.issue(res, user);
    res.json({ user: userOut(user) });
  });

  r.post('/verify', rateLimit({ windowMs: 15 * 60e3, max: 20 }), (req, res) => {
    const user = consumeToken(db, req.body?.token, 'verify_email');
    db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(now(), user.id);
    res.json({ ok: true, email: user.email });
  });

  r.post('/resend-verification', auth.authenticate, rateLimit({ windowMs: 3600e3, max: 3 }), (req, res) => {
    if (req.user.email_verified_at) throw new HttpError(409, 'Your email is already confirmed', 'ALREADY_VERIFIED');
    revokeTokens(db, req.user.id, 'verify_email');
    const token = createToken(db, req.user.id, 'verify_email', 2 * DAY);
    mailer.send('verify_email', req.user.email, { name: req.user.name, link: mailer.link(`verify/${token}`) }, { tenantId: req.user.tenant_id });
    res.json({ ok: true });
  });

  r.post('/change-password', auth.authenticate, rateLimit({ windowMs: 15 * 60e3, max: 10 }), (req, res) => {
    const current = str(req.body?.currentPassword, 'Current password', { max: 200 });
    const pw = password(req.body?.newPassword);
    if (!verifyPassword(current, req.user.password_hash)) throw new HttpError(400, 'Your current password is not right', 'BAD_CREDENTIALS');
    const user = setPassword(req.user, pw);
    auth.issue(res, user); // keep this device signed in; others are signed out
    res.json({ user: userOut(user) });
  });

  return r;
}
