import { Router } from 'express';
import { HttpError, notFound, bool, oneOf } from '../validate.js';
import { now } from '../db.js';
import { stallOut } from '../serializers.js';
import { NEXT_STATUS, RELEASED, RELEASED_SQL, getOrderView, publishOrder } from '../orders.js';

/** Kitchen display: stall staff see only their own stall; court admins can open any stall in their food court. */
export function kitchenRoutes({ db, hub, auth, notifier }) {
  const r = Router();
  r.use(auth.authenticate, auth.requireRole('court_admin', 'stall_staff'));

  const stallFor = (req, id) => {
    const s = db.prepare('SELECT * FROM stalls WHERE id = ? AND tenant_id = ? AND archived = 0').get(String(id), req.user.tenant_id);
    if (!s) throw notFound('Stall');
    if (req.user.role === 'stall_staff' && req.user.stall_id !== s.id) throw new HttpError(403, 'You can only manage your own stall', 'FORBIDDEN');
    return s;
  };

  r.get('/stalls', (req, res) => {
    const rows = req.user.role === 'stall_staff'
      ? db.prepare('SELECT * FROM stalls WHERE id = ? AND archived = 0').all(req.user.stall_id)
      : db.prepare('SELECT * FROM stalls WHERE tenant_id = ? AND archived = 0 ORDER BY created_at').all(req.user.tenant_id);
    res.json({ stalls: rows.map(stallOut) });
  });

  r.get('/stalls/:id/tickets', (req, res) => {
    const s = stallFor(req, req.params.id);
    const tickets = db.prepare(`
      SELECT t.id, t.status, t.updated_at, o.id AS order_id, o.number, o.customer_name, o.created_at,
             o.payment_method, o.payment_status
      FROM order_tickets t JOIN orders o ON o.id = t.order_id
      WHERE t.stall_id = ? AND t.status != 'collected' AND o.payment_status IN ${RELEASED_SQL}
      ORDER BY o.created_at`).all(s.id);
    const getLines = db.prepare('SELECT name, qty FROM order_lines WHERE ticket_id = ? ORDER BY id');
    res.json({
      stall: stallOut(s),
      tickets: tickets.map(t => ({
        id: t.id, status: t.status, updatedAt: t.updated_at, orderId: t.order_id, number: t.number,
        customerName: t.customer_name, createdAt: t.created_at, paymentMethod: t.payment_method,
        paymentStatus: t.payment_status, lines: getLines.all(t.id).map(l => ({ name: l.name, qty: l.qty })),
      })),
    });
  });

  r.patch('/stalls/:id', (req, res) => {
    const s = stallFor(req, req.params.id);
    const isOpen = bool(req.body?.isOpen, 'isOpen');
    db.prepare('UPDATE stalls SET is_open = ? WHERE id = ?').run(isOpen ? 1 : 0, s.id);
    hub.publish(`public:${s.tenant_id}`, 'menu', {});
    res.json({ stall: stallOut({ ...s, is_open: isOpen ? 1 : 0 }) });
  });

  r.patch('/tickets/:id', (req, res) => {
    const t = db.prepare('SELECT * FROM order_tickets WHERE id = ? AND tenant_id = ?').get(String(req.params.id), req.user.tenant_id);
    if (!t) throw notFound('Ticket');
    stallFor(req, t.stall_id);
    const pay = db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(t.order_id).payment_status;
    if (!RELEASED.includes(pay)) throw new HttpError(409, 'This order has not been paid', 'NOT_RELEASED');
    const status = oneOf(req.body?.status, 'Status', ['preparing', 'ready', 'collected']);
    if (NEXT_STATUS[t.status] !== status) {
      throw new HttpError(409, `This ticket is already "${t.status}" - refresh to see the latest`, 'BAD_TRANSITION');
    }
    // Conditional update guards against two screens advancing the same ticket at once.
    const before = getOrderView(db, t.order_id).status;
    const { changes } = db.prepare('UPDATE order_tickets SET status = ?, updated_at = ? WHERE id = ? AND status = ?').run(status, now(), t.id, t.status);
    if (!changes) throw new HttpError(409, 'This ticket was just updated on another screen', 'BAD_TRANSITION');
    const order = getOrderView(db, t.order_id);
    publishOrder(hub, order);
    // Alert the customer once, when the last stall finishes their part of the order.
    if (order.status === 'ready' && before !== 'ready') notifier.enqueue('ready', req.tenant, order);
    res.json({ ticket: { id: t.id, status }, orderStatus: order.status, number: order.number });
  });

  r.get('/events', (req, res) => {
    hub.subscribe(`staff:${req.user.tenant_id}`, req, res);
  });

  return r;
}
