import crypto from 'node:crypto';
import { now } from './db.js';
import { bad } from './validate.js';

export const CHANNELS = ['sms', 'whatsapp'];

/** Channels a customer may choose at this food court: depends on the plan and the court's settings. */
export function channelsFor(db, tenant) {
  const plan = db.prepare('SELECT notifications FROM plans WHERE id = ?').get(tenant.plan_id);
  if (!plan?.notifications) return [];
  return CHANNELS.filter(c => (c === 'sms' ? tenant.sms_enabled : tenant.whatsapp_enabled));
}

/** Normalises to E.164 (+<country><number>). Local numbers get the food court's country code. */
export function normalizePhone(raw, countryCode = '+91') {
  let p = String(raw ?? '').trim().replace(/[\s\-().]/g, '');
  if (!p) return '';
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (!p.startsWith('+')) p = countryCode + p.replace(/^0+/, '');
  if (!/^\+[1-9]\d{7,14}$/.test(p)) throw bad('Enter a valid mobile number');
  return p;
}

export const maskPhone = p => (p ? p.slice(0, 3) + '•'.repeat(Math.max(p.length - 7, 0)) + p.slice(-4) : '');

const fmt = (cents, currency) => new Intl.NumberFormat('en', { style: 'currency', currency }).format(cents / 100);

function compose(event, tenant, order) {
  const stalls = order.tickets.map(t => t.stallName).join(', ');
  const multi = order.tickets.length > 1;
  if (event === 'placed') {
    return `${tenant.name}: we got your order #${order.number} (${fmt(order.totalCents, tenant.currency)}). We'll message you when it's ready.`;
  }
  return `${tenant.name}: your order #${order.number} is ready! Please collect it from ${multi ? 'these stalls: ' : ''}${stalls}.`;
}

/**
 * Stores every message in the notifications table first, then sends it in the background, so a slow
 * or failing provider never holds up the kitchen. Failed sends are retried with backoff (3 attempts).
 * The unique index on (order, event, channel) makes sure a customer never gets the same alert twice.
 */
export class Notifier {
  constructor({ db, provider, maxAttempts = 3, retryBaseMs = 30000, log = console }) {
    Object.assign(this, { db, provider, maxAttempts, retryBaseMs, log });
    this.running = null;
    this.again = false;
  }

  /** Queue an alert for an order if the customer asked for one. Returns true if queued. */
  enqueue(event, tenant, order) {
    const row = this.db.prepare('SELECT notify_channel, customer_phone FROM orders WHERE id = ?').get(order.id);
    if (!row || row.notify_channel === 'none' || !row.customer_phone) return false;
    if (!channelsFor(this.db, tenant).includes(row.notify_channel)) return false;
    const t = now();
    const { changes } = this.db.prepare(`INSERT OR IGNORE INTO notifications
      (id, tenant_id, order_id, event, channel, to_phone, body, status, next_attempt_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`)
      .run(crypto.randomUUID(), tenant.id, order.id, event, row.notify_channel, row.customer_phone, compose(event, tenant, order), t, t);
    if (changes) this.kick();
    return changes > 0;
  }

  /** Send everything that is due. Safe to call often; concurrent calls are coalesced. */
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
    const due = this.db.prepare(`SELECT n.*, t.name AS tenant_name, o.number
      FROM notifications n JOIN tenants t ON t.id = n.tenant_id JOIN orders o ON o.id = n.order_id
      WHERE n.status = 'queued' AND n.next_attempt_at <= ? ORDER BY n.created_at LIMIT 50`).all(now());
    for (const n of due) {
      const attempts = n.attempts + 1;
      try {
        const stalls = this.db.prepare(`SELECT s.name FROM order_tickets tk JOIN stalls s ON s.id = tk.stall_id WHERE tk.order_id = ? ORDER BY s.name`)
          .all(n.order_id).map(s => s.name).join(', ');
        const { ref } = await this.provider.send({
          channel: n.channel, to: n.to_phone, body: n.body,
          template: { event: n.event, variables: { 1: n.tenant_name, 2: String(n.number), 3: stalls } },
        });
        this.db.prepare(`UPDATE notifications SET status = 'sent', attempts = ?, provider_ref = ?, error = '', sent_at = ? WHERE id = ?`)
          .run(attempts, ref || '', now(), n.id);
      } catch (err) {
        const failed = attempts >= this.maxAttempts;
        const next = new Date(Date.now() + this.retryBaseMs * 2 ** (attempts - 1)).toISOString();
        this.db.prepare('UPDATE notifications SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?')
          .run(failed ? 'failed' : 'queued', attempts, String(err.message).slice(0, 300), next, n.id);
        this.log.warn?.(`[notify] ${n.channel} for order #${n.number} ${failed ? 'failed' : 'will retry'}: ${err.message}`);
      }
    }
  }

  /** Re-queue a failed message (admin "Retry" button). */
  retry(id) {
    this.db.prepare(`UPDATE notifications SET status = 'queued', attempts = 0, error = '', next_attempt_at = ? WHERE id = ?`).run(now(), id);
    return this.kick();
  }

  /** Periodically pick up retries that are due (and anything left queued by a restart). */
  start(intervalMs = 15000) {
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.timer.unref?.();
    this.kick();
  }

  stop() {
    clearInterval(this.timer);
  }
}
