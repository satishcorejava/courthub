import crypto from 'node:crypto';

/**
 * Encrypts secrets stored in the database (each food court's Razorpay key secret and webhook secret)
 * with AES-256-GCM. The key comes from APP_ENCRYPTION_KEY (32 bytes, hex or base64). Losing or
 * changing that key means food courts must reconnect their payment accounts.
 */
function keyFor(config) {
  if (config.encryptionKey) {
    const k = config.encryptionKey.trim();
    const buf = Buffer.from(k, /^[0-9a-f]{64}$/i.test(k) ? 'hex' : 'base64');
    if (buf.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
    return buf;
  }
  // Development only (config.js refuses to start production without APP_ENCRYPTION_KEY).
  return crypto.createHash('sha256').update(`courthub-dev-encryption:${config.jwtSecret}`).digest();
}

export function encrypt(config, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(config), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(config, blob) {
  if (!blob) return '';
  const [v, iv, tag, ct] = String(blob).split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(config), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}
