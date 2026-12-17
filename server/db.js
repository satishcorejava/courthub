import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Every tenant-owned table carries tenant_id so each query can be scoped to one food court.
// Money is stored as integer minor units (cents / paise) to avoid floating-point errors.
const MIGRATIONS = [
  `
  CREATE TABLE plans (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    price_cents INTEGER NOT NULL,
    max_stalls  INTEGER NOT NULL,
    features    TEXT NOT NULL DEFAULT '[]',
    sort        INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE tenants (
    id          TEXT PRIMARY KEY,
    slug        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    location    TEXT NOT NULL DEFAULT '',
    plan_id     TEXT NOT NULL REFERENCES plans(id),
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    tax_rate_bp INTEGER NOT NULL DEFAULT 500 CHECK (tax_rate_bp BETWEEN 0 AND 5000),
    currency    TEXT NOT NULL DEFAULT 'INR',
    created_at  TEXT NOT NULL
  );

  CREATE TABLE stalls (
    id         TEXT PRIMARY KEY,
    tenant_id  TEXT NOT NULL REFERENCES tenants(id),
    name       TEXT NOT NULL,
    emoji      TEXT NOT NULL DEFAULT '🍴',
    cuisine    TEXT NOT NULL DEFAULT '',
    is_open    INTEGER NOT NULL DEFAULT 1,
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX stalls_tenant ON stalls(tenant_id);

  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    tenant_id     TEXT REFERENCES tenants(id),
    stall_id      TEXT REFERENCES stalls(id),
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('platform_admin','court_admin','stall_staff')),
    is_active     INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE menu_items (
    id           TEXT PRIMARY KEY,
    tenant_id    TEXT NOT NULL REFERENCES tenants(id),
    stall_id     TEXT NOT NULL REFERENCES stalls(id),
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    price_cents  INTEGER NOT NULL CHECK (price_cents >= 0),
    is_veg       INTEGER NOT NULL DEFAULT 1,
    is_available INTEGER NOT NULL DEFAULT 1,
    archived     INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL
  );
  CREATE INDEX items_stall ON menu_items(stall_id);

  CREATE TABLE orders (
    id             TEXT PRIMARY KEY,
    tenant_id      TEXT NOT NULL REFERENCES tenants(id),
    number         INTEGER NOT NULL,
    customer_name  TEXT NOT NULL,
    customer_phone TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL CHECK (payment_method IN ('upi','card','cash')),
    payment_status TEXT NOT NULL CHECK (payment_status IN ('pending','paid','refunded')),
    payment_ref    TEXT NOT NULL DEFAULT '',
    subtotal_cents INTEGER NOT NULL,
    tax_cents      INTEGER NOT NULL,
    total_cents    INTEGER NOT NULL,
    track_token    TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    UNIQUE (tenant_id, number)
  );
  CREATE INDEX orders_tenant_created ON orders(tenant_id, created_at);

  CREATE TABLE order_tickets (
    id         TEXT PRIMARY KEY,
    order_id   TEXT NOT NULL REFERENCES orders(id),
    tenant_id  TEXT NOT NULL REFERENCES tenants(id),
    stall_id   TEXT NOT NULL REFERENCES stalls(id),
    status     TEXT NOT NULL CHECK (status IN ('new','preparing','ready','collected')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX tickets_stall_status ON order_tickets(stall_id, status);
  CREATE INDEX tickets_order ON order_tickets(order_id);

  CREATE TABLE order_lines (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id        TEXT NOT NULL REFERENCES order_tickets(id),
    menu_item_id     TEXT REFERENCES menu_items(id),
    name             TEXT NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    qty              INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 50)
  );
  CREATE INDEX lines_ticket ON order_lines(ticket_id);

  INSERT INTO plans (id, name, price_cents, max_stalls, features, sort) VALUES
    ('basic', 'Basic', 4900, 4, '["Customer ordering (kiosk / QR)","Kitchen display per stall","Pickup board"]', 1),
    ('pro', 'Pro', 12900, 12, '["Everything in Basic","Sales analytics","Staff accounts per stall"]', 2),
    ('enterprise', 'Enterprise', 34900, 999, '["Everything in Pro","Unlimited stalls","Priority support & SLA"]', 3);
  `,
  // 2: SMS / WhatsApp order alerts
  `
  ALTER TABLE plans ADD COLUMN notifications INTEGER NOT NULL DEFAULT 0;
  UPDATE plans SET notifications = 1 WHERE id IN ('pro', 'enterprise');
  UPDATE plans SET features = '["Everything in Basic","Sales analytics","Staff accounts per stall","SMS & WhatsApp order alerts"]' WHERE id = 'pro';

  ALTER TABLE tenants ADD COLUMN phone_country_code TEXT NOT NULL DEFAULT '+91';
  ALTER TABLE tenants ADD COLUMN sms_enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE tenants ADD COLUMN whatsapp_enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE tenants ADD COLUMN notify_on_placed INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE orders ADD COLUMN notify_channel TEXT NOT NULL DEFAULT 'none';

  CREATE TABLE notifications (
    id              TEXT PRIMARY KEY,
    tenant_id       TEXT NOT NULL REFERENCES tenants(id),
    order_id        TEXT NOT NULL REFERENCES orders(id),
    event           TEXT NOT NULL CHECK (event IN ('placed','ready')),
    channel         TEXT NOT NULL CHECK (channel IN ('sms','whatsapp')),
    to_phone        TEXT NOT NULL,
    body            TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    provider_ref    TEXT NOT NULL DEFAULT '',
    error           TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    sent_at         TEXT
  );
  CREATE UNIQUE INDEX notifications_once ON notifications(order_id, event, channel);
  CREATE INDEX notifications_queue ON notifications(status, next_attempt_at);
  CREATE INDEX notifications_tenant ON notifications(tenant_id, created_at);
  `,
  // 3: online payments. Rebuilds orders to allow the new payment states:
  //   awaiting = online payment started, not confirmed (kitchen does not see it)
  //   pending  = cash, to be paid at the counter (kitchen sees it)
  //   paid / refunded, expired = online payment never completed
  `
  CREATE TABLE orders_new (
    id                TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL REFERENCES tenants(id),
    number            INTEGER NOT NULL,
    customer_name     TEXT NOT NULL,
    customer_phone    TEXT NOT NULL DEFAULT '',
    payment_method    TEXT NOT NULL CHECK (payment_method IN ('upi','card','cash')),
    payment_status    TEXT NOT NULL CHECK (payment_status IN ('awaiting','pending','paid','refunded','expired')),
    payment_ref       TEXT NOT NULL DEFAULT '',
    subtotal_cents    INTEGER NOT NULL,
    tax_cents         INTEGER NOT NULL,
    total_cents       INTEGER NOT NULL,
    track_token       TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    notify_channel    TEXT NOT NULL DEFAULT 'none',
    payment_provider  TEXT NOT NULL DEFAULT '',
    provider_order_id TEXT NOT NULL DEFAULT '',
    refund_ref        TEXT NOT NULL DEFAULT '',
    paid_at           TEXT,
    UNIQUE (tenant_id, number)
  );
  INSERT INTO orders_new (id, tenant_id, number, customer_name, customer_phone, payment_method, payment_status, payment_ref,
      subtotal_cents, tax_cents, total_cents, track_token, created_at, notify_channel, payment_provider, paid_at)
    SELECT id, tenant_id, number, customer_name, customer_phone, payment_method, payment_status, payment_ref,
      subtotal_cents, tax_cents, total_cents, track_token, created_at, notify_channel,
      CASE WHEN payment_ref LIKE 'mock_%' THEN 'mock' ELSE '' END,
      CASE WHEN payment_status = 'paid' THEN created_at END
    FROM orders;
  DROP TABLE orders;
  ALTER TABLE orders_new RENAME TO orders;
  CREATE INDEX orders_tenant_created ON orders(tenant_id, created_at);
  CREATE INDEX orders_provider_order ON orders(provider_order_id);
  CREATE INDEX orders_awaiting ON orders(payment_status, created_at);

  -- Each food court connects its own Razorpay account; secrets are stored encrypted.
  ALTER TABLE tenants ADD COLUMN razorpay_key_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN razorpay_key_secret_enc TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN razorpay_webhook_secret_enc TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN razorpay_connected_at TEXT;
  `,
  // 4: standalone restaurants and branding / white-label
  `
  ALTER TABLE plans ADD COLUMN white_label INTEGER NOT NULL DEFAULT 0;
  INSERT INTO plans (id, name, price_cents, max_stalls, features, sort, notifications, white_label) VALUES
    ('solo', 'Solo Restaurant', 3900, 3,
     '["One restaurant, up to 3 kitchen stations","Your own brand: logo, colours, web address","No CourtHub branding","SMS & WhatsApp order alerts"]', 0, 1, 1);
  UPDATE plans SET white_label = 1,
    features = '["Everything in Pro","Unlimited stalls","White-label: your brand and web address","Priority support & SLA"]'
    WHERE id = 'enterprise';

  ALTER TABLE tenants ADD COLUMN business_type TEXT NOT NULL DEFAULT 'food_court';
  ALTER TABLE tenants ADD COLUMN brand_color TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN logo_data TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN tagline TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN custom_domain TEXT;
  CREATE UNIQUE INDEX tenants_custom_domain ON tenants(custom_domain) WHERE custom_domain IS NOT NULL;
  `,
  // 5: self-service sign-up with a free trial
  `
  ALTER TABLE tenants ADD COLUMN trial_ends_at TEXT;
  ALTER TABLE tenants ADD COLUMN signup_source TEXT NOT NULL DEFAULT 'platform';
  `,
  // 6: subscription billing (Razorpay Subscriptions, charged to the platform's own Razorpay account)
  `
  ALTER TABLE plans ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR';
  UPDATE plans SET price_cents = CASE id
    WHEN 'solo' THEN 299900 WHEN 'basic' THEN 399900 WHEN 'pro' THEN 999900 WHEN 'enterprise' THEN 2799900 ELSE price_cents END;
  ALTER TABLE plans ADD COLUMN razorpay_plan_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE plans ADD COLUMN razorpay_plan_amount INTEGER NOT NULL DEFAULT 0;

  -- manual = billed outside the app by the platform (not enforced); trialing, authenticated (card/UPI mandate
  -- set up, first charge at trial end), active, past_due (charge failed, retrying), halted (retries failed),
  -- cancelled (runs to the end of the paid period).
  ALTER TABLE tenants ADD COLUMN billing_status TEXT NOT NULL DEFAULT 'manual';
  UPDATE tenants SET billing_status = 'trialing' WHERE trial_ends_at IS NOT NULL;
  ALTER TABLE tenants ADD COLUMN razorpay_subscription_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN subscription_plan_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE tenants ADD COLUMN current_period_end TEXT;
  ALTER TABLE tenants ADD COLUMN billing_updated_at TEXT;
  CREATE INDEX tenants_subscription ON tenants(razorpay_subscription_id);

  CREATE TABLE billing_invoices (
    id              TEXT PRIMARY KEY,
    tenant_id       TEXT NOT NULL REFERENCES tenants(id),
    payment_id      TEXT NOT NULL UNIQUE,
    subscription_id TEXT NOT NULL,
    plan_id         TEXT NOT NULL,
    amount_cents    INTEGER NOT NULL,
    currency        TEXT NOT NULL,
    paid_at         TEXT NOT NULL
  );
  CREATE INDEX billing_invoices_tenant ON billing_invoices(tenant_id, paid_at);
  `,
  // 7: email (verification, password reset, invites, billing) and session invalidation
  `
  ALTER TABLE users ADD COLUMN email_verified_at TEXT;
  ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;
  UPDATE users SET email_verified_at = created_at;

  -- One-time links. Only a SHA-256 hash of each token is stored, so a database leak does not expose live links.
  CREATE TABLE auth_tokens (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id),
    purpose    TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at    TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX auth_tokens_user ON auth_tokens(user_id, purpose);

  CREATE TABLE emails (
    id              TEXT PRIMARY KEY,
    tenant_id       TEXT REFERENCES tenants(id),
    to_email        TEXT NOT NULL,
    template        TEXT NOT NULL,
    subject         TEXT NOT NULL,
    body_text       TEXT NOT NULL,
    body_html       TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    provider_ref    TEXT NOT NULL DEFAULT '',
    error           TEXT NOT NULL DEFAULT '',
    dedupe_key      TEXT UNIQUE,
    created_at      TEXT NOT NULL,
    sent_at         TEXT
  );
  CREATE INDEX emails_queue ON emails(status, next_attempt_at);
  CREATE INDEX emails_created ON emails(created_at);
  `,
];

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

// SQLite's recommended procedure for schema changes that rebuild a table: switch foreign key enforcement
// off (it cannot change inside a transaction), migrate, then check nothing was left dangling.
function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current >= MIGRATIONS.length) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (let i = current; i < MIGRATIONS.length; i++) {
      tx(db, () => {
        db.exec(MIGRATIONS[i]);
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`Migration ${i + 1} broke ${broken.length} foreign key(s)`);
        db.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const now = () => new Date().toISOString();

/** UPDATE helper: column names come from our own code, never from the request. */
export function updateRow(db, table, id, fields) {
  const keys = Object.keys(fields).filter(k => fields[k] !== undefined);
  if (!keys.length) return;
  db.prepare(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map(k => fields[k]), id);
}
