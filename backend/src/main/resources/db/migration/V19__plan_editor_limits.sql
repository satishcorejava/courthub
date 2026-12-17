-- Phase 3 of plans and add-ons: the platform edits plans and add-ons, and plans set usage limits.

-- Usage limits per plan. NULL means no limit. Stalls already had one (max_stalls).
ALTER TABLE plans ADD COLUMN max_staff    INT CHECK (max_staff >= 1);
ALTER TABLE plans ADD COLUMN max_tables   INT CHECK (max_tables >= 0);
ALTER TABLE plans ADD COLUMN max_items    INT CHECK (max_items >= 0);
ALTER TABLE plans ADD COLUMN max_messages INT CHECK (max_messages >= 0);  -- SMS and WhatsApp messages a month
UPDATE plans SET max_staff = 10, max_tables = 50,  max_items = 300,  max_messages = 1000 WHERE id = 'solo';
UPDATE plans SET max_staff = 15, max_tables = 50,  max_items = 400,  max_messages = 1000 WHERE id = 'basic';
UPDATE plans SET max_staff = 60, max_tables = 150, max_items = 2000, max_messages = 5000 WHERE id = 'pro';
-- Enterprise: no limits.

-- The platform can give one business more (or less, or no limit) than its plan.
CREATE TABLE tenant_limits (
  tenant_id  UUID NOT NULL REFERENCES tenants(id),
  key        TEXT NOT NULL CHECK (key IN ('stalls', 'staff', 'tables', 'items', 'messages')),
  value      INT CHECK (value >= 0),  -- NULL: no limit
  note       TEXT NOT NULL DEFAULT '',
  set_by     TEXT NOT NULL,
  set_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- An add-on can be taken off sale: nobody new can try or buy it; businesses that have it keep it.
ALTER TABLE features ADD COLUMN on_sale BOOLEAN NOT NULL DEFAULT TRUE;

-- Every change made in the editor, newest first.
CREATE TABLE catalog_changes (
  id        UUID PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('plan', 'feature', 'limit')),
  ref       TEXT NOT NULL,
  summary   TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX catalog_changes_at ON catalog_changes (changed_at DESC);
