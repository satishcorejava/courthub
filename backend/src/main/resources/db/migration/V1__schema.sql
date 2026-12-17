-- CourtHub schema for PostgreSQL.
-- Every tenant-owned table carries tenant_id so each query can be scoped to one business.
-- Money is stored as whole minor units (paise / cents) in BIGINT.

CREATE TABLE plans (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  price_cents          BIGINT NOT NULL,
  currency             TEXT NOT NULL DEFAULT 'INR',
  max_stalls           INT NOT NULL,
  notifications        BOOLEAN NOT NULL DEFAULT FALSE,
  white_label          BOOLEAN NOT NULL DEFAULT FALSE,
  features             JSONB NOT NULL DEFAULT '[]',
  sort                 INT NOT NULL DEFAULT 0,
  razorpay_plan_id     TEXT NOT NULL DEFAULT '',
  razorpay_plan_amount BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE tenants (
  id                          UUID PRIMARY KEY,
  slug                        TEXT NOT NULL UNIQUE,
  name                        TEXT NOT NULL,
  location                    TEXT NOT NULL DEFAULT '',
  plan_id                     TEXT NOT NULL REFERENCES plans(id),
  status                      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  business_type               TEXT NOT NULL DEFAULT 'food_court' CHECK (business_type IN ('food_court','restaurant')),
  tax_rate_bp                 INT NOT NULL DEFAULT 500 CHECK (tax_rate_bp BETWEEN 0 AND 5000),
  currency                    TEXT NOT NULL DEFAULT 'INR',
  phone_country_code          TEXT NOT NULL DEFAULT '+91',
  sms_enabled                 BOOLEAN NOT NULL DEFAULT TRUE,
  whatsapp_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  notify_on_placed            BOOLEAN NOT NULL DEFAULT FALSE,
  brand_color                 TEXT NOT NULL DEFAULT '',
  logo_data                   TEXT NOT NULL DEFAULT '',
  tagline                     TEXT NOT NULL DEFAULT '',
  custom_domain               TEXT UNIQUE,
  razorpay_key_id             TEXT NOT NULL DEFAULT '',
  razorpay_key_secret_enc     TEXT NOT NULL DEFAULT '',
  razorpay_webhook_secret_enc TEXT NOT NULL DEFAULT '',
  razorpay_connected_at       TIMESTAMPTZ,
  trial_ends_at               TIMESTAMPTZ,
  signup_source               TEXT NOT NULL DEFAULT 'platform',
  billing_status              TEXT NOT NULL DEFAULT 'manual',
  razorpay_subscription_id    TEXT NOT NULL DEFAULT '',
  subscription_plan_id        TEXT NOT NULL DEFAULT '',
  current_period_end          TIMESTAMPTZ,
  billing_updated_at          TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE stalls (
  id         UUID PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  name       TEXT NOT NULL,
  emoji      TEXT NOT NULL DEFAULT '🍴',
  cuisine    TEXT NOT NULL DEFAULT '',
  is_open    BOOLEAN NOT NULL DEFAULT TRUE,
  archived   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX stalls_tenant ON stalls(tenant_id);

CREATE TABLE users (
  id                UUID PRIMARY KEY,
  tenant_id         UUID REFERENCES tenants(id),
  stall_id          UUID REFERENCES stalls(id),
  email             TEXT NOT NULL,
  name              TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  role              TEXT NOT NULL CHECK (role IN ('platform_admin','court_admin','stall_staff')),
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  email_verified_at TIMESTAMPTZ,
  token_version     INT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users(lower(email));

CREATE TABLE menu_items (
  id           UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id),
  stall_id     UUID NOT NULL REFERENCES stalls(id),
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  price_cents  BIGINT NOT NULL CHECK (price_cents >= 0),
  is_veg       BOOLEAN NOT NULL DEFAULT TRUE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  archived     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX items_stall ON menu_items(stall_id);

-- payment_status: awaiting (online, not yet paid: kitchens don't see it), pending (cash at counter),
-- paid, refunded, expired (online payment never completed)
CREATE TABLE orders (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id),
  number            INT NOT NULL,
  customer_name     TEXT NOT NULL,
  customer_phone    TEXT NOT NULL DEFAULT '',
  notify_channel    TEXT NOT NULL DEFAULT 'none',
  payment_method    TEXT NOT NULL CHECK (payment_method IN ('upi','card','cash')),
  payment_status    TEXT NOT NULL CHECK (payment_status IN ('awaiting','pending','paid','refunded','expired')),
  payment_provider  TEXT NOT NULL DEFAULT '',
  provider_order_id TEXT NOT NULL DEFAULT '',
  payment_ref       TEXT NOT NULL DEFAULT '',
  refund_ref        TEXT NOT NULL DEFAULT '',
  subtotal_cents    BIGINT NOT NULL,
  tax_cents         BIGINT NOT NULL,
  total_cents       BIGINT NOT NULL,
  track_token       TEXT NOT NULL,
  paid_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX orders_tenant_created ON orders(tenant_id, created_at);
CREATE INDEX orders_provider_order ON orders(provider_order_id);

CREATE TABLE order_tickets (
  id         UUID PRIMARY KEY,
  order_id   UUID NOT NULL REFERENCES orders(id),
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  stall_id   UUID NOT NULL REFERENCES stalls(id),
  status     TEXT NOT NULL CHECK (status IN ('new','preparing','ready','collected')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tickets_stall_status ON order_tickets(stall_id, status);
CREATE INDEX tickets_order ON order_tickets(order_id);

CREATE TABLE order_lines (
  id               BIGSERIAL PRIMARY KEY,
  ticket_id        UUID NOT NULL REFERENCES order_tickets(id),
  menu_item_id     UUID REFERENCES menu_items(id),
  name             TEXT NOT NULL,
  unit_price_cents BIGINT NOT NULL,
  qty              INT NOT NULL CHECK (qty BETWEEN 1 AND 50)
);
CREATE INDEX lines_ticket ON order_lines(ticket_id);

CREATE TABLE notifications (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  order_id        UUID NOT NULL REFERENCES orders(id),
  event           TEXT NOT NULL CHECK (event IN ('placed','ready')),
  channel         TEXT NOT NULL CHECK (channel IN ('sms','whatsapp')),
  to_phone        TEXT NOT NULL,
  body            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider_ref    TEXT NOT NULL DEFAULT '',
  error           TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ,
  UNIQUE (order_id, event, channel)
);

CREATE TABLE auth_tokens (
  id         UUID PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id),
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE emails (
  id              UUID PRIMARY KEY,
  tenant_id       UUID REFERENCES tenants(id),
  to_email        TEXT NOT NULL,
  template        TEXT NOT NULL,
  subject         TEXT NOT NULL,
  body_text       TEXT NOT NULL,
  body_html       TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider_ref    TEXT NOT NULL DEFAULT '',
  error           TEXT NOT NULL DEFAULT '',
  dedupe_key      TEXT UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ
);

CREATE TABLE billing_invoices (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  payment_id      TEXT NOT NULL UNIQUE,
  subscription_id TEXT NOT NULL,
  plan_id         TEXT NOT NULL,
  amount_cents    BIGINT NOT NULL,
  currency        TEXT NOT NULL,
  paid_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO plans (id, name, price_cents, max_stalls, notifications, white_label, features, sort) VALUES
  ('solo', 'Solo Restaurant', 299900, 3, TRUE, TRUE,
   '["One restaurant, up to 3 kitchen stations","Your own brand: logo, colours, web address","No CourtHub branding","SMS & WhatsApp order alerts"]', 0),
  ('basic', 'Basic', 399900, 4, FALSE, FALSE,
   '["Customer ordering (kiosk / QR)","Kitchen display per stall","Pickup board"]', 1),
  ('pro', 'Pro', 999900, 12, TRUE, FALSE,
   '["Everything in Basic","Sales analytics","Staff accounts per stall","SMS & WhatsApp order alerts"]', 2),
  ('enterprise', 'Enterprise', 2799900, 999, TRUE, TRUE,
   '["Everything in Pro","Unlimited stalls","White-label: your brand and web address","Priority support & SLA"]', 3);
