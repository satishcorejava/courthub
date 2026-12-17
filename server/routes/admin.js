import { Router } from 'express';
import crypto from 'node:crypto';
import { HttpError, notFound, bad, str, int, bool, oneOf, opt, email, password, currency } from '../validate.js';
import { channelsFor } from '../notifications.js';
import { now, updateRow, tx } from '../db.js';
import { hashPassword } from '../auth.js';
import { tenantOut, stallOut, itemOut, userOut, planOut } from '../serializers.js';
import { getOrderView, publishOrder } from '../orders.js';
import { refundOrder } from '../checkout.js';
import { createToken, DAY } from '../tokens.js';

/** Food court owner / manager. Every query is scoped to req.user.tenant_id. */
export function adminRoutes(deps) {
  const { db, hub, auth, notifier, payments } = deps;
  const r = Router();
  r.use(auth.authenticate, auth.requireRole('court_admin'));

  const tid = req => req.user.tenant_id;
  const menuChanged = req => hub.publish(`public:${tid(req)}`, 'menu', {});
  const ownStall = (req, id) => {
    const s = db.prepare('SELECT * FROM stalls WHERE id = ? AND tenant_id = ? AND archived = 0').get(String(id), tid(req));
    if (!s) throw notFound('Stall');
    return s;
  };
  const ownItem = (req, id) => {
    const i = db.prepare('SELECT * FROM menu_items WHERE id = ? AND tenant_id = ? AND archived = 0').get(String(id), tid(req));
    if (!i) throw notFound('Menu item');
    return i;
  };
  const plan = req => db.prepare('SELECT * FROM plans WHERE id = ?').get(req.tenant.plan_id);
  const stallCount = req => db.prepare('SELECT COUNT(*) AS n FROM stalls WHERE tenant_id = ? AND archived = 0').get(tid(req)).n;

  // ---------- Dashboard ----------
  r.get('/dashboard', (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const t = tid(req);
    const totals = db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS sales
      FROM orders WHERE tenant_id = ? AND created_at >= ? AND payment_status IN ('pending','paid')`).get(t, since);
    const active = db.prepare(`SELECT COUNT(DISTINCT tk.order_id) AS n FROM order_tickets tk JOIN orders o ON o.id = tk.order_id
      WHERE tk.tenant_id = ? AND tk.status != 'collected' AND o.payment_status IN ('pending','paid')`).get(t).n;
    const byStall = db.prepare(`
      SELECT s.id, s.name, s.emoji, COALESCE(SUM(l.qty * l.unit_price_cents), 0) AS sales
      FROM stalls s
      LEFT JOIN order_tickets tk ON tk.stall_id = s.id
      LEFT JOIN orders o ON o.id = tk.order_id AND o.created_at >= ? AND o.payment_status IN ('pending','paid')
      LEFT JOIN order_lines l ON l.ticket_id = tk.id AND o.id IS NOT NULL
      WHERE s.tenant_id = ? AND s.archived = 0
      GROUP BY s.id ORDER BY sales DESC`).all(since, t);
    const topItems = db.prepare(`
      SELECT l.name, SUM(l.qty) AS qty, SUM(l.qty * l.unit_price_cents) AS sales
      FROM order_lines l JOIN order_tickets tk ON tk.id = l.ticket_id JOIN orders o ON o.id = tk.order_id
      WHERE o.tenant_id = ? AND o.created_at >= ? AND o.payment_status IN ('pending','paid')
      GROUP BY l.name ORDER BY qty DESC LIMIT 5`).all(t, since);
    const byDay = db.prepare(`
      SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS orders, SUM(total_cents) AS sales
      FROM orders WHERE tenant_id = ? AND created_at >= ? AND payment_status IN ('pending','paid')
      GROUP BY day ORDER BY day`).all(t, since);
    res.json({
      days, ordersCount: totals.orders, salesCents: totals.sales,
      avgOrderCents: totals.orders ? Math.round(totals.sales / totals.orders) : 0, activeOrders: active,
      byStall: byStall.map(s => ({ ...s })), topItems: topItems.map(i => ({ ...i })), byDay: byDay.map(d => ({ ...d })),
    });
  });

  // ---------- Stalls ----------
  r.get('/stalls', (req, res) => {
    const rows = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM menu_items mi WHERE mi.stall_id = s.id AND mi.archived = 0) AS item_count
      FROM stalls s WHERE s.tenant_id = ? AND s.archived = 0 ORDER BY s.created_at`).all(tid(req));
    const p = plan(req);
    res.json({ stalls: rows.map(s => ({ ...stallOut(s), itemCount: s.item_count })), maxStalls: p.max_stalls, planName: p.name });
  });

  r.post('/stalls', (req, res) => {
    const b = req.body || {};
    const name = str(b.name, 'Stall name', { max: 60 });
    const emoji = str(b.emoji, 'Icon', { max: 8, optional: true }) || '🍴';
    const cuisine = str(b.cuisine, 'Cuisine', { max: 60, optional: true });
    const p = plan(req);
    if (stallCount(req) >= p.max_stalls) {
      throw new HttpError(402, `Your ${p.name} plan allows ${p.max_stalls} stalls. Upgrade the plan to add more.`, 'PLAN_LIMIT');
    }
    const s = { id: crypto.randomUUID(), tenant_id: tid(req), name, emoji, cuisine, is_open: 1, created_at: now() };
    db.prepare('INSERT INTO stalls (id, tenant_id, name, emoji, cuisine, is_open, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, s.tenant_id, s.name, s.emoji, s.cuisine, s.is_open, s.created_at);
    menuChanged(req);
    res.status(201).json({ stall: stallOut(s) });
  });

  r.patch('/stalls/:id', (req, res) => {
    const s = ownStall(req, req.params.id);
    const b = req.body || {};
    const isOpen = opt(b.isOpen, v => bool(v, 'isOpen'));
    updateRow(db, 'stalls', s.id, {
      name: opt(b.name, v => str(v, 'Stall name', { max: 60 })),
      emoji: opt(b.emoji, v => str(v, 'Icon', { max: 8 })),
      cuisine: opt(b.cuisine, v => str(v, 'Cuisine', { max: 60, optional: true })),
      is_open: isOpen === undefined ? undefined : isOpen ? 1 : 0,
    });
    menuChanged(req);
    res.json({ stall: stallOut(ownStall(req, s.id)) });
  });

  // Stalls and items are archived, not deleted, so past orders and reports stay intact.
  r.delete('/stalls/:id', (req, res) => {
    const s = ownStall(req, req.params.id);
    const open = db.prepare("SELECT COUNT(*) AS n FROM order_tickets WHERE stall_id = ? AND status != 'collected'").get(s.id).n;
    if (open) throw new HttpError(409, `${s.name} still has ${open} open order(s). Finish them first.`, 'HAS_OPEN_ORDERS');
    tx(db, () => {
      db.prepare('UPDATE stalls SET archived = 1, is_open = 0 WHERE id = ?').run(s.id);
      db.prepare('UPDATE users SET is_active = 0 WHERE stall_id = ?').run(s.id);
    });
    menuChanged(req);
    res.json({ ok: true });
  });

  // ---------- Menu items ----------
  r.get('/items', (req, res) => {
    const s = ownStall(req, req.query.stallId);
    const rows = db.prepare('SELECT * FROM menu_items WHERE stall_id = ? AND archived = 0 ORDER BY created_at').all(s.id);
    res.json({ items: rows.map(itemOut) });
  });

  r.post('/items', (req, res) => {
    const b = req.body || {};
    const s = ownStall(req, b.stallId);
    const i = {
      id: crypto.randomUUID(), tenant_id: tid(req), stall_id: s.id,
      name: str(b.name, 'Item name', { max: 80 }),
      description: str(b.description, 'Description', { max: 200, optional: true }),
      price_cents: int(b.priceCents, 'Price', { min: 0, max: 10_000_000 }),
      is_veg: b.isVeg === undefined ? 1 : bool(b.isVeg, 'isVeg') ? 1 : 0,
      is_available: 1, created_at: now(),
    };
    db.prepare(`INSERT INTO menu_items (id, tenant_id, stall_id, name, description, price_cents, is_veg, is_available, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(i.id, i.tenant_id, i.stall_id, i.name, i.description, i.price_cents, i.is_veg, i.is_available, i.created_at);
    menuChanged(req);
    res.status(201).json({ item: itemOut(i) });
  });

  r.patch('/items/:id', (req, res) => {
    const i = ownItem(req, req.params.id);
    const b = req.body || {};
    const isVeg = opt(b.isVeg, v => bool(v, 'isVeg'));
    const isAvailable = opt(b.isAvailable, v => bool(v, 'isAvailable'));
    updateRow(db, 'menu_items', i.id, {
      name: opt(b.name, v => str(v, 'Item name', { max: 80 })),
      description: opt(b.description, v => str(v, 'Description', { max: 200, optional: true })),
      price_cents: opt(b.priceCents, v => int(v, 'Price', { min: 0, max: 10_000_000 })),
      is_veg: isVeg === undefined ? undefined : isVeg ? 1 : 0,
      is_available: isAvailable === undefined ? undefined : isAvailable ? 1 : 0,
    });
    menuChanged(req);
    res.json({ item: itemOut(ownItem(req, i.id)) });
  });

  r.delete('/items/:id', (req, res) => {
    const i = ownItem(req, req.params.id);
    db.prepare('UPDATE menu_items SET archived = 1 WHERE id = ?').run(i.id);
    menuChanged(req);
    res.json({ ok: true });
  });

  // ---------- Orders ----------
  r.get('/orders', (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    const ids = db.prepare('SELECT id FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?').all(tid(req), limit);
    res.json({ orders: ids.map(o => getOrderView(db, o.id)) });
  });

  // "Mark paid" for cash collected at the counter, or a full refund (through Razorpay for online payments).
  r.patch('/orders/:id/payment', async (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ? AND tenant_id = ?').get(String(req.params.id), tid(req));
    if (!o) throw notFound('Order');
    const status = oneOf(req.body?.status, 'Payment status', ['paid', 'refunded']);
    let view;
    if (status === 'paid') {
      if (o.payment_status !== 'pending') throw new HttpError(409, 'Only cash orders waiting at the counter can be marked paid', 'BAD_TRANSITION');
      db.prepare("UPDATE orders SET payment_status = 'paid', paid_at = ? WHERE id = ?").run(now(), o.id);
      view = getOrderView(db, o.id);
    } else {
      view = await refundOrder(deps, req.tenant, o);
    }
    publishOrder(hub, view);
    res.json({ order: view });
  });

  // ---------- Online payments (Razorpay) ----------
  const paymentsOut = t => ({
    connected: !!t.razorpay_key_id,
    keyId: t.razorpay_key_id,
    mode: t.razorpay_key_id.startsWith('rzp_live_') ? 'live' : t.razorpay_key_id ? 'test' : null,
    webhookConfigured: !!t.razorpay_webhook_secret_enc,
    connectedAt: t.razorpay_connected_at,
    webhookPath: `/api/webhooks/razorpay/${t.slug}`,
    simulated: !t.razorpay_key_id && payments.devMock,
    methods: payments.methodsFor(t),
  });

  r.get('/payments', (req, res) => res.json(paymentsOut(req.tenant)));

  r.put('/payments', async (req, res) => {
    const b = req.body || {};
    const keyId = str(b.keyId, 'Key ID', { max: 64 });
    if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) throw bad('Key ID should look like rzp_test_... or rzp_live_...');
    const keySecret = str(b.keySecret, 'Key secret', { max: 128 });
    const webhookSecret = str(b.webhookSecret, 'Webhook secret', { max: 128, optional: true });
    let ok;
    try {
      ok = await payments.validateRazorpayKeys(keyId, keySecret);
    } catch (err) {
      throw new HttpError(502, `Could not reach Razorpay to check the keys: ${err.message}`, 'PAYMENT_PROVIDER_ERROR');
    }
    if (!ok) throw new HttpError(400, 'Razorpay rejected these keys. Copy them again from Razorpay Dashboard → Settings → API Keys.', 'BAD_KEYS');
    db.prepare(`UPDATE tenants SET razorpay_key_id = ?, razorpay_key_secret_enc = ?, razorpay_webhook_secret_enc = ?, razorpay_connected_at = ? WHERE id = ?`)
      .run(keyId, payments.encrypt(keySecret), webhookSecret ? payments.encrypt(webhookSecret) : '', now(), tid(req));
    menuChanged(req);
    res.json(paymentsOut(db.prepare('SELECT * FROM tenants WHERE id = ?').get(tid(req))));
  });

  r.delete('/payments', (req, res) => {
    db.prepare(`UPDATE tenants SET razorpay_key_id = '', razorpay_key_secret_enc = '', razorpay_webhook_secret_enc = '', razorpay_connected_at = NULL WHERE id = ?`)
      .run(tid(req));
    menuChanged(req);
    res.json(paymentsOut(db.prepare('SELECT * FROM tenants WHERE id = ?').get(tid(req))));
  });

  // ---------- Staff accounts ----------
  r.get('/users', (req, res) => {
    const rows = db.prepare('SELECT * FROM users WHERE tenant_id = ? ORDER BY role, name').all(tid(req));
    res.json({ users: rows.map(userOut) });
  });

  r.post('/users', (req, res) => {
    const b = req.body || {};
    const role = oneOf(b.role, 'Role', ['court_admin', 'stall_staff']);
    const stallId = role === 'stall_staff' ? ownStall(req, b.stallId).id : null;
    // Password is optional: without one, the person sets their own from the invitation email.
    const pw = b.password ? password(b.password) : crypto.randomBytes(24).toString('base64url');
    const u = {
      id: crypto.randomUUID(), tenant_id: tid(req), stall_id: stallId, email: email(b.email),
      name: str(b.name, 'Name', { max: 80 }), password_hash: hashPassword(pw), role, is_active: 1, created_at: now(),
    };
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(u.email)) throw new HttpError(409, 'That email is already registered', 'EMAIL_TAKEN');
    db.prepare(`INSERT INTO users (id, tenant_id, stall_id, email, name, password_hash, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.id, u.tenant_id, u.stall_id, u.email, u.name, u.password_hash, u.role, u.is_active, u.created_at);
    const token = createToken(db, u.id, 'reset_password', 7 * DAY);
    const stall = stallId ? db.prepare('SELECT name FROM stalls WHERE id = ?').get(stallId).name : '';
    deps.mailer.send('account_ready', u.email, {
      name: u.name, tenantName: req.tenant.name, role: role === 'court_admin' ? 'manager' : `kitchen screen for ${stall}`,
      link: deps.mailer.link(`reset/${token}`),
    }, { tenantId: tid(req) });
    res.status(201).json({ user: userOut(u), invited: true });
  });

  r.patch('/users/:id', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?').get(String(req.params.id), tid(req));
    if (!u) throw notFound('User');
    const isActive = bool(req.body?.isActive, 'isActive');
    if (u.id === req.user.id && !isActive) throw new HttpError(409, 'You cannot deactivate your own account', 'SELF');
    db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, u.id);
    res.json({ user: userOut({ ...u, is_active: isActive ? 1 : 0 }) });
  });

  // ---------- SMS / WhatsApp alerts ----------
  r.get('/notifications', (req, res) => {
    const since = new Date(Date.now() - 30 * 86400e3).toISOString();
    const rows = db.prepare(`SELECT n.*, o.number FROM notifications n JOIN orders o ON o.id = n.order_id
      WHERE n.tenant_id = ? ORDER BY n.created_at DESC LIMIT 100`).all(tid(req));
    const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM notifications WHERE tenant_id = ? AND created_at >= ? GROUP BY status`)
      .all(tid(req), since);
    const optIns = db.prepare(`SELECT COUNT(*) AS n, SUM(notify_channel != 'none') AS opted FROM orders WHERE tenant_id = ? AND created_at >= ?`)
      .get(tid(req), since);
    res.json({
      planIncludes: !!plan(req).notifications,
      channels: channelsFor(db, req.tenant),
      settings: tenantOut(req.tenant),
      last30Days: {
        ...Object.fromEntries(['queued', 'sent', 'failed'].map(s => [s, counts.find(c => c.status === s)?.n || 0])),
        orders: optIns.n, optedIn: optIns.opted || 0,
      },
      messages: rows.map(n => ({
        id: n.id, orderNumber: n.number, event: n.event, channel: n.channel, to: n.to_phone, body: n.body, status: n.status,
        attempts: n.attempts, error: n.error, createdAt: n.created_at, sentAt: n.sent_at,
      })),
    });
  });

  r.post('/notifications/:id/retry', async (req, res) => {
    const n = db.prepare('SELECT * FROM notifications WHERE id = ? AND tenant_id = ?').get(String(req.params.id), tid(req));
    if (!n) throw notFound('Message');
    if (n.status !== 'failed') throw new HttpError(409, 'Only failed messages can be retried', 'BAD_TRANSITION');
    await notifier.retry(n.id);
    const after = db.prepare('SELECT status, error FROM notifications WHERE id = ?').get(n.id);
    res.json({ status: after.status, error: after.error });
  });

  // ---------- Getting started (setup checklist + trial) ----------
  r.get('/setup', (req, res) => {
    const t = req.tenant, id = t.id;
    const count = sql => db.prepare(sql).get(id).n;
    const stalls = count('SELECT COUNT(*) AS n FROM stalls WHERE tenant_id = ? AND archived = 0');
    const items = count('SELECT COUNT(*) AS n FROM menu_items WHERE tenant_id = ? AND archived = 0');
    const staff = count('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND is_active = 1');
    const orders = count(`SELECT COUNT(*) AS n FROM orders WHERE tenant_id = ? AND payment_status IN ('pending','paid')`);
    const steps = [
      { key: 'stalls', done: stalls > 0, tab: 'stalls' },
      { key: 'menu', done: items > 0, tab: 'menu' },
      { key: 'branding', done: !!(t.logo_data || t.brand_color), tab: 'branding' },
      { key: 'payments', done: !!t.razorpay_key_id, tab: 'payments', optional: true },
      { key: 'staff', done: staff > 1, tab: 'staff', optional: true },
      { key: 'first_order', done: orders > 0, tab: null },
    ];
    const msLeft = t.trial_ends_at ? new Date(t.trial_ends_at) - Date.now() : null;
    res.json({
      steps,
      complete: steps.filter(s => !s.optional).every(s => s.done),
      trialEndsAt: t.trial_ends_at,
      trialDaysLeft: msLeft === null ? null : Math.max(0, Math.ceil(msLeft / 86400e3)),
    });
  });

  // ---------- Branding / white-label ----------
  const LOGO_RE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
  const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

  r.patch('/branding', (req, res) => {
    const b = req.body || {};
    const p = plan(req);
    updateRow(db, 'tenants', req.tenant.id, {
      brand_color: opt(b.brandColor, v => {
        v = str(v, 'Brand colour', { max: 7, optional: true });
        if (v && !/^#[0-9a-f]{6}$/i.test(v)) throw bad('Brand colour must look like #1971c2');
        return v.toLowerCase();
      }),
      // Logos are shown with <img>, where an SVG cannot run scripts. Raster formats and SVG only.
      logo_data: opt(b.logo, v => {
        if (v === '' || v === null) return '';
        if (typeof v !== 'string' || !LOGO_RE.test(v)) throw bad('Logo must be a PNG, JPG, WebP or SVG image');
        if (v.length > 200_000) throw bad('Logo is too large (max about 150 KB)');
        return v;
      }),
      tagline: opt(b.tagline, v => str(v, 'Tagline', { max: 100, optional: true })),
      custom_domain: opt(b.customDomain, v => {
        v = str(v, 'Web address', { max: 253, optional: true }).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!v) return null;
        if (!p.white_label) throw new HttpError(402, `Your own web address is included in the Solo Restaurant and Enterprise plans.`, 'PLAN_LIMIT');
        if (!DOMAIN_RE.test(v)) throw bad('Enter a web address like order.yourbrand.com');
        const other = db.prepare('SELECT id FROM tenants WHERE custom_domain = ? AND id != ?').get(v, req.tenant.id);
        if (other) throw new HttpError(409, 'That web address is already used by another business', 'DOMAIN_TAKEN');
        return v;
      }),
    });
    menuChanged(req);
    const t = db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.tenant.id);
    res.json({ tenant: tenantOut(t), whiteLabel: !!p.white_label });
  });

  // ---------- Settings ----------
  r.get('/settings', (req, res) => {
    res.json({ tenant: tenantOut(req.tenant), plan: planOut(plan(req)), stallCount: stallCount(req) });
  });

  r.patch('/settings', (req, res) => {
    const b = req.body || {};
    const flag = (v, name) => opt(v, x => (bool(x, name) ? 1 : 0));
    updateRow(db, 'tenants', req.tenant.id, {
      name: opt(b.name, v => str(v, 'Food court name', { max: 80 })),
      location: opt(b.location, v => str(v, 'Location', { max: 120, optional: true })),
      tax_rate_bp: opt(b.taxRateBp, v => int(v, 'Tax rate', { min: 0, max: 5000 })),
      currency: opt(b.currency, currency),
      phone_country_code: opt(b.phoneCountryCode, v => {
        v = str(v, 'Country code', { max: 5 });
        if (!/^\+[1-9]\d{0,3}$/.test(v)) throw bad('Country code must look like +91');
        return v;
      }),
      sms_enabled: flag(b.smsEnabled, 'smsEnabled'),
      whatsapp_enabled: flag(b.whatsappEnabled, 'whatsappEnabled'),
      notify_on_placed: flag(b.notifyOnPlaced, 'notifyOnPlaced'),
    });
    const t = db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.tenant.id);
    menuChanged(req);
    res.json({ tenant: tenantOut(t) });
  });

  return r;
}
