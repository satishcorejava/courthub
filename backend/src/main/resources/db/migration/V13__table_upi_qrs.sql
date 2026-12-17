-- One-time UPI QRs for table bills. The QR covers the UPI part of a bill; the other parts (cash, card) the staff
-- entered are kept with it, so the bill settles by itself once the payment is confirmed (by polling or webhook).
-- awaiting: on screen; paid: money received, not yet on a settled bill (the bill changed meanwhile);
-- settled: part of the settled bill; cancelled: closed unpaid.
CREATE TABLE table_upi_qrs (
  id                  UUID PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id            UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,
  qr_id               TEXT NOT NULL,
  upi_link            TEXT,
  image_url           TEXT,
  amount_cents        BIGINT NOT NULL CHECK (amount_cents > 0),
  bill_cents          BIGINT NOT NULL,
  other_parts         JSONB NOT NULL DEFAULT '[]',
  cash_tendered_cents BIGINT,
  status              TEXT NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting', 'paid', 'settled', 'cancelled')),
  payment_id          TEXT,
  created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  closes_at           TIMESTAMPTZ NOT NULL,
  paid_at             TIMESTAMPTZ,
  UNIQUE (provider, qr_id)
);
CREATE INDEX table_upi_qrs_order ON table_upi_qrs (order_id);
-- At most one QR on screen per bill.
CREATE UNIQUE INDEX table_upi_qrs_one_awaiting ON table_upi_qrs (order_id) WHERE status = 'awaiting';
