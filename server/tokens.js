import crypto from 'node:crypto';
import { now } from './db.js';
import { HttpError } from './validate.js';

const hash = raw => crypto.createHash('sha256').update(String(raw)).digest('hex');

/** Creates a one-time link token. Returns the raw token (goes in the email); only its hash is stored. */
export function createToken(db, userId, purpose, ttlMs) {
  const raw = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, purpose, hash(raw), new Date(Date.now() + ttlMs).toISOString(), now());
  return raw;
}

/** Checks a token without using it up. Returns the user, or throws if the link is invalid, used or expired. */
export function peekToken(db, raw, purpose) {
  const row = typeof raw === 'string' && raw.length < 200
    ? db.prepare('SELECT * FROM auth_tokens WHERE token_hash = ? AND purpose = ?').get(hash(raw), purpose) : null;
  const user = row && db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(row.user_id);
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now() || !user) {
    throw new HttpError(400, 'This link is invalid or has expired. Please ask for a new one.', 'BAD_TOKEN');
  }
  return { row, user };
}

/** Uses a token up (exactly once, even if two requests race) and returns its user. */
export function consumeToken(db, raw, purpose) {
  const { row, user } = peekToken(db, raw, purpose);
  const { changes } = db.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(now(), row.id);
  if (!changes) throw new HttpError(400, 'This link has already been used. Please ask for a new one.', 'BAD_TOKEN');
  return user;
}

/** Invalidates all unused tokens of a kind for a user (e.g. older reset links after a successful reset). */
export function revokeTokens(db, userId, purpose) {
  db.prepare('UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').run(now(), userId, purpose);
}

export const HOUR = 3600e3;
export const DAY = 24 * HOUR;
