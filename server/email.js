import crypto from 'node:crypto';
import { now } from './db.js';
import { render } from './emailTemplates.js';

/**
 * Email provider interface: send({ from, to, subject, text, html }) -> { ref }. Throw on failure.
 *   mock   - writes emails to the server log (development; the platform admin can read them in the email log)
 *   resend - real email through Resend's HTTP API (https://resend.com). Others (SES, Postmark, SendGrid, SMTP)
 *            only need a send() like this.
 */
export function mockEmail({ log = console.log } = {}) {
  return {
    name: 'mock',
    async send({ to, subject, text }) {
      log(`[email:mock] To: ${to} | ${subject}\n${text}\n`);
      return { ref: `mock_${crypto.randomBytes(6).toString('hex')}` };
    },
  };
}

export function resendEmail({ apiKey, fetchImpl = fetch }) {
  if (!apiKey) throw new Error('EMAIL_PROVIDER=resend needs RESEND_API_KEY');
  return {
    name: 'resend',
    async send({ from, to, subject, text, html }) {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text, html }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Resend ${res.status}: ${data.message || 'request failed'}`);
      return { ref: data.id || '' };
    },
  };
}

export function getEmailProvider(cfg = {}, fetchImpl) {
  if (cfg.provider === 'mock') return mockEmail();
  if (cfg.provider === 'resend') return resendEmail({ apiKey: cfg.resendApiKey, fetchImpl });
  return null; // 'none': emails are recorded as failed so the platform admin can see they were not sent
}

/**
 * Saves every email first, then sends in the background with retries (3 attempts), like SMS alerts.
 * `dedupeKey` makes sure the same email (e.g. a receipt for one payment) is never sent twice.
 */
export class Mailer {
  constructor({ db, provider, from, baseUrl, maxAttempts = 3, retryBaseMs = 30000, log = console }) {
    Object.assign(this, { db, provider, from, baseUrl: String(baseUrl || '').replace(/\/$/, ''), maxAttempts, retryBaseMs, log });
    this.running = null;
    this.again = false;
  }

  link(path) {
    return `${this.baseUrl}/#/${path}`;
  }

  send(template, to, data, { tenantId = null, dedupeKey = null } = {}) {
    const { subject, text, html } = render(template, { billingLink: this.link('staff/billing'), forgotLink: this.link('forgot'), ...data });
    const t = now();
    const { changes } = this.db.prepare(`INSERT OR IGNORE INTO emails
      (id, tenant_id, to_email, template, subject, body_text, body_html, status, next_attempt_at, dedupe_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`)
      .run(crypto.randomUUID(), tenantId, to, template, subject, text, html, t, dedupeKey, t);
    if (changes) this.kick();
    return changes > 0;
  }

  /** Sends to every active owner/manager of a business. */
  toOwners(tenant, template, data = {}, { dedupeKey = null } = {}) {
    const owners = this.db.prepare(`SELECT email, name FROM users WHERE tenant_id = ? AND role = 'court_admin' AND is_active = 1`).all(tenant.id);
    for (const o of owners) {
      this.send(template, o.email, { name: o.name, tenantName: tenant.name, ...data }, { tenantId: tenant.id, dedupeKey: dedupeKey && `${dedupeKey}:${o.email}` });
    }
  }

  kick() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.#processDue();
      } while (this.again);
    })().finally(() => { this.running = null; });
    return this.running;
  }

  async #processDue() {
    const due = this.db.prepare(`SELECT * FROM emails WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY created_at LIMIT 50`).all(now());
    for (const e of due) {
      const attempts = e.attempts + 1;
      if (!this.provider) {
        this.db.prepare(`UPDATE emails SET status = 'failed', attempts = ?, error = 'No email provider is set up (EMAIL_PROVIDER)' WHERE id = ?`).run(attempts, e.id);
        continue;
      }
      try {
        const { ref } = await this.provider.send({ from: this.from, to: e.to_email, subject: e.subject, text: e.body_text, html: e.body_html });
        this.db.prepare(`UPDATE emails SET status = 'sent', attempts = ?, provider_ref = ?, error = '', sent_at = ? WHERE id = ?`).run(attempts, ref || '', now(), e.id);
      } catch (err) {
        const failed = attempts >= this.maxAttempts;
        this.db.prepare('UPDATE emails SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?')
          .run(failed ? 'failed' : 'queued', attempts, String(err.message).slice(0, 300), new Date(Date.now() + this.retryBaseMs * 2 ** (attempts - 1)).toISOString(), e.id);
        this.log.warn?.(`[email] ${e.template} to ${e.to_email} ${failed ? 'failed' : 'will retry'}: ${err.message}`);
      }
    }
  }

  start(intervalMs = 15000) {
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.timer.unref?.();
    this.kick();
  }

  stop() {
    clearInterval(this.timer);
  }
}
