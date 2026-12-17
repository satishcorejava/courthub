-- Phase 2 of plans and add-ons: owners try add-ons free and pay for them themselves.

-- Free trials (14 days, once per add-on) are grants of their own kind.
ALTER TABLE feature_grants DROP CONSTRAINT feature_grants_kind_check;
ALTER TABLE feature_grants ADD CONSTRAINT feature_grants_kind_check CHECK (kind IN ('paid', 'free', 'legacy', 'trial'));

-- Paid time keeps working for a few days after it runs out, so nothing stops in the middle of service.
ALTER TABLE feature_grants ADD COLUMN grace_ends_at TIMESTAMPTZ;
UPDATE feature_grants SET grace_ends_at = ends_at + interval '3 days' WHERE kind = 'paid' AND ends_at IS NOT NULL;

CREATE OR REPLACE FUNCTION has_feature(t UUID, f TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM features WHERE key = f)
      OR EXISTS (SELECT 1 FROM tenants tt JOIN plan_features pf ON pf.plan_id = tt.plan_id AND pf.feature = f WHERE tt.id = t)
      OR EXISTS (SELECT 1 FROM feature_grants g WHERE g.tenant_id = t AND g.feature = f AND g.ended_at IS NULL
                   AND g.starts_at <= now() AND (g.ends_at IS NULL OR COALESCE(g.grace_ends_at, g.ends_at) > now()))
$$;

-- An add-on payment: started by the owner on Billing (checkout) or sent by the platform as a payment link.
-- When it is paid, a paid grant switches the add-on on.
CREATE TABLE addon_payments (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id),
  feature       TEXT NOT NULL REFERENCES features(key),
  months        INT NOT NULL CHECK (months BETWEEN 1 AND 24),
  amount_cents  BIGINT NOT NULL CHECK (amount_cents > 0),
  currency      TEXT NOT NULL,
  via           TEXT NOT NULL CHECK (via IN ('checkout', 'link')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled', 'expired')),
  order_id      TEXT UNIQUE,
  link_id       TEXT UNIQUE,
  link_url      TEXT,
  payment_id    TEXT UNIQUE,
  grant_id      UUID REFERENCES feature_grants(id),
  note          TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  paid_at       TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  closed_by     TEXT
);
CREATE INDEX addon_payments_tenant ON addon_payments (tenant_id, created_at DESC);
CREATE INDEX addon_payments_pending ON addon_payments (status) WHERE status = 'pending';

-- Add-on payments show in the owner's payment history next to plan payments.
ALTER TABLE billing_invoices ALTER COLUMN subscription_id DROP NOT NULL;
ALTER TABLE billing_invoices ALTER COLUMN plan_id DROP NOT NULL;
ALTER TABLE billing_invoices ADD COLUMN feature TEXT REFERENCES features(key);
ALTER TABLE billing_invoices ADD COLUMN months INT;
