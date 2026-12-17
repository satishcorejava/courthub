-- Table service for restaurants: tables with QR stickers, a waiter role, one open bill per table built up in rounds
-- (each round is a kitchen ticket per station), and bills settled in one or more payments (split bills).

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('platform_admin','court_admin','stall_staff','cashier','waiter'));

-- table_service: NULL = the default for the business type (on for restaurants, off for food courts); owners can
-- switch it on or off on the Tables tab.
-- table_qr_confirm: orders guests place from the table's QR code wait for a staff OK before the kitchen sees them.
ALTER TABLE tenants ADD COLUMN table_service BOOLEAN;
ALTER TABLE tenants ADD COLUMN table_qr_confirm BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE dining_tables (
  id         UUID PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  area       TEXT NOT NULL DEFAULT '',
  label      TEXT NOT NULL,
  seats      INT NOT NULL DEFAULT 4 CHECK (seats BETWEEN 1 AND 50),
  qr_token   TEXT NOT NULL UNIQUE,                -- secret in the table's QR code: guests order to this table
  call_kind  TEXT CHECK (call_kind IN ('waiter','bill')), -- a guest pressed "Call waiter" / "Ask for the bill"
  call_at    TIMESTAMPTZ,
  sort       INT NOT NULL DEFAULT 0,
  archived   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dining_tables_label ON dining_tables(tenant_id, lower(label)) WHERE NOT archived;

-- A seating is an order with source 'table': payment_status 'pending' while the table is open, 'paid' once settled.
ALTER TABLE orders DROP CONSTRAINT orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check CHECK (source IN ('online','counter','kiosk','table'));
ALTER TABLE orders ADD COLUMN table_id UUID REFERENCES dining_tables(id);
ALTER TABLE orders ADD COLUMN guests INT;
ALTER TABLE orders ADD COLUMN waiter_id UUID REFERENCES users(id);
ALTER TABLE orders ADD COLUMN discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0);
ALTER TABLE orders ADD COLUMN bill_printed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX orders_open_table ON orders(table_id) WHERE source = 'table' AND payment_status = 'pending';

-- round: the 1st, 2nd… batch sent to the kitchen for a table. held: a guest's QR order waiting for a staff OK
-- (kitchens do not see it and it is not on the bill yet).
ALTER TABLE order_tickets ADD COLUMN round INT NOT NULL DEFAULT 1;
ALTER TABLE order_tickets ADD COLUMN held BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE order_tickets ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Payments of a settled table bill; several rows = a split bill (e.g. part cash, part UPI).
CREATE TABLE order_payments (
  id           UUID PRIMARY KEY,
  order_id     UUID NOT NULL REFERENCES orders(id),
  tenant_id    UUID NOT NULL REFERENCES tenants(id),
  method       TEXT NOT NULL CHECK (method IN ('cash','upi','card')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  ref          TEXT NOT NULL DEFAULT '',
  taken_by     UUID REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_payments_order ON order_payments(order_id);
CREATE INDEX order_payments_tenant_created ON order_payments(tenant_id, created_at);
