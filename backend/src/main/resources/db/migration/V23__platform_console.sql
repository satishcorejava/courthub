-- The platform console: plans can be created and taken off sale, and every platform change is in one log.

-- Off sale: not offered at sign-up or on Billing. Businesses already on the plan keep it.
ALTER TABLE plans ADD COLUMN on_sale BOOLEAN NOT NULL DEFAULT TRUE;
-- Which kind of business the plan is offered to at sign-up.
ALTER TABLE plans ADD COLUMN audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'restaurant', 'food_court'));
UPDATE plans SET audience = 'restaurant' WHERE id = 'solo';
UPDATE plans SET audience = 'food_court' WHERE id IN ('basic', 'pro');

-- The change log now also covers businesses, their entitlements and the platform team.
ALTER TABLE catalog_changes DROP CONSTRAINT catalog_changes_kind_check;
ALTER TABLE catalog_changes ADD CONSTRAINT catalog_changes_kind_check
  CHECK (kind IN ('plan', 'feature', 'limit', 'business', 'entitlement', 'team'));
ALTER TABLE catalog_changes ADD COLUMN tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL;
UPDATE catalog_changes c SET tenant_id = t.id FROM tenants t WHERE c.kind = 'limit' AND c.ref = t.slug;
CREATE INDEX catalog_changes_tenant ON catalog_changes (tenant_id, changed_at DESC);
