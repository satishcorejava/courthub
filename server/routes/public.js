import { Router } from 'express';
import crypto from 'node:crypto';
import { HttpError, notFound } from '../validate.js';
import { publicTenantOut, brandOut, stallOut, itemOut } from '../serializers.js';
import { placeOrder, getOrderView, publicOrderView, boardData } from '../orders.js';
import { releaseOrder, startPayment, confirmPayment } from '../checkout.js';
import { channelsFor } from '../notifications.js';
import { billingState } from '../billing.js';

/** Endpoints customers and the pickup-board TV use. No login; orders are tracked with a secret token. */
export function publicRoutes(deps) {
  const { db, hub, payments } = deps;
  const r = Router();
  // A business whose subscription has lapsed past the grace period stops taking new online orders.
  const accepting = t => billingState(t, { enforced: !!deps.billing, graceDays: deps.config.billing?.graceDays ?? 3 }).canTakeOrders;

  // On a branded site (req.siteTenant) only that one business is visible.
  const court = req => {
    const t = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(String(req.params.slug));
    if (!t || (req.siteTenant && req.siteTenant.id !== t.id)) throw notFound('Food court');
    if (t.status !== 'active') throw new HttpError(403, 'This food court is temporarily unavailable', 'SUSPENDED');
    return t;
  };

  /** Loads an order by id and checks the customer's tracking token. */
  const trackedOrder = (req, token) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(String(req.params.id));
    const given = Buffer.from(String(token || ''));
    const expected = Buffer.from(o ? o.track_token : '');
    if (!o || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw notFound('Order');
    if (req.siteTenant && req.siteTenant.id !== o.tenant_id) throw notFound('Order');
    const t = db.prepare('SELECT * FROM tenants WHERE id = ?').get(o.tenant_id);
    if (t.status !== 'active') throw new HttpError(403, 'This food court is temporarily unavailable', 'SUSPENDED');
    return { o, t };
  };

  r.get('/courts', (req, res) => {
    const rows = db.prepare("SELECT * FROM tenants WHERE status = 'active' ORDER BY name").all()
      .filter(t => !req.siteTenant || t.id === req.siteTenant.id);
    res.json({ courts: rows.map(publicTenantOut) });
  });

  r.get('/courts/:slug', (req, res) => {
    const t = court(req);
    const stalls = db.prepare('SELECT * FROM stalls WHERE tenant_id = ? AND archived = 0 ORDER BY created_at').all(t.id);
    const items = db.prepare(`SELECT mi.* FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
      WHERE mi.tenant_id = ? AND mi.archived = 0 AND s.archived = 0 ORDER BY mi.created_at`).all(t.id);
    res.json({
      court: {
        ...publicTenantOut(t), notifyChannels: channelsFor(db, t), phoneCountryCode: t.phone_country_code,
        paymentMethods: payments.methodsFor(t), whiteLabel: brandOut(db, t).whiteLabel,
        acceptingOrders: accepting(t),
      },
      stalls: stalls.map(stallOut), items: items.map(itemOut),
    });
  });

  // Cash orders go straight to the kitchens. Card/UPI orders return payment details for the browser;
  // they reach the kitchens once the payment is confirmed.
  r.post('/courts/:slug/orders', async (req, res) => {
    const t = court(req);
    if (!accepting(t)) throw new HttpError(403, `${t.name} is not taking online orders right now. Please order at the counter.`, 'NOT_ACCEPTING');
    const { order, trackToken } = placeOrder({ db }, t, req.body, { allowedMethods: payments.methodsFor(t) });
    if (order.paymentStatus === 'pending') {
      const view = releaseOrder(deps, t, order.id);
      return res.status(201).json({ order: publicOrderView(view), trackToken });
    }
    let payment = null, paymentError = null;
    try {
      payment = await startPayment(deps, t, db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      paymentError = err.message; // the order is saved; the customer can retry payment from "My orders"
    }
    res.status(201).json({ order: publicOrderView(getOrderView(db, order.id)), trackToken, payment, paymentError });
  });

  r.get('/orders/:id', (req, res) => {
    const { o } = trackedOrder(req, req.query.token);
    res.json({ order: publicOrderView(getOrderView(db, o.id)) });
  });

  // Retry payment for an order that is still unpaid.
  r.post('/orders/:id/pay', async (req, res) => {
    const { o, t } = trackedOrder(req, req.body?.token);
    res.json({ payment: await startPayment(deps, t, o) });
  });

  // The browser reports a completed payment; the server checks the gateway's signature before accepting it.
  r.post('/orders/:id/pay/confirm', (req, res) => {
    const { o, t } = trackedOrder(req, req.body?.token);
    const view = confirmPayment(deps, t, o, req.body);
    res.json({ order: publicOrderView(view) });
  });

  r.get('/courts/:slug/board', (req, res) => {
    res.json(boardData(db, court(req).id));
  });

  r.get('/courts/:slug/events', (req, res) => {
    hub.subscribe(`public:${court(req).id}`, req, res);
  });

  return r;
}
