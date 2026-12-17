import { Router, raw } from 'express';
import { HttpError, notFound } from '../validate.js';
import { handleWebhook } from '../checkout.js';
import { applyBillingEvent } from '../billing.js';

/**
 * Webhooks need the raw body to check Razorpay's signature, so this router is mounted before the JSON parser.
 *
 *   /api/webhooks/razorpay/<web-address>  each business's own Razorpay account (customer orders)
 *                                         events: payment.captured, order.paid
 *   /api/webhooks/billing                 the platform's Razorpay account (plan fees)
 *                                         events: subscription.authenticated, .activated, .charged,
 *                                         .pending, .halted, .cancelled, .completed
 */
export function webhookRoutes(deps) {
  const r = Router();
  const body = req => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));

  r.post('/razorpay/:slug', raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const t = deps.db.prepare('SELECT * FROM tenants WHERE slug = ?').get(String(req.params.slug));
    if (!t) throw notFound('Food court');
    const ev = handleWebhook(deps, t, body(req), req.get('x-razorpay-signature'));
    res.json({ ok: true, handled: ev.type });
  });

  r.post('/billing', raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    if (!deps.billing?.parseWebhook) throw new HttpError(400, 'Billing webhooks are not set up', 'WEBHOOK_NOT_CONFIGURED');
    const ev = deps.billing.parseWebhook(body(req), req.get('x-razorpay-signature'));
    res.json({ ok: true, handled: applyBillingEvent(deps.db, ev, { mailer: deps.mailer, graceDays: deps.config.billing?.graceDays ?? 3 }) });
  });

  return r;
}
