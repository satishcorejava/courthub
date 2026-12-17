import crypto from 'node:crypto';
import { tx, now } from './db.js';
import { HttpError, bad, str, int, oneOf } from './validate.js';
import { CHANNELS, channelsFor, normalizePhone, maskPhone } from './notifications.js';

export const NEXT_STATUS = { new: 'preparing', preparing: 'ready', ready: 'collected' };
/** Orders the kitchens should cook: paid online, or cash to be paid at the counter. */
export const RELEASED = ['pending', 'paid'];
export const RELEASED_SQL = `('pending','paid')`;

/** An order is split into one ticket per stall; its overall status follows the slowest ticket. */
export function deriveStatus(statuses) {
  if (statuses.every(s => s === 'collected')) return 'collected';
  if (statuses.every(s => s === 'ready' || s === 'collected')) return 'ready';
  if (statuses.some(s => s !== 'new')) return 'preparing';
  return 'new';
}

/**
 * Creates an order. Cash orders go to the kitchens at once ('pending' = pay at the counter).
 * Card/UPI orders start as 'awaiting' and reach the kitchens only after the payment is confirmed.
 */
export function placeOrder({ db }, tenant, body = {}, { allowedMethods }) {
  const customerName = str(body.customerName, 'Name', { max: 60 });
  const customerPhone = normalizePhone(str(body.customerPhone, 'Phone', { max: 24, optional: true }), tenant.phone_country_code);
  const paymentMethod = oneOf(body.paymentMethod, 'Payment method', ['upi', 'card', 'cash']);
  if (!allowedMethods.includes(paymentMethod)) {
    throw new HttpError(400, 'Online payment is not available here yet. Please choose cash at the counter.', 'PAYMENT_UNAVAILABLE');
  }
  const notifyChannel = oneOf(body.notifyChannel ?? 'none', 'Alert channel', ['none', ...CHANNELS]);
  if (notifyChannel !== 'none') {
    if (!channelsFor(db, tenant).includes(notifyChannel)) throw bad(`${notifyChannel === 'sms' ? 'SMS' : 'WhatsApp'} alerts are not available here`);
    if (!customerPhone) throw bad('Enter your mobile number to get alerts');
  }
  if (!Array.isArray(body.items) || body.items.length === 0) throw bad('Your cart is empty');
  if (body.items.length > 50) throw bad('Too many different items in one order');

  // Merge duplicate lines, then price everything from the database (never trust prices sent by the client).
  const qtyById = new Map();
  for (const line of body.items) {
    const id = str(line?.itemId, 'Item', { max: 64 });
    qtyById.set(id, (qtyById.get(id) || 0) + int(line.qty, 'Quantity', { min: 1, max: 20 }));
  }
  const getItem = db.prepare(`
    SELECT mi.*, s.is_open AS stall_open, s.archived AS stall_archived, s.name AS stall_name
    FROM menu_items mi JOIN stalls s ON s.id = mi.stall_id
    WHERE mi.id = ? AND mi.tenant_id = ?`);
  const lines = [];
  for (const [id, qty] of qtyById) {
    const item = getItem.get(id, tenant.id);
    if (!item || item.archived || item.stall_archived) throw new HttpError(409, 'An item in your cart is no longer on the menu', 'ITEM_UNAVAILABLE');
    if (!item.stall_open) throw new HttpError(409, `${item.stall_name} is closed right now`, 'ITEM_UNAVAILABLE');
    if (!item.is_available) throw new HttpError(409, `${item.name} is sold out`, 'ITEM_UNAVAILABLE');
    if (qty > 50) throw bad(`Quantity for ${item.name} is too high`);
    lines.push({ item, qty });
  }

  const subtotal = lines.reduce((a, l) => a + l.item.price_cents * l.qty, 0);
  const tax = Math.round((subtotal * tenant.tax_rate_bp) / 10000);
  const total = subtotal + tax;
  const paymentStatus = paymentMethod === 'cash' ? 'pending' : 'awaiting';

  const orderId = crypto.randomUUID();
  const trackToken = crypto.randomBytes(16).toString('hex');
  const at = now();
  tx(db, () => {
    const { n } = db.prepare('SELECT COALESCE(MAX(number), 100) + 1 AS n FROM orders WHERE tenant_id = ?').get(tenant.id);
    db.prepare(`INSERT INTO orders (id, tenant_id, number, customer_name, customer_phone, payment_method, payment_status,
                subtotal_cents, tax_cents, total_cents, track_token, created_at, notify_channel)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderId, tenant.id, n, customerName, customerPhone, paymentMethod, paymentStatus, subtotal, tax, total, trackToken, at, notifyChannel);
    const byStall = new Map();
    for (const l of lines) {
      if (!byStall.has(l.item.stall_id)) byStall.set(l.item.stall_id, []);
      byStall.get(l.item.stall_id).push(l);
    }
    const insTicket = db.prepare('INSERT INTO order_tickets (id, order_id, tenant_id, stall_id, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    const insLine = db.prepare('INSERT INTO order_lines (ticket_id, menu_item_id, name, unit_price_cents, qty) VALUES (?, ?, ?, ?, ?)');
    for (const [stallId, stallLines] of byStall) {
      const ticketId = crypto.randomUUID();
      insTicket.run(ticketId, orderId, tenant.id, stallId, 'new', at);
      for (const l of stallLines) insLine.run(ticketId, l.item.id, l.item.name, l.item.price_cents, l.qty);
    }
  });

  return { order: getOrderView(db, orderId), trackToken };
}

export function getOrderView(db, orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) return null;
  const tickets = db.prepare(`
    SELECT t.id, t.stall_id, t.status, t.updated_at, s.name AS stall_name, s.emoji AS stall_emoji
    FROM order_tickets t JOIN stalls s ON s.id = t.stall_id WHERE t.order_id = ? ORDER BY s.name`).all(orderId);
  const getLines = db.prepare('SELECT name, qty, unit_price_cents FROM order_lines WHERE ticket_id = ? ORDER BY id');
  const ticketViews = tickets.map(t => ({
    id: t.id, stallId: t.stall_id, stallName: t.stall_name, stallEmoji: t.stall_emoji, status: t.status, updatedAt: t.updated_at,
    lines: getLines.all(t.id).map(l => ({ name: l.name, qty: l.qty, unitPriceCents: l.unit_price_cents })),
  }));
  const status = o.payment_status === 'awaiting' ? 'awaiting_payment'
    : o.payment_status === 'expired' ? 'expired'
    : deriveStatus(ticketViews.map(t => t.status));
  return {
    id: o.id, tenantId: o.tenant_id, number: o.number, customerName: o.customer_name, customerPhone: o.customer_phone,
    notifyChannel: o.notify_channel, paymentMethod: o.payment_method, paymentStatus: o.payment_status,
    paymentProvider: o.payment_provider, paymentRef: o.payment_ref, providerOrderId: o.provider_order_id,
    refundRef: o.refund_ref, paidAt: o.paid_at,
    subtotalCents: o.subtotal_cents, taxCents: o.tax_cents, totalCents: o.total_cents, createdAt: o.created_at,
    status, tickets: ticketViews,
  };
}

/** What customers may see about an order: masked phone number, no payment references. */
export function publicOrderView(v) {
  const { customerPhone, paymentRef, providerOrderId, refundRef, tenantId, ...rest } = v;
  return { ...rest, notifyTo: maskPhone(customerPhone) };
}

export function publishOrder(hub, view) {
  const data = { id: view.id, number: view.number, status: view.status, tickets: view.tickets.map(t => ({ stallId: t.stallId, status: t.status })) };
  hub.publish(`public:${view.tenantId}`, 'order', data);
  hub.publish(`staff:${view.tenantId}`, 'order', data);
}

export function boardData(db, tenantId) {
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const rows = db.prepare(`
    SELECT o.number, group_concat(t.status) AS statuses
    FROM orders o JOIN order_tickets t ON t.order_id = o.id
    WHERE o.tenant_id = ? AND o.created_at >= ? AND o.payment_status IN ${RELEASED_SQL}
    GROUP BY o.id ORDER BY o.number`).all(tenantId, since);
  const preparing = [], ready = [];
  for (const r of rows) {
    const s = deriveStatus(r.statuses.split(','));
    if (s === 'ready') ready.push(r.number);
    else if (s !== 'collected') preparing.push(r.number);
  }
  return { preparing, ready };
}
