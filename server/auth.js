import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { HttpError } from './validate.js';

export const COOKIE = 'ch_session';

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [scheme, saltHex, keyHex] = String(stored).split('$');
  if (scheme !== 'scrypt') return false;
  const key = Buffer.from(keyHex, 'hex');
  const test = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), key.length);
  return crypto.timingSafeEqual(key, test);
}

// A pre-computed hash so failed lookups take as long as real ones (no user enumeration by timing).
const DUMMY_HASH = hashPassword('not-a-real-password');

export function makeAuth({ db, config }) {
  const loadUser = id => db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(id);

  return {
    checkCredentials(emailAddr, pw) {
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(emailAddr);
      const ok = verifyPassword(pw, user ? user.password_hash : DUMMY_HASH);
      return ok && user && user.is_active ? user : null;
    },

    issue(res, user) {
      // `v` is the user's token version: changing or resetting the password bumps it, ending other sessions.
      const token = jwt.sign({ sub: user.id, v: user.token_version ?? 0 }, config.jwtSecret, { expiresIn: `${config.sessionHours}h` });
      res.cookie(COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.cookieSecure,
        maxAge: config.sessionHours * 3600e3,
        path: '/',
      });
    },

    clear(res) {
      res.clearCookie(COOKIE, { path: '/' });
    },

    /** Loads the user fresh on every request so deactivation and suspension take effect immediately. */
    authenticate(req, res, next) {
      const token = req.cookies?.[COOKIE];
      if (!token) throw new HttpError(401, 'Please sign in', 'UNAUTHENTICATED');
      let payload;
      try {
        payload = jwt.verify(token, config.jwtSecret);
      } catch {
        throw new HttpError(401, 'Session expired, please sign in again', 'UNAUTHENTICATED');
      }
      const user = loadUser(payload.sub);
      if (!user) throw new HttpError(401, 'Please sign in', 'UNAUTHENTICATED');
      if ((payload.v ?? 0) !== (user.token_version ?? 0)) throw new HttpError(401, 'Your password was changed. Please sign in again.', 'UNAUTHENTICATED');
      // On a business's own branded site, only that business's staff can be signed in.
      if (req.siteTenant && user.tenant_id !== req.siteTenant.id) throw new HttpError(401, 'Please sign in', 'UNAUTHENTICATED');
      if (user.tenant_id) {
        const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(user.tenant_id);
        if (!tenant || tenant.status !== 'active') {
          throw new HttpError(403, 'This food court account is suspended. Contact the platform administrator.', 'SUSPENDED');
        }
        req.tenant = tenant;
      }
      req.user = user;
      next();
    },

    requireRole(...roles) {
      return (req, res, next) => {
        if (!roles.includes(req.user.role)) throw new HttpError(403, 'You do not have access to this', 'FORBIDDEN');
        next();
      };
    },
  };
}

/** Very small fixed-window rate limiter, enough for login brute-force protection on one instance. */
export function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const t = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.reset < t) hits.set(key, { count: 1, reset: t + windowMs });
    else if (++entry.count > max) {
      res.set('Retry-After', Math.ceil((entry.reset - t) / 1000));
      throw new HttpError(429, 'Too many attempts. Try again in a few minutes.', 'RATE_LIMITED');
    }
    if (hits.size > 10000) for (const [k, v] of hits) if (v.reset < t) hits.delete(k);
    next();
  };
}
