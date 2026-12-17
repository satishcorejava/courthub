-- Menu categories: how the menu is grouped for guests and staff (Starters, Mains, Combos…), separate from kitchen
-- stations/stalls, which still decide which kitchen cooks an item and its item-number series.
-- Restaurants: categories are for the whole business (stall_id NULL). Food courts: each stall has its own (stall_id set).
-- is_available FALSE: the whole section is sold out for today; its items cannot be ordered and show as sold out.
CREATE TABLE menu_categories (
  id           UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stall_id     UUID REFERENCES stalls(id),
  name         TEXT NOT NULL,
  emoji        TEXT NOT NULL DEFAULT '',
  translations JSONB NOT NULL DEFAULT '{}',
  sort         INT NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  archived     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX menu_categories_tenant ON menu_categories (tenant_id) WHERE NOT archived;

ALTER TABLE menu_items ADD COLUMN category_id UUID REFERENCES menu_categories(id);
ALTER TABLE menu_items ADD COLUMN sort INT NOT NULL DEFAULT 0;
CREATE INDEX items_category ON menu_items (category_id);

-- Nothing changes on day one: one category per existing stall/station, named like it, holding its items in their
-- current order (by item number).
ALTER TABLE menu_categories ADD COLUMN from_stall UUID;
INSERT INTO menu_categories (id, tenant_id, stall_id, name, emoji, sort, from_stall)
SELECT gen_random_uuid(), s.tenant_id, CASE WHEN t.business_type = 'food_court' THEN s.id END, s.name, s.emoji,
       row_number() OVER (PARTITION BY s.tenant_id ORDER BY s.created_at, s.id), s.id
FROM stalls s JOIN tenants t ON t.id = s.tenant_id
WHERE NOT s.archived;
UPDATE menu_items mi SET category_id = c.id FROM menu_categories c WHERE c.from_stall = mi.stall_id;
UPDATE menu_items mi SET sort = x.n
FROM (SELECT id, row_number() OVER (PARTITION BY category_id ORDER BY code NULLS LAST, created_at, id) AS n FROM menu_items) x
WHERE x.id = mi.id;
ALTER TABLE menu_categories DROP COLUMN from_stall;
