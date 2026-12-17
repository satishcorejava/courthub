-- Cash drawer shifts: opened with a float, cash put in or taken out during the shift, closed with a count.
-- What the drawer should hold is worked out from the cash payments and cash refunds in the shift's time window.
CREATE TABLE shifts (
  id                   UUID PRIMARY KEY,
  tenant_id            UUID NOT NULL REFERENCES tenants(id),
  number               INT NOT NULL,
  opened_by            UUID REFERENCES users(id),
  opened_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  opening_float_cents  BIGINT NOT NULL CHECK (opening_float_cents >= 0),
  closed_by            UUID REFERENCES users(id),
  closed_at            TIMESTAMPTZ,
  expected_cash_cents  BIGINT,
  counted_cash_cents   BIGINT CHECK (counted_cash_cents >= 0),
  counts               JSONB,           -- notes and coins counted: {"500": 3, "100": 7, ...}
  note                 TEXT NOT NULL DEFAULT '',
  summary              JSONB,           -- the closing (Z) report, kept as it was at closing time
  UNIQUE (tenant_id, number),
  CHECK ((closed_at IS NULL) = (counted_cash_cents IS NULL))
);
-- One cash drawer per business: at most one open shift.
CREATE UNIQUE INDEX shifts_one_open ON shifts(tenant_id) WHERE closed_at IS NULL;
CREATE INDEX shifts_tenant_opened ON shifts(tenant_id, opened_at DESC);

CREATE TABLE cash_movements (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id),
  shift_id      UUID NOT NULL REFERENCES shifts(id),
  kind          TEXT NOT NULL CHECK (kind IN ('in','out')),
  amount_cents  BIGINT NOT NULL CHECK (amount_cents > 0),
  reason        TEXT NOT NULL,
  created_by    UUID REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_shift ON cash_movements(shift_id, created_at);
